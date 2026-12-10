/* ---------- Journal des actions : qui a fait quoi dans le CRM ----------
   Chaque action d'un compte (connexion, recherche, vérification, envoi, relance, désinscription, gestion des comptes…)
   est enregistrée avec la date, le compte, l'adresse IP, le détail utile et le résultat.
   Jamais de mot de passe ni de contenu de message : seulement le destinataire et l'objet d'un email.
   Fichier journal.jsonl (une ligne par action, dans DATA_DIR), conservé JOURNAL_DAYS jours (180 par défaut), jamais publié sur Git.
   Consultable par les administrateurs dans Réglages. */
import fs from 'node:fs';

const MAX = 50000; // actions gardées au plus

export function createJournal({ file, days = Number(process.env.JOURNAL_DAYS) || 180 }) {
  const keepMs = days * 864e5;
  let items = [];
  try {
    items = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch {}
  let lines = items.length;
  const prune = () => {
    const min = Date.now() - keepMs;
    const before = items.length;
    items = items.filter(x => x.at >= min).slice(-MAX);
    if (items.length !== before || lines > items.length * 1.2 + 100) { // réécrit le fichier sans les actions trop anciennes
      try { fs.writeFileSync(file + '.tmp', items.map(x => JSON.stringify(x)).join('\n') + (items.length ? '\n' : ''), { mode: 0o600 }); fs.renameSync(file + '.tmp', file); lines = items.length; } catch {}
    }
  };
  prune();
  setInterval(prune, 6 * 3600e3).unref();

  const clip = (s, n = 200) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
  function log({ user, name, role, ip, action, detail, ok = true, error }) {
    const x = { at: Date.now(), user: clip(user, 60) || '(sans compte)', name: clip(name, 80), role: role || '', ip: clip(ip, 60), action: clip(action, 80), detail: clip(detail, 300), ok: !!ok };
    if (!ok && error) x.error = clip(error, 200);
    items.push(x); lines++;
    try { fs.appendFileSync(file, JSON.stringify(x) + '\n', { mode: 0o600 }); } catch {}
    if (items.length > MAX * 1.1) prune();
    return x;
  }

  function list({ user = '', action = '', q = '', days: d = 30, limit = 500, failed = false } = {}) {
    const min = Date.now() - Math.max(1, Math.min(days, +d || 30)) * 864e5, ql = String(q || '').toLowerCase();
    const out = [];
    for (let i = items.length - 1; i >= 0 && out.length < Math.min(5000, +limit || 500); i--) {
      const x = items[i];
      if (x.at < min) break;
      if (user && x.user !== user) continue;
      if (action && x.action !== action) continue;
      if (failed && x.ok) continue;
      if (ql && !(x.action + ' ' + x.detail + ' ' + (x.error || '') + ' ' + x.user + ' ' + x.ip).toLowerCase().includes(ql)) continue;
      out.push(x);
    }
    return out;
  }
  // Résumé par compte : dernière action et nombre d'actions sur 30 jours.
  function summary() {
    const min = Date.now() - 30 * 864e5, s = {};
    for (const x of items) {
      const k = s[x.user] || (s[x.user] = { last: 0, lastAction: '', count30: 0 });
      if (x.at > k.last) { k.last = x.at; k.lastAction = x.action; }
      if (x.at >= min) k.count30++;
    }
    return s;
  }
  const actions = () => [...new Set(items.map(x => x.action))].sort((a, b) => a.localeCompare(b, 'fr'));
  const accounts = () => [...new Set(items.map(x => x.user))].sort((a, b) => a.localeCompare(b, 'fr'));

  /* ----- Ce que chaque appel de l'outil signifie (en clair) ----- */
  const n = (a, w) => (Array.isArray(a) ? a.length : 0) + ' ' + w + ((Array.isArray(a) ? a.length : 0) > 1 ? 's' : '');
  const first = (a, f, k = 3) => (Array.isArray(a) ? a : []).slice(0, k).map(f).filter(Boolean).join(', ') + ((Array.isArray(a) ? a.length : 0) > k ? '…' : '');
  function describe(req) {
    const b = req.body || {}, p = req.path, m = req.method;
    if (m === 'GET' || m === 'HEAD') return null; // les consultations ne sont pas journalisées (trop nombreuses), seulement les actions
    const u = p.match(/^\/api\/admin\/users\/([^/]+)(\/(password|reset))?$/);
    if (p === '/api/send') return { action: b.auto ? 'Envoi d\'un email (envoi automatique)' : 'Envoi d\'un email', detail: 'à ' + clip(b.to, 120) + ' — objet : « ' + clip(b.subject, 120) + ' »' };
    if (p === '/api/verify-company') return { action: 'Vérification de sociétés', detail: n(b.companies, 'société') + (b.companies?.length ? ' : ' + first(b.companies, c => c.name || c.siren) : '') };
    if (p === '/api/verify-email') return { action: 'Vérification d\'emails', detail: n(b.emails, 'adresse') };
    if (p === '/api/verify-phone') return { action: 'Vérification de téléphones', detail: n(b.phones, 'numéro') };
    if (p === '/api/prospects/search') return { action: 'Recherche de sociétés', detail: [b.q && 'nom « ' + clip(b.q, 60) + ' »', b.sector && 'secteur ' + b.sector, b.region && 'région ' + b.region, b.city && 'autour de ' + clip(b.city, 40), b.size && b.size + ' salariés et plus', +b.caMin > 0 && 'CA ≥ ' + Math.round(b.caMin / 1e6) + ' M€', b.page > 1 && 'page ' + b.page].filter(Boolean).join(', ') };
    if (p === '/api/rssi') return { action: 'Recherche du RSSI', detail: clip(b.name, 120) + (b.first || b.last ? ' (nom saisi)' : '') };
    if (p === '/api/prospects/projects') return { action: 'Projets et certifications d\'une société', detail: clip(b.name, 120) };
    if (p === '/api/prospects/jobs') return { action: 'Scan des offres d\'emploi d\'une société', detail: clip(b.name, 120) };
    if (p === '/api/prospects/recruiting') return { action: 'Recherche d\'entreprises qui recrutent en alternance', detail: [b.keywords && clip(Array.isArray(b.keywords) ? b.keywords.join(', ') : b.keywords, 80), (b.city || b.region) && clip(b.city || 'région ' + b.region, 40)].filter(Boolean).join(' — ') };
    if (p === '/api/unsubscribe') return { action: 'Désinscription d\'une adresse', detail: clip(b.email, 120) };
    if (p === '/api/pipeline/followup') return { action: 'Envoi d\'une relance', detail: clip(b.email, 120) };
    if (p === '/api/pipeline/status') return { action: 'Statut changé dans le pipeline', detail: clip(b.email, 120) + ' → ' + clip(b.status, 30) };
    if (p === '/api/pipeline/note') return { action: 'Note du pipeline modifiée', detail: clip(b.email, 120) };
    if (p.startsWith('/api/pipeline/settings')) return { action: 'Réglages des relances modifiés', detail: typeof b.auto === 'boolean' ? 'relances automatiques ' + (b.auto ? 'activées' : 'désactivées') : '' };
    if (p === '/api/pipeline/remove') return { action: 'Contact retiré du pipeline', detail: clip(b.email, 120) };
    if (p === '/api/formats/learn') return null; // apprentissage automatique des formats d'email : pas une action de la personne
    if (p.startsWith('/api/pipeline/')) return { action: 'Pipeline : ' + p.split('/').pop(), detail: clip(b.email, 120) };
    if (p === '/api/antispam/resume') return { action: 'Reprise des envois (pause anti-spam levée)', detail: '' };
    if (p === '/api/antispam/check') return null;
    if (p === '/api/admin/users' && m === 'POST') return { action: 'Compte créé', detail: clip(b.username, 40) + ' (' + (b.role === 'admin' ? 'administrateur' : 'utilisateur') + ')' + (b.send ? ', identifiants envoyés par email' : '') };
    if (u && u[3] === 'password') return { action: 'Mot de passe défini pour un compte', detail: decodeURIComponent(u[1]) };
    if (u && u[3] === 'reset') return { action: 'Mot de passe provisoire généré', detail: decodeURIComponent(u[1]) + (b.send ? ', envoyé par email' : '') };
    if (u && m === 'DELETE') return { action: 'Compte supprimé', detail: decodeURIComponent(u[1]) };
    if (u && m === 'POST') return { action: typeof b.disabled === 'boolean' ? (b.disabled ? 'Compte désactivé' : 'Compte réactivé') : b.role ? 'Rôle d\'un compte modifié' : 'Compte modifié', detail: decodeURIComponent(u[1]) + (b.role ? ' → ' + (b.role === 'admin' ? 'administrateur' : 'utilisateur') : '') };
    if (p.startsWith('/api/')) return { action: 'Autre action : ' + m + ' ' + p, detail: '' };
    return null;
  }

  // Middleware : après chaque action, on note le résultat (réussite, ou erreur renvoyée par l'outil).
  function middleware(clientIp) {
    return (req, res, next) => {
      const d = describe(req);
      if (!d) return next();
      let body = null;
      const json = res.json.bind(res);
      res.json = v => { body = v; return json(v); };
      res.on('finish', () => {
        const s = req.session || {};
        const ok = res.statusCode < 400 && !(body && body.error);
        log({ user: s.user || (s.role === 'setup' ? '(création de l\'administrateur)' : ''), name: s.name, role: s.role, ip: clientIp(req), action: d.action, detail: d.detail, ok, error: body?.error || (ok ? '' : 'erreur ' + res.statusCode) });
      });
      next();
    };
  }

  return { log, list, summary, actions, accounts, middleware, days };
}
