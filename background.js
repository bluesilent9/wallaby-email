"use strict";

const api = globalThis.messenger || globalThis.browser;
let nativePort;
let retry;
let enabled = false;
let busy = false;
async function compose(request) {
  if (busy) throw new Error("A compose request is already in progress.");
  busy = true;
  try { return await openCompose(api, request); }
  finally { busy = false; }
}
function connect() {
  if (!enabled || nativePort) return;
  try {
    const port = api.runtime.connectNative("jack_compose");
    nativePort = port;
    port.onDisconnect.addListener(() => {
      if (nativePort === port) nativePort = undefined;
      // Reading the error avoids printing failed connection attempts.
      void port.error;
      if (enabled) { clearTimeout(retry); retry = setTimeout(connect, 15000); }
    });
    port.onMessage.addListener(async msg => {
      let reply;
      if (msg && msg.op === "ping" && Object.keys(msg).length === 1) reply = {ok: true, ready: true};
      else try { reply = await compose(msg); }
      catch (error) { reply = {ok: false, error: error.message}; }
      if (nativePort === port) try { port.postMessage(reply); } catch (_) {}
    });
  } catch (_) { retry = setTimeout(connect, 15000); }
}
api.runtime.onMessage.addListener(async (message, sender) => {
  if (sender.url !== api.runtime.getURL("popup.html")) return;
  try {
    if (message.op === "state") return {enabled};
    if (message.op === "bridge") {
      enabled = message.enabled === true;
      await api.storage.local.set({bridgeEnabled: enabled});
      clearTimeout(retry);
      if (enabled) connect();
      else if (nativePort) { const port = nativePort; nativePort = undefined; port.disconnect(); }
      return {ok: true};
    }
    return {ok: false, error: "Unsupported popup request."};
  } catch (error) { return {ok: false, error: error.message}; }
});
api.storage.local.get("bridgeEnabled").then(s => {
  enabled = s.bridgeEnabled === true;
  connect();
});
