"use strict";
function searchCriteria(req) {
  const keys = ["op","account","sender","recipient","subject","from","before","limit","openUnique"];
  if (!req || req.op !== "searchMessages" || Object.keys(req).some(k => !keys.includes(k))) {
    throw new Error("Unsupported search request.");
  }
  const optionalString = (key, max) => {
    if (!(key in req)) return undefined;
    const v = req[key];
    if (typeof v !== "string" || !v.trim() || v.length > max || /[\x00-\x1f\x7f]/.test(v)) {
      throw new Error("Invalid " + key + ".");
    }
    return v.trim();
  };
  const account = optionalString("account",254);
  if (account && !ADDRESS.test(account)) throw new Error("Use an exact account email address.");
  const sender = optionalString("sender",254);
  const recipient = optionalString("recipient",254);
  const subject = optionalString("subject",250);
  function utcDate(key) {
    const value = optionalString(key,24);
    if (!value) return undefined;
    const date = new Date(value);
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) || !Number.isFinite(+date) || date.toISOString() !== value) {
      throw new Error("Use an explicit UTC timestamp for " + key + ".");
    }
    return date;
  }
  const from = utcDate("from"), before = utcDate("before");
  if (from && before && from >= before) throw new Error("Invalid date range.");
  if (!sender && !recipient && !subject && !(from && before && before - from <= 8*86400000)) {
    throw new Error("Use a sender, recipient, subject or short date range.");
  }
  const limit = "limit" in req ? req.limit : 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error("Limit must be between 1 and 20.");
  if ("openUnique" in req && typeof req.openUnique !== "boolean") throw new Error("Invalid openUnique option.");
  if (req.openUnique && (!sender && !subject)) throw new Error("Opening requires a sender or subject filter.");
  return {account,sender,recipient,subject,from,before,limit,openUnique:req.openUnique === true};
}
async function searchExistingMessages(api, req, isEnabled = () => true, budgetMs = 6500, openWindow = opts => api.messageDisplay.open(opts)) {
  const opts = searchCriteria(req);
  const deadline = Date.now() + budgetMs;
  let pageId, abandoned = false;
  function abort(id) {
    if (id && typeof api.messages.abortList === "function") {
      Promise.resolve(api.messages.abortList(id)).catch(()=>{});
    }
  }
  async function within(action,onLate) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    let timer, timedOut = false;
    const pending = Promise.resolve().then(action);
    pending.then(v => {if (timedOut && onLate) onLate(v);},()=>{});
    try {
      return await Promise.race([pending,new Promise(resolve => {
        timer = setTimeout(() => {timedOut=true;resolve(null);},remaining);
      })]);
    } finally {clearTimeout(timer);}
  }
  const found = new Map();
  let searchedAccounts = 0;
  const outcome = reason => ({
    ok:true, source:"betterbird-local", complete:!reason, ...(reason?{reason}:{}), searchedAccounts,
    results:[...found.values()].map(x=>x.header)
  });
  try {
    const accounts = await within(()=>api.accounts.list(true));
    if (!accounts || !isEnabled()) return outcome("timeout-or-disabled");
    const chosen = accounts.filter(a => !["nntp","rss","im"].includes(a.type) &&
      (!opts.account || (a.identities || []).some(i=>i.email?.toLowerCase()===opts.account.toLowerCase())));
    if (opts.account && chosen.length !== 1) throw new Error("Could not identify one matching Betterbird account.");
    const byFolder = new Map();
    let foldersAvailable = true;
    for (const a of chosen) {
      const chosenAddress = opts.account || (a.identities || [])[0]?.email || null;
      let count=0;
      function walk(folders) {
        for (const f of folders || []) {
          if (f.id && f.accountId === a.id && !f.isVirtual && !f.isRoot && f.path !== "/") {
            byFolder.set(f.id, {account:chosenAddress,accountName:a.name,path:f.path});
            count++;
          }
          walk(f.subFolders);
        }
      }
      walk(a.folders ?? a.rootFolder?.subFolders);
      if (count) searchedAccounts++;
      else foldersAvailable=false;
    }
    if (!byFolder.size) return outcome("no-local-folders");
    const q = {folderId:[...byFolder.keys()],includeSubFolders:false,
      messagesPerPage:25,autoPaginationTimeout:850};
    if (opts.sender) q.author=opts.sender;
    if (opts.recipient) q.recipients=opts.recipient;
    if (opts.subject) q.subject=opts.subject;
    if (opts.from) q.fromDate=opts.from;
    if (opts.before) q.toDate=opts.before;
    let page = await within(()=>api.messages.query(q),v=>abort(v?.id));
    while (page && isEnabled()) {
      pageId = page.id;
      for (const m of page.messages) {
        const folder = byFolder.get(m.folder?.id);
        const date = new Date(m.date);
        if (!folder || !Number.isFinite(+date) ||
            (opts.from && date < opts.from) || (opts.before && date >= opts.before)) continue;
        if (found.has(m.id)) continue;
        if (found.size >= opts.limit) return outcome("result-limit");
        const trim = (x,max) => String(x??"").replace(/[\x00-\x1f\x7f]/g," ").slice(0,max);
        found.set(m.id,{id:m.id,header:{account:folder.account,accountName:trim(folder.accountName,200),
          folder:folder.path,messageId:bareMessageId(m.headerMessageId) || null,date:date.toISOString(),
          sender:trim(m.author,320),subject:trim(m.subject,500)}});
      }
      if (!pageId) {
        const out = outcome(foldersAvailable ? undefined : "some-folders-unavailable");
        if (out.complete && opts.openUnique && found.size===1 && isEnabled()) {
          const entry=found.values().next().value;
          if (!entry.header.messageId) return {...out,opened:false,openReason:"no-message-id"};
          await openWindow({messageId:entry.id,location:"window"});
          out.opened=true;
        }
        return out;
      }
      page=await within(()=>api.messages.continueList(pageId),v=>abort(v?.id));
    }
    return outcome("timeout-or-disabled");
  } finally {abort(pageId);}
}
