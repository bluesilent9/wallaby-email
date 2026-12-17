"use strict";

const api = globalThis.messenger || globalThis.browser;
let nativePort;
let retry;
let enabled = false;
const runBridgeRequest = createBridgeMailRunner(api);
void api.wallabyContacts.startPortraitHooks().catch(() => console.warn("Wallaby Email photo hooks could not start."));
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
      else try {
        if (enabled && port === nativePort && ["calendarSettings", "openCalendarDraft", "saveCalendarDraft", "discardCalendarDraft"].includes(msg?.op)) {
          reply = JSON.parse(await api.dotCalendar.request(JSON.stringify(msg)));
        } else {
          reply = await runBridgeRequest(msg, () => enabled && port === nativePort);
        }
      }
      catch (error) { reply = {ok: false, error: error.message, ...(error.code ? {reason: error.code} : {})}; }
      if (nativePort === port) try { port.postMessage(reply); } catch (_) {}
    });
  } catch (_) { retry = setTimeout(connect, 15000); }
}
api.runtime.onMessage.addListener(async (message, sender) => {
  if (sender.url !== api.runtime.getURL("options.html")) return;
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
    return {ok: false, error: "Unsupported settings request."};
  } catch (error) { return {ok: false, error: error.message}; }
});
api.storage.local.get("bridgeEnabled").then(s => {
  enabled = s.bridgeEnabled === true;
  connect();
});
