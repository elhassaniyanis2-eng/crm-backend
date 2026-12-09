/* ---------- Pipeline et relances ----------
   Chaque envoi réussi crée ou met à jour une fiche dans pipeline.json (dossier DATA_DIR s'il est défini) :
   statut (contacté, relancé, a répondu, rendez-vous, recruté, pas intéressé, désinscrit), historique et notes.
   Les relances partent en réponse au premier message (même fil de discussion), après un délai réglable.
   Elles s'arrêtent dès que le statut n'est plus « contacté » ou « relancé (1) ». Envoi automatique optionnel :
   vérifié toutes les 15 minutes, du lundi au vendredi entre 9 h et 18 h (heure de Paris). */
import fs from 'node:fs';

export const STATUSES = {
  contacte: 'Contacté', relance1: 'Relancé 1 fois', relance2: 'Relancé 2 fois',
  repondu: 'A répondu', rdv: 'Rendez-vous', recrute: 'Alternant recruté', refus: 'Pas intéressé', desinscrit: 'Désinscrit',
};
const ACTIVE = new Set(['contacte', 'relance1']); // statuts pour lesquels une relance est prévue
const PLACEHOLDER = /\[[^\]\n]{2,}\]/; // passage « [à compléter] » oublié dans un modèle
const DEFAULTS = {
  auto: false, d1: 4, d2: 6, maxPerRun: 30, spacing: 30,
  s1: { subject: 'Re: {objet}', body: "Bonjour {prenom},\n\nJe me permets de revenir vers vous au sujet de mon message ci-dessous, concernant nos étudiants en cybersécurité qui recherchent une alternance.\n\nAuriez-vous 15 minutes dans les prochains jours pour en parler ?\n\nBien cordialement,\n[Prénom Nom]" },
  s2: { subject: 'Re: {objet}', body: "Bonjour {prenom},\n\nDernier message de ma part : si le recrutement d'un alternant en cybersécurité n'est pas d'actualité chez {entreprise}, je ne vous relancerai plus.\n\nDans le cas contraire, une simple réponse suffit et je vous envoie quelques profils.\n\nBien cordialement,\n[Prénom Nom]" },
};

export function registerPipeline(app, { safe, file, deliver, unsubscribed, identityOk, EMAIL_RE, journal }) {
  const load = () => {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      const st = j.settings || {};
      return { settings: { ...DEFAULTS, ...st, s1: { ...DEFAULTS.s1, ...st.s1 }, s2: { ...DEFAULTS.s2, ...st.s2 } }, contacts: j.contacts || {} };
    } catch { return { settings: structuredClone(DEFAULTS), contacts: {} }; }
  };
  let db = load();
  const save = () => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db, null, 1)); fs.renameSync(tmp, file); }; // écriture atomique
  const key = e => String(e || '').trim().toLowerCase();
  const day = 864e5;

  const nextAt = c => !ACTIVE.has(c.status) || !c.lastSentAt ? null : c.lastSentAt + (c.status === 'contacte' ? db.settings.d1 : db.settings.d2) * day;
  const view = c => ({ ...c, label: STATUSES[c.status] || c.status, nextAt: nextAt(c), due: !!nextAt(c) && nextAt(c) <= Date.now() });

  // Variables des modèles : {prenom} {nom} {poste} {entreprise} {objet}
  function fill(t, c) {
    const parts = String(c.person || '').trim().split(/\s+/).filter(Boolean), pre = parts[0] || '', nom = parts.slice(1).join(' ');
    return String(t || '').replace(/\{\s*entreprise\s*\}/gi, c.company || 'votre société')
      .replace(/( ?)\{\s*pr[ée]nom\s*\}/gi, (m, sp) => (pre ? sp + pre : '')).replace(/( ?)\{\s*nom\s*\}/gi, (m, sp) => (nom ? sp + nom : ''))
      .replace(/\{\s*poste\s*\}/gi, c.title || "responsable de la sécurité des systèmes d'information")
      .replace(/\{\s*objet\s*\}/gi, String(c.firstSubject || '').replace(/^(re|tr|fwd?)\s*:\s*/i, ''));
  }

  // Appelé après chaque premier envoi réussi (pas pour les relances).
  function recordSend(to, meta, subject, text, id) {
    const k = key(to);
    const c = db.contacts[k] || (db.contacts[k] = { email: k, status: '', history: [], ids: [], note: '' });
    for (const f of ['company', 'person', 'title']) if (meta?.[f]) c[f] = String(meta[f]).slice(0, 160);
    if (meta?.note && !c.note) c.note = String(meta.note).slice(0, 2000); // la note de la vérification suit le contact
    const now = Date.now();
    if (!c.status || ACTIVE.has(c.status) || c.status === 'relance2') { // nouvelle séquence ; on ne touche pas aux contacts qui ont répondu
      c.status = 'contacte'; c.firstSubject = subject; c.firstText = String(text || '').slice(0, 3000); c.firstAt = now; c.ids = [];
    }
    if (id) { c.ids.push(id); c.lastId = id; }
    c.lastSentAt = now;
    c.history.push({ at: now, type: 'envoi', subject });
    save();
  }
  function markUnsub(email) {
    const c = db.contacts[key(email)];
    if (c && c.status !== 'desinscrit') { c.status = 'desinscrit'; c.history.push({ at: Date.now(), type: 'statut', status: 'desinscrit' }); save(); }
  }
  const known = email => !!db.contacts[key(email)];

  // Envoie la relance due pour un contact. Renvoie { ok } ou { ok:false, status, error }.
  async function followup(email, by) {
    const c = db.contacts[key(email)];
    if (!c) return { ok: false, status: 404, error: 'contact absent du pipeline' };
    if (unsubscribed().has(c.email)) { markUnsub(c.email); return { ok: false, status: 403, error: 'adresse désinscrite' }; }
    const due = nextAt(c);
    if (!due) return { ok: false, status: 409, error: 'aucune relance prévue pour ce statut (' + (STATUSES[c.status] || c.status) + ')' };
    if (due > Date.now()) return { ok: false, status: 409, error: 'relance prévue le ' + new Date(due).toLocaleDateString('fr-FR') };
    const step = c.status === 'contacte' ? 1 : 2, tpl = db.settings['s' + step];
    if (PLACEHOLDER.test(tpl.subject + ' ' + tpl.body)) return { ok: false, status: 400, error: 'le modèle de relance ' + step + ' contient encore un passage entre crochets à compléter' };
    const subject = fill(tpl.subject, c).replace(/[\r\n]+/g, ' ').trim();
    const quote = c.firstText ? '\n\n----\nLe ' + new Date(c.firstAt).toLocaleDateString('fr-FR') + ', j\'écrivais :\n' + c.firstText.split('\n').map(l => '> ' + l).join('\n') : '';
    const r = await deliver({ to: c.email, subject, text: fill(tpl.body, c) + quote, inReplyTo: c.lastId, references: c.ids });
    if (!r.ok) { c.history.push({ at: Date.now(), type: 'échec', subject, detail: r.error }); save(); return r; }
    c.status = 'relance' + step; c.lastSentAt = Date.now();
    if (r.id) { c.ids.push(r.id); c.lastId = r.id; }
    c.history.push({ at: Date.now(), type: 'relance ' + step, subject, by });
    save();
    return { ok: true, id: r.id, step };
  }

  /* ----- Envoi automatique des relances dues ----- */
  let running = false, lastRun = null;
  const workingHours = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
    return !['Sat', 'Sun'].includes(p.weekday) && +p.hour >= 9 && +p.hour < 18;
  };
  async function runAuto() {
    if (running || !db.settings.auto || !identityOk() || !workingHours()) return;
    running = true;
    const due = Object.values(db.contacts).filter(c => view(c).due).sort((a, b) => a.lastSentAt - b.lastSentAt).slice(0, db.settings.maxPerRun);
    let ok = 0, ko = 0, stop = '';
    for (const c of due) {
      if (!db.settings.auto) break;
      const r = await followup(c.email, 'automatique');
      if (r.ok) ok++; else ko++;
      if (!r.ok && (r.status === 400 || r.status === 422 || r.status === 423 || /Connexion refusée|injoignable/.test(r.error || ''))) { stop = r.error; break; } // réglage, anti-spam (contenu, quota, pause) : on n'insiste pas
      await new Promise(res => setTimeout(res, db.settings.spacing * 1000));
    }
    lastRun = { at: Date.now(), ok, ko, stop };
    if ((ok || ko) && journal) journal.log({ user: 'système', name: 'Relances automatiques', role: 'système', action: 'Relances automatiques', detail: ok + ' envoyée(s), ' + ko + ' échec(s)' + (due.length ? ' : ' + due.slice(0, 5).map(c => c.email).join(', ') + (due.length > 5 ? '…' : '') : ''), ok: !stop, error: stop });
    if (ok || ko) console.log(`  Relances automatiques : ${ok} envoyée(s), ${ko} échec(s)${stop ? ' — arrêt : ' + stop : ''}`);
    running = false;
  }
  setInterval(() => runAuto().catch(e => { running = false; console.error('Relances :', e.message); }), 15 * 60 * 1000).unref();
  setTimeout(() => runAuto().catch(() => { running = false; }), 60 * 1000).unref();

  /* ----- Routes ----- */
  app.get('/api/pipeline', (req, res) => {
    res.json({ settings: db.settings, statuses: STATUSES, contacts: Object.values(db.contacts).map(view).sort((a, b) => (b.lastSentAt || 0) - (a.lastSentAt || 0)),
      auto: { running, lastRun, workingHours: workingHours(), identityOk: identityOk() } });
  });
  app.post('/api/pipeline/status', (req, res) => {
    const c = db.contacts[key(req.body?.email)], st = String(req.body?.status || '');
    if (!c) return res.status(404).json({ error: 'contact absent du pipeline' });
    if (!STATUSES[st]) return res.status(400).json({ error: 'statut inconnu' });
    if (st !== c.status) { c.status = st; c.history.push({ at: Date.now(), type: 'statut', status: st }); if (st === 'contacte') c.lastSentAt = Date.now(); save(); }
    res.json({ ok: true, contact: view(c) });
  });
  app.post('/api/pipeline/note', (req, res) => {
    const c = db.contacts[key(req.body?.email)];
    if (!c) return res.status(404).json({ error: 'contact absent du pipeline' });
    c.note = String(req.body?.note || '').slice(0, 2000); save();
    res.json({ ok: true });
  });
  app.post('/api/pipeline/remove', (req, res) => {
    const k = key(req.body?.email);
    if (!db.contacts[k]) return res.status(404).json({ error: 'contact absent du pipeline' });
    delete db.contacts[k]; save(); res.json({ ok: true });
  });
  app.post('/api/pipeline/settings', (req, res) => {
    const b = req.body || {}, s = db.settings, num = (v, min, max, d) => Math.min(max, Math.max(min, Math.round(+v || d)));
    s.d1 = num(b.d1, 1, 60, s.d1); s.d2 = num(b.d2, 1, 60, s.d2);
    for (const k of ['s1', 's2']) if (b[k]) s[k] = { subject: String(b[k].subject || '').slice(0, 300) || DEFAULTS[k].subject, body: String(b[k].body || '').slice(0, 6000) || DEFAULTS[k].body };
    if (typeof b.auto === 'boolean') {
      if (b.auto && !identityOk()) return res.status(400).json({ error: "relances automatiques impossibles : remplace d'abord SENDER_IDENTITY dans .env" });
      if (b.auto && (PLACEHOLDER.test(s.s1.subject + s.s1.body) || PLACEHOLDER.test(s.s2.subject + s.s2.body))) return res.status(400).json({ error: 'complète d\'abord les passages entre crochets des modèles de relance' });
      s.auto = b.auto;
    }
    save(); res.json({ ok: true, settings: s });
    if (s.auto) runAuto().catch(() => { running = false; });
  });
  app.post('/api/pipeline/followup', safe(async (req, res) => {
    const email = key(req.body?.email);
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'adresse invalide' });
    const r = await followup(email, 'manuel');
    res.status(r.ok ? 200 : r.status || 500).json(r);
  }));

  return { recordSend, markUnsub, known };
}
