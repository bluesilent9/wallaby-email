"use strict";
var {ExtensionCommon}=ChromeUtils.importESModule("resource://gre/modules/ExtensionCommon.sys.mjs");
var {MailServices}=ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
var {AddrBookCard}=ChromeUtils.importESModule("resource:///modules/AddrBookCard.sys.mjs");
var {VCardProperties,VCardPropertyEntry}=ChromeUtils.importESModule("resource:///modules/VCardUtils.sys.mjs");

const simpleFields={displayName:"fn",nickname:"nickname",title:"title",role:"role",organization:"org",notes:"note",website:"url"};
const multiFields={email:"email",phone:"tel"};
const addressFields=["street","city","region","postcode","country","unit","poBox"];
const addressVCardOrder=["poBox","unit","street","city","region","postcode","country"];
const isHomeAddress=e=>[e.params?.type??[]].flat().some(t=>String(t).toLowerCase()==="home");
// Gecko Experiment scopes do not expose the DOM TextEncoder on all ESR builds.
function utf8Bytes(text){
 const encoded=encodeURIComponent(text);
 const bytes=[];
 for(let i=0;i<encoded.length;i++){
  if(encoded[i]==="%"){bytes.push(parseInt(encoded.slice(i+1,i+3),16));i+=2}
  else bytes.push(encoded.charCodeAt(i));
 }
 return Uint8Array.from(bytes);
}

const only=(q,keys)=>Object.keys(q).every(k=>keys.includes(k));
const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function fail(s){throw new Error(s)}
function checkText(s,max=512){return typeof s==="string"&&s.length<=max&&!/[\x00\x0b\x0c\x0d]/.test(s)}
function validateChanges(changes) {
 if(!changes||typeof changes!=="object"||Array.isArray(changes)||!Object.keys(changes).length) fail("Specify at least one contact field.");
 for(const [k,v] of Object.entries(changes)){
  if(k==="homeAddress"){
   if(!v||typeof v!=="object"||Array.isArray(v)||!Object.keys(v).length||!only(v,addressFields)||
      !Object.values(v).every(x=>checkText(x,200)&&!x.includes("\n"))||
      !Object.values(v).some(x=>x.trim()))
    fail("Provide a valid home address with single-line fields.");
   continue;
  }
  if(!has(simpleFields,k)&&!has(multiFields,k)&&!["firstName","lastName"].includes(k))fail("Unsupported contact field.");
  if(has(multiFields,k)){
   if(!v||typeof v!=="object"||Array.isArray(v)||!only(v,["value","replace","type"])||!has(v,"value")||
      (v.value!==null&&(!checkText(v.value)||!v.value.trim()||v.value.includes("\n")))||
      (has(v,"replace")&&(!checkText(v.replace)||!v.replace.trim()||v.replace.includes("\n")))||
      (has(v,"type")&&!["home","work","cell","fax","pager"].includes(v.type))||
      (k==="email"&&v.value!==null&&!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(v.value)))
    fail("Email or phone needs a valid value; use replace to target one existing entry.");
   if(v.value===null&&!has(v,"replace"))fail("Identify the exact email or phone to remove.");
  } else if(v!==null&&(!checkText(v,k==="notes"?4000:512)||(k!=="notes"&&v.includes("\n"))))fail("Invalid contact text.");
 }
}
function modify(v,changes){
 validateChanges(changes);
 for(const [k,value] of Object.entries(changes)){
  if(k==="homeAddress"){
   const entries=v.getAllEntries("adr"), homes=entries.filter(isHomeAddress);
   if(homes.length>1)fail("More than one home address exists; choose the exact one in Betterbird.");
   const home=homes[0];
   if(home&&!Array.isArray(home.value))fail("The existing home address cannot be edited safely.");
   const next=addressVCardOrder.map((field,i)=>has(value,field)?value[field].trim():home?.value[i]??"");
   if(home)home.value=next;
   else v.addEntry(new VCardPropertyEntry("adr",{type:"home"},"text",next));
   continue;
  }
  if(k==="firstName"||k==="lastName"){
   let old=v.getFirstEntry("n");
   if(!old){old=new VCardPropertyEntry("n",{},"text",["","","","",""]);v.addEntry(old)}
   if(!Array.isArray(old.value))fail("The existing name format cannot be changed safely.");
   const next=old.value.slice();while(next.length<5)next.push("");
   next[k==="firstName"?1:0]=value??"";old.value=next;continue;
  }
  if(has(multiFields,k)){
   const field=multiFields[k], entries=v.getAllEntries(field), norm=s=>String(s).replace(/^tel:/i,"").toLowerCase();
   const matches=has(value,"replace")?entries.filter(e=>norm(e.value)===norm(value.replace)):[];
   if(has(value,"replace")&&matches.length!==1)fail("The email or phone to replace was not uniquely found.");
   if(value.value!==null&&entries.some(e=>e!==matches[0]&&norm(e.value)===norm(value.value)))fail("That email or phone is already present.");
   if(matches.length){
    const old=matches[0];
    if(value.value===null)v.removeEntry(old);
    else {
     if(Array.isArray(old.value))fail("The existing value cannot be changed safely.");
     const useUri=field==="tel"&&old.type==="uri";
     old.value=useUri&&!/^tel:/i.test(value.value)?"tel:"+value.value:value.value;
     if(value.type)old.params={...old.params,type:value.type};
    }
   }else{
    const p=value.type?{type:value.type}:{};
    if(field==="email"&&!entries.length)p.pref="1";
    v.addEntry(new VCardPropertyEntry(field,p,"text",value.value));
   }
   continue;
  }
  const field=simpleFields[k], entries=v.getAllEntries(field);
  if(entries.length>1)fail("That field has multiple values; edit it in Betterbird to select the exact entry.");
  const old=entries[0];
  if(value===null){if(old)v.removeEntry(old);continue}
  if(old)old.value=field==="org"&&Array.isArray(old.value)?[value,...old.value.slice(1)]:value;
  else v.addEntry(new VCardPropertyEntry(field,{},field==="url"?"uri":"text",field==="org"?[value]:value));
 }
 return v;
}
function nativeContactForm(p){
 // A Gecko DOM wrapper can shadow custom-element properties. Use the
 // page's actual getter/setter and cross the boundary with vCard text only.
 const v=p.vCardEdit;
 const ui=Components.utils.waiveXrays(v);
 if(!ui||typeof ui.saveVCard!=="function"||typeof ui.vCardString!=="string")
  fail("Betterbird's native contact form is unavailable; nothing saved.");
 return ui;
}
function contactFieldSnapshot(v,keys){
 const flatten=x=>[x??""].flat(Infinity).map(y=>String(y)).filter(Boolean).join("\n");
 return JSON.stringify(keys.map(k=>{
  if(k==="homeAddress"){
   return v.getAllEntries("adr").filter(isHomeAddress).map(e=>{
    const a=e.value;
    if(!Array.isArray(a))return a;
    // Betterbird folds extended address and PO box lines into the street.
    return [[a[0],a[2],a[1]].map(flatten).filter(Boolean).join("\n"),
     ...[3,4,5,6].map(i=>flatten(a[i]))];
   });
  }
  if(k==="firstName"||k==="lastName")return flatten(v.getFirstValue("n")?.[k==="firstName"?1:0]);
  const name=multiFields[k]??simpleFields[k];
  return v.getAllEntries(name).map(e=>{
   const value=flatten(e.value);
   if(name==="tel")return value.replace(/^tel:/i,"");
   return value;
  }).filter(Boolean);
 }));
}
function stageNativeContactFields(p,changes){
 validateChanges(changes);
 const ui=nativeContactForm(p), keys=Object.keys(changes);
 ui.saveVCard();
 const previous=ui.vCardString;
 try{
  const next=modify(VCardProperties.fromVCard(previous),changes).toVCard();
  const expected=contactFieldSnapshot(VCardProperties.fromVCard(next),keys);
  ui.vCardString=next;
  // Read back through the same path as a click on Betterbird's Save button.
  ui.saveVCard();
  const verified=ui.vCardString;
  if(contactFieldSnapshot(VCardProperties.fromVCard(verified),keys)!==expected)
   fail("Betterbird did not retain all fields in the contact form; nothing saved.");
  // Rebuild blank controls that saveVCard removes from its underlying model,
  // so further manual edits still have valid vCard entries.
  ui.vCardString=verified;
 }catch(e){
  ui.vCardString=previous;
  throw e;
 }
 p.isDirty=true;
 return keys;
}
function safePhoto(input){
 if(!input||typeof input!=="object"||!only(input,["mime","data"])||
  !["image/png","image/jpeg"].includes(input.mime)||typeof input.data!=="string"||
  input.data.length>210000||!/^[A-Za-z0-9+/]+={0,2}$/.test(input.data))fail("Provide a PNG or JPEG smaller than 155 KiB.");
 let b;
 try{b=new Uint8Array(ChromeUtils.base64URLDecode(input.data.replace(/\+/g,"-").replace(/\//g,"_"),{padding:"ignore"}));}
 catch(_){fail("Invalid image encoding.");}
 if(input.mime==="image/png"){
  if(b.length<45||![137,80,78,71,13,10,26,10].every((x,i)=>b[i]===x)||
      String.fromCharCode(...b.slice(12,16))!=="IHDR")fail("Invalid PNG.");
  const dv=new DataView(b.buffer), w=dv.getUint32(16),h=dv.getUint32(20);
  if(!w||!h||w>2048||h>2048)fail("Photo dimensions must be 1–2048 pixels.");
 }else if(b.length<20||b[0]!==255||b[1]!==216||b.at(-2)!==255||b.at(-1)!==217)fail("Invalid JPEG.");
 return b;
}
function revision(c){
 const bytes=utf8Bytes(JSON.stringify([c.directoryUID,c.UID,c.getProperty("_vCard",""),c.getProperty("PhotoName","")]));
 const digest=Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
 digest.init(Ci.nsICryptoHash.SHA256);
 digest.update(bytes,bytes.length);
 return Array.from(digest.finish(false),x=>x.charCodeAt(0).toString(16).padStart(2,"0")).join("");
}
const supported=b=>!b.isMailList&&(!b.isRemote||b.dirType===Ci.nsIAbManager.CARDDAV_DIRECTORY_TYPE);
const allBooks=()=>[...MailServices.ab.directories];
function book(q,write=false){
 if(!checkText(q.bookId)||!q.bookId||q.bookId.includes("\n"))fail("Specify the exact address book.");
 const found=allBooks().filter(b=>b.UID===q.bookId&&supported(b));
 if(found.length!==1)fail("Address book unavailable or unsupported.");
 if(write&&found[0].readOnly)fail("This address book is read-only.");
 return found[0];
}
function card(b,id){
 if(!checkText(id)||!id||id.includes("\n"))fail("Specify the exact contact ID.");
 const entries=[...b.childCards].filter(c=>c.UID===id&&!c.isMailList);
 if(entries.length!==1)fail("No unique contact in that address book.");
 return entries[0];
}
function brief(b,c){
 return {bookId:b.UID,bookName:b.dirName,readOnly:b.readOnly,syncing:b.isRemote,contactId:c.UID,
  displayName:c.displayName,email:c.primaryEmail,revision:revision(c)};
}
function detail(b,c){
 const v=c.vCardProperties;
 return {...brief(b,c),firstName:c.firstName,lastName:c.lastName,photoAssigned:!!c.photoURL,
  fields:{...Object.fromEntries(Object.entries({...simpleFields,...multiFields}).map(([k,n])=>[k,v.getAllEntries(n).slice(0,30).map(e=>({value:e.value,type:e.params.type??null}))])),
   homeAddress:v.getAllEntries("adr").filter(isHomeAddress).slice(0,10).filter(e=>Array.isArray(e.value)).map(e=>Object.fromEntries(addressVCardOrder.map((f,i)=>[f,e.value[i]??""])))}};
}
function hasIdentity(v){return !!(v.getFirstValue("fn")||v.getAllEntries("email").some(e=>e.value)||(v.getFirstValue("n")??[]).some?.(x=>Boolean(x)))}
function writableExisting(q){
 if(q.approved!==true)fail("The exact background change requires approval.");
 const b=book(q,true),c=card(b,q.contactId);
 if(revision(c)!==q.expectedRevision)fail("Contact has changed since review. Nothing saved.");
 // Do not overwrite an editor the user already has open, even in a different window.
 for(const w of Services.wm.getEnumerator("mail:3pane")){
  for(const t of w.document.getElementById("tabmail")?.tabInfo??[]){
   const p=t.browser?.contentWindow?.detailsPane;
   if(p?.isEditing&&p.currentCard?.UID===c.UID&&p.currentCard?.directoryUID===b.UID)fail("This contact is open for editing; use the visible editor instead.");
  }
 }
 return {b,c};
}

// Static code in this existing Experiment scope; no second Experiment or dynamic loader.
var {ExtensionSupport}=ChromeUtils.importESModule("resource:///modules/ExtensionSupport.sys.mjs");
function installPortraitHook(targetWindow){
 const exports={};
const expectedCrop = "async _save() {\n    const DOUBLE_SIZE = 600;\n    const FINAL_SIZE = 300;\n\n    let source = this._preview;\n    let { x, y, width, height } = this._cropRect;\n    x *= this._scale;\n    y *= this._scale;\n    width *= this._scale;\n    height *= this._scale;\n\n    // If the image is much larger than our target size, draw an intermediate\n    // version at twice the size first. This produces better-looking results.\n    if (width > DOUBLE_SIZE) {\n      const canvas1 = document.createElement(\"canvas\");\n      canvas1.width = canvas1.height = DOUBLE_SIZE;\n      const context1 = canvas1.getContext(\"2d\");\n      context1.drawImage(\n        source,\n        x,\n        y,\n        width,\n        height,\n        0,\n        0,\n        DOUBLE_SIZE,\n        DOUBLE_SIZE\n      );\n\n      source = canvas1;\n      x = y = 0;\n      width = height = DOUBLE_SIZE;\n    }\n\n    const canvas2 = document.createElement(\"canvas\");\n    canvas2.width = canvas2.height = FINAL_SIZE;\n    const context2 = canvas2.getContext(\"2d\");\n    context2.drawImage(\n      source,\n      x,\n      y,\n      width,\n      height,\n      0,\n      0,\n      FINAL_SIZE,\n      FINAL_SIZE\n    );\n\n    const blob = await new Promise(resolve =>\n      canvas2.toBlob(resolve, \"image/jpeg\")\n    );\n\n    detailsPane.setPhoto({\n      blob,\n      sourceURL: this._preview.getAttribute(\"href\"),\n      cropRect: DOMRect.fromRect(this._cropRect),\n    });\n\n    this._dialog.close();\n  }";
const expectedSave = "async saveCurrentContact() {\n    let card = this.currentCard;\n    let book;\n\n    if (card) {\n      book = MailServices.ab.getDirectoryFromUID(card.directoryUID);\n    } else {\n      card = new AddrBookCard();\n\n      // TODO: convert this to UID.\n      book = MailServices.ab.getDirectory(this.addContactBookList.value);\n      if (book.getBoolValue(\"carddav.vcard3\", false)) {\n        // This is a CardDAV book, and the server discards photos unless the\n        // vCard 3 format is used. Since we know this is a new card, setting\n        // the version here won't cause a problem.\n        this.vCardEdit.vCardProperties.addValue(\"version\", \"3.0\");\n      }\n    }\n    if (!book || book.readOnly) {\n      throw new Components.Exception(\n        \"Address book is read-only\",\n        Cr.NS_ERROR_FAILURE\n      );\n    }\n\n    // Tell vcard-edit to read the input fields. Setting the _vCard property\n    // MUST happen before accessing `card.vCardProperties` or creating new\n    // cards will fail.\n    this.vCardEdit.saveVCard();\n    card.setProperty(\"_vCard\", this.vCardEdit.vCardString);\n\n    // Old screen names should by now be on the vCard. Delete them.\n    for (const key of [\n      \"_GoogleTalk\",\n      \"_AimScreenName\",\n      \"_Yahoo\",\n      \"_Skype\",\n      \"_QQ\",\n      \"_MSN\",\n      \"_ICQ\",\n      \"_JabberId\",\n      \"_IRC\",\n    ]) {\n      card.deleteProperty(key);\n    }\n\n    // No photo or a new photo. Delete the old one.\n    if (this._photoChanged) {\n      const oldLeafName = card.getProperty(\"PhotoName\", \"\");\n      if (oldLeafName) {\n        const oldPath = PathUtils.join(\n          PathUtils.profileDir,\n          \"Photos\",\n          oldLeafName\n        );\n        await IOUtils.remove(oldPath);\n\n        card.setProperty(\"PhotoName\", \"\");\n        card.setProperty(\"PhotoType\", \"\");\n        card.setProperty(\"PhotoURI\", \"\");\n      }\n      if (card.supportsVCard) {\n        for (const entry of card.vCardProperties.getAllEntries(\"photo\")) {\n          card.vCardProperties.removeEntry(entry);\n        }\n      }\n    }\n\n    // Save the new photo.\n    if (this._photoChanged && this._photoDetails.blob) {\n      if (book.dirType == Ci.nsIAbManager.CARDDAV_DIRECTORY_TYPE) {\n        const reader = new FileReader();\n        await new Promise(resolve => {\n          reader.onloadend = resolve;\n          reader.readAsDataURL(this._photoDetails.blob);\n        });\n        if (card.vCardProperties.getFirstValue(\"version\") == \"4.0\") {\n          card.vCardProperties.addEntry(\n            new VCardPropertyEntry(\"photo\", {}, \"uri\", reader.result)\n          );\n        } else {\n          card.vCardProperties.addEntry(\n            new VCardPropertyEntry(\n              \"photo\",\n              { encoding: \"B\" },\n              \"binary\",\n              reader.result.substring(reader.result.indexOf(\",\") + 1)\n            )\n          );\n        }\n      } else {\n        const leafName = `${AddrBookUtils.newUID()}.jpg`;\n        const path = PathUtils.join(PathUtils.profileDir, \"Photos\", leafName);\n        const buffer = await this._photoDetails.blob.arrayBuffer();\n        await IOUtils.write(path, new Uint8Array(buffer));\n        card.setProperty(\"PhotoName\", leafName);\n      }\n    }\n    this._photoChanged = false;\n    this.isEditing = false;\n\n    if (!card.directoryUID) {\n      card = book.addCard(card);\n      cardsPane.cardsList.selectedIndex =\n        cardsPane.cardsList.view.getIndexForUID(card.UID);\n      // The selection change will update the UI.\n    } else {\n      book.modifyCard(card);\n      // The addrbook-contact-updated notification will update the UI.\n    }\n\n    if (this._focusOnCardsList) {\n      cardsPane.cardsList.table.body.focus();\n    } else {\n      this.editButton.focus();\n    }\n  }";
async function patchedCrop() {
    const DOUBLE_SIZE = 600;
    const FINAL_SIZE = 300;

    let source = this._preview;
    let { x, y, width, height } = this._cropRect;
    x *= this._scale;
    y *= this._scale;
    width *= this._scale;
    height *= this._scale;

    // If the image is much larger than our target size, draw an intermediate
    // version at twice the size first. This produces better-looking results.
    if (width > DOUBLE_SIZE) {
      const canvas1 = document.createElement("canvas");
      canvas1.width = canvas1.height = DOUBLE_SIZE;
      const context1 = canvas1.getContext("2d");
      context1.drawImage(
        source,
        x,
        y,
        width,
        height,
        0,
        0,
        DOUBLE_SIZE,
        DOUBLE_SIZE
      );

      source = canvas1;
      x = y = 0;
      width = height = DOUBLE_SIZE;
    }

    const canvas2 = document.createElement("canvas");
    canvas2.width = canvas2.height = FINAL_SIZE;
    const context2 = canvas2.getContext("2d");
    context2.drawImage(
      source,
      x,
      y,
      width,
      height,
      0,
      0,
      FINAL_SIZE,
      FINAL_SIZE
    );

    const blob = await new Promise(resolve =>
      canvas2.toBlob(resolve, hasAlpha(context2, FINAL_SIZE, FINAL_SIZE) ? "image/png" : "image/jpeg")
    );

    pane.setPhoto({
      blob,
      sourceURL: this._preview.getAttribute("href"),
      cropRect: DOMRect.fromRect(this._cropRect),
    });

    this._dialog.close();
  }
async function patchedSave() {
    let card = this.currentCard;
    let book;

    if (card) {
      book = MailServices.ab.getDirectoryFromUID(card.directoryUID);
    } else {
      card = new AddrBookCard();

      // TODO: convert this to UID.
      book = MailServices.ab.getDirectory(this.addContactBookList.value);
      if (book.getBoolValue("carddav.vcard3", false)) {
        // This is a CardDAV book, and the server discards photos unless the
        // vCard 3 format is used. Since we know this is a new card, setting
        // the version here won't cause a problem.
        this.vCardEdit.vCardProperties.addValue("version", "3.0");
      }
    }
    if (!book || book.readOnly) {
      throw new Components.Exception(
        "Address book is read-only",
        Cr.NS_ERROR_FAILURE
      );
    }

    // Tell vcard-edit to read the input fields. Setting the _vCard property
    // MUST happen before accessing `card.vCardProperties` or creating new
    // cards will fail.
    this.vCardEdit.saveVCard();
    const editorVCard = this.vCardEdit.vCardString;
    card.setProperty("_vCard", editorVCard);
    // AddrBookCard may already have parsed the old vCard while displaying
    // this card. Directory.modifyCard serialises that object's entries.
    // Keep the native cache in sync before the photo code or directory write.
    card.vCardProperties.entries = VCardProperties.fromVCard(editorVCard, {
      isGoogleCardDAV: card._isGoogleCardDAV,
    }).entries;

    // Old screen names should by now be on the vCard. Delete them.
    for (const key of [
      "_GoogleTalk",
      "_AimScreenName",
      "_Yahoo",
      "_Skype",
      "_QQ",
      "_MSN",
      "_ICQ",
      "_JabberId",
      "_IRC",
    ]) {
      card.deleteProperty(key);
    }

    // No photo or a new photo. Delete the old one.
    if (this._photoChanged) {
      const oldLeafName = card.getProperty("PhotoName", "");
      if (oldLeafName) {
        const oldPath = PathUtils.join(
          PathUtils.profileDir,
          "Photos",
          oldLeafName
        );
        await IOUtils.remove(oldPath);

        card.setProperty("PhotoName", "");
        card.setProperty("PhotoType", "");
        card.setProperty("PhotoURI", "");
      }
      if (card.supportsVCard) {
        for (const entry of card.vCardProperties.getAllEntries("photo")) {
          card.vCardProperties.removeEntry(entry);
        }
      }
    }

    // Save the new photo.
    if (this._photoChanged && this._photoDetails.blob) {
      if (book.dirType == Ci.nsIAbManager.CARDDAV_DIRECTORY_TYPE) {
        const reader = new FileReader();
        await new Promise(resolve => {
          reader.onloadend = resolve;
          reader.readAsDataURL(this._photoDetails.blob);
        });
        if (card.vCardProperties.getFirstValue("version") == "4.0") {
          card.vCardProperties.addEntry(
            new VCardPropertyEntry("photo", {}, "uri", reader.result)
          );
        } else {
          card.vCardProperties.addEntry(
            new VCardPropertyEntry(
              "photo",
              { encoding: "B" },
              "binary",
              reader.result.substring(reader.result.indexOf(",") + 1)
            )
          );
        }
      } else {
        const leafName = `${AddrBookUtils.newUID()}.${this._photoDetails.blob.type === "image/png" ? "png" : "jpg"}`;
        const path = PathUtils.join(PathUtils.profileDir, "Photos", leafName);
        const buffer = await this._photoDetails.blob.arrayBuffer();
        await IOUtils.write(path, new Uint8Array(buffer));
        card.setProperty("PhotoName", leafName);
      }
    }
    this._photoChanged = false;
    this.isEditing = false;

    if (!card.directoryUID) {
      card = book.addCard(card);
      cardsPane.cardsList.selectedIndex =
        cardsPane.cardsList.view.getIndexForUID(card.UID);
      // The selection change will update the UI.
    } else {
      book.modifyCard(card);
      // The addrbook-contact-updated notification will update the UI.
    }

    if (this._focusOnCardsList) {
      cardsPane.cardsList.table.body.focus();
    } else {
      this.editButton.focus();
    }
  }
"use strict";
const w = targetWindow;
const doc = w.document;
let page = w;
try { page = w.wrappedJSObject || w; } catch (_) {}
if (!page.photoDialog && w.photoDialog) page=w;
const document = doc;
const { MailServices } = ChromeUtils.importESModule("resource:///modules/MailServices.sys.mjs");
const { AddrBookCard } = ChromeUtils.importESModule("resource:///modules/AddrBookCard.sys.mjs");
const { AddrBookUtils } = ChromeUtils.importESModule("resource:///modules/AddrBookUtils.sys.mjs");
const { VCardProperties, VCardPropertyEntry } = ChromeUtils.importESModule("resource:///modules/VCardUtils.sys.mjs");

const PathUtils = page.PathUtils || w.PathUtils;
const IOUtils = page.IOUtils || w.IOUtils;
const FileReader = page.FileReader || w.FileReader;
const DOMRect = page.DOMRect || w.DOMRect;
const photo = page.photoDialog;
const pane = page.detailsPane;
const cardsPane = page.cardsPane;
const marker = "data-cutout-photo-alpha";
const portraitImages = "img.contact-photo, img#viewContactPhoto, .recipient-avatar:not(.is-mail-list) > img";
function hasAlpha(ctx, width, height) {
  const pixels = ctx.getImageData(0, 0, width, height).data;
  for (let i=3;i<pixels.length;i+=4) if (pixels[i]<255) return true;
  return false;
}
function updateImage(im) {
  if (!im?.matches?.(portraitImages)) return;
  im.removeAttribute(marker);
  const src=im.getAttribute("src")||im.currentSrc||"";
  if (im.currentSrc && im.currentSrc!==im.src) return;
  if (!im.complete || !im.naturalWidth || !/^(data:image\/png[;,]|file:.*\.png(?:[?#]|$)|blob:)/i.test(src)) return;
  try {
    const cv=doc.createElement("canvas");
    cv.width=Math.min(im.naturalWidth,300);
    cv.height=Math.min(im.naturalHeight,300);
    const ctx=cv.getContext("2d");
    ctx.drawImage(im,0,0,cv.width,cv.height);
    if(hasAlpha(ctx,cv.width,cv.height)) im.setAttribute(marker,"");
  } catch (_) {}
}
function apply() {
  if (!photo || !pane) return "native globals unavailable";
  if (!photo._dialog || typeof pane.setPhoto!=="function") return "native photo controls not ready";
  if (!doc.head || !doc.documentElement || typeof w.MutationObserver!=="function") return "native document incomplete";
  const origCrop=photo._save, origSave=pane.saveCurrentContact;
  if (typeof origCrop!=="function" || typeof origSave!=="function") return "native photo methods unavailable";
  function matches(fn,expected){
    const norm=s=>s.trim().replace(/\r\n/g,"\n");
    try{if(norm(Function.prototype.toString.call(fn))===norm(expected))return true}catch(_){}
    try{if(norm(page.Function.prototype.toString.call(fn))===norm(expected))return true}catch(_){}
    try{if(norm(fn.toString())===norm(expected))return true}catch(_){}
    return false;
  }
  if (!matches(origCrop,expectedCrop)) return "native crop signature mismatch";
  if (!matches(origSave,expectedSave)) return "native save signature mismatch";
  if(!PathUtils||!IOUtils) return "native file APIs unavailable";
  // Static functions in the privileged subscript; no dynamic page compilation.
  const cropHolder=patchedCrop;
  const saveHolder=patchedSave;
  const style=doc.createElement("style");
  style.textContent = [
    "img.contact-photo[data-cutout-photo-alpha], img#viewContactPhoto[data-cutout-photo-alpha], .recipient-avatar:not(.is-mail-list) > img[data-cutout-photo-alpha] { border-radius:0 !important; background:transparent !important; object-fit:contain !important; }",
    "#photoButton:has(> img[data-cutout-photo-alpha]), .recipient-avatar:not(.is-mail-list):has(> img[data-cutout-photo-alpha]) { border-radius:0 !important; background:transparent !important; }",
  ].join("\n");
  doc.head.appendChild(style);
  try {
    photo._save=cropHolder;
    pane.saveCurrentContact=saveHolder;
    if (photo._save!==cropHolder || pane.saveCurrentContact!==saveHolder)
      throw new Error("Unable to install native contact photo methods.");
  } catch(e) {
    style.remove();
    if (photo._save===cropHolder) photo._save=origCrop;
    if (pane.saveCurrentContact===saveHolder) pane.saveCurrentContact=origSave;
    throw e;
  }
  const imageLoad=ev=>updateImage(ev.target);
  doc.addEventListener("load",imageLoad,true);
  const observer=new w.MutationObserver(items=>{
    for (const item of items) {
      if (item.type==="attributes") updateImage(item.target);
      else for (const node of item.addedNodes) {
        if (node.nodeType!==1) continue;
        updateImage(node);
        node.querySelectorAll(portraitImages).forEach(updateImage);
      }
    }
  });
  observer.observe(doc.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["src"]});
  doc.documentElement.setAttribute("wallaby-photo-hook","active");
  doc.querySelectorAll(portraitImages).forEach(updateImage);
  exports.undo=()=>{
    observer.disconnect();
    doc.removeEventListener("load",imageLoad,true);
    style.remove();
    doc.documentElement.removeAttribute("wallaby-photo-hook");
    for (const im of doc.querySelectorAll("["+marker+"]")) im.removeAttribute(marker);
    if (photo._save===cropHolder) photo._save=origCrop;
    if (pane.saveCurrentContact===saveHolder) pane.saveCurrentContact=origSave;
  };
  return "active";
}
const status=apply();
return {status,undo:exports.undo};

}
var wallabyContacts=class extends ExtensionCommon.ExtensionAPI {
 getAPI(context){
  const editors=new Map(), photoWindows=new Map(), waits=new Map();
  const watchID=this.extension.id+"-portrait-043";
  let portraitWatching=false;
  function clearWait(w){
   const f=waits.get(w);
   if(f){w.removeEventListener("about-addressbook-ready",f);w.removeEventListener("load",f);w.removeEventListener("pagehide",f);waits.delete(w);}
  }
  function ensurePortrait(w){
   if(!w||w.closed||!["about:addressbook","chrome://messenger/content/addressbook/aboutAddressBook.xhtml"].includes(w.document?.documentURI))
    return "not an Address Book window";
   if(photoWindows.has(w))return "active";
   try{
    const r=installPortraitHook(w);
    if(r.status!=="active"||typeof r.undo!=="function")return r.status||"hook not installed";
    const gone=()=>{const x=photoWindows.get(w);photoWindows.delete(w);try{x?.undo()}catch(_){}};
    photoWindows.set(w,{undo:r.undo,gone});w.addEventListener("pagehide",gone,{once:true});clearWait(w);
    return "active";
   }catch(e){return "install failed ("+String(e?.name||"Error").replace(/[^A-Za-z]/g,"").slice(0,30)+")";}
  }
  function watchAddress(w){
   if(!w||w.document?.documentURI!=="about:addressbook")return;
   const status=ensurePortrait(w);
   if(!["native photo controls not ready","native globals unavailable","native document incomplete"].includes(status)||waits.has(w))return;
   const again=()=>{clearWait(w);if(!w.closed&&portraitWatching)w.setTimeout(()=>ensurePortrait(w),0);};
   waits.set(w,again);
   w.addEventListener("about-addressbook-ready",again,{once:true});
   w.addEventListener("load",again,{once:true});
   w.addEventListener("pagehide",again,{once:true});
  }
  const topWatch=new Map();
  function startPortraitHooks(){
   if(portraitWatching)return;
   portraitWatching=true;
   ExtensionSupport.registerWindowListener(watchID,{onLoadWindow(w){
    const f=e=>{if(e.target?.nodeType===9)watchAddress(e.target.defaultView);};
    w.addEventListener("DOMContentLoaded",f,true);topWatch.set(w,f);
    for(const t of w.document.getElementById("tabmail")?.tabInfo??[])watchAddress(t.browser?.contentWindow);
   },onUnloadWindow(w){const f=topWatch.get(w);if(f)w.removeEventListener("DOMContentLoaded",f,true);topWatch.delete(w);}});
  }
  context.callOnClose({close(){
   if(portraitWatching){portraitWatching=false;try{ExtensionSupport.unregisterWindowListener(watchID)}catch(_){}}
   for(const [w,f] of topWatch){try{w.removeEventListener("DOMContentLoaded",f,true)}catch(_){}}
   for(const w of waits.keys()){try{clearWait(w)}catch(_){}}
   for(const [w,x] of photoWindows){try{w.removeEventListener("pagehide",x.gone);x.undo()}catch(_){}}
   photoWindows.clear();topWatch.clear();waits.clear();
  }});
  function restoreContactWindow(w){
   let base;
   try{base=w.docShell?.treeOwner?.QueryInterface(Ci.nsIBaseWindow)}catch(_){}
   if(base?.visibility===false){
    let restored=false;
    try{
     // Betterbird's native tray restore maintains its own hidden-window bookkeeping.
     const integration=Cc["@mozilla.org/messenger/osintegration;1"]
      .getService(Ci.nsIMessengerUnixIntegration);
     if(typeof integration.showWindow==="function"){integration.showWindow(w);restored=true;}
    }catch(_){}
    if(!restored){try{base.visibility=true}catch(_){}}
   }
   if(w.windowState===w.STATE_MINIMIZED){try{w.restore()}catch(_){}}
   try{w.focus()}catch(_){}
  }
  async function addressWindow(){
   const w=Services.wm.getMostRecentWindow("mail:3pane");
   if(!w||typeof w.toAddressBook!=="function")fail("No ready Betterbird main window.");
   restoreContactWindow(w);
   let timer;
   try{return await Promise.race([w.toAddressBook(),new Promise((_,reject)=>{timer=w.setTimeout(()=>reject(new Error("Address Book did not finish opening.")),6000)})])}
   finally{w.clearTimeout(timer)}
  }
  function editor(q){
   const r=editors.get(q.editorId);
   if(!r||r.w.closed||r.w.document.documentURI!=="about:addressbook")fail("Contact view is no longer open.");
   const p=r.w.detailsPane;
   if(p?.currentCard?.UID!==r.id||p.currentCard.directoryUID!==r.bookId||r.editing!==p.isEditing)
    fail("A different contact or editing session is now shown; nothing changed.");
   return {r,p};
  }
  function validatePane(p){
   return p.vCardEdit.checkMinimumRequirements()&&p.vCardEdit.validateDates()&&p.form.checkValidity();
  }
  async function op(q,phase){
   if(!q||typeof q!=="object"||Array.isArray(q))fail("Invalid contact request.");
   const schema={
    contactListBooks:[],contactFind:["query","bookId"],contactGet:["bookId","contactId"],
    contactOpen:["bookId","contactId","edit","useOpenEditor"],
    contactStage:["editorId","changes"],contactStagePhoto:["editorId","photo"],
    contactSave:["editorId","approved"],contactClose:["editorId","discard"],
    contactCreate:["bookId","changes","approved"],contactUpdate:["bookId","contactId","changes","expectedRevision","approved"],
    contactDelete:["bookId","contactId","expectedRevision","approved"],
    contactSetPhoto:["bookId","contactId","photo","expectedRevision","approved"]
   };
   if(!has(schema,q.op)||!only(q,["op",...schema[q.op]]))fail("Invalid contact action or unexpected fields.");
   if(q.op==="contactListBooks")return {books:allBooks().slice(0,100).map(b=>({id:b.UID,name:b.dirName,readOnly:b.readOnly,remote:b.isRemote,supported:supported(b)}))};
   if(q.op==="contactFind"){
    if(!checkText(q.query,160)||q.query.trim().length<2||q.query.includes("\n"))fail("Provide a name or email to search.");
    const needle=q.query.trim().toLowerCase(),results=[];let examined=0;
    for(const b of (q.bookId?[book(q)]:allBooks().filter(supported)))for(const c of b.childCards){
     if(++examined>20000||results.length>=20)return {results,complete:false};
     if(!c.isMailList&&[c.displayName,c.firstName,c.lastName,c.primaryEmail,...c.emailAddresses??[]].some(s=>typeof s==="string"&&s.toLowerCase().includes(needle)))results.push(brief(b,c));
    }
    return {results,complete:true};
   }
   if(q.op==="contactGet"){const b=book(q);return detail(b,card(b,q.contactId))}
   if(q.op==="contactCreate"){
    if(q.approved!==true)fail("Creating a contact requires exact details and approval.");
    const b=book(q,true),v=modify(new VCardProperties(b.getBoolValue("carddav.vcard3",false)?"3.0":"4.0"),q.changes);
    if(!hasIdentity(v))fail("A name or email is required.");
    for(const e of v.getAllEntries("email")){
     if([...b.childCards].some(c=>!c.isMailList&&(c.emailAddresses??[c.primaryEmail]).some(x=>x?.toLowerCase()===String(e.value).toLowerCase())))fail("A contact with that email already exists in this book.");
    }
    const c=new AddrBookCard();c.setProperty("_vCard",v.toVCard());
    const saved=b.addCard(c);
    return {saved:true,contact:brief(b,card(b,saved.UID)),syncPending:b.isRemote};
   }
   if(q.op==="contactUpdate"){
    const {b,c}=writableExisting(q),v=modify(c.vCardProperties.clone(),q.changes);
    if(!hasIdentity(v))fail("A name or email is required.");
    const keys=Object.keys(q.changes), expected=contactFieldSnapshot(v,keys);
    c.setProperty("_vCard",v.toVCard());
    // The cached parsed vCard, not the raw property, is what modifyCard saves.
    c.vCardProperties.entries=v.entries;
    b.modifyCard(c);
    const saved=card(b,c.UID);
    if(contactFieldSnapshot(saved.vCardProperties,keys)!==expected)
     fail("Betterbird did not store all fields from this update.");
    return {saved:true,contact:brief(b,saved),verifiedFields:keys,syncPending:b.isRemote};
   }
   if(q.op==="contactDelete"){
    const {b,c}=writableExisting(q);b.deleteCards([c]);
    if([...b.childCards].some(x=>x.UID===c.UID))fail("Deletion could not be verified.");
    return {deleted:true,bookId:b.UID,contactId:c.UID,syncPending:b.isRemote};
   }
   if(q.op==="contactSetPhoto"){
    safePhoto(q.photo);
    if(phase!=="photoPreflight")fail("Invalid photo update route.");
    const {b,c}=writableExisting(q);return {photoReady:true,contactId:c.UID,bookId:b.UID,syncPending:b.isRemote};
   }
   if(q.op==="contactOpen"){
    if(("edit" in q && typeof q.edit!=="boolean")||("useOpenEditor" in q&&typeof q.useOpenEditor!=="boolean"))fail("Invalid contact view mode.");
    const b=book(q,q.edit===true),c=card(b,q.contactId),w=await addressWindow(),p=w?.detailsPane;
    if(!p||!w.cardsPane)fail("Address Book editor unavailable in this version.");
    if(p.isEditing){
     if(q.useOpenEditor!==true||q.edit!==true||p.currentCard?.UID!==c.UID||p.currentCard.directoryUID!==b.UID)fail("Finish the existing contact edit first; nothing changed.");
    }else{
     if(w.booksList?.getIndexForUID){
      const idx=w.booksList.getIndexForUID(b.UID);
      if(idx>=0)w.booksList.selectedIndex=idx;
     }
     const list=w.cardsPane.cardsList,idx=list?.view?.getIndexForUID(c.UID)??-1;
     if(idx>=0)list.selectedIndex=idx;
     if(p.currentCard?.UID!==c.UID||p.currentCard?.directoryUID!==b.UID)p.displayContact(c);
     if(q.edit===true)p.editCurrent();
    }
    if(p.currentCard?.UID!==c.UID||p.currentCard?.directoryUID!==b.UID||p.isEditing!==(q.edit===true))fail("Could not verify the requested contact view.");
    for(const [key,r] of editors)if(r.w.closed||r.w===w)editors.delete(key);
    const id=Services.uuid.generateUUID().toString();
    editors.set(id,{w,id:c.UID,bookId:b.UID,editing:q.edit===true,revision:revision(c)});
    return {opened:true,editing:q.edit===true,editorId:id,contact:brief(b,c)};
   }
   const {r,p}=editor(q);
   if(q.op==="contactClose"){
    if(p.isEditing&&p.isDirty&&q.discard!==true)fail("There are unsaved edits. Ask to discard them or save explicitly.");
    if(p.isEditing){if(q.discard===true)p.isDirty=false;p.form.reset();}
    if(p.isEditing)fail("Contact editor did not close; nothing saved.");
    if(p.currentCard?.UID!==r.id||p.currentCard?.directoryUID!==r.bookId)fail("Contact changed before closing; no other view was closed.");
    if(r.w.cardsPane.cardsList)r.w.cardsPane.cardsList.selectedIndex=-1;
    p.displayCards([]);
    editors.delete(q.editorId);
    return {closed:true,saved:false};
   }
   if(!p.isEditing)fail("Open the contact for editing first.");
   if(q.op==="contactStage"){
    const saveHook=ensurePortrait(r.w);
    if(saveHook!=="active")fail("The contact save fix is unavailable: "+saveHook+"; no fields staged.");
    const fields=stageNativeContactFields(p,q.changes);
    r.stagedFields=[...new Set([...(r.stagedFields??[]),...fields])];
    return {staged:true,saved:false,editorId:q.editorId,fields};
   }
   if(q.op==="contactStagePhoto"){
    const bytes=safePhoto(q.photo);
    const status=ensurePortrait(r.w);
   if(status!=="active")fail("Transparent photo unavailable: "+status+"; no photo staged.");
    const blob=new r.w.Blob([bytes],{type:q.photo.mime});
    const img=await r.w.createImageBitmap(blob);
    try{if(img.width>2048||img.height>2048)fail("Photo dimensions must be at most 2048 pixels.");}
    finally{img.close();}
    editor(q);p.setPhoto({blob,sourceURL:null,cropRect:null});
    return {staged:true,saved:false,editorId:q.editorId,fields:["photo"]};
   }
   if(q.op==="contactSave"){
    if(q.approved!==true)fail("Review and approve this edit before saving.");
    const b=book({bookId:r.bookId},true),c=card(b,r.id);
    if(revision(c)!==r.revision)fail("The stored contact changed since the editor opened; nothing saved.");
    if(!validatePane(p))fail("Betterbird found invalid fields; nothing saved.");
    const keys=r.stagedFields??[];
    let expected;
    if(keys.length){
     const ui=nativeContactForm(p);
     ui.saveVCard();
     expected=contactFieldSnapshot(VCardProperties.fromVCard(ui.vCardString),keys);
    }
    await p.saveCurrentContact();
    if(p.isEditing)fail("Betterbird did not confirm saving.");
    editors.delete(q.editorId);
    const saved=card(b,r.id);
    if(keys.length&&contactFieldSnapshot(saved.vCardProperties,keys)!==expected)
     fail("Betterbird closed the editor, but not all contact fields could be verified in the saved card. Do not retry without checking the card.");
    return {saved:true,contact:brief(b,saved),verifiedFields:keys,syncPending:b.isRemote};
   }
   fail("Unsupported contact action.");
  }
  return {wallabyContacts:{async startPortraitHooks(){startPortraitHooks()},async request(json,phase){
    try {return JSON.stringify({ok:true,...await op(JSON.parse(json),phase)});}
    catch(e){return JSON.stringify({ok:false,error:e.message});}
  }}};
 }
};
