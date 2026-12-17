"use strict";
async function wallabyContactCommand(api,q,live) {
 if (!live()) return {ok:false,error:"Bridge is off."};
 if(q.op!=="contactSetPhoto"){
  return JSON.parse(await api.wallabyContacts.request(JSON.stringify(q),"normal"));
 }
 const check=JSON.parse(await api.wallabyContacts.request(JSON.stringify(q),"photoPreflight"));
 if(!check.ok)return check;
 if(!live())return {ok:false,error:"Bridge switched off; no change made."};
 const photo=q.photo;
 const bytes=Uint8Array.from(atob(photo.data),c=>c.charCodeAt(0));
 const file=new File([bytes],photo.mime==="image/png"?"portrait.png":"portrait.jpg",{type:photo.mime});
 try{
  await api.contacts.setPhoto(check.contactId,file);
  const saved=await api.contacts.getPhoto(check.contactId);
  if(!saved||saved.type!==file.type||saved.size!==file.size)throw new Error("Photo could not be verified.");
  const arr=new Uint8Array(await saved.arrayBuffer());
  if(!arr.every((v,i)=>v===bytes[i]))throw new Error("Photo bytes changed during save.");
  return {ok:true,saved:true,contactId:check.contactId,syncPending:check.syncPending};
 }catch(_){return {ok:false,error:"The photo change could not be verified. Check the exact contact before retrying."};}
}
