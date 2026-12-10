/* Code de la page Réglages (servi aux seuls administrateurs). */
const $=id=>document.getElementById(id);
const esc=s=>String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const frDT=t=>t?new Date(t).toLocaleString("fr-FR",{dateStyle:"short",timeStyle:"short"}):"—";
const B=(c,t)=>`<span class="badge ${c}">${t}</span>`;
let USERS=[];
function toast(t){const e=$("toast");e.textContent=t;e.style.display="block";clearTimeout(toast.t);toast.t=setTimeout(()=>e.style.display="none",3500);}
async function api(method,url,body){
  const r=await fetch(url,{method,headers:{"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined});
  if(r.status===401){location.href="/login";throw new Error("session expirée");}
  const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||("erreur "+r.status));return j;
}
// Identifiants affichés une seule fois (le mot de passe n'est jamais conservé en clair).
function showCreds(j,title){
  const m=j.mail;
  $("res").innerHTML=`<div class="result${m&&!m.ok?" bad":""}"><b>${esc(title)}</b>
    <div class="cred"><span class="k">Adresse</span><code>${esc(location.origin)}/login</code><span class="k">Identifiant</span><code>${esc(j.user.username)}</code>${j.password?'<span class="k">Mot de passe provisoire</span><code id="pw">'+esc(j.password)+"</code>":'<span class="k">Mot de passe</span><span>celui que tu as choisi</span>'}</div>
    <div class="row" style="margin-top:8px"><button class="btn ghost small" id="cp">Copier les identifiants</button>
    ${m?(m.ok?B("b-ok","Envoyés par email à "+esc(j.user.email)):B("b-bad","Email non envoyé : "+esc(m.error))):""}</div>
    ${j.password?'<div class="note">Note-le maintenant : le mot de passe ne sera plus affiché. En cas d\'oubli, utilise « Définir le mot de passe ».</div>':""}</div>`;
  $("cp").onclick=()=>{const t="Adresse : "+location.origin+"/login\nIdentifiant : "+j.user.username+(j.password?"\nMot de passe provisoire : "+j.password+(j.user.mustChange?"\n(à changer à la première connexion)":""):"");navigator.clipboard.writeText(t).then(()=>toast("Identifiants copiés"),()=>toast("Copie impossible : sélectionne-les à la main"));};
  $("res").scrollIntoView({behavior:"smooth",block:"nearest"});
}
function render(d){
  $("info").innerHTML=(d.admin.username?"Administrateur principal : <b>"+esc(d.admin.username)+"</b> (défini par ADMIN_USER). ":"")+(d.legacy?"CRM_PASSWORD n'ouvre plus le CRM (il ne servait qu'à créer l'administrateur) : tu peux le retirer des variables de Render. ":"")+USERS.length+" utilisateur"+(USERS.length>1?"s":"")+" créé"+(USERS.length>1?"s":"")+".";
  $("list").innerHTML=USERS.length?USERS.map(u=>`<tr data-u="${esc(u.username)}">
    <td><b>${esc(u.username)}</b></td>
    <td>${esc(u.name)||'<span class="k">—</span>'}<br><span class="k">${esc(u.email)||"pas d'email"}</span></td>
    <td>${esc(u.roleLabel)}</td>
    <td>${u.disabled?B("b-bad","Désactivé"):u.mustChange?B("b-warn","Mot de passe provisoire"):B("b-ok","Actif")}</td>
    <td>${frDT(u.created)}${u.createdBy?'<br><span class="k">par '+esc(u.createdBy)+"</span>":""}</td>
    <td>${frDT(u.lastLogin)}</td>
    <td>${u.lastAction?frDT(u.lastAction)+'<br><span class="k">'+esc(u.lastActionLabel)+" · "+u.actions30+" action"+(u.actions30>1?"s":"")+" en 30 j</span>":'<span class="k">aucune action</span>'}</td>
    <td><div class="acts"><button class="btn ghost small" data-a="journal">Voir ses actions</button><button class="btn ghost small" data-a="setpw">Définir le mot de passe</button><button class="btn ghost small" data-a="reset">Générer un provisoire</button>${u.email?'<button class="btn ghost small" data-a="resetmail">… et l\'envoyer</button>':""}<button class="btn ghost small" data-a="toggle">${u.disabled?"Réactiver":"Désactiver"}</button><button class="btn ghost small danger" data-a="del">Supprimer</button></div></td></tr>`).join(""):'<tr><td colspan="7" class="empty">Aucun utilisateur pour le moment.</td></tr>';
}
async function load(){try{const d=await api("GET","/api/admin/users");USERS=d.users;render(d);}catch(e){$("list").innerHTML='<tr><td colspan="7" class="empty">'+esc(e.message)+"</td></tr>";}}
$("f").onsubmit=async e=>{
  e.preventDefault();$("go").disabled=true;$("st").textContent="Création…";
  try{
    const gen=document.querySelector('input[name="pm"]:checked').value==="gen";
    if(!gen){if($("p").value.length<10)throw new Error("le mot de passe doit faire au moins 10 caractères");if($("p").value!==$("p2").value)throw new Error("les deux mots de passe ne sont pas identiques");}
    const j=await api("POST","/api/admin/users",{username:$("u").value.trim().toLowerCase(),name:$("n").value,email:$("e").value,role:$("r").value,password:gen?"":$("p").value,mustChange:$("mc").checked,send:$("s").checked});
    showCreds(j,"Utilisateur créé : "+(j.user.name||j.user.username));$("f").reset();pmSync();load();loadJournal();
  }catch(err){$("res").innerHTML='<div class="result bad">'+esc(err.message)+"</div>";}
  $("go").disabled=false;$("st").textContent="";
};
$("list").onclick=async e=>{
  const b=e.target.closest("[data-a]");if(!b)return;const k=b.closest("tr").dataset.u,u=USERS.find(x=>x.username===k),a=b.dataset.a;
  try{
    if(a==="journal"){showJournal(k);return;}
    if(a==="setpw"){$("dlgT").textContent="Définir le mot de passe de "+k;$("dp").value=$("dp2").value="";$("dmc").checked=false;$("dErr").textContent="";$("dlg").dataset.u=k;$("dlg").showModal();return;}
    if(a==="reset"||a==="resetmail"){
      if(!confirm("Créer un nouveau mot de passe provisoire pour "+k+" ? L'ancien ne marchera plus."))return;
      const j=await api("POST","/api/admin/users/"+encodeURIComponent(k)+"/reset",{send:a==="resetmail"});showCreds(j,"Nouveau mot de passe pour "+(j.user.name||k));
    }else if(a==="toggle"){await api("POST","/api/admin/users/"+encodeURIComponent(k),{disabled:!u.disabled});toast(u.disabled?"Compte réactivé":"Compte désactivé : l'utilisateur est déconnecté");}
    else if(a==="del"){if(!confirm("Supprimer définitivement le compte "+k+" ?"))return;await api("DELETE","/api/admin/users/"+encodeURIComponent(k));toast("Compte supprimé");}
    load();loadJournal();
  }catch(err){toast(err.message);}
};
$("csv").onclick=()=>{
  const q=v=>{v=String(v==null?"":v);if(/^[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"';}; // pas de formule Excel venue des données
  const rows=[["identifiant","nom","email","role","statut","cree_le","cree_par","derniere_connexion"]].concat(USERS.map(u=>[u.username,u.name,u.email,u.roleLabel,u.disabled?"désactivé":u.mustChange?"mot de passe provisoire":"actif",frDT(u.created),u.createdBy,frDT(u.lastLogin)]));
  const a=document.createElement("a");a.href=URL.createObjectURL(new Blob(["﻿"+rows.map(r=>r.map(q).join(";")).join("\n")],{type:"text/csv"}));a.download="utilisateurs-crm.csv";a.click();
};
// Mot de passe choisi ou généré
function pmSync(){const gen=document.querySelector('input[name="pm"]:checked').value==="gen";$("pwBox").style.display=gen?"none":"";$("mc").checked=gen;}
document.querySelectorAll('input[name="pm"]').forEach(r=>r.onchange=pmSync);pmSync();
$("dOk").onclick=async e=>{
  e.preventDefault();const k=$("dlg").dataset.u;
  if($("dp").value.length<10){$("dErr").textContent="10 caractères minimum";return;}
  if($("dp").value!==$("dp2").value){$("dErr").textContent="les deux mots de passe diffèrent";return;}
  try{await api("POST","/api/admin/users/"+encodeURIComponent(k)+"/password",{password:$("dp").value,mustChange:$("dmc").checked});$("dlg").close();toast("Mot de passe de "+k+" enregistré");load();}
  catch(err){$("dErr").textContent=err.message;}
};
// ----- Journal des actions -----
let JOUR=[];
const jq=()=>new URLSearchParams({user:$("jUser").value,action:$("jAction").value,days:$("jDays").value,q:$("jQ").value.trim(),failed:$("jFail").checked?"1":"",limit:"2000"});
async function loadJournal(){
  try{
    const d=await api("GET","/api/admin/journal?"+jq());JOUR=d.items;
    const keep=(id,vals,label)=>{const el=$(id),v=el.value;el.innerHTML='<option value="">'+label+"</option>"+vals.map(x=>`<option value="${esc(x)}">${esc(x)}</option>`).join("");el.value=vals.includes(v)?v:"";};
    keep("jUser",d.accounts,"Tous les comptes");keep("jAction",d.actions,"Toutes les actions");
    const fails=JOUR.filter(x=>!x.ok).length;
    $("jInfo").textContent=JOUR.length+" action"+(JOUR.length>1?"s":"")+(JOUR.length>=2000?" (les 2 000 plus récentes)":"")+(fails?" · "+fails+" échec"+(fails>1?"s":"")+" ou refus":"")+" · conservation : "+d.days+" jours";
    $("jList").innerHTML=JOUR.length?JOUR.map(x=>`<tr><td style="white-space:nowrap">${frDT(x.at)}</td><td><b>${esc(x.user)}</b>${x.name&&x.name!==x.user?'<br><span class="k">'+esc(x.name)+"</span>":""}</td><td>${esc(x.action)}</td><td>${esc(x.detail)||'<span class="k">—</span>'}${x.error?'<br><span class="k" style="color:var(--bad)">'+esc(x.error)+"</span>":""}</td><td>${x.ok?B("b-ok","Réussi"):B("b-bad","Échec")}</td><td class="k">${esc(x.ip)||"—"}</td></tr>`).join(""):'<tr><td colspan="6" class="empty">Aucune action pour ces filtres.</td></tr>';
  }catch(e){$("jList").innerHTML='<tr><td colspan="6" class="empty">'+esc(e.message)+"</td></tr>";}
}
function showJournal(k){$("jUser").innerHTML+=`<option value="${esc(k)}">${esc(k)}</option>`;$("jUser").value=k;$("jAction").value="";loadJournal();$("jCard").scrollIntoView({behavior:"smooth",block:"start"});}
["jUser","jAction","jDays","jFail"].forEach(id=>$(id).onchange=loadJournal);
let jT;$("jQ").oninput=()=>{clearTimeout(jT);jT=setTimeout(loadJournal,300);};
$("jCsv").onclick=()=>{
  const q=v=>{v=String(v==null?"":v);if(/^[=+\-@\t\r]/.test(v))v="'"+v;return '"'+v.replace(/"/g,'""')+'"';}; // pas de formule Excel venue des données
  const rows=[["date","compte","nom","role","action","detail","resultat","erreur","adresse_ip"]].concat(JOUR.map(x=>[frDT(x.at),x.user,x.name,x.role,x.action,x.detail,x.ok?"réussi":"échec",x.error||"",x.ip]));
  const a=document.createElement("a");a.href=URL.createObjectURL(new Blob(["﻿"+rows.map(r=>r.map(q).join(";")).join("\n")],{type:"text/csv"}));a.download="journal-crm.csv";a.click();
};
load();loadJournal();
