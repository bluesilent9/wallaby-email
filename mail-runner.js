"use strict";

// Leave time for the existing native host's 15-second response deadline.
const BRIDGE_MAIL_MS = 11000;
const BRIDGE_WINDOW_MS = 5000;

function bridgeError(code, text) {
  return Object.assign(new Error(text), {code});
}
function bridgeBound(promise, ms, timeoutError) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(timeoutError()), ms);
  })]).finally(() => clearTimeout(timer));
}
function createBridgeMailRunner(api, options = {}) {
  const mailMs = options.mailMs ?? BRIDGE_MAIL_MS;
  const windowMs = options.windowMs ?? BRIDGE_WINDOW_MS;
  let active;
  const sendDrafts = makeBridgeDraftSend(api);
  const pendingWindows = new Map();

  async function openWindow(properties, job) {
    if (!job.live()) throw bridgeError("request-expired", "Request expired; nothing opened.");
    const key = properties.messageId;
    if (pendingWindows.has(key)) {
      throw bridgeError("open-unconfirmed", "The earlier window for this message may already be open. Check Betterbird before retrying.");
    }
    if (pendingWindows.size >= 32) {
      throw bridgeError("window-limit", "Too many unconfirmed message windows. Restart Betterbird before opening another.");
    }
    // Acquire the per-message guard before calling Betterbird. Even if its promise
    // never settles, the timed-out bridge request no longer blocks later searches.
    const pending = Promise.resolve().then(() => {
      if (!job.live()) throw bridgeError("request-expired", "Request expired; nothing opened.");
      job.startedWindow = true;
      return api.messageDisplay.open(properties);
    });
    pendingWindows.set(key, pending);
    const clear = () => {if (pendingWindows.get(key) === pending) pendingWindows.delete(key);};
    pending.then(clear, clear);
    return bridgeBound(pending, windowMs, () =>
      bridgeError("open-unconfirmed", "Betterbird did not confirm the message loaded. A window may already be open."));
  }

  return async function run(request, isConnected) {
    if (active) throw bridgeError("bridge-busy", "A bridge request is already in progress.");
    if (!isConnected()) throw bridgeError("bridge-disabled", "The local bridge is disabled.");
    const job = {active:true, startedWindow:false, startedDraft:false, live() {return job.active && isConnected();}};
    active = job;
    try {
      const pending = Promise.resolve().then(() => {
        if (!job.live()) throw bridgeError("request-expired", "Request expired; nothing opened.");
        if (typeof request?.op === "string" && request.op.startsWith("contact"))
          return wallabyContactCommand(api, request, job.live);
        const open = properties => openWindow(properties, job);
        if (request?.op === "searchMessages") return searchExistingMessages(api, request, job.live, 6500, open);
        if (request?.op === "openMessage") return openExistingMessage(api, request, job.live, open);
        if (["reviewMailDraft", "sendApprovedDraft"].includes(request?.op)) return sendDrafts.run(request, job.live);
        if (["replyDraft", "forwardDraft"].includes(request?.op)) {
          return openRelatedCompose(api, request, job.live, () => {job.startedDraft = true;}).then(sendDrafts.track);
        }
        return openCompose(api, request, undefined, undefined, job.live, () => {job.startedDraft = true;}).then(sendDrafts.track);
      });
      const sending = request?.op === "sendApprovedDraft";
      const reviewing = request?.op === "reviewMailDraft";
      return await bridgeBound(pending, sending ? 75_000 : reviewing ? 30_000 : mailMs, () => sending
        ? bridgeError("send-unconfirmed", "Send outcome unconfirmed. Check Sent; do not retry.")
        : job.startedWindow
        ? bridgeError("open-unconfirmed", "Betterbird did not confirm the message loaded. A window may already be open.")
        : job.startedDraft ? bridgeError("draft-unconfirmed", "An unsent draft may be open. Check Betterbird before retrying.")
        : bridgeError("request-timeout", "Betterbird did not finish the request in time. No window was requested."));
    } finally {
      job.active = false;
      if (active === job) active = undefined;
    }
  };
}
