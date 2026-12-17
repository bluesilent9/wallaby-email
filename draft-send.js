"use strict";

function makeBridgeDraftSend(api, digest = async bytes => {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}, token = () => crypto.randomUUID()) {
  const records = new Map();
  const lifetime = 30 * 60 * 1000;
  const mailFields = ["identityId", "from", "to", "cc", "bcc", "replyTo", "followupTo", "newsgroups", "subject", "body", "plainTextBody", "isPlainText", "relatedMessageId", "customHeaders"];
  const stable = value => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
    return value;
  };
  const encode = value => new TextEncoder().encode(JSON.stringify(stable(value)));
  const select = d => Object.fromEntries(mailFields.map(k => [k, d[k] ?? null]));
  async function snapshot(tabId) {
    const d = await api.compose.getComposeDetails(tabId);
    if (!d.identityId || typeof d.subject !== "string" || (typeof d.body !== "string" && typeof d.plainTextBody !== "string"))
      throw new Error("This compose window cannot be verified for sending.");
    const raw = await api.compose.listAttachments(tabId);
    const attachments = [];
    let total = 0;
    for (const a of raw) {
      const file = await api.compose.getAttachmentFile(a.id);
      total += file.size;
      if (total > 25 * 1024 * 1024) throw new Error("This draft has more than 25 MiB of attachments; send it manually in Betterbird.");
      attachments.push({id:a.id, name:a.name, size:file.size, hash:await digest(await file.arrayBuffer())});
    }
    return {fingerprint:await digest(encode({details:select(d), attachments})), details:d, attachments};
  }
  function receipt(id, s) {
    const d = s.details;
    return {draftId:id, fingerprint:s.fingerprint, identityId:d.identityId, from:d.from ?? null, to:d.to ?? [], cc:d.cc ?? [], bcc:d.bcc ?? [], subject:d.subject, attachmentNames:s.attachments.map(a=>a.name)};
  }
  function prune() {
    const now = Date.now();
    for (const [id,r] of records) if (r.state !== "sending" && r.expires <= now) records.delete(id);
  }
  api.tabs?.onRemoved?.addListener?.(tabId => {
    for (const [id,r] of records) if (r.tabId === tabId && r.state !== "sending") records.delete(id);
  });
  async function track(draft) {
    const {bridgeTabId, ...result} = draft;
    if (!Number.isInteger(bridgeTabId)) return result;
    prune();
    if (records.size >= 32) return {...result, sendReady:false, sendNote:"Too many tracked drafts; close unused compose windows."};
    const draftId = token();
    const r = {tabId:bridgeTabId, expires:Date.now()+lifetime, state:"review"};
    try {
      const s = await snapshot(r.tabId);
      r.reviewFingerprint = s.fingerprint;
      records.set(draftId,r);
      return {...result, sendReady:true, ...receipt(draftId,s)};
    } catch (_) {
      return {...result, sendReady:false, sendNote:"The draft is open, but the bridge could not prepare it for sending. You can send it manually."};
    }
  }
  async function run(req, isLive) {
    prune();
    const isSend = req?.op === "sendApprovedDraft";
    const allowed = isSend ? ["op","draftId","fingerprint","approved"] : ["op","draftId"];
    if ((!isSend && req?.op !== "reviewMailDraft") ||
        Object.keys(req).some(k=>!allowed.includes(k)) ||
        typeof req.draftId !== "string" || req.draftId.length > 64 ||
        (isSend && (req.approved !== true || !/^[a-f0-9]{64}$/.test(req.fingerprint ?? ""))))
      throw new Error("Only a specific reviewed draft can be sent after explicit approval.");
    const r = records.get(req.draftId);
    if (!r || r.state !== "review") throw new Error("That draft is no longer eligible. If an earlier send was attempted, check Sent before doing anything else.");
    const s = await snapshot(r.tabId);
    if (!isLive()) throw new Error("Request expired; nothing sent.");
    if (!isSend) {
      r.reviewFingerprint = s.fingerprint;
      return {ok:true, ...receipt(req.draftId,s)};
    }
    if (s.fingerprint !== req.fingerprint || r.reviewFingerprint !== req.fingerprint)
      throw new Error("Draft changed or the approval is stale. Review it again; nothing sent.");
    if (!(s.details.to?.length || s.details.cc?.length || s.details.bcc?.length) || s.details.newsgroups?.length)
      throw new Error("A reviewed email recipient is required; nothing sent.");
    const before = api.compose.onBeforeSend;
    if (!before?.addListener || !before?.removeListener) throw new Error("Final review guard unavailable; nothing sent.");
    r.state = "sending";
    let guardRan = false;
    const guard = async (tab, details) => {
      if (tab.id !== r.tabId) return undefined;
      if (guardRan || !isLive()) return {cancel:true};
      guardRan = true;
      try {
        if (mailFields.some(k=>Object.prototype.hasOwnProperty.call(details,k) &&
            JSON.stringify(stable(details[k] ?? null)) !== JSON.stringify(stable(s.details[k] ?? null))))
          return {cancel:true};
        const latest = await snapshot(r.tabId);
        if (!isLive() || latest.fingerprint !== req.fingerprint) return {cancel:true};
        return undefined;
      } catch (_) { return {cancel:true}; }
    };
    before.addListener(guard);
    let sent;
    try {
      sent = await api.compose.sendMessage(r.tabId,{mode:"sendNow"});
    } catch (_) {
      r.state = "retired";
      throw new Error("Send was not confirmed. Check Betterbird and Sent before taking further action; do not retry this command.");
    } finally {
      before.removeListener(guard);
    }
    r.state = "retired";
    if (!guardRan || sent?.mode !== "sendNow" || !sent.headerMessageId)
      throw new Error("Send outcome is unconfirmed. Check Sent; do not retry.");
    // Betterbird owns successful compose-window teardown. Never force-close an unverified editor.
    return {ok:true, sent:true, draftId:req.draftId, headerMessageId:sent.headerMessageId};
  }
  return {track, run};
}
