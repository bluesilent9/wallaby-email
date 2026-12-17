"use strict";
function bareMessageId(value) {
  if (typeof value !== "string" || value.length > 998) return "";
  const id = value.trim().replace(/^<([^<>]+)>$/, "$1");
  return /^[^\s<>\x00-\x1f\x7f]+@[^\s<>\x00-\x1f\x7f]+$/.test(id) ? id : "";
}
async function resolveBridgeMessage(api, request) {
  if (!request || request.op !== "openMessage" ||
      Object.keys(request).some(k => !["op", "account", "folder", "messageId"].includes(k))) {
    throw new Error("Unsupported message request.");
  }
  const {account, folder} = request;
  const id = bareMessageId(request.messageId);
  if (typeof account !== "string" || account.length > 254 || !ADDRESS.test(account) ||
      typeof folder !== "string" || !folder.startsWith("/") || folder.length > 1024 ||
      /[\x00-\x1f\x7f]/.test(folder) || !id) {
    throw new Error("An exact account address, folder path and Message-ID are required.");
  }
  const accounts = (await api.accounts.list(true)).filter(a =>
    a.type === "imap" && a.identities.some(i => i.email?.toLowerCase() === account.toLowerCase()));
  if (accounts.length !== 1) throw new Error("Could not identify one matching Betterbird IMAP account.");
  const exactFolders = [];
  function walk(folders) {
    for (const candidate of folders || []) {
      if (candidate.path === folder && candidate.accountId === accounts[0].id) exactFolders.push(candidate);
      walk(candidate.subFolders);
    }
  }
  walk(accounts[0].folders ?? accounts[0].rootFolder?.subFolders);
  if (exactFolders.length !== 1) throw new Error("Could not identify one matching Betterbird folder.");
  const match = exactFolders[0];
  const messages = new Map();
  let result = await api.messages.query({folderId: match.id, includeSubFolders: false, headerMessageId: id});
  for (;;) {
    for (const candidate of result.messages) {
      if (candidate.folder?.id === match.id && bareMessageId(candidate.headerMessageId) === id) {
        messages.set(candidate.id, candidate);
      }
    }
    if (messages.size > 1) throw new Error("More than one matching email; nothing opened.");
    if (!result.id) break;
    result = await api.messages.continueList(result.id);
  }
  if (!messages.size) throw new Error("Email not found in that folder. Check the folder and sync Betterbird.");
  const identities = accounts[0].identities.filter(i => i.email?.toLowerCase() === account.toLowerCase());
  if (identities.length !== 1) throw new Error("Could not identify one matching sender identity.");
  return {messageId: messages.keys().next().value, identityId: identities[0].id};
}
async function openExistingMessage(api, request, isEnabled = () => true, openWindow = opts => api.messageDisplay.open(opts)) {
  const {messageId} = await resolveBridgeMessage(api, request);
  if (!isEnabled()) throw new Error("The local bridge was switched off before opening the email.");
  await openWindow({messageId, location: "window"});
  return {ok: true, opened: true};
}
