/* ---------- Comptes et connexion ----------
   - Administrateur : ADMIN_USER et ADMIN_PASSWORD (variables d'environnement, jamais dans le dépôt).
   - Utilisateurs créés depuis la page Réglages (/admin) : users.json dans DATA_DIR, mots de passe hachés (scrypt),
     jamais stockés en clair. Un mot de passe provisoire doit être changé à la première connexion.
   - CRM_PASSWORD ne sert qu'à créer le premier administrateur (identifiant laissé vide) : il n'ouvre pas le CRM,
     et il est refusé dès qu'un administrateur existe. Ensuite, seuls les comptes (administrateur, utilisateurs) donnent accès.
   Sessions en mémoire (12 h) : relancer l'outil déconnecte tout le monde. */
import fs from 'node:fs';
import crypto from 'node:crypto';
import express from 'express';

const SESSION_MS = 12 * 60 * 60 * 1000;
const IDLE_MS = (Number(process.env.SESSION_IDLE_MIN) || 120) * 60 * 1000; // déconnexion après 2 h sans activité
const USER_RE = /^[a-z0-9][a-z0-9._-]{2,39}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ROLES = { user: 'Utilisateur (recherche des RSSI)', admin: 'Administrateur (tout le CRM)' };
// Ce qu'un simple utilisateur peut faire : rechercher des sociétés et leur RSSI, rien d'autre (pas d'envoi, de pipeline,
// de réglages, ni de recherche d'alternance). Tout le reste de l'API lui est refusé côté serveur.
const USER_API = new Set(['GET /api/config', 'GET /api/me', 'GET /api/prospects/sectors', 'GET /api/prospects/regions', 'GET /api/prospects/cities',
  'POST /api/prospects/search', 'POST /api/rssi', 'POST /api/prospects/projects']);

// Recherches coûteuses (services externes) : quota quotidien par simple utilisateur (USER_DAILY_SEARCHES, 300 par défaut).
const COSTLY = new Set(['POST /api/prospects/search', 'POST /api/rssi', 'POST /api/prospects/projects']);
const USER_QUOTA = Number(process.env.USER_DAILY_SEARCHES) || 300;
const quota = new Map(); // compte|jour -> nombre de recherches
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) => ({ salt, hash: crypto.scryptSync(String(pw), salt, 64).toString('hex') });
const checkPw = (pw, u) => !!u?.hash && crypto.timingSafeEqual(Buffer.from(hashPw(pw, u.salt).hash, 'hex'), Buffer.from(u.hash, 'hex'));
// Mot de passe provisoire : 14 caractères sans caractères ambigus (0/O, 1/l/I).
export function genPassword(n = 14) {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789-_';
  let s = ''; for (const b of crypto.randomBytes(n)) s += A[b % A.length];
  return /\d/.test(s) && /[A-Z]/.test(s) && /[a-z]/.test(s) ? s : genPassword(n);
}
const pwProblem = pw => String(pw || '').length < 10 ? 'le mot de passe doit faire au moins 10 caractères' : null;

export function registerAuth(app, { file, hosted, isHttps, clientIp, esc, sendMail, journal }) {
  const note = (req, s, action, detail, ok = true, error = '') => journal?.log({ user: s?.user, name: s?.name, role: s?.role, ip: clientIp(req), action, detail, ok, error });
  const legacy = (process.env.CRM_PASSWORD || '').trim();
  const adminUser = (process.env.ADMIN_USER || '').trim().toLowerCase(), adminPass = (process.env.ADMIN_PASSWORD || '').trim();
  const adminOn = !!adminUser && !!adminPass;

  const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')).users || {}; } catch { return {}; } };
  let users = load();
  const save = () => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ users }, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); };

  const enabled = () => !!legacy || adminOn || Object.keys(users).length > 0;
  const hasAdmin = () => adminOn || Object.values(users).some(u => u.role === 'admin' && !u.disabled);
  if (hosted && !legacy && !hasAdmin()) {
    console.error("\n  Démarrage refusé : l'outil est hébergé en ligne sans accès protégé.\n  Ajoute CRM_PASSWORD (puis crée le compte administrateur depuis la page), ou ADMIN_USER et ADMIN_PASSWORD, dans les variables d'environnement de l'hébergeur.\n");
    process.exit(1);
  }

  const sessions = new Map(); // jeton -> { exp, user, name, role, mustChange }
  /* Anti-essais en série, sans blocage global (un attaquant ne doit pas pouvoir fermer le CRM à tout le monde) :
     - par adresse IP : 20 échecs en 15 min bloquent cette adresse ;
     - par compte + adresse : 5 échecs bloquent ce couple, de 1 min puis 2, 4, 8… jusqu'à 60 min ;
     - par compte, toutes adresses confondues : chaque échec récent ajoute un délai de réponse (jusqu'à 5 s), sans bloquer le vrai titulaire. */
  const failures = []; // { t, ip, user }
  const locks = new Map(); // compte|ip -> { until, level }
  const WIN = 15 * 60 * 1000;
  const recent = (now, f) => failures.filter(x => now - x.t < WIN && f(x)).length;
  const lockOf = k => { const l = locks.get(k); return l && l.until > Date.now() ? l : null; };
  const cookieOf = (req, name) => (req.headers.cookie || '').split(';').map(c => c.trim().split('=')).find(c => c[0] === name)?.[1] || '';
  const sessionOf = req => {
    const k = cookieOf(req, 'crm_session'), s = sessions.get(k), now = Date.now();
    if (!s) return null;
    if (s.exp <= now || now - (s.seen || 0) > IDLE_MS) { sessions.delete(k); return null; } // expirée ou inactive trop longtemps
    s.seen = now;
    return s;
  };
  const revoke = user => { for (const [k, s] of sessions) if (s.user === user) sessions.delete(k); };
  const publicUser = (k, u) => ({ username: k, name: u.name || '', email: u.email || '', role: u.role, roleLabel: ROLES[u.role] || u.role, created: u.created, createdBy: u.createdBy || '', lastLogin: u.lastLogin || null, mustChange: !!u.mustChange, disabled: !!u.disabled });

  /* ----- Pages de connexion et de changement de mot de passe ----- */
  const page = (title, intro, body, msg, ok) => `<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="robots" content="noindex"><title>${title} — CRM</title>
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f5f7;color:#1d1d1f;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display","Helvetica Neue","Inter",Arial,sans-serif;font-size:14.5px;letter-spacing:-.01em;padding:16px;-webkit-font-smoothing:antialiased}
form{width:100%;max-width:400px;background:#fff;border-radius:22px;padding:40px 36px;box-shadow:0 2px 6px rgba(0,0,0,.03),0 12px 40px rgba(0,0,0,.07)}
.logo{width:44px;height:44px;border-radius:12px;background:#1d1d1f;display:grid;place-items:center;margin:0 auto 18px}h1{font-size:26px;font-weight:700;letter-spacing:-.03em;margin:0 0 6px;text-align:center}p{margin:0 0 24px;color:#6e6e73;font-size:14.5px;text-align:center;line-height:1.45}
label{display:block;font-weight:500;font-size:13.5px;margin:14px 0 6px;color:#424245}label small{font-weight:400;color:#6e6e73}input{width:100%;border:1px solid #d2d2d7;border-radius:12px;padding:12px 14px;font-size:15px;font-family:inherit;transition:border-color .2s,box-shadow .2s}
input:focus{outline:none;border-color:#0071e3;box-shadow:0 0 0 4px rgba(0,113,227,.16)}button{width:100%;margin-top:22px;background:#0071e3;color:#fff;border:0;border-radius:980px;padding:12px;font-size:15px;font-weight:500;font-family:inherit;cursor:pointer;transition:background .2s}button:hover{background:#0077ed}button:active{transform:scale(.99)}
.err,.ok{margin:0 0 16px;padding:11px 14px;border-radius:12px;font-size:13.5px;font-weight:500}.err{background:#fdecee;color:#d70015}.ok{background:#e9f7ee;color:#1f8a3b}a{color:#0071e3;font-size:14px;text-decoration:none}a:hover{text-decoration:underline}</style></head>
<body>${body.replace('%MSG%', msg ? `<div class="${ok ? 'ok' : 'err'}">${esc(msg)}</div>` : '').replace('%HEAD%', `<div class="logo"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg></div><h1>${title}</h1><p>${intro}</p>`)}</body></html>`;
  const loginPage = msg => page('CRM · Vérification &amp; envoi', 'Accès réservé. Connecte-toi pour continuer.', `<form method="post" action="/login">%HEAD%%MSG%
<label for="u">Identifiant${legacy && !hasAdmin() ? ' <small>(laisse vide la première fois, avec CRM_PASSWORD, pour créer l\'administrateur)</small>' : ''}</label><input id="u" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" ${legacy && !hasAdmin() ? '' : 'required'} autofocus>
<label for="pw">Mot de passe</label><input id="pw" name="password" type="password" autocomplete="current-password" required><button type="submit">Se connecter</button></form>`, msg);
  const passwordPage = (s, msg, ok) => page('Changer mon mot de passe', s.mustChange ? 'Ton mot de passe est provisoire : choisis-en un nouveau pour accéder au CRM.' : 'Connecté en tant que <b>' + esc(s.user) + '</b>.', `<form method="post" action="/password">%HEAD%%MSG%
<label for="c">Mot de passe actuel</label><input id="c" name="current" type="password" autocomplete="current-password" required>
<label for="n">Nouveau mot de passe <small>(10 caractères minimum)</small></label><input id="n" name="next" type="password" autocomplete="new-password" minlength="10" required>
<label for="n2">Confirme le nouveau mot de passe</label><input id="n2" name="next2" type="password" autocomplete="new-password" minlength="10" required>
<button type="submit">Enregistrer</button>${s.mustChange ? '' : '<p style="margin:14px 0 0"><a href="/">Retour au CRM</a></p>'}</form>`, msg, ok);

  const setCookie = (req, res, token, maxAge) => res.set('Set-Cookie', `crm_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`);
  const open = (req, res, s) => {
    const now = Date.now();
    for (const [k, x] of sessions) if (x.exp < now) sessions.delete(k);
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { ...s, exp: now + SESSION_MS, seen: now });
    if (req.path === '/login') note(req, s, 'Connexion', s.role === 'setup' ? 'avec CRM_PASSWORD (création de l\'administrateur)' : '');
    setCookie(req, res, token, SESSION_MS / 1000);
    res.redirect(s.role === 'setup' ? '/setup' : s.mustChange ? '/password' : '/');
  };

  app.get('/login', (req, res) => (!enabled() || sessionOf(req) ? res.redirect('/') : res.send(loginPage(''))));
  app.post('/login', express.urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
    const now = Date.now(), ip = clientIp(req);
    while (failures.length && now - failures[0].t > WIN) failures.shift();
    if (failures.length > 5000) failures.splice(0, failures.length - 5000);
    const user = String(req.body?.username || '').trim().toLowerCase().slice(0, 60), pw = String(req.body?.password || '');
    const pair = user + '|' + ip;
    const lock = lockOf(pair);
    if (recent(now, f => f.ip === ip) >= 20 || lock) {
      note(req, { user: user || '(identifiant vide)' }, 'Connexion bloquée', lock ? 'trop d\'échecs pour ce compte depuis cette adresse' : 'trop d\'échecs depuis cette adresse', false, 'trop de tentatives');
      const mins = lock ? Math.ceil((lock.until - now) / 60000) : 15;
      return res.status(429).send(loginPage('Trop de tentatives. Réessaie dans ' + mins + ' minute' + (mins > 1 ? 's' : '') + '.'));
    }
    // Ralentissement par compte : rend la force brute très lente, même répartie sur beaucoup d'adresses.
    const slow = Math.min(5000, recent(now, f => f.user === user) * 500);
    if (slow) await new Promise(r => setTimeout(r, slow));
    const ok = s => { failures.splice(0, failures.length, ...failures.filter(f => !(f.user === user && f.ip === ip))); locks.delete(pair); return open(req, res, s); };
    if (adminOn && user && same(user, adminUser) && same(pw, adminPass)) return ok({ user: adminUser, name: 'Administrateur', role: 'admin', env: true });
    const u = users[user];
    if (u && !u.disabled && checkPw(pw, u)) { u.lastLogin = now; save(); return ok({ user, name: u.name || user, role: u.role, mustChange: !!u.mustChange }); }
    // CRM_PASSWORD : uniquement pour créer le premier administrateur, refusé dès qu'il existe.
    if (legacy && !user && !hasAdmin() && same(pw, legacy)) return ok({ user: '', name: 'Création de l\'administrateur', role: 'setup', legacy: true });
    failures.push({ t: now, ip, user });
    if (recent(now, f => f.user === user && f.ip === ip) >= 5) {
      const prev = locks.get(pair), level = prev ? Math.min(prev.level + 1, 6) : 0;
      locks.set(pair, { until: now + Math.min(60, 2 ** level) * 60000, level });
      if (locks.size > 5000) for (const [k, l] of locks) if (l.until < now) locks.delete(k);
    }
    note(req, { user: user || '(identifiant vide)' }, 'Connexion refusée', u?.disabled ? 'compte désactivé' : users[user] || (adminOn && user === adminUser) ? 'mauvais mot de passe' : 'identifiant inconnu', false, 'identifiant ou mot de passe incorrect');
    res.status(401).send(loginPage('Identifiant ou mot de passe incorrect.'));
  });
  // Déconnexion : depuis le CRM lui-même (lien du menu) ; un lien venu d'un autre site n'affiche qu'une confirmation.
  const logout = (req, res) => { const s = sessionOf(req); if (s) note(req, s, 'Déconnexion', ''); sessions.delete(cookieOf(req, 'crm_session')); setCookie(req, res, '', 0); res.redirect('/login'); };
  app.get('/logout', (req, res) => {
    const site = String(req.headers['sec-fetch-site'] || '');
    if (site && site !== 'same-origin' && site !== 'none') return res.send(page('Se déconnecter', 'Confirme la déconnexion du CRM.', '<form method="post" action="/logout">%HEAD%<button type="submit">Se déconnecter</button></form>', ''));
    logout(req, res);
  });
  app.post('/logout', express.urlencoded({ extended: false, limit: '1kb' }), logout);

  // Tout le reste est fermé tant qu'on n'est pas connecté ; un mot de passe provisoire doit d'abord être changé.
  app.use((req, res, next) => {
    if (!enabled()) return next();
    res.set('X-Robots-Tag', 'noindex, nofollow');
    const s = sessionOf(req);
    if (!s) return req.path.startsWith('/api/') ? res.status(401).json({ error: 'Session expirée : recharge la page et reconnecte-toi' }) : res.redirect('/login');
    if (s.role === 'setup' && (hasAdmin() || req.path !== '/setup')) { if (hasAdmin()) sessions.delete(cookieOf(req, 'crm_session')); return req.path.startsWith('/api/') ? res.status(403).json({ error: 'crée d\'abord le compte administrateur' }) : res.redirect(hasAdmin() ? '/login' : '/setup'); }
    if (s.mustChange && req.path !== '/password') return req.path.startsWith('/api/') ? res.status(403).json({ error: 'change d\'abord ton mot de passe provisoire' }) : res.redirect('/password');
    req.session = s;
    if (s.role !== 'admin' && req.path.startsWith('/api/') && !USER_API.has(req.method + ' ' + req.path)) { if (req.method !== 'GET') note(req, s, 'Action refusée (réservée aux administrateurs)', req.method + ' ' + req.path, false, 'droits insuffisants'); return res.status(403).json({ error: 'réservé aux administrateurs' }); }
    // Quota quotidien par utilisateur sur les recherches coûteuses (annuaire, recherche web, Tavily) : un compte ne peut pas épuiser les quotas de tous.
    if (s.role !== 'admin' && COSTLY.has(req.method + ' ' + req.path)) {
      const day = new Date().toISOString().slice(0, 10), k = s.user + '|' + day, n = (quota.get(k) || 0) + 1;
      if (quota.size > 2000) for (const key of quota.keys()) if (!key.endsWith(day)) quota.delete(key);
      if (n > USER_QUOTA) { if (n === USER_QUOTA + 1) note(req, s, 'Quota de recherches atteint', USER_QUOTA + ' recherches aujourd\'hui', false, 'quota quotidien atteint'); return res.status(429).json({ error: 'Quota du jour atteint (' + USER_QUOTA + ' recherches) : reprise demain, ou demande à un administrateur' }); }
      quota.set(k, n);
    }
    next();
  });
  // Journal : chaque action faite après la connexion est notée avec le compte qui l'a faite (voir journal.js).
  if (journal) app.use(journal.middleware(clientIp));

  app.get('/password', (req, res) => {
    if (!users[req.session?.user]) return res.redirect('/'); // admin (variables d'environnement) ou mot de passe d'équipe : pas modifiable ici
    res.send(passwordPage(req.session, ''));
  });
  app.post('/password', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
    const s = req.session, u = users[s?.user];
    if (!u) return res.redirect('/');
    const { current, next: nx, next2 } = req.body || {};
    if (!checkPw(current, u)) return res.status(400).send(passwordPage(s, 'Mot de passe actuel incorrect.'));
    if (nx !== next2) return res.status(400).send(passwordPage(s, 'Les deux nouveaux mots de passe ne sont pas identiques.'));
    const bad = pwProblem(nx) || (nx === current ? 'le nouveau mot de passe doit être différent du provisoire' : null);
    if (bad) return res.status(400).send(passwordPage(s, bad.charAt(0).toUpperCase() + bad.slice(1) + '.'));
    Object.assign(u, hashPw(nx), { mustChange: false, changedAt: Date.now() }); save();
    note(req, s, 'Mot de passe changé (par l\'utilisateur)', s.mustChange ? 'mot de passe provisoire remplacé' : '');
    revoke(s.user); // les autres sessions de ce compte sont fermées
    open(req, res, { user: s.user, name: u.name || s.user, role: u.role, mustChange: false });
  });

  /* ----- Création du compte administrateur depuis le navigateur (sans variable d'environnement) -----
     Possible tant qu'aucun administrateur n'existe : connecté avec le mot de passe d'équipe, ou en local sans accès protégé. */
  const local = req => !hosted && /^(::1|127\.|::ffff:127\.)/.test(String(req.socket.remoteAddress || '')) && !req.headers['x-forwarded-for'] && !req.headers['cf-connecting-ip'];
  const canSetup = req => !hasAdmin() && (req.session ? req.session.role === 'setup' : !enabled() && local(req));
  const setupPage = msg => page('Créer le compte administrateur', 'Choisis l\'identifiant et le mot de passe de l\'administrateur. Il pourra ensuite créer les comptes des utilisateurs dans Réglages.', `<form method="post" action="/setup">%HEAD%%MSG%
<label for="u">Identifiant <small>(minuscules, chiffres, . _ -)</small></label><input id="u" name="username" required pattern="[a-z0-9][a-z0-9._\\-]{2,39}" autocomplete="username" autocapitalize="none" spellcheck="false" autofocus>
<label for="nm">Nom <small>(facultatif)</small></label><input id="nm" name="name">
<label for="n">Mot de passe <small>(10 caractères minimum)</small></label><input id="n" name="next" type="password" autocomplete="new-password" minlength="10" required>
<label for="n2">Confirme le mot de passe</label><input id="n2" name="next2" type="password" autocomplete="new-password" minlength="10" required>
<button type="submit">Créer le compte</button></form>`, msg);
  app.get('/setup', (req, res) => canSetup(req) ? res.send(setupPage('')) : res.redirect(hasAdmin() ? '/' : '/login'));
  app.post('/setup', express.urlencoded({ extended: false, limit: '2kb' }), (req, res) => {
    if (!canSetup(req)) return res.redirect('/');
    const username = String(req.body?.username || '').trim().toLowerCase(), { next: nx, next2 } = req.body || {};
    if (!USER_RE.test(username)) return res.status(400).send(setupPage('Identifiant invalide : 3 à 40 caractères, lettres minuscules, chiffres, point, tiret ou souligné.'));
    if (nx !== next2) return res.status(400).send(setupPage('Les deux mots de passe ne sont pas identiques.'));
    if (pwProblem(nx)) return res.status(400).send(setupPage('Le mot de passe doit faire au moins 10 caractères.'));
    users[username] = { name: String(req.body?.name || '').trim().slice(0, 80), email: '', role: 'admin', ...hashPw(nx), mustChange: false, created: Date.now(), createdBy: 'création initiale' };
    save();
    note(req, { user: username, name: users[username].name, role: 'admin' }, 'Compte administrateur créé (création initiale)', username);
    for (const [k, x] of sessions) if (x.legacy) sessions.delete(k); // les sessions ouvertes avec CRM_PASSWORD sont fermées : il ne sert plus
    open(req, res, { user: username, name: users[username].name || username, role: 'admin' });
  });

  // Qui est connecté (pour la barre du haut).
  app.get('/api/me', (req, res) => {
    const s = req.session;
    res.json(s ? { user: s.user, name: s.name, role: s.role, admin: s.role === 'admin', canChangePassword: !!users[s.user], setup: canSetup(req) }
      : { user: null, role: 'admin', admin: true, open: true, setup: canSetup(req) });
  });

  /* ----- Page Réglages (administrateurs seulement) ----- */
  const adminOnly = (req, res, next) => {
    if (!enabled()) return req.path.startsWith('/api/') ? res.status(403).json({ error: 'crée d\'abord le compte administrateur (page /setup)' }) : res.redirect('/setup');
    if (req.session?.role !== 'admin') return req.path.startsWith('/api/') ? res.status(403).json({ error: 'réservé aux administrateurs' }) : res.status(403).send(page('Accès refusé', 'Cette page est réservée aux administrateurs.', '<form>%HEAD%<a href="/">Retour au CRM</a></form>', ''));
    next();
  };
  app.get(['/admin', '/admin.html'], adminOnly, (req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile('admin.html', { root: 'private' }); });
  app.get('/admin.js', adminOnly, (req, res) => { res.set('Cache-Control', 'no-cache'); res.type('js').sendFile('admin.js', { root: 'private' }); });

  // Message envoyé à un utilisateur avec ses identifiants.
  async function mailCredentials(req, u, username, password, reset) {
    const url = (isHttps(req) ? 'https' : 'http') + '://' + req.headers.host + '/login';
    const text = `Bonjour${u.name ? ' ' + u.name.split(' ')[0] : ''},\n\n${reset ? 'Ton mot de passe du CRM a été réinitialisé.' : 'Un compte a été créé pour toi sur le CRM.'}\n\nAdresse : ${url}\nIdentifiant : ${username}\nMot de passe provisoire : ${password}\n\nTu devras choisir un nouveau mot de passe à la première connexion.\nSi tu n'es pas à l'origine de cette demande, préviens l'administrateur.\n`;
    return sendMail({ to: u.email, subject: reset ? 'CRM : ton nouveau mot de passe provisoire' : 'CRM : tes identifiants de connexion', text });
  }

  app.get('/api/admin/users', adminOnly, (req, res) => {
    const sum = journal ? journal.summary() : {};
    const act = k => sum[k] ? { lastAction: sum[k].last, lastActionLabel: sum[k].lastAction, actions30: sum[k].count30 } : { lastAction: null, lastActionLabel: '', actions30: 0 };
    res.json({ users: Object.entries(users).map(([k, u]) => ({ ...publicUser(k, u), ...act(k) })).sort((a, b) => b.created - a.created), admin: { username: adminOn ? adminUser : '', fromEnv: true, ...(adminOn ? act(adminUser) : {}) }, legacy: !!legacy, roles: ROLES });
  });
  // Journal des actions : qui a fait quoi (filtres : compte, type d'action, texte, période, échecs seulement).
  app.get('/api/admin/journal', adminOnly, (req, res) => {
    if (!journal) return res.json({ items: [], actions: [], accounts: [], days: 0 });
    const q = req.query || {};
    res.json({ items: journal.list({ user: String(q.user || ''), action: String(q.action || ''), q: String(q.q || '').slice(0, 100), days: +q.days || 30, limit: +q.limit || 500, failed: q.failed === '1' }),
      actions: journal.actions(), accounts: journal.accounts(), days: journal.days });
  });
  app.post('/api/admin/users', adminOnly, async (req, res, next) => {
    try {
      const b = req.body || {}, username = String(b.username || '').trim().toLowerCase(), email = String(b.email || '').trim().toLowerCase();
      if (!USER_RE.test(username)) return res.status(400).json({ error: 'identifiant invalide : 3 à 40 caractères, lettres minuscules, chiffres, point, tiret ou souligné' });
      if (users[username] || (adminOn && username === adminUser)) return res.status(409).json({ error: 'cet identifiant existe déjà' });
      if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: 'adresse email invalide' });
      if (b.send && !email) return res.status(400).json({ error: 'renseigne l\'email pour envoyer les identifiants' });
      const role = ROLES[b.role] ? b.role : 'user';
      const chosen = String(b.password || ''), password = chosen || genPassword();
      if (chosen && pwProblem(chosen)) return res.status(400).json({ error: pwProblem(chosen) });
      const mustChange = typeof b.mustChange === 'boolean' ? b.mustChange : !chosen; // mot de passe choisi : pas de changement imposé, sauf demande
      const u = users[username] = { name: String(b.name || '').trim().slice(0, 80), email, role, ...hashPw(password), mustChange, created: Date.now(), createdBy: req.session?.user || '' };
      save();
      const mail = b.send ? await mailCredentials(req, u, username, password, false) : null;
      res.json({ user: publicUser(username, u), password: chosen ? '' : password, chosen: !!chosen, mail });
    } catch (e) { next(e); }
  });
  // Définir soi-même le mot de passe d'un utilisateur (sans email).
  app.post('/api/admin/users/:u/password', adminOnly, (req, res) => {
    const k = String(req.params.u).toLowerCase(), u = users[k], pw = String(req.body?.password || '');
    if (!u) return res.status(404).json({ error: 'utilisateur introuvable' });
    if (pwProblem(pw)) return res.status(400).json({ error: pwProblem(pw) });
    Object.assign(u, hashPw(pw), { mustChange: !!req.body?.mustChange }); save(); revoke(k);
    res.json({ user: publicUser(k, u) });
  });
  app.post('/api/admin/users/:u/reset', adminOnly, async (req, res, next) => {
    try {
      const k = String(req.params.u).toLowerCase(), u = users[k];
      if (!u) return res.status(404).json({ error: 'utilisateur introuvable' });
      if (req.body?.send && !u.email) return res.status(400).json({ error: 'cet utilisateur n\'a pas d\'email' });
      const password = genPassword();
      Object.assign(u, hashPw(password), { mustChange: true }); save(); revoke(k);
      const mail = req.body?.send ? await mailCredentials(req, u, k, password, true) : null;
      res.json({ user: publicUser(k, u), password, mail });
    } catch (e) { next(e); }
  });
  app.post('/api/admin/users/:u', adminOnly, (req, res) => {
    const k = String(req.params.u).toLowerCase(), u = users[k], b = req.body || {};
    if (!u) return res.status(404).json({ error: 'utilisateur introuvable' });
    if (b.email != null) { const e = String(b.email).trim().toLowerCase(); if (e && !EMAIL_RE.test(e)) return res.status(400).json({ error: 'adresse email invalide' }); u.email = e; }
    if (b.name != null) u.name = String(b.name).trim().slice(0, 80);
    if (ROLES[b.role]) u.role = b.role;
    const lastAdmin = u.role === 'admin' && !adminOn && Object.values(users).filter(x => x.role === 'admin' && !x.disabled).length <= 1;
    if (lastAdmin && (b.disabled === true || (b.role && b.role !== 'admin'))) return res.status(400).json({ error: 'c\'est le dernier administrateur : crée d\'abord un autre administrateur' });
    if (typeof b.disabled === 'boolean') { u.disabled = b.disabled; if (b.disabled) revoke(k); }
    save(); if (b.role) revoke(k); // nouveau rôle : reconnexion
    res.json({ user: publicUser(k, u) });
  });
  app.delete('/api/admin/users/:u', adminOnly, (req, res) => {
    const k = String(req.params.u).toLowerCase();
    if (!users[k]) return res.status(404).json({ error: 'utilisateur introuvable' });
    if (users[k].role === 'admin' && !adminOn && Object.values(users).filter(x => x.role === 'admin' && !x.disabled).length <= 1) return res.status(400).json({ error: 'c\'est le dernier administrateur : crée d\'abord un autre administrateur' });
    if (k === req.session?.user) return res.status(400).json({ error: 'tu ne peux pas supprimer ton propre compte' });
    delete users[k]; save(); revoke(k);
    res.json({ ok: true });
  });

  return { enabled, sessionOf, adminOn: () => adminOn, legacy: () => !!legacy };
}
