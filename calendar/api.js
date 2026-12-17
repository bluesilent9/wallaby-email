"use strict";
var { ExtensionCommon } = ChromeUtils.importESModule("resource://gre/modules/ExtensionCommon.sys.mjs");
var { cal } = ChromeUtils.importESModule("resource:///modules/calendar/calUtils.sys.mjs");
var { CalEvent } = ChromeUtils.importESModule("resource:///modules/CalEvent.sys.mjs");
var { CalAlarm } = ChromeUtils.importESModule("resource:///modules/CalAlarm.sys.mjs");
var { CalRecurrenceInfo } = ChromeUtils.importESModule("resource:///modules/CalRecurrenceInfo.sys.mjs");
var { CalRecurrenceRule } = ChromeUtils.importESModule("resource:///modules/CalRecurrenceRule.sys.mjs");

function eventDate(value, zone) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    throw Error("Use an ISO date and time with an explicit UTC offset.");
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw Error("Invalid event date.");
  const utc = cal.createDateTime(date.toISOString().slice(0, 19).replace(/[:-]/g, "") + "Z");
  return utc.getInTimezone(zone);
}
function pickCalendar(name, win) {
  const entries = cal.manager.getCalendars().filter(c =>
    cal.acl.isCalendarWritable(c) && cal.acl.userCanAddItemsToCalendar(c) &&
    c.getProperty("capabilities.events.supported") !== false);
  if (name !== undefined) {
    if (typeof name !== "string" || !name.trim() || name.length > 200) throw Error("Invalid calendar name.");
    const matches = entries.filter(c => c.name === name);
    if (matches.length !== 1) throw Error("Calendar name did not match exactly one writable calendar.");
    return matches[0];
  }
  const selected = win?.getSelectedCalendar?.();
  const match = entries.find(c => c.id === selected?.id);
  if (match) return match;
  if (entries.length === 1) return entries[0];
  throw Error("Choose a writable calendar in Betterbird or specify its name.");
}

function maxReminderMinutes(calendar) {
  let host = "";
  try { host = calendar.uri?.host || ""; } catch (_) {}
  return calendar.type === "gdata" || /(?:^|\.)(?:google\.com|googleapis\.com|googleusercontent\.com)$/i.test(host) ? 40320 : 525600;
}

function applyReminderEditor(editor, item, requested) {
  const menu = editor.document.getElementById("item-alarm");
  const custom = menu?.querySelector(".reminder-custom-menuitem");
  if (!menu || !custom || typeof editor.updateReminder !== "function" ||
      typeof editor.saveReminder !== "function" || editor.getCurrentCalendar?.()?.id !== item.calendar.id) {
    throw Error("The calendar reminder editor is not ready.");
  }
  custom.reminders = item.getAlarms().map(a => a.clone());
  menu.value = requested.length ? "custom" : "none";
  editor.updateReminder(true);
  const probe = item.clone();
  editor.saveReminder(probe, item.calendar, menu);
  const checked = probe.getAlarms().map(a => {
    if (a.action !== "DISPLAY" || a.related !== Ci.calIAlarm.ALARM_RELATED_START ||
        !a.offset || a.hasProperty("X-DEFAULT-ALARM")) throw Error("The editor changed the reminder type.");
    return -a.offset.inSeconds / 60;
  });
  if (menu.value === "default" || probe.getProperty("X-DEFAULT-ALARM") ||
      checked.slice().sort((a,b)=>a-b).join() !== requested.slice().sort((a,b)=>a-b).join()) {
    throw Error("Betterbird did not retain the requested reminder times.");
  }
  return checked;
}
async function prepareReminderEditor(dialog, host, item, reminders) {
  const deadline = Date.now() + 3800;
  while (!dialog.closed && Date.now() < deadline) {
    const iframe = dialog.document.getElementById("calendar-item-panel-iframe");
    const editor = iframe?.contentWindow;
    if (editor?.calendarItem && iframe.contentDocument?.readyState === "complete" &&
        editor.document.getElementById("item-title")?.value === item.title &&
        editor.document.getElementById("item-alarm")) {
      return applyReminderEditor(editor,item,reminders);
    }
    await new Promise(resolve => host.setTimeout(resolve,35));
  }
  throw Error("Betterbird did not finish loading the reminder editor.");
}

function eventSettings(calendar) {
  const item = new CalEvent();
  item.calendar = calendar;
  cal.alarms.setDefaultValues(item);
  const limit = calendar.getProperty("capabilities.alarms.maxCount");
  return {calendar:calendar.name, defaultDurationMinutes:Services.prefs.getIntPref("calendar.event.defaultlength",60),
    clientDefaultRemindersMinutes:item.getAlarms().filter(a => a.offset && a.related === Ci.calIAlarm.ALARM_RELATED_START).map(a => -a.offset.inSeconds/60),
    maxReminderMinutes:maxReminderMinutes(calendar),
    maxReminders:Number.isInteger(limit) && limit >= 0 ? limit : null};
}
function buildEvent(json, calendar, settings) {
  const textField = (v,n,max,optional=false) => {
    if (v === undefined && optional) return "";
    if (typeof v !== "string" || (!optional && !v.trim()) || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) throw Error("Invalid " + n + ".");
    return v.trim();
  };
  const timeZone = textField(json.timeZone,"time zone",80,true) || cal.dtz.defaultTimezone.tzid;
  const zone = cal.timezoneService.getTimezone(timeZone);
  if (!zone || zone.isFloating) throw Error("Use a valid time zone.");
  const item = new CalEvent();
  item.calendar = calendar;
  item.title = textField(json.title,"title",300);
  const location = textField(json.location,"location",1000,true);
  if (location) item.setProperty("LOCATION",location);
  const category = textField(json.category,"category",150,true);
  if (category) item.setCategories([category]);
  item.startDate = eventDate(json.start,zone);
  if (json.end !== undefined) item.endDate = eventDate(json.end,zone);
  else {
    const duration = cal.createDuration();
    duration.inSeconds = settings.defaultDurationMinutes * 60;
    item.endDate = item.startDate.clone();
    item.endDate.addDuration(duration);
  }
  if (item.endDate.compare(item.startDate) <= 0) throw Error("End time must be after start time.");
  if (json.remindersMinutes === undefined) cal.alarms.setDefaultValues(item);
  else {
    const a = json.remindersMinutes;
    if (Array.isArray(a) && a.some(v => Number.isSafeInteger(v) && v > settings.maxReminderMinutes)) throw Error('This calendar supports reminders up to ' + settings.maxReminderMinutes / 1440 + ' days before an event.');
    if (!Array.isArray(a) || a.length > Math.min(settings.maxReminders ?? 10,10) || a.some(v => !Number.isSafeInteger(v) || v < 0 || v > 525600) || new Set(a).size !== a.length) throw Error("Invalid reminders or too many for this calendar.");
    const actions = calendar.getProperty("capabilities.alarms.actionValues") || ["DISPLAY"];
    if (a.length && !actions.includes("DISPLAY")) throw Error("This calendar does not support popup reminders.");
    for (const offset of a) {
      const alarm = new CalAlarm(), d = cal.createDuration();
      d.inSeconds = -offset * 60;
      alarm.action = "DISPLAY";
      alarm.related = Ci.calIAlarm.ALARM_RELATED_START;
      alarm.offset = d;
      item.addAlarm(alarm);
    }
  }
  if (json.repeat !== undefined && json.repeat !== null) {
    const r = json.repeat;
    if (!r || typeof r !== "object" || !["DAILY","WEEKLY","MONTHLY","YEARLY"].includes(r.frequency) || Object.keys(r).some(k=>!["frequency","interval","count","until"].includes(k)) || (r.count !== undefined && r.until !== undefined)) throw Error("Invalid repeat pattern.");
    const rule = new CalRecurrenceRule();
    rule.type = r.frequency;
    const interval = r.interval ?? 1;
    if (!Number.isSafeInteger(interval) || interval < 1 || interval > 365) throw Error("Invalid repeat interval.");
    rule.interval = interval;
    if (r.count !== undefined) {
      if (!Number.isSafeInteger(r.count) || r.count < 1 || r.count > 999) throw Error("Invalid repeat count.");
      rule.count = r.count;
    }
    if (r.until !== undefined) {
      const until = eventDate(r.until,cal.dtz.UTC);
      if (until.compare(item.startDate) < 0) throw Error("Repeat end precedes event start.");
      rule.untilDate = until;
    }
    item.recurrenceInfo = new CalRecurrenceInfo(item);
    item.recurrenceInfo.appendRecurrenceItem(rule);
  }
  return item;
}

// Keep handles across extension API contexts. A chrome window may unload its
// initial document while the native editor is loading; that is not a close.
const bridgeDrafts = new Map();
async function waitUntilClosed(dialog, host) {
  for (let n = 0; n < 40 && !dialog.closed; n++) {
    await new Promise(resolve => host.setTimeout(resolve, 25));
  }
  return dialog.closed;
}

var dotCalendar = class extends ExtensionCommon.ExtensionAPI {
  getAPI() {
    const drafts = bridgeDrafts;
    return {dotCalendar:{async request(raw) {
      try {
        const data = JSON.parse(raw);
        if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("Invalid calendar request.");
        for (const [id, entry] of drafts) {
          if (entry.window.closed) drafts.delete(id);
        }
        if (["saveCalendarDraft","discardCalendarDraft"].includes(data.op)) {
          const entry = drafts.get(data.draftId);
          if (!entry) throw Error("This draft is not tracked. Check the open Betterbird window before retrying.");
          const timerHost = Services.wm.getMostRecentWindow("mail:3pane");
          if (!timerHost || timerHost.closed) throw Error("Open a Betterbird main window first.");
          if (entry.pending || entry.writing) throw Error("This draft is already saving. Check Betterbird before retrying.");
          if (data.op === "discardCalendarDraft") {
            if (entry.saved) throw Error("This event was already saved; discarding will not delete it.");
            // Explicit discard: do not call the native cancel path, which can prompt to save.
            entry.window.close();
            if (!await waitUntilClosed(entry.window,timerHost)) throw Error("Betterbird did not confirm the draft closed.");
            drafts.delete(data.draftId);
            return JSON.stringify({ok:true,discarded:true,saved:false,closed:true,draftId:data.draftId});
          }
          if (entry.prefillPending) throw Error("The reminder prefill was not confirmed. Review and save the draft manually.");
          if (entry.saved) throw Error("This event was already saved. Check the calendar before retrying.");
          const button=entry.window.document.getElementById("cmd_accept");
          const frame = entry.window.document.getElementById("calendar-item-panel-iframe");
          const dialog = entry.window.document.querySelector("dialog");
          if (!button || button.getAttribute("disabled")==="true" ||
              frame?.contentDocument?.readyState !== "complete" ||
              !frame.contentDocument.getElementById("item-title")?.value.trim() ||
              typeof dialog?.acceptDialog !== "function") throw Error("The draft is not ready to save.");
          const confirmed = new Promise(resolve => { entry.answer=resolve; });
          let timer;
          const timeout = new Promise(resolve=>{timer=timerHost.setTimeout(()=>resolve({ok:false,error:"Save has not been confirmed. Check the calendar before retrying."}),6000);});
          entry.pending=true;
          try { dialog.acceptDialog(); }
          catch (_) { entry.pending=false; entry.answer=null; timerHost.clearTimeout(timer); throw Error("Betterbird could not run Save and Close."); }
          try {
            const result = await Promise.race([confirmed,timeout]);
            if (!result.saved) return JSON.stringify(result);
            return JSON.stringify({...result,closed:await waitUntilClosed(entry.window,timerHost)});
          } finally { timerHost.clearTimeout(timer); }
        }
        const win=Services.wm.getMostRecentWindow("mail:3pane");
        if (!win || win.closed) throw Error("Open a Betterbird main window first.");
        if (!["calendarSettings","openCalendarDraft"].includes(data.op)) throw Error("Unsupported calendar operation.");
        const calendar = pickCalendar(data.calendar,win), settings = eventSettings(calendar);
        if (data.op==="calendarSettings") return JSON.stringify({ok:true,...settings});
        if (Object.keys(data).some(k=>!["op","calendar","title","location","category","start","end","timeZone","remindersMinutes","repeat"].includes(k))) throw Error("Unexpected calendar field.");
        const item = buildEvent(data, calendar, settings);
        if (drafts.size>=16) throw Error("Close an existing bridge event draft first.");
        const draftId=Services.uuid.generateUUID().toString();
        let savedItem;
        let entry;
        const args={mode:"new",inTab:false,calendar,calendarEvent:item,initialStartDateValue:item.startDate,
          onNewEvent(c){win.createEventWithDialog(c,null,null);},onNewTodo(c){win.createTodoWithDialog(c);},
          async onOk(event,target,original,listener) {
            if (entry?.writing) return;
            if (entry) entry.writing = true;
            const answer=entry?.answer;
            try {
              if (target?.id!==calendar.id || event.getAttendees().length) throw Error("Bridge drafts only save to the original calendar and cannot send invitations.");
              savedItem = savedItem ? await calendar.modifyItem(event,savedItem) : await calendar.addItem(event);
              if (entry) entry.saved = true;
              answer?.({ok:true,saved:true,calendar:calendar.name,id:savedItem.id});
              listener?.onTransactionComplete?.(savedItem);
            } catch (_) {
              const error="Betterbird did not confirm the calendar save. Check the calendar before retrying.";
              answer?.({ok:false,error});
              Services.prompt.alert(win,"Wallaby Email",error);
            } finally {
              if (entry) { entry.pending=false;entry.writing=false;entry.answer=null; }
            }
          }};
        const dialog=win.openDialog("chrome://calendar/content/calendar-event-dialog.xhtml","_blank","centerscreen,chrome,titlebar,toolbar,resizable",args);
        if (!dialog || dialog.closed) throw Error("Betterbird did not open an event window.");
        entry={window:dialog,answer:null,pending:false,writing:false,saved:false,prefillPending:data.remindersMinutes !== undefined};
        drafts.set(draftId,entry);

        dialog.focus();
        let remindersMinutes;
        if (data.remindersMinutes !== undefined) {
          try { remindersMinutes = await prepareReminderEditor(dialog,win,item,data.remindersMinutes); entry.prefillPending = false; }
          catch (e) { return JSON.stringify({ok:false, opened:!dialog.closed, saved:false, error:e.message}); }
        }
        return JSON.stringify({ok:true,opened:true,saved:false,draftId,...settings,...(remindersMinutes === undefined ? {reminderMode:"client-default"} : {reminderMode:"explicit",remindersMinutes})});
      } catch(e) {
        return JSON.stringify({ok:false,error:e.message});
      }
    }}};
  }
};
