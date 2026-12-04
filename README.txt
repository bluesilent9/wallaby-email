Dot Compose Bridge 0.1.1 | compose-only preview

INSTALL THE XPI
In Thunderbird/Betterbird open Add-ons and Themes, click the gear menu,
choose Install Add-on From File, and choose the XPI. The toolbar popup
only contains the Enable local Codex bridge checkbox. Leave it switched
off until the native companion is registered.

CODEX BRIDGE (optional subsequent setup; not installed by the XPI)
The native/ directory inside the XPI contains the Linux Python 3 host and
a registration template. The XPI is a ZIP archive. Extract them to a
directory controlled by your own OS user, make bridge.py executable, and
register the manifest under jack_compose.json in the mail client's
supported native-messaging host location with the absolute script path.
For the documented Betterbird Flatpak configuration, use the bundled\nflatpak-bridge wrapper in the manifest instead. Native-host registration depends on the mail client's packaging and may
not be available to a confined install. Do not loosen application
sandboxing to install it. Turn on the local bridge in the add-on only
after registration. The host is launched by the mail client; no timer
or background service is installed. It has no TCP port.

With the application and bridge ready, Codex can run bridge.py request
and pass a single newline-terminated JSON object via stdin, for example:
{"op":"ping"}
{"op":"compose","from":"chosen@example.net","to":[],"subject":"Test","html":"<p>Hello.</p>"}
Optional cc and bcc are lists of bare email addresses. The application
must have a unique matching sender and uses its existing signature.
If launching the client for a request, first wait for a successful
ping. Never retry a compose request automatically after a timeout:
check for an existing window first. Only the local OS user may connect.

No send action, inbox access, credentials or IMAP are in this XPI.
