/* Code de la page principale du CRM (chargé par index.html ; un fichier à part permet une politique de sécurité CSP stricte). */
const $=id=>document.getElementById(id);
let HEADERS=[],DATA=[],ROWS=[];
function detectDelim(t){const h=t.split(/\r?\n/)[0]||"";const n=c=>h.split(c).length-1;
  if(n("\t")>n(";")&&n("\t")>n(","))return "\t";return n(";")>n(",")?";":",";}
function parseCSV(t){t=t.replace(/^﻿/,"");const d=detectDelim(t);const rows=[];let row=[],f="",i=0,q=false;
  while(i<t.length){const c=t[i];
    if(q){if(c==='"'){if(t[i+1]==='"'){f+='"';i+=2;continue;}q=false;i++;continue;}f+=c;i++;continue;}
    if(c==='"'){q=true;i++;continue;} if(c===d){row.push(f);f="";i++;continue;}
    if(c==='\n'){row.push(f);rows.push(row);row=[];f="";i++;continue;} if(c==='\r'){i++;continue;} f+=c;i++;}
  if(f.length||row.length){row.push(f);rows.push(row);} return rows.filter(r=>r.some(x=>x.trim()!==""));}

function toast(msg,kind){const d=document.createElement("div");d.className="toast "+(kind||"");d.textContent=msg;$("toasts").appendChild(d);setTimeout(()=>d.remove(),kind==="bad"?7000:4000);}
function readFile(f){if(!f)return;const r=new FileReader();r.onload=()=>{$("paste").value="";ingest(r.result,f.name);};r.onerror=()=>toast("Impossible de lire ce fichier.","bad");r.readAsText(f,"utf-8");}
$("drop").onclick=()=>$("file").click();
$("drop").onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();$("file").click();}};
$("file").onchange=e=>{readFile(e.target.files[0]);e.target.value="";};
["dragenter","dragover"].forEach(ev=>$("drop").addEventListener(ev,e=>{e.preventDefault();$("drop").classList.add("over");}));
["dragleave","drop"].forEach(ev=>$("drop").addEventListener(ev,e=>{e.preventDefault();$("drop").classList.remove("over");}));
$("drop").addEventListener("drop",e=>readFile(e.dataTransfer.files[0]));
$("load").onclick=()=>{const t=$("paste").value.trim();if(t)ingest(t);else{toast("Colle d'abord des données, ou choisis un fichier.","bad");$("paste").focus();}};
$("reset").onclick=()=>{if(BUSY)return;CELLS=[];ROWS=[];EXTRA=[];OPEN.clear();FILTER="all";$("search").value="";$("paste").value="";
  ["vStatus","mapBox","reset","progBox"].forEach(id=>$(id).classList.add("hidden"));render();};
const MAIL_RE=/^[^\s@;,<>]+@[^\s@;,<>]+\.[A-Za-z]{2,}$/;
const isMail=x=>MAIL_RE.test((x||"").trim());

// ---------- Détection automatique (par le contenu, quel que soit l'ordre) ----------
const MAIL_IN=/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g;
const PHONE_IN=/(?:\+|00)?\(?\d(?:[\s.\-()]*\d){7,14}/g;
const H_COMPANY=["entreprise","societe","société","company","raison","organisation","nom","name"];
const H_STRONG=["entreprise","societe","société","company","raison","organisation"];
let PERSON_COLS=[],TITLE_COL=-1,STATUS_COL=-1; // colonnes « contact / prénom / nom » et « poste / fonction », si le fichier a des en-têtes
const H_ANY=[...H_COMPANY,"poste","fonction","email","mail","courriel","tel","phone","mobile","portable","contact","adresse","ville","site"];
const hasMailOrPhone=c=>{const t=String(c||"");return (t.match(MAIL_IN)||[]).length>0||(t.replace(MAIL_IN," ").match(PHONE_IN)||[]).length>0;};
// Analyse une ligne : renvoie tous les emails, tous les numéros et les textes restants (candidats « entreprise »).
function scan(cells){
  const emails=[],phones=[],texts=[];let siren="";
  cells.forEach((c,idx)=>{
    let t=String(c||"");
    // Une case faite uniquement de 9 chiffres (SIREN) ou 14 chiffres (SIRET) = numéro d'entreprise, pas un téléphone
    const dg=t.replace(/[\s.]/g,"");
    const sirenCol=/sire[nt]/i.test(HEADERS[idx]||""); // colonne nommée « siren » / « siret »
    if(/^\d+$/.test(dg)&&(dg.length===14||(dg.length===9&&(dg[0]!=="0"||sirenCol)))){if(!siren)siren=dg;return;}
    (t.match(MAIL_IN)||[]).forEach(m=>emails.push(m));t=t.replace(MAIL_IN," ");
    (t.match(PHONE_IN)||[]).forEach(m=>phones.push(m.trim()));t=t.replace(PHONE_IN," ");
    t=t.replace(/[<>()\[\]"]/g," ").replace(/\s+/g," ").replace(/^[\s\-–—:|\/.,]+|[\s\-–—:|\/.,]+$/g,"");
    if(/[A-Za-zÀ-ÿ]/.test(t)&&t.length>=2)texts.push({idx,t});
  });
  phones.sort((x,y)=>(/^(\+|0)/.test(y)?1:0)-(/^(\+|0)/.test(x)?1:0)); // un vrai numéro commence en général par + ou 0
  return {emails,phones,texts,siren};
}
let CELLS=[],COMPANY_COL=-1;
function ingest(t,fileName){
  // Liste brute d'emails séparés par des espaces / retours à la ligne (sans ; , ni tabulation)
  if(!/[;,\t]/.test(t)&&t.split(/\s+/).filter(Boolean).every(isMail))t=t.split(/\s+/).filter(Boolean).join("\n");
  let rows=parseCSV(t);if(!rows.length){toast("Aucune donnée trouvée.","bad");return;}
  // La 1re ligne n'est un en-tête que si elle ne contient ni email ni numéro, et ressemble à des noms de colonnes.
  const first=rows[0],n=Math.max(...rows.map(r=>r.length));
  const isHeader=!first.some(hasMailOrPhone)&&first.some(c=>H_ANY.some(w=>c.toLowerCase().includes(w)));
  HEADERS=Array.from({length:n},(_,i)=>(isHeader&&(first[i]||"").trim())||("Colonne "+(i+1)));
  if(isHeader)rows=rows.slice(1);
  // Une ligne qui ne contient que plusieurs emails (ex. « a@x.fr, b@y.fr ») devient une ligne par email.
  rows=rows.flatMap(r=>{const d=scan(r);return d.emails.length>1&&!d.phones.length&&!d.texts.length?d.emails.map(e=>[e]):[r];});
  if(!rows.length){toast("Aucune ligne de données trouvée.","bad");return;}
  CELLS=rows.map(r=>HEADERS.map((_,i)=>(r[i]||"").trim()));
  // Colonnes reconnues par leur en-tête : entreprise, personne (prénom / nom / contact) et poste.
  const hl=HEADERS.map(h=>isHeader?h.toLowerCase():""),noCoord=h=>!/mail|tel|phone/.test(h);
  const strong=hl.findIndex(h=>H_STRONG.some(w=>h.includes(w))&&noCoord(h));
  const fi=hl.findIndex(h=>/pr[ée]nom|first/.test(h));
  const la=hl.findIndex((h,i)=>i!==strong&&i!==fi&&noCoord(h)&&(/contact|interlocuteur|dirigeant|personne|responsable/.test(h)||((strong>-1||fi>-1)&&/^(nom|name)\b|last|famille/.test(h))));
  PERSON_COLS=[fi,la].filter(i=>i>-1);
  TITLE_COL=hl.findIndex(h=>/poste|fonction|titre|job|qualit/.test(h));
  STATUS_COL=hl.findIndex(h=>/^(statut|[ée]tat)\b/.test(h)&&noCoord(h)); // statut de la société déclaré dans le fichier
  COMPANY_COL=strong>-1?strong:hl.findIndex((h,i)=>!PERSON_COLS.includes(i)&&i!==TITLE_COL&&H_COMPANY.some(w=>h.includes(w))&&noCoord(h));
  const opt='<option value="auto">Auto — reconnu par le contenu</option><option value="">Ignorer</option>'+HEADERS.map((h,i)=>`<option value="${i}">${esc(h)}</option>`).join("");
  ["cEmail","cPhone","cCompany"].forEach(id=>{$(id).innerHTML=opt;$(id).value="auto";});
  OPEN.clear();FILTER="all";$("search").value="";SRC=fileName||"";
  ["mapBox","reset","vStatus"].forEach(id=>$(id).classList.remove("hidden"));$("progBox").classList.add("hidden");
  preview();toast(ROWS.length+" contact"+(ROWS.length>1?"s":"")+" chargé"+(ROWS.length>1?"s":"")+" : vérification lancée.","ok");$("pasteBox").open=false;autoVerify();
  $("todoCard").scrollIntoView({behavior:"smooth",block:"start"});}
// Chargement : chaque ligne est analysée, puis toutes arrivent dans la liste.
function preview(){
  const cE=$("cEmail").value,cP=$("cPhone").value,cC=$("cCompany").value;
  const pick=(sel,cells,auto)=>sel==="auto"?auto:sel===""?"":cells[+sel]||"";
  ROWS=CELLS.map((cells,i)=>{
    const d=scan(cells);
    // Les colonnes « personne » et « poste » ne sont pas des candidats pour le nom d'entreprise.
    const texts=d.texts.filter(x=>!PERSON_COLS.includes(x.idx)&&x.idx!==TITLE_COL);
    const own=k=>(d.texts.find(x=>x.idx===k)||{t:""}).t;
    const hinted=texts.find(x=>x.idx===COMPANY_COL);
    const chosen=pick(cC,cells,(hinted||texts[0]||{t:""}).t);
    return {i,email:null,phone:null,co:null,done:false,rawSiren:cC===""?"":d.siren,
      hint:texts.map(x=>x.t).filter(t=>t!==chosen).join(" "),
      rawEmail:pick(cE,cells,d.emails[0]||""),
      rawPhone:pick(cP,cells,d.phones[0]||""),
      person:PERSON_COLS.map(own).filter(Boolean).join(" "),
      title:TITLE_COL>-1?own(TITLE_COL):"",
      declared:STATUS_COL>-1?cells[STATUS_COL]||"":"",
      company:chosen};
  });
  appendExtra();
  ROWS.forEach(x=>{if(x.note==null)x.note=NOTES[noteKey(x)]||"";});
  const nb=k=>ROWS.filter(x=>x[k]).length,pl=(n,w)=>n+" "+w+(n>1?"s":"");
  render();$("vStatus").textContent="✓ "+(SRC?SRC+" — ":"")+pl(ROWS.length,"contact")+" : "+pl(nb("rawEmail"),"email")+", "+pl(nb("rawPhone"),"téléphone")+", "+pl(nb("company"),"entreprise")+(nb("rawSiren")?", "+pl(nb("rawSiren"),"SIREN"):"")+(nb("person")?", "+pl(nb("person"),"nom")+" de personne":"")+(nb("title")?", "+pl(nb("title"),"poste"):"")+" reconnus.";
}
["cEmail","cPhone","cCompany"].forEach(id=>{$(id).onchange=preview;if(!$(id).options.length){$(id).innerHTML='<option value="auto">Auto — reconnu par le contenu</option><option value="">Ignorer</option>';$(id).value="auto";}});
// Contacts ajoutés depuis « Trouver des prospects » : gardés quand un fichier est importé ensuite.
let EXTRA=[];
function appendExtra(){EXTRA.forEach(x=>{x.i=ROWS.length;ROWS.push(x);});}

// ---------- Vérification : ligne par ligne, avec progression ----------
let BUSY=false,STOP=false,SRC="",FILTER="all";const OPEN=new Set();
const post=async(url,body)=>{const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(r.status===401){location.href="/login";throw new Error("session expirée");}if(!r.ok)throw new Error("erreur "+r.status);return (await r.json()).results||[];};
async function verifyOne(x){
  const cE=$("cEmail").value,cP=$("cPhone").value,cC=$("cCompany").value,country=($("country").value||"FR").toUpperCase();
  const [cv,pv]=await Promise.all([
    cC&&(x.company||x.rawSiren)?post("/api/verify-company",{companies:[{name:x.company,siren:x.rawSiren,hint:x.hint,email:cE?x.rawEmail:"",person:x.person,title:x.title}]}):[],
    cP&&x.rawPhone?post("/api/verify-phone",{phones:[x.rawPhone],country}):[]]);
  x.co=cC&&(x.company||x.rawSiren)?(cv[0]||{status:"à confirmer",reason:"pas de réponse du serveur"}):null;
  // Contact RSSI : cherché quand la ligne n'a pas de personne ou seulement une adresse générique (contact@…).
  if($("autoRssi").checked&&x.co&&x.co.status!=="fermée"&&x.co.status!=="introuvable"&&cE!=="")await findRssi(x).catch(e=>{x.rssiErr=e.message;});
  const ev=cE&&x.rawEmail?await post("/api/verify-email",{emails:[x.rawEmail]}):[];
  x.email=cE&&x.rawEmail?(ev[0]||{email:x.rawEmail,status:"à vérifier",reason:"pas de réponse du serveur"}):null;
  x.phone=cP&&x.rawPhone?(pv[0]||{phone:x.rawPhone,status:"à vérifier",reason:""}):null;
  x.done=true;
}
// ---------- Recherche du RSSI d'une ligne ----------
const GENERIC_MAIL=/^(contact|info|infos|hello|bonjour|commercial|direction|admin|administration|accueil|support|sav|rh|recrutement|service|office|team|equipe|mail|secretariat|compta)[.\d_-]*@/i;
const PUBLIC_DOM=/@(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|orange|wanadoo|free|sfr|neuf|laposte|bbox|icloud|me|gmx|aol|proton|protonmail)\./i;
const needRssi=x=>!x.person||!x.rawEmail||GENERIC_MAIL.test(x.rawEmail);
async function findRssi(x){
  if(!needRssi(x))return;
  const needEmail=!x.rawEmail||GENERIC_MAIL.test(x.rawEmail),parts=String(x.person||"").trim().split(/\s+/).filter(Boolean);
  const dom=x.rawEmail&&!PUBLIC_DOM.test(x.rawEmail)?x.rawEmail.split("@")[1]:"";
  const r=await pPost("/api/rssi",{name:(x.co&&x.co.official)||x.company,siren:(x.co&&x.co.siren)||x.rawSiren,domain:dom,
    first:needEmail&&parts.length>1?parts[0]:"",last:needEmail&&parts.length>1?parts.slice(1).join(" "):""});
  x.rssi=r;x.rssiErr="";
  const cs=r.contacts||[],best=cs.find(c=>c.kind==="rssi")||cs.find(c=>c.kind==="it");
  if(best&&!x.person&&needEmail){useContact(x,best);}
  else if(r.guess&&needEmail){x.prevEmail=x.rawEmail;x.rawEmail=r.guess.email;x.found={kind:"guess",source:"email déduit du nom et du format de "+r.domain+" — "+r.guess.note};}
}
function useContact(x,c){
  if(x.rawEmail&&x.rawEmail.toLowerCase()!==c.email.toLowerCase())x.prevEmail=x.rawEmail;
  x.person=c.name;x.title=c.position;x.rawEmail=c.email;
  x.found={kind:c.kind,source:c.source+" · confiance "+c.confidence+"/100"+(c.verified?" · adresse vérifiée":"")};
}
// ---------- Notes (gardées dans ce navigateur, par société) ----------
let NOTES={};try{NOTES=JSON.parse(localStorage.getItem("crm_notes")||"{}");}catch{}
const noteKey=x=>(x.company||"").trim().toLowerCase()||(x.rawEmail||"").toLowerCase();
function saveNote(x){const k=noteKey(x);if(!k)return;if(x.note)NOTES[k]=x.note;else delete NOTES[k];try{localStorage.setItem("crm_notes",JSON.stringify(NOTES));}catch{}}
// Page ouverte comme fichier (aperçu) et non via le serveur : aucun appel au serveur n'est possible.
const OFFLINE=!/^https?:$/.test(location.protocol);
if(OFFLINE)$("offline").classList.remove("hidden");
const PARALLEL=5; // contacts vérifiés en même temps
async function verifyRows(list){
  if(OFFLINE){toast("La vérification ne marche pas dans cet aperçu : ouvre http://localhost:3000","bad");$("offline").scrollIntoView({behavior:"smooth",block:"center"});return;}
  if(BUSY||!list.length)return;
  BUSY=true;STOP=false;let n=0,err="";
  const many=list.length>1;
  // Apprend le format d'adresse de chaque domaine à partir des contacts nominatifs déjà connus (gratuit, sans limite).
  const known=ROWS.filter(x=>x.person&&x.rawEmail&&!GENERIC_MAIL.test(x.rawEmail)&&!PUBLIC_DOM.test(x.rawEmail)).map(x=>({email:x.rawEmail,person:x.person}));
  if(known.length)await post("/api/formats/learn",{items:known}).catch(()=>{});
  if(many){$("progBox").classList.remove("hidden");$("bar").style.width="0";$("prog").textContent="Vérification… 0 / "+list.length;}
  render();
  // Plusieurs contacts vérifiés en même temps ; le serveur régule lui-même le débit vers l'annuaire.
  const queue=[...list];
  const worker=async()=>{
    while(queue.length&&!STOP&&!err){
      const x=queue.shift();
      x.busy=true;paintRow(x);
      try{await verifyOne(x);}catch(e){err=err||e.message;x.busy=false;paintRow(x);return;}
      x.busy=false;n++;paintRow(x);
      if(many){$("bar").style.width=Math.round(n/list.length*100)+"%";$("prog").textContent="Vérification… "+n+" / "+list.length;}
    }
  };
  await Promise.all(Array.from({length:Math.min(PARALLEL,list.length)},worker));
  BUSY=false;render();
  const left=ROWS.filter(x=>!x.done).length;
  if(many)$("prog").textContent=err?("Interrompu : "+err):STOP?("Arrêté — "+n+" vérifié"+(n>1?"s":"")+", "+left+" restant"+(left>1?"s":"")+"."):"Terminé — "+n+" contact"+(n>1?"s":"")+" vérifié"+(n>1?"s":"")+".";
  if(err)toast("Vérification interrompue : "+err+". Le serveur est-il toujours lancé ?","bad");
  else if(many&&!STOP){const c=counts();toast("Vérification terminée : "+c.ok+" OK, "+c.warn+" à contrôler, "+c.bad+" problème"+(c.bad>1?"s":"")+".","ok");}
}
$("verify").onclick=()=>{
  const list=ROWS.filter(x=>!x.done),n=$("autoRssi").checked?list.filter(x=>(x.company||x.rawSiren)&&needRssi(x)).length:0;
  const cost=[CONFIG.hunterReady?"jusqu'à "+n*2+" recherches Hunter (25 offertes par mois)":"",CONFIG.webReady?"jusqu'à "+n+" recherches web ("+(CONFIG.webProvider||"moteur")+")":""].filter(Boolean).join(" et ");
  if(n&&cost&&!confirm("Chercher le RSSI de "+n+" société"+(n>1?"s":"")+" ?\nCela utilise "+cost+".\n\nAnnuler = vérifier sans chercher le RSSI."))$("autoRssi").checked=false;
  verifyRows(list);
};
try{$("autoRssi").checked=localStorage.getItem("crm_autorssi")!=="0";}catch{}
$("autoRssi").onchange=()=>{try{localStorage.setItem("crm_autorssi",$("autoRssi").checked?"1":"0");}catch{}};
$("stop").onclick=()=>{STOP=true;$("stop").disabled=true;};

// ---------- État d'un contact ----------
// ok = tout est bon · warn = à contrôler · bad = problème · wait = pas encore vérifié
// Motifs du contrôle : « bad » = ligne refusée (jamais envoyée), « warn » = à contrôler avant l'envoi.
const TARGET_RE=/rssi|ciso|cso\b|cyber|securit|dsi\b|cio\b|cto\b|systemes? d.?information|information (technology|security|systems?)|\bit\b|informatique|technique|technolog|infrastructure|\bsoc\b|\biam\b|chief information|grc|risques?|conformite|compliance|dpo|president|ceo|fondateur|founder|directeur general|\bdg\b|gerant/;
const MULTI_RE=/\s(et|and|&)\s|\/|,|;|\+/;
const plain=t=>String(t||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");
function checks(x){
  const bad=[],warn=[];
  if(!x.done)return {bad,warn};
  const c=x.co,ml=c&&c.mailLink,mail=x.rawEmail||"";
  if(c&&c.status==="fermée")bad.push("société fermée"+(c.closed?" le "+c.closed:"")+" selon l'annuaire");
  if(c&&c.status==="introuvable")bad.push("société introuvable dans l'annuaire");
  if(x.email&&x.email.status==="invalide")bad.push("email invalide ("+x.email.reason+")");
  if(x.phone&&x.phone.status==="invalide")bad.push("téléphone invalide");
  if(!mail&&!x.rawPhone)bad.push(x.person?"aucun email ni téléphone pour ce contact (LinkedIn seul ne permet pas l'envoi)":"aucun contact sur la ligne");
  if(mail&&PUBLIC_DOM.test(mail))bad.push("email personnel ("+mail.split("@")[1]+") : rien ne prouve le lien avec la société");
  else if(ml&&ml.kind==="diff")bad.push("le domaine de l'email ("+mail.split("@")[1]+") n'est pas celui de la société");
  if(c&&c.status==="à confirmer")warn.push(c.reason);
  const d=plain(x.declared);
  if(d&&c&&(c.status==="active"||c.status==="fermée")){
    const saysClosed=/inacti|ferm|radi|cess|liquid/.test(d),saysOpen=!saysClosed&&/acti|ouvert/.test(d);
    if(c.status==="active"&&saysClosed)warn.push("le fichier indique « "+x.declared+" » mais la société est active dans l'annuaire");
    if(c.status==="fermée"&&saysOpen)warn.push("le fichier indique « "+x.declared+" » mais la société est fermée");
  }
  if(c&&/nom officiel est différent/.test(c.reason||""))warn.push("nom différent du nom officiel ("+c.official+")");
  if(mail&&GENERIC_MAIL.test(mail))warn.push("adresse générique ("+mail+") : personne n'est nommé");
  if(MULTI_RE.test(x.person||""))warn.push("plusieurs contacts dans la même case : seul le premier email est utilisé");
  if(x.title&&!TARGET_RE.test(plain(x.title)))warn.push("poste hors cible (« "+x.title+" ») : ni sécurité, ni DSI, ni direction");
  return {bad,warn};
}
function state(x){
  if(!x.done)return "wait";
  const k=checks(x);
  return k.bad.length?"bad":k.warn.length?"warn":"ok";
}
function counts(){const c={all:ROWS.length,ok:0,warn:0,bad:0,wait:0};ROWS.forEach(x=>c[state(x)]++);return c;}
const B=(cls,txt)=>`<span class="badge ${cls}">${txt}</span>`;
function tags(x){
  const t=[];
  if(x.company||x.rawSiren){
    if(!x.done)t.push(B("b-wait","Société"));
    else if(x.co){const s=x.co.status;t.push(B(s==="active"?"b-ok":s==="à confirmer"?"b-warn":"b-bad","Société "+s));}
  }
  if(x.rawEmail){
    if(!x.done)t.push(B("b-wait","Email"));
    else if(x.email)t.push(x.email.status==="invalide"?B("b-bad","Email invalide"):B("b-ok","Email vérifié"));
  }
  if(x.rawPhone){
    if(!x.done)t.push(B("b-wait","Téléphone"));
    else if(x.phone)t.push(x.phone.status==="invalide"?B("b-bad","Tél. invalide"):B("b-ok","Tél. vérifié"));
  }
  const ct=x.done&&x.co&&x.co.contact,ml=x.done&&x.co&&x.co.mailLink;
  if(ct&&ct.role)t.push(B(ct.match==="sure"?"b-ok":"b-warn",esc(ct.role)+(ct.match==="sure"?"":" (à confirmer)")));
  else if(ct&&ct.match==="none")t.push(B("b-wait","Poste à vérifier"));
  if(x.found)t.push(B(x.found.kind==="rssi"?"b-ok":"b-warn",x.found.kind==="rssi"?"RSSI trouvé":x.found.kind==="it"?"Contact IT trouvé":"Email déduit"));
  else if(x.done&&x.rssi&&needRssi(x))t.push(B("b-wait","RSSI à trouver"));
  if(x.note)t.push(B("b-wait","Note"));
  if(ml&&ml.kind==="ok")t.push(B("b-ok","Email de la société"));
  else if(ml&&ml.kind==="diff")t.push(B("b-bad","Email ≠ société"));
  if(x.done&&x.rawEmail&&PUBLIC_DOM.test(x.rawEmail))t.push(B("b-bad","Email perso"));
  if(x.done&&!x.rawEmail&&!x.rawPhone)t.push(B("b-bad","Aucune coordonnée"));
  return t.join("");
}
const kv=(k,v)=>v?`<span class="k">${k}</span> ${esc(v)}<br>`:"";
const cap=s=>s?s.charAt(0).toUpperCase()+s.slice(1):"";
// Cellule CSV : guillemets si besoin, et une apostrophe devant =, +, -, @ pour qu'Excel n'exécute jamais une formule venue des données.
const csvCell=v=>{v=v==null?"":String(v);if(/^[=+\-@\t\r]/.test(v))v="'"+v;return /[";\n']/.test(v)?'"'+v.replace(/"/g,'""')+'"':v;};
// Liens vers l'extérieur : seulement http(s), jamais « javascript: » ou « data: » (un résultat de recherche piégé ne peut rien exécuter).
const safeUrl=u=>/^https?:\/\//i.test(String(u||"").trim())?String(u).trim():"#";
const lk=(u,t)=>`<a class="lk" href="${esc(safeUrl(u))}" target="_blank" rel="noopener noreferrer">${t} ↗</a>`;
// Liens de recherche LinkedIn : la personne (si on connaît son nom) ou, à défaut, la société.
function linkedin(x){
  const ct=x.co&&x.co.contact,who=x.person||(ct&&ct.role&&ct.name)||"",co=x.company||(x.co&&x.co.official)||"";
  if(!who&&!co)return "";
  const q=encodeURIComponent((who+" "+co).trim());
  return who?lk("https://www.linkedin.com/search/results/people/?keywords="+q,"LinkedIn")+lk("https://www.google.com/search?q="+encodeURIComponent('site:linkedin.com/in "'+who+'"'+(co?' "'+co+'"':"")),"Google")
    :lk("https://www.linkedin.com/search/results/companies/?keywords="+q,"LinkedIn (société)");
}
function more(x){
  const c=x.co,blocks=[],ex=(c&&c.extra)||{},ct=(c&&c.contact)||{},k=checks(x);
  if(k.bad.length||k.warn.length)blocks.push(`<div class="blk"><h4>Contrôle</h4><div>${k.bad.map(m=>`<span style="color:var(--bad)">Refusée : ${esc(m)}</span><br>`).join("")}${k.warn.map(m=>`<span style="color:var(--warn)">À contrôler : ${esc(m)}</span><br>`).join("")}</div></div>`);
  if(x.company||x.rawSiren)blocks.push(`<div class="blk"><h4>Société</h4><div>${!x.done?'<span class="k">Pas encore vérifiée.</span>':c?
    esc(cap(c.reason))+"<br>"+kv("Nom officiel :",c.official)+kv("SIREN :",(c.siren||"").replace(/(\d{3})(\d{3})(\d{3})/,"$1 $2 $3"))+kv("Siège :",c.address)+kv("Créée le",c.created)+kv("Fermée le",c.closed)
    +kv("Forme :",ex.forme)+kv("Effectif :",ex.effectif)+kv("Dirigeants :",(c.leaders||[]).map(l=>l.name+(l.role?" ("+l.role+")":"")).join(", "))+kv("Pappers :",ex.pappers)
    +(c.links?`<div class="links">${lk(c.links.pappers,"Pappers")}${lk(c.links.societe,"societe.com")}</div>`:""):'<span class="k">Non contrôlée.</span>'}</div></div>`);
  const li=linkedin(x);
  if(x.person||x.title||ct.note||li)blocks.push(`<div class="blk"><h4>Contact et poste</h4><div>${kv("Personne :",x.person||(ct.role&&ct.name))+kv("Poste indiqué :",x.title)+kv("Poste au registre :",ct.role)
    +(!x.done&&(x.person||x.title)?'<span class="k">Pas encore vérifié.</span><br>':ct.note?esc(cap(ct.note))+"<br>":"")
    +(li?`<span class="k">Vérifier le poste :</span><div class="links">${li}</div>`:"")}</div></div>`);
  if(x.rawEmail)blocks.push(`<div class="blk"><h4>Email</h4><div><span class="pill">${esc(x.rawEmail)}</span><br>${!x.done?'<span class="k">Pas encore vérifié.</span>':x.email?esc(cap(x.email.reason)):""}${x.done&&c&&c.mailLink&&c.mailLink.note?"<br>"+esc(cap(c.mailLink.note)):""}</div></div>`);
  if(x.rawPhone)blocks.push(`<div class="blk"><h4>Téléphone</h4><div><span class="pill">${esc((x.phone&&x.phone.e164)||x.rawPhone)}</span><br>${!x.done?'<span class="k">Pas encore vérifié.</span>':x.phone?esc(x.phone.reason.charAt(0).toUpperCase()+x.phone.reason.slice(1)):""}</div></div>`);
  const r=x.rssi;
  if(r||x.rssiErr)blocks.push(`<div class="blk"><h4>Recherche du RSSI</h4><div>${x.rssiErr?`<span style="color:var(--bad)">${esc(x.rssiErr)}</span><br>`:""}${r?kv("Domaine email :",r.domain?r.domain+" ("+r.domainSource+")":"introuvable")+kv("Format des adresses :",r.pattern)
    +(r.patternSource?kv("Format appris :",r.patternSource):"")+(x.found?kv("Trouvé :",x.found.source):"")+(x.prevEmail?kv("Remplace :",x.prevEmail):"")
    +(r.hunter&&r.hunter!=="non configuré"?`<span style="color:var(--bad)">${esc(cap(r.hunter))}</span><br>`:"")
    +(r.web?`<span style="color:var(--bad)">${esc(cap(r.web))}</span><br>`:"")
    +(r.contacts||[]).map((c,k)=>`<div class="ct" style="cursor:default"><span><b>${esc(c.name||"Nom inconnu")}</b> — ${esc(c.position||"poste non publié")}<br><span class="pill">${esc(c.email)}</span> <span class="k">· ${c.confidence}/100 · ${esc(c.source)}</span>${c.linkedin?" "+lk(c.linkedin,"Profil"):""}</span><button class="btn ghost small" data-act="use" data-k="${k}" style="margin-left:auto">Utiliser</button></div>`).join("")
    +(r.notes||[]).map(n=>`<span class="k">${esc(cap(n))}</span><br>`).join("")
    +(!r.contacts||!r.contacts.length?'<span class="k">Aucun contact publié automatiquement'+(!r.webReady&&r.hunter==="non configuré"?" (ni clé Hunter, ni clé Brave)":"")+'. Trouve le nom sur LinkedIn, saisis-le ci-contre et enregistre : l\'email sera construit automatiquement.</span>':"")
    +(r.links?`<div class="links">${lk(r.links.linkedin,"Chercher le RSSI sur LinkedIn")}${lk(r.links.google,"Google")}</div>`:""):""}</div></div>`);
  blocks.push(`<div class="blk"><h4>Modifier · Note</h4><div><div class="mini" style="margin-top:0">
    <input class="full" data-e="company" placeholder="Entreprise" value="${esc(x.company)}">
    <input data-e="person" placeholder="Prénom Nom du contact" value="${esc(x.person)}"><input data-e="title" placeholder="Poste (ex. RSSI)" value="${esc(x.title)}">
    <input data-e="rawEmail" placeholder="Email" value="${esc(x.rawEmail)}"><input data-e="rawPhone" placeholder="Téléphone" value="${esc(x.rawPhone)}">
    <textarea class="full" data-e="note" style="font-family:inherit;font-size:13px;min-height:64px" placeholder="Note (ex. RSSI en poste depuis 2023, rappeler en janvier…)">${esc(x.note||"")}</textarea></div>
    <div class="links"><button class="btn small" data-act="save">Enregistrer</button><span class="k" style="align-self:center">Une modification de l'entreprise, du contact, de l'email ou du téléphone relance la vérification de la ligne.</span></div></div></div>`);
  return blocks.join("")||'<div class="blk"><div class="k">Rien à afficher pour cette ligne.</div></div>';
}
// Une fiche contact. Les détails ne sont construits que si la fiche est ouverte (liste plus légère).
function itemHTML(x){
    const st=state(x),canWrite=x.rawEmail&&!(x.email&&x.email.status==="invalide");
    const sub=[x.rawEmail,x.rawPhone&&((x.phone&&x.phone.e164)||x.rawPhone)].filter(Boolean).map(esc).join("  ·  ");
    return `<div class="item s-${st} ${OPEN.has(x.i)?"open":""}" data-i="${x.i}">
      <div class="item-main">
        <div class="who"><div class="name">${esc(x.company)||(x.rawSiren?"SIREN "+esc(x.rawSiren):esc(x.rawEmail)||"Sans nom")}</div>${sub&&(x.company||x.rawSiren)?`<div class="sub">${sub}</div>`:x.company||x.rawSiren?'<div class="sub">Pas d\'email ni de téléphone</div>':x.rawPhone?`<div class="sub">${esc(x.rawPhone)}</div>`:""}</div>
        <div class="tags">${tags(x)}</div>
        <div class="acts">
          ${x.busy?'<span class="spin"></span>':x.done?"":`<button class="btn ghost small" data-act="verify" ${BUSY?"disabled":""}>Vérifier</button>`}
          ${canWrite?`<button class="btn ghost small" data-act="write">Écrire</button>`:""}
          <button class="chev" data-act="toggle" aria-label="Détails">▾</button>
        </div>
      </div>
      <div class="item-more">${OPEN.has(x.i)?more(x):""}</div>
    </div>`;
}
// En-tête de la liste : compteurs, filtres et boutons (léger, appelé souvent).
function renderHead(){
  const c=counts();
  $("todoCard").classList.toggle("hidden",!ROWS.length);
  $("todoCount").textContent=(c.all-c.wait)+" / "+c.all+" vérifié"+(c.all-c.wait>1?"s":"");
  // filtres
  const F=[["all","Tous",""],["ok","OK","d-ok"],["warn","À contrôler","d-warn"],["bad","Problèmes","d-bad"],["wait","Non vérifiés","d-wait"]];
  if(FILTER!=="all"&&!c[FILTER])FILTER="all";
  $("filters").innerHTML=F.filter(f=>f[0]==="all"||c[f[0]]).map(f=>`<button class="chipf ${FILTER===f[0]?"on":""}" data-f="${f[0]}">${f[2]?`<span class="dot ${f[2]}"></span>`:""}${f[1]} <b>${c[f[0]]}</b></button>`).join("");
  // boutons
  $("verify").disabled=BUSY||!c.wait;
  $("verify").textContent=BUSY?"Vérification…":!c.wait&&c.all?"Tout est vérifié ✓":c.wait<c.all?"Vérifier les "+c.wait+" restant"+(c.wait>1?"s":""):"Vérifier tout";
  $("stop").classList.toggle("hidden",!BUSY);$("stop").disabled=STOP;
  // Étape suivante : une fois tout vérifié, un bouton mène directement à l'envoi.
  const ready=ROWS.filter(x=>x.rawEmail&&(state(x)==="ok"||state(x)==="warn")).length;
  $("nextSend").classList.toggle("hidden",BUSY||!!c.wait||!c.all);
  $("goSend").classList.toggle("hidden",!ready);
  $("nextTxt").textContent=ready?ready+" contact"+(ready>1?"s":"")+" prêt"+(ready>1?"s":"")+" à recevoir un message"+(c.bad?" · "+c.bad+" écarté"+(c.bad>1?"s":"")+" (voir « Problèmes »)":"")+"."
    :"Aucun contact n'a encore d'email utilisable. Dans « Trouver des sociétés », sélectionne-les puis clique sur « Trouver les RSSI », ou complète l'email dans chaque fiche.";
}
// Vérification lancée toute seule après un import ou un ajout depuis la recherche (une étape de moins).
function autoVerify(){if(OFFLINE||BUSY||!ROWS.some(x=>!x.done))return;setTimeout(()=>{$("todoCard").scrollIntoView({behavior:"smooth",block:"start"});$("verify").click();},300);}
function render(){
  renderHead();
  const q=$("search").value.trim().toLowerCase();
  const shown=ROWS.filter(x=>(FILTER==="all"||state(x)===FILTER)&&(!q||[x.company,x.rawEmail,x.rawPhone,x.rawSiren,x.person,x.title,x.note,x.co&&x.co.official].some(v=>v&&String(v).toLowerCase().includes(q))));
  $("todo").innerHTML=shown.length?shown.map(itemHTML).join(""):`<div class="empty">Aucun contact ne correspond${q?" à « "+esc(q)+" »":""}.</div>`;
  fillTo();
}
// Pendant la vérification : on ne redessine que la fiche concernée, et l'en-tête au plus une fois par image.
let RAF=0;
function soon(){if(RAF)return;RAF=requestAnimationFrame(()=>{RAF=0;renderHead();});}
function paintRow(x){
  const el=$("todo").querySelector('.item[data-i="'+x.i+'"]');
  if(el){const t=document.createElement("template");t.innerHTML=itemHTML(x).trim();el.replaceWith(t.content.firstElementChild);}
  soon();
}
$("filters").onclick=e=>{const b=e.target.closest("[data-f]");if(b){FILTER=b.dataset.f;render();}};
let SEARCH_T=0;$("search").oninput=()=>{clearTimeout(SEARCH_T);SEARCH_T=setTimeout(render,120);};
$("todo").onclick=e=>{
  const it=e.target.closest(".item");if(!it)return;
  const i=+it.dataset.i,x=ROWS.find(r=>r.i===i),act=(e.target.closest("[data-act]")||{dataset:{}}).dataset.act;
  if(act==="verify"){verifyRows([x]);return;}
  if(act==="use"){const c=x.rssi&&x.rssi.contacts&&x.rssi.contacts[+e.target.closest("[data-act]").dataset.k];if(!c)return;useContact(x,c);x.done=false;verifyRows([x]);toast(c.name+" retenu pour "+(x.company||"cette ligne")+".","ok");return;}
  if(act==="save"){
    if(BUSY){toast("Attends la fin de la vérification en cours.","bad");return;}
    const v=f=>(it.querySelector('[data-e="'+f+'"]')||{value:""}).value.trim();
    const changed=["company","person","title","rawEmail","rawPhone"].filter(f=>v(f)!==(x[f]||""));
    const oldKey=noteKey(x);
    changed.forEach(f=>x[f]=v(f));
    if(changed.includes("company"))x.rawSiren="";
    if(changed.includes("rawEmail")||changed.includes("person")){x.found=null;x.prevEmail="";}
    x.note=it.querySelector('[data-e="note"]').value.trim();
    if(oldKey!==noteKey(x)){delete NOTES[oldKey];}
    saveNote(x);
    if(changed.some(f=>f!=="title")){x.done=false;x.rssi=null;verifyRows([x]);toast("Modifications enregistrées : vérification relancée.","ok");}
    else{paintRow(x);fillTo();toast(changed.length?"Modifications enregistrées.":"Note enregistrée.","ok");}
    return;
  }
  if(act==="write"){fillTo();$("to").value=x.rawEmail;showRecap();$("sendCard").scrollIntoView({behavior:"smooth",block:"start"});setTimeout(()=>$($("subject").value?"body":"subject").focus(),350);return;}
  if(e.target.closest("a,input,textarea,button:not(.chev)"))return; // liens et champs de modification : on ne replie pas la fiche
  if(window.getSelection&&String(window.getSelection()))return; // on laisse copier du texte sans replier la fiche
  OPEN.has(i)?OPEN.delete(i):OPEN.add(i);it.classList.toggle("open");
  const m=it.querySelector(".item-more");if(OPEN.has(i)&&!m.firstChild)m.innerHTML=more(x);
};

// ---------- Export des résultats ----------
$("export").onclick=()=>{
  const cell=csvCell;
  const head=["entreprise","email","statut_email","telephone","statut_telephone","statut_societe","detail_societe","nom_officiel","siren","siege","bilan","contact","poste_indique","poste_registre","detail_poste","lien_email_societe","dirigeants","effectif","lien_pappers","lien_societe_com","source","contact_trouve_par","note","motifs_refus","points_a_controler"];
  const lab={ok:"OK",warn:"à contrôler",bad:"problème",wait:"non vérifié"};
  const lines=ROWS.map(x=>[x.company,x.rawEmail,x.email?(x.email.status==="invalide"?"invalide":"vérifié"):"",(x.phone&&x.phone.e164)||x.rawPhone,x.phone?(x.phone.status==="invalide"?"invalide":"vérifié"):"",
    x.co?x.co.status:"",x.co?x.co.reason:"",x.co?x.co.official:"",(x.co&&x.co.siren)||x.rawSiren,x.co?x.co.address:"",lab[state(x)],
    x.person||(x.co&&x.co.contact&&x.co.contact.role&&x.co.contact.name)||"",x.title,x.co&&x.co.contact?x.co.contact.role:"",x.co&&x.co.contact?x.co.contact.note:"",x.co&&x.co.mailLink?x.co.mailLink.note:"",
    x.co?(x.co.leaders||[]).map(l=>l.name+(l.role?" ("+l.role+")":"")).join(", "):"",x.co&&x.co.extra?x.co.extra.effectif:"",x.co&&x.co.links?x.co.links.pappers:"",x.co&&x.co.links?x.co.links.societe:"",x.source||(SRC?"fichier "+SRC:"import"),x.found?x.found.source:"",x.note||"",checks(x).bad.join(" | "),checks(x).warn.join(" | ")].map(cell).join(";"));
  const blob=new Blob(["﻿"+head.join(";")+"\n"+lines.join("\n")],{type:"text/csv;charset=utf-8"});
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="contacts-verifies.csv";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  toast("Fichier « contacts-verifies.csv » téléchargé.","ok");
};

// Menu déroulant des destinataires : les adresses du fichier, avec leur statut.
function fillTo(){
  const sel=$("to"),keep=sel.value,seen=new Set(),sent=new Set(LOG.filter(l=>l.ok).map(l=>l.to));
  const opts=ROWS.filter(x=>x.rawEmail&&!seen.has(x.rawEmail)&&seen.add(x.rawEmail)).map(x=>{
    const bad=x.done&&x.email&&x.email.status==="invalide";
    const tag=(bad?"invalide":x.done?"vérifié ✓":"non vérifié")+(x.co&&x.co.status==="fermée"?" · société fermée":"")+(sent.has(x.rawEmail)?" · déjà envoyé":"");
    return `<option value="${esc(x.rawEmail)}" ${bad?"disabled":""}>${esc((x.company?x.company+" — ":"")+x.rawEmail)} (${tag})</option>`;});
  sel.innerHTML='<option value="">— Choisir un destinataire —</option>'+opts.join("");
  if([...sel.options].some(o=>o.value===keep&&!o.disabled))sel.value=keep;
  $("sendCard").classList.toggle("hidden",!opts.length);showRecap();
  if(typeof renderAuto==="function"&&!AUTO)renderAuto();
}
function showRecap(){
  const x=ROWS.find(r=>r.rawEmail&&r.rawEmail===$("to").value),box=$("recap");
  box.classList.toggle("hidden",!x);if(!x)return;
  const closed=x.co&&x.co.status==="fermée";
  box.innerHTML=tags(x)+(closed?" <b style=\"color:var(--bad)\">Cette société est fermée.</b>":!x.done?" Contact pas encore vérifié.":"");
}
$("to").onchange=()=>{showRecap();renderAuto();};
// Brouillon gardé dans ce navigateur (pratique en cas de rechargement)
try{$("subject").value=localStorage.getItem("crm_objet")||"";$("body").value=localStorage.getItem("crm_message")||"";}catch{}
function draft(){try{localStorage.setItem("crm_objet",$("subject").value);localStorage.setItem("crm_message",$("body").value);}catch{}
  const n=$("body").value.length;$("counter").textContent=n?n+" caractère"+(n>1?"s":""):"";}
$("subject").oninput=draft;$("body").oninput=draft;draft();
function esc(s){return (s==null?"":String(s)).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));}

// ---------- Suivi des envois (gardé dans ce navigateur) ----------
let LOG=[];
try{LOG=JSON.parse(localStorage.getItem("crm_suivi")||"[]");}catch{}
function saveLog(){try{localStorage.setItem("crm_suivi",JSON.stringify(LOG.slice(0,500)));}catch{}}
function renderLog(){
  const ok=LOG.filter(l=>l.ok).length,ko=LOG.length-ok;
  $("logCount").textContent=ok+" envoyé"+(ok>1?"s":"")+(ko?" · "+ko+" échec"+(ko>1?"s":""):"");
  $("log").querySelector("tbody").innerHTML=LOG.map(l=>`<tr>
    <td class="muted">${esc(new Date(l.at).toLocaleString("fr-FR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"}))}</td>
    <td class="pill">${esc(l.to)}</td>
    <td class="wraptext">${esc(l.subject)}</td>
    <td>${l.ok?'<span class="badge b-ok">envoyé ✓</span>':'<span class="badge b-bad">échec</span>'}</td>
    <td class="muted wraptext">${esc(l.detail)}</td>
    <td>${l.ok?`<button class="btn ghost small" data-unsub="${esc(l.to)}">Désinscrire</button>`:""}</td>
  </tr>`).join("");
  $("logCard").classList.toggle("hidden",!LOG.length);
}
$("logClear").onclick=()=>{if(confirm("Effacer tout le suivi des envois ?")){LOG=[];saveLog();renderLog();fillTo();}};
renderLog();

// Envoie UN message et l'inscrit dans le suivi.
async function sendOne(to,subject,text,auto){
  let ok=false,detail="",status=0;
  try{
    const x=ROWS.find(r=>r.rawEmail&&r.rawEmail.toLowerCase()===to.toLowerCase());
    const meta=x?{company:x.company||(x.co&&x.co.official)||"",person:x.person||(x.co&&x.co.contact&&x.co.contact.role&&x.co.contact.name)||"",title:x.title||"",note:x.note||""}:{};
    const r=await fetch("/api/send",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({to,subject,text,auto:!!auto,meta})});
    const j=await r.json().catch(()=>({}));
    status=r.status;ok=r.ok;detail=ok?(j.id||""):(j.error||("erreur "+r.status));
    if(status===401){toast("Session expirée : reconnecte-toi.","bad");setTimeout(()=>location.href="/login",1500);}
  }catch(e){detail=e.message;}
  LOG.unshift({at:Date.now(),to,subject,ok,detail});saveLog();renderLog();
  if(ok)loadPipe();
  return {ok,detail,status};
}
function checkForm(){
  const subject=$("subject").value.trim(),text=$("body").value;
  if(!subject){$("sendMsg").textContent="Ajoute un objet.";$("subject").focus();return null;}
  if(!text.trim()){$("sendMsg").textContent="Écris ton message.";$("body").focus();return null;}
  const hhMiss=window.HH&&/\{\s*hh_/i.test(subject+text)?HH.missing():[];
  if(hhMiss.length&&!confirm("Invitation Hack & Hook : complète d'abord les détails de l'événement ("+hhMiss.join(", ")+").\n\nEnvoyer quand même ?")){$("hhBox").open=true;return null;}
  if(/\[[^\]\n]{2,}\]/.test(subject+" "+text)){$("sendMsg").textContent="Complète d'abord les passages entre crochets, par exemple « "+(subject+" "+text).match(/\[[^\]\n]{2,}\]/)[0]+" » : l'anti-spam bloque les messages incomplets.";return null;}
  return {subject,text};
}
$("send").onclick=async()=>{
  const to=$("to").value.trim();
  if(!to){$("sendMsg").textContent="Choisis un destinataire dans la liste.";$("to").focus();return;}
  const f=checkForm();if(!f)return;
  const x=ROWS.find(r=>r.rawEmail===to);
  $("send").disabled=true;$("send").textContent="Envoi…";$("sendMsg").textContent="";
  const r=await sendOne(to,fillVars(f.subject,x),fillVars(f.text,x));fillTo();
  $("sendMsg").textContent=r.ok?("Envoyé ✓ à "+to):("Échec : "+r.detail);
  toast(r.ok?"Message envoyé à "+to+".":"Échec de l'envoi : "+r.detail,r.ok?"ok":"bad");
  $("send").disabled=false;$("send").textContent="Envoyer";
  if(r.ok)$("logCard").scrollIntoView({behavior:"smooth",block:"nearest"});
};

// ---------- Désinscription (réponse STOP) ----------
$("log").onclick=async e=>{
  const b=e.target.closest("[data-unsub]");if(!b)return;
  const email=b.dataset.unsub;
  if(!confirm("Désinscrire "+email+" ?\nPlus aucun message ne pourra lui être envoyé depuis cet outil."))return;
  try{const r=await fetch("/api/unsubscribe",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email})});
    if(r.status===401){location.href="/login";return;}
    if(!r.ok)throw new Error("erreur "+r.status);toast(email+" est désinscrit.","ok");loadConfig();}
  catch(err){toast("Désinscription impossible : "+err.message,"bad");}
};

// ---------- Envoi automatique à toute la liste ----------
let MODE="one",AUTO=false,AUTO_STOP=false,CONFIG={};var PIPE=PIPE||{contacts:[],statuses:{},settings:{}};
function fillVars(t,x){
  const parts=String((x&&(x.person||(x.co&&x.co.contact&&x.co.contact.role&&x.co.contact.name)))||"").trim().split(/\s+/).filter(Boolean);
  const pre=parts[0]||"",nom=parts.slice(1).join(" ");
  if(window.HH&&/\{\s*(hh_\w+|salutation|industrie)\s*\}/i.test(t)){const v=HH.vars(x,parts.join(" "));t=t.replace(/\{\s*(hh_\w+|salutation|industrie)\s*\}/gi,(m,k)=>v[k.toLowerCase()]??m);}
  return t.replace(/\{\s*entreprise\s*\}/gi,(x&&x.company)||"votre société")
    .replace(/( ?)\{\s*pr[ée]nom\s*\}/gi,(m,sp)=>pre?sp+pre:"").replace(/( ?)\{\s*nom\s*\}/gi,(m,sp)=>nom?sp+nom:"")
    .replace(/\{\s*poste\s*\}/gi,(x&&x.title)||"responsable de la sécurité des systèmes d'information");
}
async function loadConfig(){try{CONFIG=await (await fetch("/api/config")).json();}catch{CONFIG={};}loadDeliv();$("logout").classList.toggle("hidden",!CONFIG.auth);renderAuto();
  try{const me=await (await fetch("/api/me")).json();$("who").textContent=me.name||me.user||"";$("who").classList.toggle("hidden",!(me.user||me.name));$("settings").classList.toggle("hidden",!me.admin||!!me.open);$("mypw").classList.toggle("hidden",!me.canChangePassword);$("setup").classList.toggle("hidden",!me.setup);
    if(me.role==="user"){document.body.classList.add("limited");PMODE="registre";[...$("pMode").children].forEach(x=>x.classList.toggle("on",x.dataset.p==="registre"));$("pQBox").classList.remove("hidden");$("pKeys").classList.add("hidden");}}catch{}}
// Contacts à qui l'envoi automatique écrira : vérifiés, email valide, société ni fermée ni introuvable, pas déjà contactés.
function autoPlan(){
  const sent=new Set(LOG.filter(l=>l.ok).map(l=>l.to).concat((PIPE.contacts||[]).map(c=>c.email))),seen=new Set(),inc=$("incWarn").checked;
  const p={go:[],unverified:0,problem:0,warn:0,already:0,noMail:0};
  ROWS.forEach(x=>{
    if(!x.rawEmail){p.noMail++;return;}
    if(seen.has(x.rawEmail))return;seen.add(x.rawEmail);
    const st=state(x);
    if(sent.has(x.rawEmail)||sent.has(x.rawEmail.toLowerCase()))p.already++;
    else if(st==="wait")p.unverified++;
    else if(st==="bad")p.problem++;
    else if(st==="warn"&&!inc)p.warn++;
    else p.go.push(x);
  });
  return p;
}
// Délivrabilité : SPF, DKIM, DMARC, alignement de l'adresse d'envoi (contrôles DNS faits par le serveur, gardés 1 heure).
let DELIV_AT=0;
async function loadDeliv(){
  if(!CONFIG.sendAllowed||Date.now()-DELIV_AT<60000)return;DELIV_AT=Date.now();
  try{const r=await fetch("/api/antispam");if(!r.ok)return;const j=await r.json();const ch=(j.dns&&j.dns.checks)||[];
    if(!ch.length)return;const bad=ch.filter(c=>!c.ok).length;
    $("delivBox").classList.remove("hidden");$("delivBox").querySelector("summary").textContent="Délivrabilité de l'adresse d'envoi"+(j.dns.domain?" ("+j.dns.domain+")":"")+(bad?" — "+bad+" point"+(bad>1?"s":"")+" à corriger":" — OK");
    $("deliv").innerHTML=ch.map(c=>`<div>${c.ok?"✅":"⚠️"} <b>${esc(c.label)}</b> : ${esc(c.detail)}</div>`).join("")
      +(j.paused?`<div style="margin-top:6px">⏸️ Envois en pause : ${esc(j.paused.reason)} <button class="btn ghost small" id="delivResume">Reprendre maintenant</button></div>`:"")
      +`<div style="margin-top:6px">${j.bounces} adresse${j.bounces>1?"s":""} en rebond (plus jamais contactée${j.bounces>1?"s":""}) · ${j.oneClick?"désinscription en un clic active":"désinscription en un clic inactive : indique PUBLIC_URL (adresse https du CRM) dans .env"}</div>`;
    const b=$("delivResume");if(b)b.onclick=async()=>{if(!confirm("Reprendre les envois maintenant ? La pause protège ta réputation d'expéditeur : ne reprends que si la cause est corrigée."))return;await fetch("/api/antispam/resume",{method:"POST"});DELIV_AT=0;loadConfig();};
  }catch{}
}
// Barre du haut : liens vers les étapes visibles, l'étape à l'écran est mise en avant.
(function(){
  const nav=document.getElementById("subnav");if(!nav)return;
  const links=[...nav.querySelectorAll("a")],sec=a=>document.querySelector(a.getAttribute("href"));
  const shown=s=>!!s&&!s.classList.contains("hidden")&&getComputedStyle(s).display!=="none";
  const guide=[...document.querySelectorAll(".guide a[data-need]")];
  const sync=()=>{links.forEach(a=>a.classList.toggle("hidden",!shown(sec(a))));guide.forEach(a=>a.classList.toggle("off",!shown(sec(a))));};
  new MutationObserver(sync).observe(document.querySelector(".wrap"),{attributes:true,subtree:true,attributeFilter:["class"]});
  sync();
  const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting)links.forEach(a=>a.classList.toggle("on",sec(a)===e.target));}),{rootMargin:"-40% 0px -55% 0px"});
  links.forEach(a=>{const s=sec(a);if(s)io.observe(s);});
})();
// Aperçu de la bannière HETIC ajoutée en bas de chaque email (réglages BANNER et BANNER_URL côté serveur).
function bannerPrev(){const b=CONFIG.banner;if(!b||!b.on)return "";
  return `<img src="/hetic-banner.png" width="600" alt="Bannière HETIC" style="display:block;width:100%;max-width:600px;height:auto;margin-top:16px">`;}
function renderAuto(){
  const auto=MODE==="auto";
  [...$("mode").children].forEach(b=>b.classList.toggle("on",b.dataset.m===MODE));
  $("oneBox").classList.toggle("hidden",auto);$("autoBox").classList.toggle("hidden",!auto);
  $("send").classList.toggle("hidden",auto);$("autoStart").classList.toggle("hidden",!auto||AUTO);$("autoStop").classList.toggle("hidden",!AUTO);
  $("autoPreview").classList.toggle("hidden",!auto);
  if(!auto){const x=ROWS.find(r=>r.rawEmail&&r.rawEmail===$("to").value);
    $("autoPreview").innerHTML=x&&($("subject").value||$("body").value)?`<span class="k">Aperçu — à ${esc(x.rawEmail)}</span><b>${esc(fillVars($("subject").value,x))}</b>\n\n${esc(fillVars($("body").value,x))}${bannerPrev()}`:"";
    $("autoPreview").classList.toggle("hidden",!$("autoPreview").innerHTML);return;}
  const p=autoPlan(),n=p.go.length,pl=(k,w)=>k+" "+w+(k>1?"s":"");
  const skipped=[p.already&&pl(p.already,"contact")+" déjà contacté"+(p.already>1?"s":""),p.unverified&&pl(p.unverified,"contact")+" pas encore vérifié"+(p.unverified>1?"s":"")+" — lance la vérification à l'étape 2",
    p.problem&&pl(p.problem,"contact")+" avec un problème (email invalide, société fermée ou introuvable)",p.warn&&pl(p.warn,"contact")+" « à contrôler » (coche la case ci-dessous pour les inclure)",p.noMail&&pl(p.noMail,"contact")+" sans email"].filter(Boolean);
  const mins=Math.ceil(n*(+$("delay").value)/60);
  const q=CONFIG.antispam,left=q?Math.max(0,q.cap-q.today):n;
  $("autoInfo").innerHTML=`<span class="n">${n}</span> message${n>1?"s":""} à envoyer${n>1?" — environ "+mins+" min":""}`+(q?`<div class="k">Anti-spam : ${q.today} / ${q.cap} messages aujourd'hui${q.warmup&&q.cap<q.maxDay?" (montée en charge, jusqu'à "+q.maxDay+")":""} · ${q.maxDomain} au plus par domaine · ${q.minGap} s minimum entre deux envois${q.oneClick?" · désinscription en un clic":""}${n>left?` — <b>${n-left} partiront un autre jour</b>`:""}</div>`:"")+(skipped.length?`<ul>${skipped.map(t=>"<li>Ignoré : "+esc(t)+"</li>").join("")}</ul>`:"");
  if(n>1&&/\{\s*hh_/i.test($("subject").value+$("body").value)){ // invitation Hack & Hook : diversité des messages du lot
    const seen=new Map();p.go.forEach(x=>{const parts=String(x.person||"").trim().split(/\s+/).filter(Boolean);let t=fillVars($("subject").value+"\n"+$("body").value,x);[x.company,...parts].filter(Boolean).forEach(k=>t=t.split(k).join("#"));seen.set(t,(seen.get(t)||0)+1);});
    const same=Math.max(...seen.values());
    $("autoInfo").innerHTML+=`<ul><li>Invitation Hack &amp; Hook : chaque message est différent (nom, poste, entreprise) · ${seen.size} formulation${seen.size>1?"s":""} distincte${seen.size>1?"s":""} sur ${n}${same>1?", au plus "+same+" messages avec la même tournure":""}.</li></ul>`;}
  const w=[];
  if(CONFIG.smtpReady===false)w.push("L'envoi n'est pas configuré (mot de passe manquant dans .env).");
  if(CONFIG.identityOk===false)w.push("Ton identité d'expéditeur est encore celle d'exemple : remplace SENDER_IDENTITY dans .env, puis relance l'outil.");
  const as=CONFIG.antispam;
  if(as&&as.paused)w.push("Envois en pause (anti-spam) jusqu'au "+new Date(as.paused.until).toLocaleString("fr-FR")+" : "+as.paused.reason);
  if(as&&!as.paused&&as.today>=as.cap)w.push("Quota du jour atteint ("+as.cap+" messages) : reprise demain.");
  $("autoWarn").classList.toggle("hidden",!w.length);$("autoWarn").textContent=w.join(" ");
  $("autoStart").disabled=!n||w.length>0;
  $("autoStart").textContent=n?"Lancer l'envoi automatique ("+n+")":"Aucun contact à qui écrire";
  const x=p.go[0];
  $("autoPreview").innerHTML=x&&($("subject").value||$("body").value)?`<span class="k">Aperçu du 1er message — à ${esc(x.rawEmail)}</span><b>${esc(fillVars($("subject").value,x))}</b>\n\n${esc(fillVars($("body").value,x))}${bannerPrev()}`:"";
  $("autoPreview").classList.toggle("hidden",!$("autoPreview").innerHTML);
}
$("mode").onclick=e=>{const b=e.target.closest("[data-m]");if(!b||AUTO)return;MODE=b.dataset.m;$("sendMsg").textContent="";if(MODE==="auto")loadConfig();renderAuto();};
$("incWarn").onchange=renderAuto;$("delay").onchange=renderAuto;
$("subject").addEventListener("input",renderAuto);$("body").addEventListener("input",renderAuto);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
$("autoStart").onclick=async()=>{
  if(AUTO)return;
  const f=checkForm();if(!f)return;
  const targets=autoPlan().go,delay=+$("delay").value;
  if(!targets.length)return;
  if(!confirm("Envoyer ce message à "+targets.length+" contact"+(targets.length>1?"s":"")+" ?\n\nObjet : "+f.subject+"\nRythme : 1 message toutes les "+delay+" secondes.\n\nTu peux arrêter à tout moment avec le bouton « Arrêter »."))return;
  AUTO=true;AUTO_STOP=false;renderAuto();$("autoProg").classList.remove("hidden");$("autoBar").style.width="0";$("autoStop").disabled=false;
  ["subject","body","incWarn","delay"].forEach(id=>$(id).disabled=true);
  let ok=0,ko=0,streak=0,why="";
  for(let k=0;k<targets.length;k++){
    if(AUTO_STOP){why="arrêté";break;}
    const x=targets[k];
    $("sendMsg").textContent="Envoi "+(k+1)+" / "+targets.length+" — "+x.rawEmail+"…";
    let r=await sendOne(x.rawEmail,fillVars(f.subject,x),fillVars(f.text,x),true);
    if(r.status===429&&!AUTO_STOP){ // limite de débit du serveur : on patiente une minute puis on réessaie une fois
      for(let s=60;s>0&&!AUTO_STOP;s--){$("sendMsg").textContent="Limite de débit atteinte — reprise dans "+s+" s…";await wait(1000);}
      if(!AUTO_STOP)r=await sendOne(x.rawEmail,fillVars(f.subject,x),fillVars(f.text,x),true);
    }
    if(r.status===401){why="arrêté : session expirée";break;}
    if(r.ok){ok++;streak=0;}else if(r.status===409){ko++;}else{ko++;streak++;} // 409 = déjà contacté, rebond ou quota du domaine : ignoré, pas une panne
    $("autoBar").style.width=Math.round((k+1)/targets.length*100)+"%";
    if(!r.ok&&(r.status===400||r.status===422||r.status===423||/Connexion refusée/.test(r.detail))){why="arrêté : "+r.detail;break;} // configuration, anti-spam (contenu, quota du jour, pause) : inutile de continuer
    if(streak>=3){why="arrêté après 3 échecs de suite";break;}
    if(k<targets.length-1)for(let s=delay;s>0&&!AUTO_STOP;s--){$("sendMsg").textContent=ok+" envoyé"+(ok>1?"s":"")+(ko?", "+ko+" échec"+(ko>1?"s":""):"")+" — prochain message dans "+s+" s…";await wait(1000);}
  }
  AUTO=false;["subject","body","incWarn","delay"].forEach(id=>$(id).disabled=false);
  const msg=(why?"Envoi automatique "+why:"Envoi automatique terminé")+" — "+ok+" envoyé"+(ok>1?"s":"")+(ko?", "+ko+" échec"+(ko>1?"s":""):"")+".";
  $("sendMsg").textContent=msg;toast(msg,ko||why.startsWith("arrêté :")?"bad":"ok");
  fillTo();renderAuto();
};
$("autoStop").onclick=()=>{AUTO_STOP=true;$("autoStop").disabled=true;$("sendMsg").textContent="Arrêt en cours…";};
window.addEventListener("beforeunload",e=>{if(AUTO){e.preventDefault();e.returnValue="";}});
loadConfig();

// ================= Prospection RSSI =================
let PROS=[],PMODE="registre",PPAGE=1,PPAGES=1,PBUSY=false,PLAST=null;const PSEL=new Set(),POPEN=new Set();
const EFF_RANK={NN:0,"00":0,"01":1,"02":2,"03":3,"11":4,"12":5,"21":6,"22":7,"31":8,"32":9,"41":10,"42":11,"51":12,"52":13,"53":14};
const pct=(v,d=0)=>{if(v==null)return "";const a=Math.abs(v*100).toFixed(d);return (+a===0?"":v>0?"+":"−")+a.replace(".",",")+" %";};
const GROW={forte:["b-ok","↑"],hausse:["b-ok","↗"],stable:["b-wait","→"],baisse:["b-warn","↘"],"forte-baisse":["b-bad","↓"],inconnu:["b-wait","?"]};
const eurS=v=>v==null?"—":(v<0?"−":"")+fmtEur(Math.abs(v));
// Petit graphique en barres du chiffre d'affaires (et résultat net) par année.
function finChart(ys){
  const w=Math.max(160,ys.length*56),h=92,max=Math.max(...ys.map(y=>Math.abs(y.ca||0)),1),bw=26;
  return `<svg class="finchart" viewBox="0 0 ${w} ${h+30}" width="${w}" height="${h+30}" role="img" aria-label="Chiffre d'affaires par année">${ys.map((y,i)=>{
    const x=i*56+14,bh=Math.max(2,Math.round((y.ca||0)/max*h)),neg=y.resultat!=null&&y.resultat<0;
    return `<rect x="${x}" y="${h-bh+6}" width="${bw}" height="${bh}" rx="3" fill="${i===ys.length-1?"var(--brand)":"var(--line-2,#c9d2e3)"}"><title>${y.year} : CA ${fmtEur(y.ca)}, résultat ${eurS(y.resultat)}</title></rect>
      <text x="${x+bw/2}" y="${h+20}" text-anchor="middle" font-size="10" fill="var(--muted)">${y.year}</text>
      <circle cx="${x+bw/2}" cy="${h+27}" r="2.5" fill="${y.resultat==null?"var(--muted)":neg?"var(--bad)":"var(--ok)"}"><title>résultat ${eurS(y.resultat)}</title></circle>`;}).join("")}</svg>`;
}
function finBlock(p){
  const f=p.fin;
  if(!f||!f.years||!f.years.length)return `<span class="k">${f===null?"Comptes détaillés indisponibles pour l'instant.":"Comptes non publiés (société dispensée ou confidentialité des comptes)."}</span>`;
  const ys=f.years,l=ys[ys.length-1];
  let h=`<div class="growbox g-${f.level}"><b>${GROW[f.level][1]} ${esc(f.label)}</b> <span>${f.cagr!=null?pct(f.cagr,1)+" par an en moyenne sur "+f.span+" ans":f.g1!=null?pct(f.g1,1)+" sur un an":"une seule année publiée"}${f.cagr!=null&&f.g1!=null?" · dernière année "+pct(f.g1,1):""}</span></div>`;
  h+=finChart(ys);
  h+=`<table class="fintab"><thead><tr><th></th>${ys.map(y=>"<th>"+y.year+"</th>").join("")}</tr></thead><tbody>
    <tr><td>Chiffre d'affaires</td>${ys.map(y=>"<td>"+eurS(y.ca)+"</td>").join("")}</tr>
    <tr><td>Évolution</td>${ys.map((y,i)=>{const pv=ys[i-1];const g=pv&&pv.ca>0&&y.ca!=null?y.ca/pv.ca-1:null;return `<td class="${g==null?"":g>=0?"up":"down"}">${g==null?"—":pct(g)}</td>`;}).join("")}</tr>
    <tr><td>Résultat net</td>${ys.map(y=>`<td class="${y.resultat==null?"":y.resultat>=0?"up":"down"}">${eurS(y.resultat)}</td>`).join("")}</tr>
    <tr><td>EBE</td>${ys.map(y=>"<td>"+eurS(y.ebe)+"</td>").join("")}</tr>
    <tr><td>Marge d'EBE</td>${ys.map(y=>"<td>"+(y.margeEbe==null?"—":y.margeEbe.toFixed(1).replace(".",",")+" %")+"</td>").join("")}</tr>
  </tbody></table>`;
  const fx=v=>v==null?"":v.toFixed(1).replace(".",",");
  h+=kv("Rentabilité :",f.profitYears?f.profitable+" exercice"+(f.profitable>1?"s":"")+" bénéficiaire"+(f.profitable>1?"s":"")+" sur "+f.profitYears+(f.resTrend>0?", résultat en hausse":f.resTrend<0?", résultat en baisse":""):"")
    +kv("Autonomie financière :",l.autonomie==null?"":fx(l.autonomie)+" % des ressources sont des fonds propres"+(l.autonomie>=30?" (solide)":l.autonomie<15?" (faible)":""))
    +kv("Délai de paiement clients :",l.clients==null?"":Math.round(l.clients)+" jours");
  return h+`<span class="k">Source : comptes annuels déposés (ratios BCE / INPI, data.economie.gouv.fr).</span>`;
}
function infoBlock(p){
  const i=p.info||{},yn=v=>v?"oui":"non";
  const age=p.created?Math.floor((Date.now()-new Date(p.created))/31557600000):null;
  return kv("Forme juridique :",i.forme)+kv("Âge :",age==null?"":age+" an"+(age>1?"s":"")+" (créée le "+frD(p.created)+")")
    +kv("Effectif :",p.effectif+(i.effYear?" (déclaré en "+i.effYear+")":""))+kv("Établissements :",p.etabs?p.etabs+" ouvert"+(p.etabs>1?"s":"")+(i.etabsTotal>p.etabs?" sur "+i.etabsTotal+" au total":""):"")
    +kv("Rattachée à un OPCO :",i.opco?"oui (peut faire financer l'alternance)":"non renseigné")
    +kv("Organisme de formation :",i.formation?"oui"+(i.qualiopi?", certifié Qualiopi":""):"non")
    +kv("Convention collective (IDCC) :",(i.idcc||[]).join(", "))
    +kv("Index égalité femmes-hommes publié :",yn(i.egapro))+kv("Bilan carbone publié :",yn(i.ges))
    +(i.ess?kv("Économie sociale et solidaire :","oui"):"")+(i.mission?kv("Société à mission :","oui"):"")
    +kv("N° TVA :",i.tva);
}
// Offres d'alternance : France Travail + sites d'emploi (sans doublon de titre).
function altCount(p){
  const t=new Set();(p.offers||[]).forEach(o=>t.add(normT(o.title)));
  ((p.jobs&&p.jobs.offers)||[]).filter(o=>o.kind==="alternance").forEach(o=>t.add(normT(o.title)));
  return t.size;
}
const normT=s=>String(s||"").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/\b(h\/f|f\/h|m\/f|f\/m\/d|f\/m|h\/f\/x)\b|[^a-z0-9]+/g," ").trim();
function locBlock(p){
  const L=p.loc||{},nr=L.nearest,pt=nr&&nr.lat!=null?nr:L.lat!=null?L:null;
  let h=kv("Siège :",L.address||p.address)+kv("Département :",L.dep?L.dep+(L.depName?" · "+L.depName:""):"")+kv("Région :",L.region);
  if(L.zone)h+=kv("Dans la zone ("+L.zone.label+") :",L.zone.count?L.zone.count+" établissement"+(L.zone.count>1?"s":"")+(L.zone.cities.length?" à "+L.zone.cities.join(", "):"")+(L.zone.hqIn?" (dont le siège)":""):"");
  if(nr)h+=kv("Établissement le plus proche :",(nr.address||nr.city)+" — "+String(nr.km).replace(".",",")+" km de "+nr.from+(nr.hq?" (siège)":""))+(L.localSites>1?kv("Établissements dans la zone :",String(L.localSites)):"");
  if(pt){
    const d=.012,bb=[pt.lon-d*1.6,pt.lat-d,pt.lon+d*1.6,pt.lat+d].map(x=>x.toFixed(5)).join(",");
    h+=`<iframe class="minimap" loading="lazy" title="Carte" src="https://www.openstreetmap.org/export/embed.html?bbox=${bb}&layer=mapnik&marker=${pt.lat},${pt.lon}"></iframe>
      <div class="links">${lk("https://www.google.com/maps/search/?api=1&query="+pt.lat+","+pt.lon,"Google Maps")}${lk("https://www.openstreetmap.org/?mlat="+pt.lat+"&mlon="+pt.lon+"#map=15/"+pt.lat+"/"+pt.lon,"OpenStreetMap")}</div>`;
  }else h+='<span class="k">Coordonnées non publiées.</span>';
  return h;
}
function jobsBlock(p){
  const j=p.jobs;
  if(p.jobsBusy)return '<div class="jobs"><span class="spin"></span> Scan des sites d\'emploi en cours…</div>';
  if(!j)return `<div class="jobs"><button class="btn small" data-act="jobs">Scanner les offres sur les sites d'emploi</button> <span class="k">LinkedIn, Indeed, Welcome to the Jungle, Hellowork, La Bonne Alternance, Apec, JobTeaser…</span></div>`;
  if(j.error&&!(j.offers||[]).length)return `<div class="jobs"><span style="color:var(--bad)">${esc(cap(j.error))}</span></div>`;
  const KIND={alternance:"b-ok",stage:"b-wait",emploi:"b-wait"};
  let h=`<div class="jobs"><span class="k">Sites d'emploi (${esc(j.provider||"recherche web")}) : ${j.alternance} offre${j.alternance>1?"s":""} d'alternance, ${(j.offers||[]).length} au total</span>`;
  h+=(j.offers||[]).map(o=>`<span class="offer"><a href="${esc(safeUrl(o.url))}" target="_blank" rel="noopener noreferrer">${esc(o.title)}</a> ${B(KIND[o.kind]||"b-wait",esc(o.kind))}${metierOf(o.title)?" "+B("b-ok",esc(metierOf(o.title))):""}<br><span class="k">${esc([o.site,o.place].filter(Boolean).join(" · "))}</span></span>`).join("");
  if((j.pages||[]).length)h+=`<span class="k">Pages carrière de la société :</span><div class="links">${j.pages.map(x=>lk(x.url,x.site)).join("")}</div>`;
  return h+`<div class="links"><button class="btn ghost small" data-act="jobs">Relancer le scan</button></div></div>`;
}
// Projets : fusions, rachats, nouveaux établissements (BODACC) et actualités web.
const EVB={fusion:"b-ok",rachat:"b-ok",etablissement:"b-ok",capital:"b-wait",transfert:"b-wait"};
function recentEv(p){const lim=Date.now()-2*31557600000;return ((p.bodacc&&p.bodacc.events)||[]).filter(e=>["fusion","rachat","etablissement"].includes(e.type)&&!/op[ée]ration interne/.test(e.detail)&&new Date(e.date)>=lim);}
function webProj(p){return ((p.proj&&p.proj.news)||[]).filter(n=>n.inTitle&&n.types.some(t=>t.id!=="recrutement"));}
function projBlock(p){
  const ev=(p.bodacc&&p.bodacc.events)||[];
  let h='<span class="k">Annonces légales (BODACC, 5 dernières années) :</span>';
  h+=p.bodacc&&p.bodacc.error?'<span class="k">BODACC indisponible pour le moment.</span>':ev.length?ev.map(e=>`<span class="ev">${frD(e.date)} ${B(EVB[e.type]||"b-wait",esc(e.label))} ${esc(e.detail||"")}</span>`).join(""):'<span class="ev k">Aucune fusion, rachat, création d\'établissement ni augmentation de capital publiée.</span>';
  h+=`<div class="links">${lk("https://www.bodacc.fr/pages/annonces-commerciales/?q.registre="+p.siren,"Toutes les annonces BODACC")}</div>`;
  const j=p.proj;
  if(p.projBusy)return h+'<div class="jobs"><span class="spin"></span> Recherche des projets et certifications sur le web…</div>';
  if(!j)return h+`<div class="jobs"><button class="btn small" data-act="proj">Chercher projets et certifications sur le web</button> <span class="k">rachats, nouveaux sites, investissements, ISO 27001, HDS, SecNumCloud… (2 recherches web)</span></div>`;
  if(j.error&&!(j.news||[]).length&&!(j.certs||[]).length)return h+`<div class="jobs"><span style="color:var(--bad)">${esc(cap(j.error))}</span></div>`;
  h+=`<div class="jobs"><span class="k">Actualités web (${esc(j.provider||"recherche web")}), à vérifier :</span>`;
  h+=(j.news||[]).length?j.news.map(n=>`<span class="offer"><a href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a> ${n.types.map(t=>B(n.inTitle?"b-ok":"b-wait",esc(t.label))).join(" ")}<br><span class="k">${esc([n.site,n.year].filter(Boolean).join(" · "))}</span></span>`).join(""):'<span class="k">Aucun projet trouvé dans l\'actualité récente.</span>';
  return h+`<div class="links"><button class="btn ghost small" data-act="proj">Relancer</button></div></div>`;
}
const LVL={oblig:["b-bad","Obligatoire"],probable:["b-warn","Concernée"],possible:["b-wait","Sous conditions"],indirect:["b-wait","Indirect"]};
function confBlock(p){
  const c=p.compliance||[];
  let h=c.length?c.map(x=>`<span class="conf">${B(LVL[x.level][0],LVL[x.level][1])} <b>${esc(x.label)}</b><span class="k">${esc(x.why)}${x.more?" — "+esc(x.more):""}</span></span>`).join(""):'<span class="k">Aucune réglementation cyber sectorielle repérée pour cette activité (le RGPD s\'applique à toutes).</span>';
  h+='<span class="k" style="margin-top:6px;display:block">Déduit de l\'activité, de l\'effectif et du chiffre d\'affaires : indicatif.</span>';
  const ce=(p.proj&&p.proj.certs)||[];
  h+='<span class="k" style="margin-top:6px;display:block">Certifications et référentiels cités sur le web :</span>';
  h+=p.proj?(ce.length?ce.map(x=>`<span class="conf">${B("b-ok",esc(x.name))} <a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.site)}</a><span class="k">${esc(x.snippet)}</span></span>`).join(""):'<span class="k">Aucune certification citée dans les résultats.</span>'):'<span class="k">Lance « Chercher projets et certifications sur le web » dans le bloc Projets.</span>';
  h+=`<div class="links">${lk("https://esante.gouv.fr/offres-services/hds/liste-des-hebergeurs-certifies","Liste HDS")}${lk("https://cyber.gouv.fr/produits-services-qualifies","Qualifications ANSSI (SecNumCloud, PASSI)")}${lk("https://monespacenis2.cyber.gouv.fr/","MonEspaceNIS2")}</div>`;
  return h;
}
async function pProj(p,quiet){
  p.projBusy=true;pPaint(p);
  try{p.proj=await pPost("/api/prospects/projects",{name:p.name,sigle:p.sigle});}
  catch(e){if(!quiet)toast(p.name+" : "+e.message,"bad");p.proj={error:e.message,news:[],certs:[]};}
  p.projBusy=false;pPaint(p);
}
async function pJobs(p,quiet){
  p.jobsBusy=true;pPaint(p);
  try{p.jobs=await pPost("/api/prospects/jobs",{name:p.name,sigle:p.sigle,keywords:$("pKw").value});}
  catch(e){if(!quiet)toast(p.name+" : "+e.message,"bad");p.jobs={error:e.message,offers:[],pages:[],alternance:0};}
  p.jobsBusy=false;pPaint(p);
}
const fmtEur=v=>v==null?"CA non publié":v>=1e9?(v/1e9).toFixed(1).replace(".",",")+" Md€":v>=1e6?Math.round(v/1e6)+" M€":Math.round(v/1e3)+" k€";
const frD=d=>d?String(d).slice(0,10).split("-").reverse().join("/"):"";
const pBy=s=>PROS.find(p=>p.siren===s);
// Nom lisible pour les emails : « SOCIETE GENERALE (SG) » → « Societe Generale », « BNP PARIBAS » → « BNP Paribas ».
function niceName(n){
  const c=String(n||"").replace(/\(.*?\)/g," ").replace(/\s+/g," ").trim();
  if(c!==c.toUpperCase())return c;
  return c.toLowerCase().split(" ").map((w,k)=>/^(de|du|des|la|le|les|et|en|sur|d'|l')$/.test(w)&&k?w:w.length<=3&&!/[aeiouy]/.test(w.slice(1))?w.toUpperCase():/^[dl]'./.test(w)&&k?w.slice(0,2)+w.charAt(2).toUpperCase()+w.slice(3):w.replace(/(^|[-'])\p{L}/gu,m=>m.toUpperCase())).join(" ");
}
async function pPost(url,body){
  const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  if(r.status===401){location.href="/login";throw new Error("session expirée");}
  const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||("erreur "+r.status));return j;
}
// Contact retenu pour une société : celui coché dans la liste, ou celui saisi à la main.
function pContact(p){
  if(p.pick==="manual")return p.manual&&p.manual.email?p.manual:null;
  return p.rssi&&p.rssi.contacts&&p.rssi.contacts[p.pick]||null;
}
function pScore(p){
  const parts=[];let s=0;const add=(n,t)=>{if(n){s+=n;parts.push([n,t]);}};
  if(p.procedure&&(p.procedure.recent||p.procedure.liquidation))return {s:0,excluded:true,parts:[[0,"Procédure collective récente : "+p.procedure.nature+" ("+frD(p.procedure.date)+")"]]};
  const ca=p.ca;add(ca>=1e9?25:ca>=25e7?20:ca>=5e7?15:ca>=1e7?10:ca>=2e6?5:0,"Chiffre d'affaires "+fmtEur(ca)+(p.caYear?" ("+p.caYear+")":""));
  const r=EFF_RANK[p.effCode]||0;add(r>=12?15:r>=10?12:r>=8?9:r>=6?5:r>=5?2:0,"Effectif : "+p.effectif);
  const nAlt=altCount(p);
  if(nAlt)add(nAlt>=3?25:20,nAlt+" offre"+(nAlt>1?"s":"")+" d'alternance publiée"+(nAlt>1?"s":"")+(p.jobs&&p.jobs.alternance?" (sites d'emploi"+(p.offers&&p.offers.length?" + France Travail":"")+")":""));
  else if(p.jobs&&p.jobs.offers&&p.jobs.offers.length)add(8,p.jobs.offers.length+" offre"+(p.jobs.offers.length>1?"s":"")+" (stage ou emploi) en ligne : la société recrute");
  const lv=id=>((p.compliance||[]).find(x=>x.id===id)||{}).level;
  if(lv("nis2")==="oblig")add(10,"NIS2 : entité essentielle (obligations de cybersécurité)");else if(lv("nis2")==="probable")add(8,"NIS2 : entité importante");else if(!p.compliance&&p.nis2)add(10,"Secteur concerné par la directive NIS2");
  const selM=metierBy($("pMetier").value);
  if(selM){const lb=selM.label.replace(/ \(.*\)$/,"").split(",")[0],n=(p.offers||[]).concat((p.jobs&&p.jobs.offers)||[]).filter(o=>metierOf(o.title)===lb).length;if(n)add(5,n+" offre"+(n>1?"s":"")+" pour le métier recherché ("+lb+")");}
  if(lv("dora")==="oblig")add(5,"Soumise à DORA (résilience numérique du secteur financier)");
  const re=recentEv(p),wp=webProj(p);
  if(re.length||wp.length)add(5,"Projet récent ("+[...new Set(re.map(e=>e.label).concat(wp.flatMap(n=>n.types.map(t=>t.label))))].slice(0,3).join(", ")+") : intégration des systèmes, besoins cyber");
  const gr=p.fin&&p.fin.g!=null?p.fin:null;
  if(gr)add({forte:10,hausse:6,stable:2}[gr.level]||0,gr.label+" ("+pct(gr.g,1)+(gr.cagr!=null?" par an sur "+gr.span+" ans":" sur un an")+")");
  else if(p.growth>0)add(5,"Chiffre d'affaires en hausse ("+pct(p.growth)+")");
  if(gr&&gr.profitYears>=2&&gr.profitable===gr.profitYears)add(5,"Bénéficiaire chaque année ("+gr.profitYears+" exercices)");
  else if(p.resultat>0)add(5,"Société rentable (résultat positif)");
  const c=pContact(p);
  if(c)add(c.kind==="rssi"?15:c.kind==="manuel"?12:c.kind==="it"?8:4,c.kind==="rssi"?"RSSI identifié":c.kind==="manuel"?"Contact saisi à la main":c.kind==="it"?"Responsable informatique identifié":"Contact identifié");
  return {s:Math.min(100,s),parts};
}
const pState=p=>{const sc=pScore(p);return sc.excluded?"bad":sc.s>=60?"ok":sc.s>=35?"warn":"wait";};
function pTags(p){
  const sc=pScore(p),t=[];
  t.push(B(sc.excluded?"b-bad":sc.s>=60?"b-ok":sc.s>=35?"b-warn":"b-wait",sc.excluded?"À écarter":'Score <span class="score">'+sc.s+"</span>"));
  if(p.jobsBusy)t.push('<span class="spin"></span>');
  else if(altCount(p))t.push(B("b-ok","Recrute en alternance ("+altCount(p)+")"));
  else if(p.jobs)t.push(B(p.jobs.offers&&p.jobs.offers.length?"b-warn":"b-wait",p.jobs.offers&&p.jobs.offers.length?"Recrute (hors alternance)":"Aucune offre trouvée"));
  if(p.fin&&p.fin.g!=null)t.push(B(GROW[p.fin.level][0],GROW[p.fin.level][1]+" "+esc(p.fin.label)+" "+pct(p.fin.g)+(p.fin.cagr!=null?"/an":"")));
  if(p.industry)t.push(B("b-wait","🏭 "+esc(p.industry)));
  (p.compliance||[]).filter(x=>x.level==="oblig"||x.level==="probable").forEach(x=>t.push(B(x.level==="oblig"?"b-warn":"b-wait",esc(x.label.replace(/ \(.*\)$/,"")))));
  if(!p.compliance&&p.nis2)t.push(B("b-wait","NIS2"));
  if(p.projBusy)t.push('<span class="spin"></span>');
  else{const re=recentEv(p),wp=webProj(p);if(re.some(e=>e.type!=="etablissement")||wp.some(n=>n.types.some(x=>x.id==="fusion"||x.id==="acquisition")))t.push(B("b-ok","Fusion ou rachat récent"));else if(re.length||wp.length)t.push(B("b-ok","En expansion"));}
  if(p.procedure&&p.procedure.recent&&!sc.excluded)t.push(B("b-warn","Procédure collective"));
  const c=pContact(p);
  if(p.rssiBusy)t.push('<span class="spin"></span>');
  else if(c)t.push(B(c.kind==="rssi"?"b-ok":"b-warn",esc(c.kind==="rssi"?"RSSI trouvé":c.kind==="manuel"?"Contact saisi":"Contact : "+(c.position||"poste inconnu"))));
  else if(p.rssi)t.push(B("b-wait","RSSI à trouver"));
  return t.join("");
}
function pMore(p){
  const sc=pScore(p),b=[];
  b.push(`<div class="blk"><h4>Société</h4><div>${kv("SIREN :",p.siren.replace(/(\d{3})(\d{3})(\d{3})/,"$1 $2 $3"))+kv("Siège :",p.address)+kv("Activité (NAF) :",p.naf)+kv("Catégorie :",p.categorie)+kv("Créée le",frD(p.created))+kv("Établissements ouverts :",p.etabs?String(p.etabs):"")
    +kv("Chiffre d'affaires :",p.ca==null?"":fmtEur(p.ca)+(p.caYear?" ("+p.caYear+")":""))+kv("Résultat net :",p.resultat==null?"":fmtEur(p.resultat))+kv("Évolution du CA :",p.growth==null?"":(p.growth>0?"+":"")+Math.round(p.growth*100)+" %")
    +kv("Dirigeants :",(p.leaders||[]).map(l=>l.name+(l.role?" ("+l.role+")":"")).join(", "))
    +kv("BODACC :",p.procedure&&p.procedure.nature?p.procedure.nature+" ("+frD(p.procedure.date)+")":p.procedure&&p.procedure.none?"aucune procédure collective publiée":"")
    }<div class="links">${lk("https://www.pappers.fr/entreprise/"+p.siren,"Pappers")}${lk("https://annuaire-entreprises.data.gouv.fr/entreprise/"+p.siren,"Annuaire officiel")}</div></div></div>`);
  b.push(`<div class="blk wide"><h4>Chiffres clés et croissance</h4><div>${finBlock(p)}</div></div>`);
  b.push(`<div class="blk"><h4>Informations clés</h4><div>${infoBlock(p)}</div></div>`);
  b.push(`<div class="blk"><h4>Localisation</h4><div>${locBlock(p)}</div></div>`);
  b.push(`<div class="blk"><h4>Projets : fusions, rachats, agrandissements</h4><div>${projBlock(p)}</div></div>`);
  b.push(`<div class="blk"><h4>Conformité et certifications</h4><div>${confBlock(p)}</div></div>`);
  const jl=p.jobLinks||{};
  b.push(`<div class="blk adm"><h4>Recrutement en alternance</h4><div>${p.offers&&p.offers.length?p.offers.map(o=>{const mt=metierOf(o.title);return `<span class="offer"><a href="${esc(safeUrl(o.url))}" target="_blank" rel="noopener noreferrer">${esc(o.title)}</a>${mt?" "+B("b-ok",esc(mt)):""}<br><span class="k">${esc([o.source||"France Travail",o.contrat,o.place,frD(o.date)].filter(Boolean).join(" · "))}</span></span>`;}).join("")
    :p.offers?'<span class="k">Aucune offre trouvée pour tes mots-clés.</span>':""}
    ${jobsBlock(p)}
    <span class="k">Rechercher soi-même :</span><div class="links">${lk(jl.francetravail||"#","France Travail")}${lk(jl.indeed||"#","Indeed")}${lk(jl.wttj||"#","Welcome to the Jungle")}${lk(jl.linkedin||"#","LinkedIn Jobs")}</div></div></div>`);
  const r=p.rssi,m=p.manual||{};
  let ct="";
  if(p.rssiBusy)ct='<span class="spin"></span> Recherche en cours…';
  else if(!r)ct=`<span class="k">Pas encore cherché.</span><div class="links"><button class="btn small" data-act="rssi">Trouver le RSSI</button></div>`;
  else{
    ct+=r.domain?kv("Domaine email :",r.domain+" ("+r.domainSource+")")+kv("Format des adresses :",r.pattern):"";
    if(r.hunter&&r.hunter!=="non configuré")ct+=`<span style="color:var(--bad)">${esc(cap(r.hunter))}</span><br>`;
    ct+=(r.contacts||[]).map((c,k)=>`<label class="ct ${p.pick===k?"on":""}"><input type="radio" name="pk-${p.siren}" data-act="pick" data-k="${k}" ${p.pick===k?"checked":""}><span><b>${esc(c.name||"Nom inconnu")}</b> — ${esc(c.position||"poste non publié")}<br><span class="pill">${esc(c.email)}</span> <span class="k">· confiance ${c.confidence}/100${c.verified?" · vérifiée":""} · ${esc(c.source)}</span>${c.linkedin?" · "+lk(c.linkedin,"LinkedIn"):""}</span></label>`).join("");
    ct+=(r.notes||[]).map(n=>`<span class="k">${esc(cap(n))}</span><br>`).join("");
    ct+=`<div class="mini"><input data-f="first" placeholder="Prénom du RSSI" value="${esc(m.first||"")}"><input data-f="last" placeholder="Nom" value="${esc(m.last||"")}"><input class="full" data-f="position" placeholder="Poste (ex. RSSI)" value="${esc(m.position||"RSSI")}"><input class="full" data-f="domain" placeholder="Domaine email (ex. societe.fr)" title="Domaine des adresses email de la société : corrige-le s'il est faux" value="${esc(m.domain||r.domain||"")}"></div>
      <div class="links"><button class="btn ghost small" data-act="gen">Générer son email</button>${lk(r.links.linkedin,"Chercher le RSSI sur LinkedIn")}${lk(r.links.google,"Google")}</div>`;
    if(m.email)ct+=`<label class="ct ${p.pick==="manual"?"on":""}" style="margin-top:8px"><input type="radio" name="pk-${p.siren}" data-act="pick" data-k="manual" ${p.pick==="manual"?"checked":""}><span><b>${esc(m.name)}</b> — ${esc(m.position)}<br><span class="pill">${esc(m.email)}</span><br><span class="k">${esc(cap(m.note||""))}${m.candidates&&m.candidates.length>1?" · autres formats possibles : "+esc(m.candidates.slice(1,4).join(", ")):""}</span></span></label>`;
  }
  b.push(`<div class="blk"><h4>Contact RSSI</h4><div>${ct}</div></div>`);
  b.push(`<div class="blk"><h4>Score de qualification : ${sc.s}/100</h4><div>${sc.parts.map(([n,t])=>`<span class="k">${n?"+"+n:"✕"}</span> ${esc(t)}<br>`).join("")||'<span class="k">Aucun critère rempli.</span>'}</div></div>`);
  return b.join("");
}
function pItem(p){
  const L=p.loc||{},nr=L.nearest;
  const z=L.zone&&!L.zone.hqIn&&L.zone.cities.length?" · présente à "+L.zone.cities.slice(0,2).join(", ")+(L.zone.count>2?"…":""):"";
  const where=nr?"📍 "+(nr.city||p.city)+" à "+String(nr.km).replace(".",",")+" km de "+nr.from:(p.city?"📍 Siège : "+p.city+(L.dep?" ("+L.dep+")":"")+z:"");
  const sub=[where,p.effectif,fmtEur(p.ca)+(p.caYear?" ("+p.caYear+")":"")].filter(Boolean).map(esc).join("  ·  ");
  return `<div class="item s-${pState(p)} ${POPEN.has(p.siren)?"open":""}" data-s="${p.siren}">
    <div class="item-main">
      <input type="checkbox" class="pchk" data-act="sel" ${PSEL.has(p.siren)?"checked":""} aria-label="Sélectionner">
      <div class="who"><div class="name">${esc(p.name)}</div><div class="sub">${sub}</div></div>
      <div class="tags">${pTags(p)}</div>
      <div class="acts">${p.rssi||p.rssiBusy?"":`<button class="btn ghost small" data-act="rssi">Trouver le RSSI</button>`}<button class="chev" data-act="toggle" aria-label="Détails">▾</button></div>
    </div>
    <div class="item-more">${POPEN.has(p.siren)?pMore(p):""}</div></div>`;
}
function pShown(){
  const hide=$("pHide").checked,sort=$("pSort").value;
  const ind=$("pInd").value,list=PROS.filter(p=>(!hide||!pScore(p).excluded)&&(!ind||(p.industry||"Autre")===ind));
  const k={score:p=>-pScore(p).s,ca:p=>-(p.ca||0),growth:p=>-(p.fin&&p.fin.g!=null?p.fin.g:p.growth!=null?p.growth:-9),eff:p=>-(EFF_RANK[p.effCode]||0),name:p=>p.name}[sort];
  return list.sort((a,b)=>{const x=k(a),y=k(b);return typeof x==="string"?x.localeCompare(y):x-y;});
}
function pRender(){
  const cnt={};PROS.forEach(p=>{const k=p.industry||"Autre";cnt[k]=(cnt[k]||0)+1;});
  const iv=cnt[$("pInd").value]?$("pInd").value:"";
  $("pInd").innerHTML='<option value="">Toutes les industries ('+PROS.length+")</option>"+Object.entries(cnt).sort((a,b)=>b[1]-a[1]).map(([k,n])=>`<option value="${esc(k)}">${esc(k)} (${n})</option>`).join("");$("pInd").value=iv;
  const shown=pShown(),nSel=[...PSEL].filter(s=>pBy(s)).length,excl=PROS.filter(p=>pScore(p).excluded).length;
  $("pList").innerHTML=PROS.length?(shown.length?shown.map(pItem).join(""):'<div class="empty">Toutes les sociétés trouvées sont à écarter (procédure collective).</div>'):"";
  $("pTools").classList.toggle("hidden",!PROS.length);
  $("pCount").classList.toggle("hidden",!PROS.length);
  $("pCount").textContent=PROS.length+" société"+(PROS.length>1?"s":"")+(excl?" · "+excl+" à écarter":"");
  $("pFind").textContent="Trouver les RSSI"+(nSel?" ("+nSel+")":"");$("pFind").disabled=!nSel||PBUSY;
  $("pJobsAll").textContent="Scanner les offres"+(nSel?" ("+nSel+")":"");$("pJobsAll").disabled=!nSel||JBUSY;
  $("pProjAll").textContent="Projets et certifications"+(nSel?" ("+nSel+")":"");$("pProjAll").disabled=!nSel||JBUSY;
  $("pAdd").textContent="Ajouter et vérifier"+(nSel?" ("+nSel+")":"");$("pAdd").disabled=!nSel;
  $("pAll").checked=shown.length>0&&shown.every(p=>PSEL.has(p.siren));
  $("pMoreRow").classList.toggle("hidden",PMODE!=="registre"||PPAGE>=PPAGES||!PROS.length);
}
function pPaint(p){const el=$("pList").querySelector('.item[data-s="'+p.siren+'"]');if(el){const t=document.createElement("template");t.innerHTML=pItem(p).trim();el.replaceWith(t.content.firstElementChild);}}
function pKeys(){
  const w=[];
  if(CONFIG.webReady===false&&CONFIG.ftReady===false)w.push("<b>Recherche des entreprises qui recrutent désactivée.</b> Les offres LinkedIn sont trouvées par le moteur de recherche : ajoute <code>TAVILY_API_KEY</code> (gratuit sur app.tavily.com).");
  if(CONFIG.webReady===false)w.push("<b>Recherche automatique des noms de RSSI désactivée.</b> Ajoute une clé <code>TAVILY_API_KEY</code> (app.tavily.com : 1 000 recherches gratuites par mois, sans carte bancaire), ou <code>SERPER_API_KEY</code> / <code>BRAVE_API_KEY</code>. L'outil trouve alors le nom du RSSI dans les profils LinkedIn publics, construit son email, et scanne les offres d'alternance sur les sites d'emploi.");
  $("pKeys").innerHTML=w.join("<br>");$("pKeys").classList.toggle("hidden",!w.length);
  $("pMode").querySelector('[data-p="recrute"]').title=CONFIG.webReady===false&&CONFIG.ftReady===false?"Nécessite TAVILY_API_KEY":"Offres d'alternance publiées sur LinkedIn, trouvées par le moteur de recherche";
}
// Référentiel des métiers : intitulés de recherche, 10 mots-clés et 10 KPI des fiches de poste.
var METIERS=[];
const metierBy=k=>METIERS.find(m=>m.key===k);
function pFiche(){
  const m=metierBy($("pMetier").value);
  $("pFiche").classList.toggle("hidden",!m);if(!m)return;
  $("pFiche").innerHTML=`<b>${esc(m.label)}</b> <span class="k">· code ROME ${esc(m.rome)}</span>
    <div class="fiche"><div><span class="k">Top 10 des KPI des fiches de poste</span><ol>${m.kpis.map(k=>"<li>"+esc(k)+"</li>").join("")}</ol></div>
    <div><span class="k">Top 10 des mots-clés et compétences</span><ol>${m.keywords.map(k=>"<li>"+esc(k)+"</li>").join("")}</ol></div></div>
    <span class="k">Intitulés cherchés dans les offres : ${esc(m.search.join(", "))}</span>`;
}
// Métier d'une offre d'après son intitulé (le métier choisi d'abord).
function metierOf(title){
  const t=normT(title),sel=metierBy($("pMetier").value),list=sel?[sel,...METIERS.filter(m=>m!==sel)]:METIERS;
  const hit=list.find(m=>m.search.some(s=>{const n=normT(s);return n.length>=3&&new RegExp("\\b"+n.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"\\b").test(t);}));
  return hit?hit.label.replace(/ \(.*\)$/,"").split(",")[0]:"";
}
async function pInit(){
  try{const r=await fetch("/api/prospects/sectors");if(r.ok){const sec=await r.json(),gs=[...new Set(sec.map(x=>x.group))];$("pSector").innerHTML=gs.map(g=>`<optgroup label="${esc(g)}">`+sec.filter(x=>x.group===g).map(x=>`<option value="${x.key}"${x.cyber?" data-c":""}>${x.key==="cyber"?"🛡 ":""}${esc(x.label)}${x.cyber?" 🛡":""}</option>`).join("")+"</optgroup>").join("");$("pSector").value="numerique";}}catch{}
  try{const r=await fetch("/api/prospects/metiers");if(r.ok){METIERS=await r.json();const gs=[...new Set(METIERS.map(m=>m.group))];$("pMetier").innerHTML='<option value="">Mots-clés libres</option>'+gs.map(g=>`<optgroup label="${esc(g)}">`+METIERS.filter(m=>m.group===g).map(m=>`<option value="${m.key}">${esc(m.label)}</option>`).join("")+"</optgroup>").join("");}}catch{}
  try{const r=await fetch("/api/prospects/regions");if(r.ok){const rg=await r.json();$("pRegion").innerHTML='<option value="">Toute la France</option>'+Object.entries(rg).sort((a,b)=>a[1].localeCompare(b[1])).map(([k,v])=>`<option value="${k}">${esc(v)}</option>`).join("");}}catch{}
  try{const f=JSON.parse(localStorage.getItem("crm_pfiltres")||"{}");["pSector","pRegion","pDeps","pCity","pRadius","pSize","pCa","pMetier","pKw","pQ"].forEach(id=>{if(f[id]!=null)$(id).value=f[id];});}catch{}
  pFiche();
}
async function pSearch(more){
  if(OFFLINE){toast("La prospection ne marche pas dans cet aperçu : ouvre http://localhost:3000","bad");return;}
  if(PBUSY)return;
  if(PMODE==="recrute"&&CONFIG.webReady===false&&CONFIG.ftReady===false){toast("Ce mode a besoin de TAVILY_API_KEY (voir l'encadré).","bad");return;}
  const body={sector:$("pSector").value,region:$("pRegion").value,city:$("pCity").value.trim(),radius:+$("pRadius").value,deps:$("pDeps").value,size:$("pSize").value,caMin:+$("pCa").value,keywords:$("pKw").value,q:$("pQ").value.trim(),page:more?PPAGE+1:1};
  try{localStorage.setItem("crm_pfiltres",JSON.stringify(Object.fromEntries(["pSector","pRegion","pDeps","pCity","pRadius","pSize","pCa","pMetier","pKw","pQ"].map(id=>[id,$(id).value]))));}catch{}
  PBUSY=true;$("pSearch").disabled=true;$("pMore").disabled=true;$("pStatus").innerHTML='<span class="spin"></span> Recherche en cours…';
  try{
    const j=await pPost(PMODE==="recrute"?"/api/prospects/recruiting":"/api/prospects/search",body);
    if(!more){PROS=[];PSEL.clear();POPEN.clear();$("pInd").value="";}
    const have=new Set(PROS.map(p=>p.siren));
    j.results.forEach(p=>{if(!have.has(p.siren)){p.pick=null;PROS.push(p);}});
    PPAGE=j.page;PPAGES=j.pages;PLAST=j;
    const n=PROS.length,rec=PROS.filter(p=>p.offers&&p.offers.length).length;
    $("pStatus").textContent=PMODE==="recrute"
      ?j.offersSeen+" offres analysées"+(j.linkedin!=null?" (dont "+j.linkedin+" sur LinkedIn)":"")+", "+(j.employers||0)+" employeurs nommés"+(j.anonymous?" ("+j.anonymous+" offres anonymes ignorées)":"")+" → "+n+" société"+(n>1?"s":"")+" retenue"+(n>1?"s":"")+" après tes filtres."
      :(j.near?n+" société"+(n>1?"s":"")+" avec un établissement à moins de "+j.near.radius+" km de "+j.near.name+" (les plus grandes d'abord)":j.total.toLocaleString("fr-FR")+" société"+(j.total>1?"s":"")+" correspondent · "+n+" affichée"+(n>1?"s":""))+(body.sector==="cyber"?" · scan de "+$("pSector").querySelectorAll("option[data-c]").length+" industries, quelques sociétés de chacune (« Charger plus de résultats » pour continuer)":"")+(j.offersSeen!=null?" · "+rec+" recrute"+(rec>1?"nt":"")+" en alternance ("+j.offersSeen+" offres analysées)":"")+(j.ftError?" · France Travail : "+j.ftError:"")+(j.failed?" · "+j.failed+" industrie"+(j.failed>1?"s":"")+" non chargée"+(j.failed>1?"s":"")+" (annuaire saturé, relance la recherche)":"");
  }catch(e){$("pStatus").innerHTML='<span style="color:var(--bad)">Recherche impossible : '+esc(e.message)+"</span>";toast("Recherche impossible : "+e.message,"bad");}
  PBUSY=false;$("pSearch").disabled=false;$("pMore").disabled=false;pRender();
}
async function pFindOne(p,extra){
  p.rssiBusy=true;pPaint(p);
  try{
    const r=await pPost("/api/rssi",{name:p.name,sigle:p.sigle,siren:p.siren,...(extra||{})});
    if(extra&&extra.first){ // email généré pour un nom saisi
      p.rssi=p.rssi||r;if(!p.rssi.domain&&r.domain){p.rssi.domain=r.domain;p.rssi.domainSource=r.domainSource;}
      if(r.guess){p.manual={first:extra.first,last:extra.last,position:extra.position||"RSSI",name:extra.first+" "+extra.last,email:r.guess.email,note:r.guess.note,candidates:r.guess.candidates,kind:"manuel",confirmed:!!r.guess.confirmed,
        source:"nom saisi à la main, email "+(r.guess.confirmed?"confirmé par le serveur mail":"déduit du format de la société")};p.pick="manual";}
      else toast((r.notes||[])[0]||"Impossible de générer l'email.","bad");
    }else{
      p.rssi=r;const k=(r.contacts||[]).findIndex(c=>c.kind==="rssi");
      p.pick=k>-1?k:(r.contacts||[]).findIndex(c=>c.kind==="it")>-1?(r.contacts||[]).findIndex(c=>c.kind==="it"):null;
    }
  }catch(e){toast(p.name+" : "+e.message,"bad");}
  p.rssiBusy=false;POPEN.add(p.siren);pPaint(p);pRender();
}
$("pMode").onclick=e=>{const b=e.target.closest("[data-p]");if(!b||PBUSY)return;PMODE=b.dataset.p;[...$("pMode").children].forEach(x=>x.classList.toggle("on",x===b));$("pQBox").classList.toggle("hidden",PMODE==="recrute");$("pKwBox").classList.toggle("hidden",PMODE!=="recrute");$("pMoreRow").classList.add("hidden");};
$("pSearch").onclick=()=>pSearch(false);$("pMore").onclick=()=>pSearch(true);
let CITY_T;$("pCity").addEventListener("input",()=>{clearTimeout(CITY_T);const q=$("pCity").value.trim();if(q.length<2||/\(\d/.test(q))return;CITY_T=setTimeout(async()=>{try{const r=await fetch("/api/prospects/cities?q="+encodeURIComponent(q));const l=r.ok?await r.json():[];$("pCities").innerHTML=l.map(c=>`<option value="${esc(c.name+" ("+c.cp+")")}">`).join("");}catch{}},250);});
["pDeps","pQ","pKw","pCity"].forEach(id=>$(id).addEventListener("keydown",e=>{if(e.key==="Enter")pSearch(false);}));
$("pHide").onchange=pRender;
$("pMetier").onchange=()=>{const m=metierBy($("pMetier").value);if(m)$("pKw").value=m.search.join(", ");pFiche();pRender();};$("pInd").onchange=pRender;$("pSort").onchange=pRender;
$("pAll").onchange=()=>{pShown().forEach(p=>$("pAll").checked?PSEL.add(p.siren):PSEL.delete(p.siren));pRender();};
$("pList").onclick=e=>{
  const it=e.target.closest(".item");if(!it)return;
  const p=pBy(it.dataset.s),a=e.target.closest("[data-act]"),act=a&&a.dataset.act;
  if(act==="sel"){a.checked?PSEL.add(p.siren):PSEL.delete(p.siren);pRender();return;}
  if(act==="rssi"){pFindOne(p);return;}
  if(act==="jobs"){POPEN.add(p.siren);pJobs(p);return;}
  if(act==="proj"){POPEN.add(p.siren);pProj(p);return;}
  if(act==="pick"){p.pick=a.dataset.k==="manual"?"manual":+a.dataset.k;pPaint(p);return;}
  if(act==="gen"){
    const v=f=>(it.querySelector('[data-f="'+f+'"]')||{value:""}).value.trim();
    if(!v("first")||!v("last")){toast("Saisis le prénom et le nom du RSSI.","bad");return;}
    p.manual={...(p.manual||{}),first:v("first"),last:v("last"),position:v("position")||"RSSI",domain:v("domain")};
    pFindOne(p,{first:v("first"),last:v("last"),position:v("position")||"RSSI",domain:v("domain")||(p.rssi&&p.rssi.domain)||""});return;
  }
  if(e.target.closest("a,input,label,button:not(.chev)"))return;
  if(window.getSelection&&String(window.getSelection()))return;
  POPEN.has(p.siren)?POPEN.delete(p.siren):POPEN.add(p.siren);pPaint(p);
};
var JBUSY=false;
$("pJobsAll").onclick=async()=>{
  const list=[...PSEL].map(pBy).filter(p=>p&&!p.jobs);
  if(!list.length){toast("Les sociétés sélectionnées ont déjà été scannées.");return;}
  if(CONFIG.webReady===false){toast("Scan impossible : ajoute d'abord TAVILY_API_KEY (voir l'encadré).","bad");return;}
  if(list.length>10&&!confirm("Scanner "+list.length+" sociétés ? Cela utilise environ "+list.length*2+" recherches web de ton quota."))return;
  JBUSY=true;pRender();let i=0,found=0;
  await Promise.all(Array.from({length:Math.min(3,list.length)},async()=>{while(i<list.length){const p=list[i++];await pJobs(p,true);if(altCount(p))found++;$("pStatus").textContent="Scan des offres : "+Math.min(i,list.length)+" / "+list.length+" · "+found+" recrute"+(found>1?"nt":"")+" en alternance";}}));
  JBUSY=false;pRender();toast(found+" société"+(found>1?"s":"")+" sur "+list.length+" publient des offres d'alternance.",found?"ok":"");
};
$("pProjAll").onclick=async()=>{
  const list=[...PSEL].map(pBy).filter(p=>p&&!p.proj);
  if(!list.length){toast("Les sociétés sélectionnées ont déjà été analysées.");return;}
  if(CONFIG.webReady===false){toast("Recherche impossible : ajoute d'abord TAVILY_API_KEY (voir l'encadré).","bad");return;}
  if(list.length>10&&!confirm("Analyser "+list.length+" sociétés ? Cela utilise environ "+list.length*2+" recherches web de ton quota."))return;
  JBUSY=true;pRender();let i=0,found=0;
  await Promise.all(Array.from({length:Math.min(3,list.length)},async()=>{while(i<list.length){const p=list[i++];await pProj(p,true);if(webProj(p).length||recentEv(p).length)found++;$("pStatus").textContent="Projets et certifications : "+Math.min(i,list.length)+" / "+list.length+" · "+found+" avec un projet récent";}}));
  JBUSY=false;pRender();toast(found+" société"+(found>1?"s":"")+" sur "+list.length+" ont un projet récent (fusion, rachat ou agrandissement).",found?"ok":"");
};
$("pFind").onclick=async()=>{
  const list=[...PSEL].map(pBy).filter(p=>p&&!p.rssi);
  if(!list.length){toast("Le RSSI des sociétés sélectionnées a déjà été cherché.","ok");return;}
  if(CONFIG.hunterReady&&!confirm("Chercher le RSSI de "+list.length+" société"+(list.length>1?"s":"")+" ?\nCela utilise jusqu'à "+list.length*2+" recherches Hunter (offre gratuite : 25 par mois)."))return;
  PBUSY=true;pRender();
  let next=0;await Promise.all(Array.from({length:Math.min(2,list.length)},async()=>{while(next<list.length)await pFindOne(list[next++]);}));
  PBUSY=false;pRender();const f=list.filter(p=>pContact(p)).length;
  toast("Recherche terminée : contact trouvé pour "+f+" société"+(f>1?"s":"")+" sur "+list.length+".",f?"ok":"bad");
};
$("pAdd").onclick=()=>{
  const list=[...PSEL].map(pBy).filter(Boolean);let added=0,noMail=0,dup=0;
  const have=new Set(ROWS.map(x=>(x.rawSiren||"")+"|"+(x.rawEmail||"").toLowerCase()));
  list.forEach(p=>{
    const c=pContact(p),key=p.siren+"|"+(c?c.email.toLowerCase():"");
    if(have.has(key)){dup++;return;}have.add(key);
    if(!c)noMail++;
    const x={i:0,email:null,phone:null,co:null,done:false,rawSiren:p.siren,hint:p.city,rawEmail:c?c.email:"",rawPhone:"",person:c?c.name:"",title:c?c.position:"",company:niceName(p.name),
      ctx:{industry:p.industry||"",regs:(p.compliance||[]).filter(r=>r.level==="oblig").map(r=>r.label),deal:(recentEv(p).find(e=>e.type==="fusion"||e.type==="rachat")||{}).type||null},
      source:"Prospection : annuaire des entreprises"+(p.offers&&p.offers.length?" + offres France Travail":"")+(c?" · contact : "+c.source:""),pros:true};
    EXTRA.push(x);x.i=ROWS.length;ROWS.push(x);added++;
  });
  render();$("mapBox").classList.remove("hidden");$("reset").classList.remove("hidden");
  toast(added+" société"+(added>1?"s":"")+" ajoutée"+(added>1?"s":"")+" au CRM"+(noMail?" ("+noMail+" sans email : complète-les avant l'envoi)":"")+(dup?" · "+dup+" déjà présente"+(dup>1?"s":""):"")+".",added?"ok":"bad");
  if(added)autoVerify();
};
$("pExport").onclick=()=>{
  const cell=csvCell;
  const head=["entreprise","siren","ville","effectif","chiffre_affaires","annee_ca","resultat_net","departement","region","distance_km","offres_sites_emploi","evolution_ca","croissance_annuelle","tendance","benefices","forme_juridique","opco","industrie","conformite","projets_bodacc","actualites_projets","certifications_citees","naf","nis2","offres_alternance","procedure_collective","score","contact","poste","email","source_contact","dirigeants"];
  const rows=pShown().map(p=>{const c=pContact(p),sc=pScore(p);return [p.name,p.siren,p.city,p.effectif,p.ca,p.caYear,p.resultat,(p.loc&&p.loc.dep)||"",(p.loc&&p.loc.region)||"",p.loc&&p.loc.nearest?p.loc.nearest.km:"",p.jobs?(p.jobs.offers||[]).map(o=>o.kind+" : "+o.title+" ("+o.site+") "+o.url).join(" | "):"",p.growth==null?"":Math.round(p.growth*100)+" %",p.fin&&p.fin.cagr!=null?pct(p.fin.cagr,1)+"/an sur "+p.fin.span+" ans":"",p.fin&&p.fin.label||"",p.fin&&p.fin.profitYears?p.fin.profitable+"/"+p.fin.profitYears:"",p.info?p.info.forme:"",p.info&&p.info.opco?"oui":"",p.industry||"",(p.compliance||[]).map(x=>x.label+" : "+LVL[x.level][1].toLowerCase()).join(" | "),((p.bodacc&&p.bodacc.events)||[]).map(e=>e.date+" "+e.label+(e.detail?" ("+e.detail+")":"")).join(" | "),((p.proj&&p.proj.news)||[]).map(n=>n.title+" "+n.url).join(" | "),((p.proj&&p.proj.certs)||[]).map(x=>x.name).join(", "),p.naf,p.nis2?"oui":"non",
    p.offers?p.offers.map(o=>o.title).join(" | "):"",p.procedure&&p.procedure.nature?p.procedure.nature+" "+frD(p.procedure.date):"",sc.excluded?"à écarter":sc.s,c?c.name:"",c?c.position:"",c?c.email:"",c?c.source:"",(p.leaders||[]).map(l=>l.name+" ("+l.role+")").join(", ")].map(cell).join(";");});
  const blob=new Blob(["﻿"+head.join(";")+"\n"+rows.join("\n")],{type:"text/csv;charset=utf-8"});
  const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="prospects-rssi.csv";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  toast("Fichier « prospects-rssi.csv » téléchargé.","ok");
};
// Modèle de message d'invitation (à adapter : les passages entre crochets sont à compléter).
$("tpl").onclick=()=>{
  if(($("subject").value||$("body").value)&&!confirm("Remplacer l'objet et le message actuels par le modèle ?"))return;
  $("subject").value="Alternance en cybersécurité : des profils pour l'équipe sécurité de {entreprise}";
  $("body").value="Bonjour {prenom},\n\nEn tant que {poste} chez {entreprise}, vous connaissez la difficulté à recruter des profils qualifiés en cybersécurité.\n\n[Nom de l'école ou de la structure] forme des étudiants en cybersécurité ([niveau, ex. bac+3 à bac+5]) qui recherchent une alternance à partir de [mois et année] : SOC, gestion des vulnérabilités, gouvernance et conformité (ISO 27001, NIS2), sécurité des réseaux.\n\nJe souhaiterais vous inviter à [rencontrer nos candidats lors de notre job dating du JJ/MM / échanger 15 minutes sur vos besoins], pour vous présenter des profils adaptés à votre équipe.\n\nSeriez-vous disponible pour en parler dans les prochains jours ?\n\nBien cordialement,\n[Prénom Nom]\n[Fonction] — [Téléphone]";
  draft();renderAuto();$("body").focus();toast("Modèle chargé : complète les passages entre crochets avant d'envoyer.","ok");
};
// Modèle d'invitation Hack & Hook : message construit pour chaque contact (voir invitation.js).
const HHF={hhOrg:"org",hhDates:"dates",hhLieu:"lieu",hhLien:"lien",hhDesc:"desc",hhSig:"signature"};
function hhLoad(){const c=HH.config();Object.entries(HHF).forEach(([id,k])=>$(id).value=c[k]);hhMissing();}
function hhMissing(){const m=HH.missing();$("hhMissing").textContent=m.length?"À compléter avant l'envoi : "+m.join(", ")+".":"Détails de l'événement complets.";}
Object.keys(HHF).forEach(id=>$(id).addEventListener("input",()=>{const c={};Object.entries(HHF).forEach(([i,k])=>c[k]=$(i).value);HH.save(c);hhMissing();renderAuto();}));
hhLoad();
$("tplHH").onclick=()=>{
  if(($("subject").value||$("body").value)&&!confirm("Remplacer l'objet et le message actuels par l'invitation Hack & Hook ?"))return;
  $("subject").value=HH.TEMPLATE.subject;$("body").value=HH.TEMPLATE.body;
  draft();renderAuto();$("hhBox").open=true;
  const m=HH.missing();toast(m.length?"Modèle chargé : complète les détails de l'événement ("+m.join(", ")+"). L'aperçu montre le message de chaque contact.":"Modèle chargé : l'aperçu montre le message adapté à chaque contact.","ok");
};
// « Leur écrire → » : ouvre l'envoi automatique, prêt à choisir un modèle.
$("goSend").onclick=()=>{
  // Aucun contact « OK » mais des contacts « à contrôler » : on les inclut (l'aperçu et la confirmation d'envoi permettent de relire).
  if(!ROWS.some(x=>x.rawEmail&&state(x)==="ok")&&ROWS.some(x=>x.rawEmail&&state(x)==="warn")&&!$("incWarn").checked){$("incWarn").checked=true;toast("Contacts « à contrôler » inclus : relis l'aperçu avant de lancer l'envoi.","ok");}
  const b=$("mode").querySelector('[data-m="auto"]');if(b&&MODE!=="auto")b.click();else renderAuto();$("sendCard").scrollIntoView({behavior:"smooth",block:"start"});};
// « Plus de filtres » : le résumé montre les filtres actifs même quand le panneau est fermé.
function pMoreSync(){
  const on=[];const ca=$("pCa");if(+ca.value>0)on.push("CA ≥ "+ca.options[ca.selectedIndex].text);
  if($("pDeps").value.trim())on.push("dép. "+$("pDeps").value.trim());
  if($("pCity").value.trim())on.push("autour de "+$("pCity").value.trim()+" ("+$("pRadius").value+" km)");
  const m=$("pMetier");if(m.value&&!document.body.classList.contains("limited"))on.push(m.options[m.selectedIndex].text);
  $("pMoreSum").textContent="Plus de filtres"+(on.length?" · "+on.join(" · "):"");
}
["pCa","pDeps","pCity","pRadius","pMetier"].forEach(id=>{$(id).addEventListener("change",pMoreSync);$(id).addEventListener("input",pMoreSync);});
// Menu « Autres actions » : se referme après un choix ou un clic ailleurs.
document.addEventListener("click",e=>{const m=$("pMoreAct");if(m.open&&(!m.contains(e.target)||e.target.closest(".menu .btn")))m.open=false;});
pInit();

// ================= Pipeline et relances =================
PIPE={contacts:[],statuses:{},settings:{}};let PFILTER="all",PIPE_RUN=false,PIPE_STOP=false;const PIPE_OPEN=new Set();
const fdt=t=>t?new Date(t).toLocaleDateString("fr-FR",{day:"2-digit",month:"2-digit",year:"2-digit"}):"";
const ST_CLS={contacte:"b-wait",relance1:"b-warn",relance2:"b-warn",repondu:"b-ok",rdv:"b-ok",recrute:"b-ok",refus:"b-bad",desinscrit:"b-bad"};
async function loadPipe(){
  if(OFFLINE)return;
  try{const r=await fetch("/api/pipeline");if(!r.ok)return;PIPE=await r.json();}catch{return;}
  const st=PIPE.settings;
  if(document.activeElement&&!$("pipeSet").contains(document.activeElement)){$("pD1").value=st.d1;$("pD2").value=st.d2;$("pAuto").checked=!!st.auto;$("pS1").value=st.s1.subject;$("pB1").value=st.s1.body;$("pS2").value=st.s2.subject;$("pB2").value=st.s2.body;}
  renderPipe();if(typeof renderAuto==="function"&&!AUTO)renderAuto();
}
function pipeItem(c){
  const nx=c.nextAt?(c.due?'<b style="color:var(--warn)">relance due</b>':"relance le "+fdt(c.nextAt)):c.status==="relance2"?"sans réponse après 2 relances":"";
  const opts=Object.entries(PIPE.statuses).map(([k,v])=>`<option value="${k}" ${k===c.status?"selected":""}>${esc(v)}</option>`).join("");
  return `<div class="item pipe-row ${PIPE_OPEN.has(c.email)?"open":""}" data-e="${esc(c.email)}">
    <div class="item-main">
      <div class="who"><div class="name">${esc(c.person||c.email)}${c.company?' <span class="muted" style="font-weight:500">· '+esc(c.company)+"</span>":""}</div><div class="sub">${esc(c.person?c.email:"")}${c.person?"  ·  ":""}contacté le ${fdt(c.firstAt||c.lastSentAt)}${nx?"  ·  "+nx:""}</div></div>
      <div class="tags">${B(ST_CLS[c.status]||"b-wait",esc(c.label))}</div>
      <div class="acts"><select data-act="status" aria-label="Statut">${opts}</select>${c.due?`<button class="btn ghost small" data-act="follow" ${PIPE_RUN?"disabled":""}>Relancer</button>`:""}<button class="chev" data-act="toggle" aria-label="Détails">▾</button></div>
    </div>
    <div class="item-more">${PIPE_OPEN.has(c.email)?pipeMore(c):""}</div></div>`;
}
function pipeMore(c){
  const h=(c.history||[]).slice().reverse().map(e=>`<span class="k">${new Date(e.at).toLocaleString("fr-FR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"})}</span> ${esc(e.type==="statut"?"Statut → "+(PIPE.statuses[e.status]||e.status):cap(e.type)+(e.subject?" : « "+e.subject+" »":"")+(e.detail?" — "+e.detail:"")+(e.by==="automatique"?" (automatique)":""))}<br>`).join("");
  return `<div class="blk"><h4>Historique</h4><div class="hist">${h||'<span class="k">Rien pour l\'instant.</span>'}</div></div>
    <div class="blk"><h4>Note</h4><div><textarea data-f="note" style="font-family:inherit;font-size:13px;min-height:70px" placeholder="Ex. rappeler en janvier, intéressé par 2 profils SOC…">${esc(c.note||"")}</textarea>
    <div class="links"><button class="btn ghost small" data-act="note">Enregistrer la note</button><button class="btn ghost small" data-act="remove">Retirer du pipeline</button></div></div></div>`;
}
function renderPipe(){
  const all=PIPE.contacts||[];
  $("pipeCard").classList.toggle("hidden",!all.length);
  if(!all.length)return;
  const cnt={all:all.length,due:all.filter(c=>c.due).length};all.forEach(c=>cnt[c.status]=(cnt[c.status]||0)+1);
  const won=(cnt.repondu||0)+(cnt.rdv||0)+(cnt.recrute||0);
  $("pipeCount").textContent=all.length+" contact"+(all.length>1?"s":"")+" · taux de réponse "+Math.round(won/all.length*100)+" %";
  const F=[["all","Tous"],["due","Relance due"],...Object.entries(PIPE.statuses)];
  if(PFILTER!=="all"&&!cnt[PFILTER])PFILTER="all";
  $("pipeFilters").innerHTML=F.filter(([k])=>k==="all"||cnt[k]).map(([k,v])=>`<button class="chipf ${PFILTER===k?"on":""}" data-f="${k}">${esc(v)} <b>${cnt[k]}</b></button>`).join("");
  const q=$("pipeSearch").value.trim().toLowerCase();
  const shown=all.filter(c=>(PFILTER==="all"||(PFILTER==="due"?c.due:c.status===PFILTER))&&(!q||[c.email,c.person,c.company].some(v=>v&&v.toLowerCase().includes(q))));
  $("pipeList").innerHTML=shown.length?shown.map(pipeItem).join(""):'<div class="empty">Aucun contact ne correspond.</div>';
  const st=PIPE.settings,a=PIPE.auto||{};
  const soon=all.filter(c=>c.nextAt&&!c.due).sort((x,y)=>x.nextAt-y.nextAt)[0];
  $("pipeDue").innerHTML=`<span class="n">${cnt.due}</span> relance${cnt.due>1?"s":""} à envoyer maintenant`+(soon?` <span class="muted">· prochaine le ${fdt(soon.nextAt)}</span>`:"")+
    `<ul><li>Relance 1 après ${st.d1} jours sans réponse, relance 2 ${st.d2} jours plus tard, puis plus rien.</li><li>Relances automatiques : ${st.auto?"<b>activées</b>"+(a.workingHours?"":" (en pause hors des heures de bureau)")+(a.lastRun?" · dernier passage "+new Date(a.lastRun.at).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"})+" : "+a.lastRun.ok+" envoyée(s)"+(a.lastRun.stop?" — arrêt : "+esc(a.lastRun.stop):""):""):"désactivées (réglages ci-dessous)"}.</li></ul>`;
  $("pipeSend").disabled=PIPE_RUN||!cnt.due;$("pipeSend").textContent=cnt.due?"Envoyer les relances dues ("+cnt.due+")":"Aucune relance due";
  $("pipeStop").classList.toggle("hidden",!PIPE_RUN);
}
async function pipePost(url,body){const r=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(r.status===401){location.href="/login";throw new Error("session expirée");}const j=await r.json().catch(()=>({}));return {ok:r.ok,status:r.status,...j};}
$("pipeFilters").onclick=e=>{const b=e.target.closest("[data-f]");if(b){PFILTER=b.dataset.f;renderPipe();}};
$("pipeSearch").oninput=renderPipe;
$("pipeList").onchange=async e=>{
  if(e.target.dataset.act!=="status")return;
  const email=e.target.closest(".item").dataset.e,r=await pipePost("/api/pipeline/status",{email,status:e.target.value});
  if(!r.ok)toast("Statut non modifié : "+(r.error||r.status),"bad");else toast("Statut mis à jour : "+PIPE.statuses[e.target.value]+".","ok");
  loadPipe();
};
$("pipeList").onclick=async e=>{
  const it=e.target.closest(".item");if(!it)return;
  const email=it.dataset.e,c=(PIPE.contacts||[]).find(x=>x.email===email),act=(e.target.closest("[data-act]")||{dataset:{}}).dataset.act;
  if(act==="status")return;
  if(act==="follow"){if(!confirm("Envoyer la relance à "+email+" maintenant ?"))return;const r=await pipePost("/api/pipeline/followup",{email});toast(r.ok?"Relance "+r.step+" envoyée à "+email+".":"Relance non envoyée : "+r.error,r.ok?"ok":"bad");loadPipe();return;}
  if(act==="note"){const r=await pipePost("/api/pipeline/note",{email,note:it.querySelector('[data-f="note"]').value});toast(r.ok?"Note enregistrée.":"Note non enregistrée : "+r.error,r.ok?"ok":"bad");loadPipe();return;}
  if(act==="remove"){if(!confirm("Retirer "+email+" du pipeline ? Son historique sera effacé et il ne sera plus relancé."))return;await pipePost("/api/pipeline/remove",{email});loadPipe();return;}
  if(e.target.closest("a,input,textarea,select,button:not(.chev)"))return;
  if(window.getSelection&&String(window.getSelection()))return;
  PIPE_OPEN.has(email)?PIPE_OPEN.delete(email):PIPE_OPEN.add(email);
  it.classList.toggle("open");const m=it.querySelector(".item-more");if(PIPE_OPEN.has(email))m.innerHTML=pipeMore(c);
};
$("pSave").onclick=async()=>{
  const body={d1:+$("pD1").value,d2:+$("pD2").value,auto:$("pAuto").checked,s1:{subject:$("pS1").value,body:$("pB1").value},s2:{subject:$("pS2").value,body:$("pB2").value}};
  const r=await pipePost("/api/pipeline/settings",body);
  if(!r.ok){toast("Réglages non enregistrés : "+r.error,"bad");if(body.auto)$("pAuto").checked=false;return;}
  toast("Réglages des relances enregistrés"+(body.auto?" — relances automatiques activées.":"."),"ok");document.activeElement.blur();loadPipe();
};
// Envoi manuel des relances dues, une par une, avec le même rythme que l'envoi automatique.
$("pipeSend").onclick=async()=>{
  const due=(PIPE.contacts||[]).filter(c=>c.due);if(!due.length||PIPE_RUN)return;
  const st=PIPE.settings;
  if(/\[[^\]\n]{2,}\]/.test(st.s1.subject+st.s1.body+st.s2.subject+st.s2.body)){toast("Complète d'abord les passages entre crochets des modèles de relance (Réglages des relances).","bad");$("pipeSet").open=true;return;}
  if(!confirm("Envoyer "+due.length+" relance"+(due.length>1?"s":"")+" ?\nRythme : 1 message toutes les 30 secondes. Tu peux arrêter à tout moment."))return;
  PIPE_RUN=true;PIPE_STOP=false;$("pipeProg").classList.remove("hidden");$("pipeBar").style.width="0";renderPipe();
  let ok=0,ko=0,why="";
  for(let k=0;k<due.length&&!PIPE_STOP;k++){
    $("pipeMsg").textContent="Relance "+(k+1)+" / "+due.length+" — "+due[k].email+"…";
    const r=await pipePost("/api/pipeline/followup",{email:due[k].email});
    if(r.ok)ok++;else{ko++;if(r.status===400||r.status===401||r.status===422||r.status===423||/Connexion refusée|injoignable/.test(r.error||"")){why=r.error;break;}}
    $("pipeBar").style.width=Math.round((k+1)/due.length*100)+"%";
    if(k<due.length-1)for(let s=30;s>0&&!PIPE_STOP;s--){$("pipeMsg").textContent=ok+" envoyée"+(ok>1?"s":"")+(ko?", "+ko+" échec"+(ko>1?"s":""):"")+" — prochaine dans "+s+" s…";await wait(1000);}
  }
  PIPE_RUN=false;const msg=(why?"Relances arrêtées : "+why:PIPE_STOP?"Relances arrêtées":"Relances terminées")+" — "+ok+" envoyée"+(ok>1?"s":"")+(ko?", "+ko+" échec"+(ko>1?"s":""):"")+".";
  $("pipeMsg").textContent=msg;toast(msg,ko||why?"bad":"ok");loadPipe();
};
$("pipeStop").onclick=()=>{PIPE_STOP=true;$("pipeMsg").textContent="Arrêt en cours…";};
loadPipe();setInterval(()=>{if(!PIPE_RUN&&!document.hidden)loadPipe();},60000);
const _lc=loadConfig;loadConfig=async function(){await _lc();pKeys();};loadConfig();
setTimeout(pMoreSync,400); // après la restauration des filtres enregistrés
