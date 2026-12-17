#!/usr/bin/python3
"""Private Linux native host and local command-line client. No network listener."""
import fcntl
import json
import os
from pathlib import Path
import select
import socket
import stat
import struct
import sys

MAX = 262144

def endpoint():
    base = Path(os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{os.getuid()}")
    s = base.stat()
    if s.st_uid != os.getuid() or s.st_mode & 0o077 or not stat.S_ISDIR(s.st_mode):
        raise RuntimeError("No private user runtime directory.")
    return base / "jack-compose-v1.sock"

def decode(data):
    obj = json.loads(data)
    if not isinstance(obj, dict):
        raise ValueError("Expected a JSON object.")
    return obj

def exact(stream, n):
    data = stream.read(n)
    if len(data) != n:
        raise EOFError()
    return data

def native_read():
    n, = struct.unpack("=I", exact(sys.stdin.buffer, 4))
    if n < 2 or n > MAX:
        raise ValueError("Invalid native response size.")
    return decode(exact(sys.stdin.buffer, n))

def native_write(obj):
    data = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()
    if len(data) > MAX:
        raise ValueError("Request too large.")
    sys.stdout.buffer.write(struct.pack("=I", len(data)) + data)
    sys.stdout.buffer.flush()

def line(stream):
    data = stream.readline(MAX + 2)
    if len(data) > MAX + 1 or not data.endswith(b"\n"):
        raise ValueError("Missing or oversized request.")
    return decode(data)

def put(stream, value):
    stream.write(json.dumps(value, ensure_ascii=False).encode() + b"\n")
    stream.flush()

def host():
    os.umask(0o077)
    path = endpoint()
    fd = os.open(str(path) + ".lock", os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as lock, socket.socket(socket.AF_UNIX) as server:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        path.unlink(missing_ok=True)
        server.bind(str(path))
        try:
            server.listen(4)
            while True:
                ready, _, _ = select.select([server, sys.stdin], [], [])
                if sys.stdin in ready:
                    return  # Add-on disconnected or unexpected unsolicited data.
                peer, _ = server.accept()
                with peer:
                    _, uid, _ = struct.unpack("3i", peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
                    if uid != os.getuid():
                        continue
                    peer.settimeout(3)
                    with peer.makefile("rwb") as stream:
                        try:
                            req = line(stream)
                            if req.get("op") not in ("ping", "compose", "replyDraft", "forwardDraft", "reviewMailDraft", "sendApprovedDraft", "openMessage", "searchMessages", "calendarSettings", "openCalendarDraft", "saveCalendarDraft", "discardCalendarDraft", "contactListBooks", "contactFind", "contactGet", "contactOpen", "contactStage", "contactStagePhoto", "contactSave", "contactClose", "contactCreate", "contactUpdate", "contactDelete", "contactSetPhoto"):
                                raise ValueError("Unsupported local request.")
                        except (ValueError, OSError):
                            try: put(stream, {"ok": False, "error": "Invalid local request."})
                            except OSError: pass
                            continue
                        native_write(req)
                        delay = {"sendApprovedDraft": 85, "reviewMailDraft": 35}.get(req.get("op"), 15)
                        if not select.select([sys.stdin], [], [], delay)[0]:
                            try: put(stream, {"ok": False, "error": "No confirmation. Check Betterbird for a new window before retrying."})
                            except OSError: pass
                            return
                        reply = native_read()
                        try: put(stream, reply)
                        except OSError: pass
        finally:
            path.unlink(missing_ok=True)

def client():
    req = line(sys.stdin.buffer)
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout({"sendApprovedDraft": 90, "reviewMailDraft": 40}.get(req.get("op"), 20))
        sock.connect(str(endpoint()))
        with sock.makefile("rwb") as stream:
            put(stream, req)
            reply = line(stream)
    print(json.dumps(reply))
    return 0 if reply.get("ok") is True else 1

if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["request"]:
            sys.exit(client())
        else:
            host()
    except (EOFError, OSError, RuntimeError, ValueError) as e:
        print(f"Wallaby Email: {e}", file=sys.stderr)
        sys.exit(1)
