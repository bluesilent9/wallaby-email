"use strict";

const ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

function validate(request) {
  if (!request || request.op !== "compose" ||
      Object.keys(request).some(k => !["op", "from", "to", "cc", "bcc", "subject", "html"].includes(k))) {
    throw new Error("Only the compose operation is supported.");
  }
  if (typeof request.from !== "string" || request.from.length > 254 || !ADDRESS.test(request.from)) {
    throw new Error("Choose an exact From address.");
  }
  if (typeof request.subject !== "string" || request.subject.length > 500 || /[\r\n\0]/.test(request.subject) ||
      typeof request.html !== "string" || !request.html.trim() || request.html.length > 60000) {
    throw new Error("Invalid subject or HTML body.");
  }
  for (const field of ["to", "cc", "bcc"]) {
    if (request[field] === undefined) continue;
    if (!Array.isArray(request[field]) || request[field].length > 30 ||
        request[field].some(a => typeof a !== "string" || a.length > 254 || !ADDRESS.test(a))) {
      throw new Error("Use a list of bare email addresses.");
    }
  }
  return request;
}

function safeFragment(html, target) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const out = target.createDocumentFragment();
  const allowed = new Set("p br div span strong b em i u ul ol li a blockquote pre code h1 h2 h3 hr table tbody thead tr td th".split(" "));
  const drop = new Set("script style iframe object embed form svg math img video audio link meta base template".split(" "));
  function copy(node, parent, depth) {
    if (depth > 48) throw new Error("HTML is nested too deeply.");
    if (node.nodeType === 3) return parent.appendChild(target.createTextNode(node.textContent));
    if (node.nodeType !== 1 || node.namespaceURI !== "http://www.w3.org/1999/xhtml") return;
    const tag = node.localName;
    if (drop.has(tag)) return;
    let dest = parent;
    if (allowed.has(tag)) {
      dest = target.createElement(tag);
      if (tag === "a") {
        let url;
        try { url = new URL(node.getAttribute("href")); } catch (_) {}
        if (url && ["https:", "http:", "mailto:"].includes(url.protocol)) dest.setAttribute("href", url.href);
      }
      parent.appendChild(dest);
    }
    for (const child of node.childNodes) copy(child, dest, depth + 1);
  }
  for (const node of template.content.childNodes) copy(node, out, 0);
  if (!out.textContent.trim()) throw new Error("Provide a visible message body.");
  return out;
}

async function identities(api) {
  return (await api.accounts.list(false)).flatMap(a => a.identities)
    .filter(i => typeof i.email === "string" && ADDRESS.test(i.email));
}

async function openCompose(api, input, makeFragment = safeFragment, parse = s => new DOMParser().parseFromString(s, "text/html"), isEnabled = () => true, onDraftStart = () => {}) {
  const request = validate(input);
  const matches = (await identities(api)).filter(i => i.email.toLowerCase() === request.from.toLowerCase());
  if (matches.length !== 1) throw new Error("No unique matching sender identity. No window was opened.");
  const fragment = makeFragment(request.html, parse(""));
  const identityId = matches[0].id;
  // Let Thunderbird insert its own signature for this identity before editing the body.
  if (!isEnabled()) throw new Error("Request expired; nothing opened.");
  onDraftStart();
  const tab = await api.compose.beginNew({ identityId, isPlainText: false });
  try {
    const current = await api.compose.getComposeDetails(tab.id);
    if (current.identityId !== identityId || current.isPlainText || typeof current.body !== "string")
      throw new Error("Unexpected compose identity or format.");
    const doc = parse(current.body);
    doc.body.prepend(doc.importNode(fragment, true));
    if (!isEnabled()) throw new Error("Request expired before the draft could be filled.");
    await api.compose.setComposeDetails(tab.id, {
      to: request.to || [], cc: request.cc || [], bcc: request.bcc || [],
      subject: request.subject, body: doc.documentElement.outerHTML
    });
  } catch (_) {
    throw new Error("A compose window opened but could not be filled. Close it before retrying.");
  }
  return {ok: true, opened: true, bridgeTabId:tab.id};
}

if (typeof module !== "undefined") module.exports = {validate, openCompose};

async function openRelatedCompose(api, request, isEnabled = () => true, onDraftStart = () => {}, makeFragment = safeFragment, parse = s => new DOMParser().parseFromString(s, "text/html")) {
  const reply = request?.op === "replyDraft";
  if (!reply && request?.op !== "forwardDraft") throw new Error("Unsupported mail draft request.");
  const keys = ["op", "account", "folder", "messageId", "html", ...(reply ? [] : ["to", "format"])];
  if (Object.keys(request).some(k => !keys.includes(k)) ||
      typeof request.html !== "string" || !request.html.trim() || request.html.length > 60000) {
    throw new Error("Provide exact message details and a draft body.");
  }
  if (!reply && (!Array.isArray(request.to) || !request.to.length || request.to.length > 30 ||
      request.to.some(a => typeof a !== "string" || a.length > 254 || !ADDRESS.test(a)) ||
      (request.format !== undefined && !["inline", "attachment"].includes(request.format)))) {
    throw new Error("Forward requires explicit recipient addresses and inline or attachment format.");
  }
  const {messageId, identityId} = await resolveBridgeMessage(api, {
    op: "openMessage", account: request.account, folder: request.folder, messageId: request.messageId
  });
  const fragment = makeFragment(request.html, parse(""));
  if (!isEnabled()) throw new Error("Request expired; nothing opened.");
  onDraftStart();
  const detail = {identityId, isPlainText: false};
  const tab = reply
    ? await api.compose.beginReply(messageId, "replyToSender", detail)
    : await api.compose.beginForward(messageId, request.format === "attachment" ? "forwardAsAttachment" : "forwardInline", {...detail, to: request.to});
  try {
    const current = await api.compose.getComposeDetails(tab.id);
    if (current.relatedMessageId !== messageId || current.identityId !== identityId ||
        current.isPlainText || typeof current.body !== "string") {
      throw new Error("Unexpected source message, identity or editor format.");
    }
    const doc = parse(current.body);
    doc.body.prepend(doc.importNode(fragment, true));
    if (!isEnabled()) throw new Error("Draft request expired.");
    // Preserve Betterbird's subject, recipients, quote, attachments and threading.
    await api.compose.setComposeDetails(tab.id, {body: doc.documentElement.outerHTML});
  } catch (_) {
    throw new Error("An unsent window opened but could not be filled or verified. Check and close it before retrying.");
  }
  return {ok: true, opened: true, draftType: reply ? "reply" : "forward", threaded: reply, bridgeTabId:tab.id};
}
