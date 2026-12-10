import 'dotenv/config';
import express from 'express';
import net from 'node:net';
import dns from 'node:dns/promises';
import nodemailer from 'nodemailer';
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { registerProspection, SECTORS, industryOf, compliance } from './prospection.js';
import { registerAntispam } from './antispam.js';
import { createJournal } from './journal.js';
import { registerPipeline } from './pipeline.js';
import { registerAuth } from './users.js'; // version complète : distingue mobile et fixe

const app = express();
app.disable('x-powered-by');
// En-têtes de sécurité :
// - CSP : seuls les scripts du CRM lui-même s'exécutent (aucun script en ligne ni venu d'ailleurs), formulaires vers le CRM seulement,
//   seule la carte OpenStreetMap peut être intégrée ; la page ne peut pas être affichée dans une autre page.
// - HSTS (en https) : le navigateur n'utilise plus que https pour ce site.
// - Permissions-Policy : ni caméra, ni micro, ni localisation, ni paiement.
const CSP = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'", "connect-src 'self'",
  "frame-src https://www.openstreetmap.org", "form-action 'self'", "frame-ancestors 'none'", "base-uri 'none'", "object-src 'none'"].join('; ');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': CSP,
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin' });
  if (isHttps(req)) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});
app.use(express.json({ limit: '2mb' }));
// Une fonction asynchrone qui échoue renvoie une erreur propre au lieu de laisser la demande sans réponse.
const safe = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/* ---------- Accès protégé : comptes et page Réglages (voir users.js) ---------- */
// Administrateur : ADMIN_USER et ADMIN_PASSWORD. Utilisateurs : créés depuis /admin. CRM_PASSWORD : mot de passe d'équipe (facultatif).
// Hébergé en ligne (Render ou HOSTED=true), l'outil refuse de démarrer sans accès protégé.
const HOSTED = !!process.env.RENDER || String(process.env.HOSTED).toLowerCase() === 'true';
// Adresse du visiteur (limites de connexion, journal). On ne croit un en-tête que s'il est posé par un relais de confiance :
// - Render passe par Cloudflare, qui écrase toujours CF-Connecting-IP avec la vraie adresse (un visiteur ne peut pas la falsifier) ;
// - derrière un tunnel local (ngrok, Pinggy, cloudflared), la connexion arrive de la machine elle-même : on prend la DERNIÈRE adresse
//   de X-Forwarded-For, ajoutée par le tunnel. CF-Connecting-IP y est ignoré : ngrok le transmet tel quel, un visiteur pourrait l'inventer.
// Hors relais, on ne fait jamais confiance à ces en-têtes.
const clientIp = req => {
  const direct = String(req.socket.remoteAddress || '');
  const local = /^(::1|127\.|::ffff:127\.)/.test(direct);
  if (!HOSTED && !local) return direct;
  const last = h => String(req.headers[h] || '').split(',').map(x => x.trim()).filter(Boolean).pop() || '';
  if (process.env.RENDER || String(process.env.TRUST_CF_IP).toLowerCase() === 'true') return last('cf-connecting-ip') || last('x-forwarded-for') || direct;
  return last('x-forwarded-for') || direct;
};
const isHttps = req => req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
const esc = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Contrôle de bon fonctionnement pour l'hébergeur (ne révèle rien).
app.get('/healthz', (req, res) => res.type('text').send('ok'));

if (process.env.DATA_DIR) fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
// Anti-spam (voir antispam.js) : la page de désinscription /u/… est publique, elle est donc montée avant le contrôle d'accès.
const DATA_DIR_PREFIX = process.env.DATA_DIR ? process.env.DATA_DIR.replace(/\/+$/, '') + '/' : '';
// Journal des actions de chaque compte (voir journal.js), consultable dans Réglages.
const journal = createJournal({ file: DATA_DIR_PREFIX + 'journal.jsonl' });
const spam = registerAntispam(app, { file: DATA_DIR_PREFIX + 'envois.json', secretFile: DATA_DIR_PREFIX + 'cle-desinscription.txt', esc,
  unsubscribed: () => unsubscribed(), unsubscribe: email => addUnsub(email), dkimKey: () => dkimOptions() });
const auth = registerAuth(app, {
  file: (process.env.DATA_DIR ? process.env.DATA_DIR.replace(/\/+$/, '') + '/' : '') + 'users.json',
  hosted: HOSTED, isHttps, clientIp, esc, sendMail: systemMail, journal,
});
spam.mountApi(app);

// Page principale : envoyée compressée (4 fois plus légère), et pas renvoyée du tout si le navigateur l'a déjà.
let pageCache = null;
function indexPage() {
  const st = fs.statSync('public/index.html');
  if (!pageCache || pageCache.m !== st.mtimeMs) {
    const raw = fs.readFileSync('public/index.html');
    pageCache = { m: st.mtimeMs, raw, gz: zlib.gzipSync(raw, { level: 9 }), etag: '"' + Math.round(st.mtimeMs).toString(36) + '-' + raw.length.toString(36) + '"' };
  }
  return pageCache;
}
app.get(['/', '/index.html'], (req, res) => {
  const p = indexPage();
  res.set({ 'Content-Type': 'text/html; charset=utf-8', ETag: p.etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
  if (req.headers['if-none-match'] === p.etag) return res.status(304).end();
  if (/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) { res.set('Content-Encoding', 'gzip'); return res.send(p.gz); }
  res.send(p.raw);
});
app.use(express.static('public'));

const PORT = process.env.PORT || 3000;
const EMAIL_RE = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$/;

/* ---------- Cache mémoire ---------- */
// Garde 10 minutes les réponses déjà obtenues (annuaire, Pappers, serveurs mail d'un domaine) : une même
// société ou un même domaine n'est interrogé qu'une fois, y compris quand plusieurs demandes arrivent en même temps.
const CACHE = new Map();
const CACHE_TTL = 10 * 60 * 1000;
function cached(key, fn, keep = () => true) {
  const hit = CACHE.get(key);
  if (hit && Date.now() - hit.t < CACHE_TTL) return hit.p;
  if (CACHE.size > 5000) CACHE.clear();
  const p = Promise.resolve().then(fn);
  CACHE.set(key, { t: Date.now(), p });
  p.then(v => { if (!keep(v)) CACHE.delete(key); }, () => CACHE.delete(key)); // on ne garde pas les échecs
  return p;
}

/* ---------- Vérification EMAIL ---------- */
// Étape 1 : syntaxe. Étape 2 : le domaine a-t-il un serveur mail (MX) ?
// Étape 3 (optionnelle) : sonde SMTP — on demande au serveur si la boîte existe.
async function verifyEmail(email) {
  const v = (email || '').trim().toLowerCase();
  const out = { email: v, syntax: false, mx: false, smtp: null, status: 'invalide', reason: '' };
  if (!EMAIL_RE.test(v)) { out.reason = 'syntaxe invalide'; return out; }
  out.syntax = true;
  const domain = v.split('@')[1];
  const mx = await cached('mx:' + domain, async () => {
    try {
      return ((await dns.resolveMx(domain)) || []).filter(r => r.exchange).sort((a, b) => a.priority - b.priority);
    } catch (e) {
      if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') return []; // réponse sûre : pas de serveur mail
      throw e; // panne réseau passagère : on ne la met pas en cache
    }
  }).catch(() => []);
  if (!mx.length) { out.reason = 'aucun serveur mail (MX) pour le domaine'; return out; }
  out.mx = true;
  out.status = 'à vérifier';
  out.reason = 'domaine valide (MX présent)';

  if (String(process.env.SMTP_PROBE).toLowerCase() === 'true') {
    try {
      const res = await smtpProbe(mx[0].exchange, v);
      out.smtp = res.code;
      if (res.ok) { out.status = 'valide'; out.reason = 'boîte acceptée par le serveur'; }
      else if (res.code === 'catch_all') { out.status = 'à vérifier'; out.reason = 'serveur accepte tout (catch-all)'; }
      else { out.status = 'invalide'; out.reason = 'boîte refusée par le serveur'; }
    } catch (e) {
      out.reason = 'sonde SMTP impossible (' + (e.message || 'timeout') + ') — domaine OK';
    }
  }
  return out;
}

// Dialogue SMTP minimal : HELO / MAIL FROM / RCPT TO. Ne révèle pas toujours la vérité
// (Gmail, Outlook répondent souvent OK à tout). À utiliser avec prudence.
function smtpProbe(host, email) {
  const from = process.env.PROBE_FROM || 'verify@example.com';
  const fromDomain = from.split('@')[1] || 'example.com';
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(25, host);
    let stage = 0;
    let done = false;
    const finish = (r, err) => { if (done) return; done = true; try { socket.end(); } catch {} err ? reject(err) : resolve(r); };
    socket.setTimeout(8000);
    socket.on('timeout', () => finish(null, new Error('timeout')));
    socket.on('error', e => finish(null, e));
    let pending = '';
    const step = code => {
      if (stage === 0) { if (code === 220) { socket.write(`HELO ${fromDomain}\r\n`); stage = 1; } else finish(null, new Error('pas de bannière')); }
      else if (stage === 1) { if (code >= 400) return finish(null, new Error('HELO refusé')); socket.write(`MAIL FROM:<${from}>\r\n`); stage = 2; }
      else if (stage === 2) { if (code >= 400) return finish(null, new Error('expéditeur refusé')); socket.write(`RCPT TO:<${email}>\r\n`); stage = 3; }
      else if (stage === 3) {
        try { socket.write('QUIT\r\n'); } catch {}
        if (code >= 200 && code < 300) finish({ ok: true, code: 'accepted' });
        else if (code === 550 || code === 551 || code === 553) finish({ ok: false, code: 'rejected' });
        else finish(null, new Error('réponse ' + code)); // refus temporaire ou anti-spam : on ne conclut pas
      }
    };
    socket.on('data', buf => {
      pending += buf.toString();
      let i;
      while (!done && (i = pending.indexOf('\n')) > -1) {
        const line = pending.slice(0, i); pending = pending.slice(i + 1);
        if (/^\d{3}(\s|$)/.test(line)) step(parseInt(line, 10)); // « 250-… » = suite de réponse, on attend la dernière ligne
      }
    });
  });
}

/* ---------- Vérification TÉLÉPHONE ---------- */
// Valide le format et déduit mobile/fixe via libphonenumber. L'activité réelle d'un
// numéro (ligne attribuée/joignable) nécessite une API HLR payante — point d'extension plus bas.
const PHONE_TYPE = { MOBILE: 'mobile', FIXED_LINE: 'fixe', FIXED_LINE_OR_MOBILE: 'fixe ou mobile', VOIP: 'ligne Internet', TOLL_FREE: 'numéro gratuit', PREMIUM_RATE: 'numéro surtaxé', SHARED_COST: 'coût partagé', PERSONAL_NUMBER: 'numéro personnel', PAGER: 'pager', UAN: 'numéro unique', VOICEMAIL: 'messagerie' };
function verifyPhone(phone, country = 'FR') {
  const raw = (phone || '').trim();
  const out = { phone: raw, valid: false, e164: '', type: '', status: 'invalide', reason: '' };
  if (!raw) { out.reason = 'vide'; return out; }
  const p = parsePhoneNumberFromString(raw, country);
  if (!p || !p.isValid()) { out.reason = 'numéro invalide'; return out; }
  out.valid = true;
  out.e164 = p.number;
  out.type = PHONE_TYPE[p.getType()] || '';
  out.status = 'valide';
  out.reason = 'valide' + (p.country || out.type ? ' (' + [p.country, out.type].filter(Boolean).join(', ') + ')' : '');
  return out;
  // Pour vérifier l'activité réelle : brancher ici un appel à une API HLR
  // (ex. HLR Lookups, Twilio Lookup) avec ta clé, et renvoyer le statut "actif/inactif".
}

/* ---------- Vérification SOCIÉTÉ ---------- */
// Interroge l'annuaire public des entreprises françaises (API « Recherche d'entreprises » de l'État,
// gratuite et sans clé) : la société existe-t-elle, est-elle active ou fermée, quel est son nom officiel,
// son SIREN et l'adresse de son siège. Seul le nom (ou le SIREN) est envoyé à ce service.
const COMPANY_API = 'https://recherche-entreprises.api.gouv.fr/search';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const normName = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase()
  .replace(/[^A-Z0-9]+/g, ' ')
  .replace(/\b(SARL|SAS|SASU|SA|EURL|SCI|SNC|SCOP|SELARL|EI|EIRL|ET|CIE|STE|SOCIETE|LA|LE|LES|DE|DU|DES)\b/g, ' ')
  .replace(/\s+/g, ' ').trim();
const frDate = d => (d ? d.split('-').reverse().join('/') : '');

/* ---------- Compléments : Pappers, societe.com, dirigeants, lien email ↔ société ---------- */
// Pappers : contrôle automatique si PAPPERS_API_KEY est renseignée dans .env (1 crédit par société), sinon simple lien.
// societe.com et LinkedIn n'offrent pas d'accès automatique autorisé : l'outil donne des liens directs à ouvrir.
const normP = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/[^A-Z]+/g, ' ').trim();
const titleCase = s => String(s || '').toLowerCase().replace(/(^|[\s\-'])\p{L}/gu, c => c.toUpperCase());
const EFFECTIF = { NN: 'pas de salarié', '00': '0 salarié', '01': '1 à 2 salariés', '02': '3 à 5 salariés', '03': '6 à 9 salariés', 11: '10 à 19 salariés', 12: '20 à 49 salariés', 21: '50 à 99 salariés', 22: '100 à 199 salariés', 31: '200 à 249 salariés', 32: '250 à 499 salariés', 41: '500 à 999 salariés', 42: '1 000 à 1 999 salariés', 51: '2 000 à 4 999 salariés', 52: '5 000 à 9 999 salariés', 53: '10 000 salariés et plus' };
const PUBLIC_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.fr', 'yahoo.com', 'ymail.com', 'hotmail.fr', 'hotmail.com', 'outlook.fr', 'outlook.com', 'live.fr', 'live.com', 'msn.com', 'orange.fr', 'wanadoo.fr', 'free.fr', 'sfr.fr', 'neuf.fr', 'laposte.net', 'bbox.fr', 'numericable.fr', 'club-internet.fr', 'icloud.com', 'me.com', 'mac.com', 'gmx.fr', 'gmx.com', 'aol.com', 'protonmail.com', 'proton.me']);
const GENERIC_BOX = new Set(['contact', 'info', 'infos', 'hello', 'bonjour', 'commercial', 'compta', 'comptabilite', 'direction', 'admin', 'administration', 'accueil', 'sav', 'support', 'rh', 'recrutement', 'service', 'vente', 'ventes', 'devis', 'secretariat', 'mairie', 'agence', 'bureau', 'postmaster', 'webmaster', 'noreply', 'no-reply', 'mail', 'email', 'office', 'team', 'equipe']);

const companyLinks = q => ({
  pappers: 'https://www.pappers.fr/recherche?q=' + encodeURIComponent(q),
  societe: 'https://www.societe.com/cgi-bin/search?champs=' + encodeURIComponent(q),
});

// L'adresse email est-elle rattachée à la société ? On compare le domaine (après @) aux noms connus de la société.
function mailLink(email, names) {
  const v = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(v)) return { kind: '', note: '' };
  const domain = v.split('@')[1];
  if (PUBLIC_MAIL.has(domain)) return { kind: 'perso', note: 'messagerie grand public (' + domain + ') : l\'adresse ne prouve pas le lien avec la société' };
  const parts = domain.split('.');
  let label = parts[parts.length - 2] || '';
  if (/^(co|com|gouv|asso)$/.test(label) && parts.length > 2) label = parts[parts.length - 3];
  const dn = label.replace(/[^a-z0-9]/g, '').toUpperCase();
  const hit = names.filter(Boolean).some(n => {
    const words = normName(n).split(' ').filter(Boolean), compact = words.join('');
    if (!compact || dn.length < 3) return false;
    return compact.includes(dn) || (compact.length >= 4 && dn.includes(compact)) || words.some(w => w.length >= 4 && dn.includes(w));
  });
  return hit
    ? { kind: 'ok', note: 'le domaine ' + domain + ' correspond au nom de la société' }
    : { kind: 'diff', note: 'le domaine ' + domain + ' ne ressemble pas au nom de la société — à contrôler' };
}

// Devine « Prénom Nom » à partir de prenom.nom@… (sert uniquement à rapprocher l'adresse d'un dirigeant).
function guessFromEmail(email) {
  const v = String(email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(v)) return null;
  const local = v.split('@')[0];
  if (GENERIC_BOX.has(local.replace(/[\d._]+$/, ''))) return { generic: true, local };
  const tokens = local.split(/[._\-+]+/).map(t => t.replace(/\d+/g, '')).filter(Boolean);
  if (tokens.length < 2 || tokens.some(t => !/^[a-z]+$/.test(t))) return null;
  return { name: tokens.join(' '), local };
}

// Cherche la personne dans la liste des dirigeants : nom + prénom (ou initiale) = sûr ; nom seul = probable.
function matchLeader(person, leaders) {
  const pt = normP(person).split(' ').filter(Boolean);
  if (!pt.length) return null;
  let probable = null;
  for (const l of leaders) {
    const ln = normP(l.nom).split(' ').filter(Boolean), fn = normP(l.prenoms).split(' ').filter(Boolean);
    if (!ln.length) continue;
    // Nom complet retrouvé, ou nom d'usage plus court que le nom déclaré (« de Saint-Affrique » pour « BERNARD DE SAINT AFFRIQUE »).
    const rest = pt.filter(t => t.length > 1 && !fn.includes(t));
    const lastOk = ln.every(t => pt.includes(t)) || pt.includes(ln.join('')) || (rest.length > 0 && rest.every(t => ln.includes(t)) && rest.some(t => t.length >= 4));
    if (!lastOk) continue;
    const firstOk = fn.length && (pt.includes(fn[0]) || pt.some(t => t.length === 1 && t === fn[0][0]));
    if (firstOk) return { ...l, level: 'sure' };
    if (!probable && ln.join('').length >= 4) probable = { ...l, level: 'probable' };
  }
  return probable;
}
function titleMatches(title, role) {
  const t = normP(title), r = normP(role);
  if (!t || !r) return false;
  if (/\b(PDG|CEO)\b/.test(t) && /PRESIDENT/.test(r)) return true;
  if (/\bDG\b/.test(t) && /DIRECTEUR GENERAL/.test(r)) return true;
  return t.split(' ').some(w => w.length >= 4 && r.includes(w.replace(/E$/, '')));
}

function pappers(siren) {
  const key = (process.env.PAPPERS_API_KEY || '').trim();
  if (!key || !siren) return Promise.resolve(null);
  return cached('pp:' + siren, () => pappersFetch(siren, key), v => !v.error);
}
async function pappersFetch(siren, key) {
  try {
    const r = await fetch('https://api.pappers.fr/v2/entreprise?siren=' + siren + '&api_token=' + encodeURIComponent(key), { signal: AbortSignal.timeout(10000) });
    if (r.status === 401) return { error: 'clé Pappers refusée (vérifie PAPPERS_API_KEY dans .env)' };
    if (r.status === 404) return { error: 'société absente de Pappers' };
    if (!r.ok) return { error: 'Pappers indisponible (erreur ' + r.status + ')' };
    const j = await r.json();
    return {
      leaders: (j.representants || []).filter(p => !p.personne_morale && p.nom).map(p => ({ nom: p.nom, prenoms: p.prenom || '', role: p.qualite || '' })),
      procedure: !!j.procedure_collective_en_cours,
      effectif: j.effectif || '',
      forme: j.forme_juridique || '',
    };
  } catch (e) {
    return { error: 'Pappers injoignable (' + (e.name === 'TimeoutError' ? 'délai dépassé' : e.message) + ')' };
  }
}

// Ajoute au résultat : liens Pappers / societe.com, dirigeants, poste du contact, lien email ↔ société.
// `sure` = la société est identifiée sans ambiguïté (sinon on ne rapproche ni dirigeants ni poste).
async function enrich(out, item, pick, sure) {
  // Société pas identifiée avec certitude : on cherche par le nom saisi plutôt que par le SIREN de « la plus proche ».
  out.links = companyLinks((sure && out.siren) || String(item?.siren || '').replace(/\D/g, '') || out.query || out.siren);
  out.mailLink = mailLink(item?.email, [out.query, ...(sure && pick ? [pick.nom_complet, pick.nom_raison_sociale, pick.sigle] : [])]);
  const person = String(item?.person || '').trim(), title = String(item?.title || '').trim();
  out.contact = { name: person, title, role: '', match: '', note: '' };
  if (!sure || !pick) {
    if (person || title) out.contact.note = 'société pas encore identifiée avec certitude : poste non contrôlé';
    return;
  }
  let leaders = (pick.dirigeants || []).filter(d => d.type_dirigeant === 'personne physique' && d.nom).map(d => ({ nom: d.nom, prenoms: d.prenoms || '', role: d.qualite || '' }));
  out.extra.effectif = EFFECTIF[pick.tranche_effectif_salarie] || '';
  if (sure && pick) { out.naf = pick.activite_principale || ''; out.industry = industryOf(out.naf); out.compliance = compliance({ naf: out.naf, effCode: pick.tranche_effectif_salarie, ca: pick.finances ? Object.values(pick.finances).at(-1)?.ca : 0 }); } // personnalisation des invitations
  const pp = await pappers(out.siren);
  if (pp) {
    out.extra.pappers = pp.error || 'contrôlé sur Pappers';
    if (!pp.error) {
      if (pp.leaders.length) leaders = pp.leaders;
      if (pp.effectif) out.extra.effectif = pp.effectif;
      out.extra.forme = pp.forme;
      if (pp.procedure) {
        out.extra.procedure = true;
        if (out.status === 'active') { out.status = 'à confirmer'; out.reason = 'société active, mais procédure collective en cours (redressement ou liquidation) selon Pappers'; }
      }
    }
  }
  out.leaders = leaders.slice(0, 8).map(l => ({ name: titleCase((l.prenoms.split(/[ ,]+/)[0] || '') + ' ' + l.nom).trim(), role: l.role }));

  const guess = person ? null : guessFromEmail(item?.email);
  if (guess?.generic) { out.contact.note = 'adresse générique (' + guess.local + '@) : pas rattachée à une personne'; return; }
  const who = person || guess?.name || '';
  if (!who) return;
  const m = matchLeader(who, leaders);
  if (m) {
    const full = titleCase((m.prenoms.split(/[ ,]+/)[0] || '') + ' ' + m.nom).trim();
    out.contact.role = m.role; out.contact.match = m.level;
    if (!person) out.contact.name = full;
    out.contact.note = (person ? '' : 'l\'adresse email correspond à un dirigeant — ') + full + ' figure au registre comme ' + (m.role || 'dirigeant') + (m.level === 'probable' ? ' (même nom de famille, prénom à confirmer)' : '');
    if (title) out.contact.note += titleMatches(title, m.role) ? ' — poste indiqué confirmé' : ' — différent du poste indiqué (« ' + title + ' »)';
  } else if (person) {
    out.contact.match = 'none';
    out.contact.note = 'ne figure pas parmi les dirigeants déclarés (normal pour un salarié) — poste à vérifier sur LinkedIn';
  }
}

// Annuaire public : au plus 8 appels par seconde (au-delà il répond « trop de demandes »), même si plusieurs contacts sont vérifiés en parallèle.
let nextSlot = 0;
async function apiSlot() {
  const now = Date.now(), at = Math.max(now, nextSlot);
  nextSlot = at + 125;
  if (at > now) await sleep(at - now);
}
// Renvoie { results } ou { error } ; les réponses réussies sont gardées en cache.
function searchCompanies(q) {
  return cached('co:' + q.toLowerCase(), async () => {
    try {
      let r;
      for (let attempt = 0; attempt < 4; attempt++) {
        await apiSlot();
        try {
          r = await fetch(COMPANY_API + '?per_page=10&q=' + encodeURIComponent(q), { signal: AbortSignal.timeout(8000) });
        } catch (e) {
          if (attempt < 1 && e.name === 'TimeoutError') continue; // un délai dépassé : on retente une fois
          throw e;
        }
        if (r.status !== 429) break;
        await sleep(1000); // limite de débit de l'API : on patiente puis on réessaie
      }
      if (!r.ok) return { error: 'annuaire indisponible (erreur ' + r.status + ')' };
      return { results: (await r.json()).results || [] };
    } catch (e) {
      return { error: 'annuaire injoignable (' + (e.name === 'TimeoutError' ? 'délai dépassé' : e.message) + ')' };
    }
  }, v => !v.error);
}

async function verifyCompany(item) {
  const name = String(item?.name || '').trim();
  const siren = String(item?.siren || '').replace(/\D/g, '');
  const out = { query: name, status: 'introuvable', reason: '', official: '', siren: '', address: '', created: '', closed: '',
    leaders: [], links: null, mailLink: { kind: '', note: '' }, contact: { name: '', title: '', role: '', match: '', note: '' }, extra: { effectif: '', forme: '', pappers: '', procedure: false } };
  const q = siren.length === 9 || siren.length === 14 ? siren : name;
  if (q) await enrich(out, item, null, false); // liens + lien email, même si l'annuaire ne répond pas
  if (!q) { out.reason = 'vide'; return out; }
  const found = await searchCompanies(q);
  if (found.error) { out.status = 'à confirmer'; out.reason = found.error; return out; }
  const results = found.results;
  if (!results.length) { out.reason = 'aucune société trouvée dans l\'annuaire'; return out; }

  const bySiren = q === siren;
  const wanted = normName(name);
  const isOpen = c => c.etat_administratif === 'A' && c.siege?.etat_administratif !== 'F';
  let exact = bySiren ? [results[0]] : results.filter(c => wanted && [c.nom_complet, c.nom_raison_sociale, c.sigle].some(n => normName(n) === wanted));
  // Plusieurs sociétés du même nom : on départage avec les autres infos de la ligne (ville, code postal), si elles existent.
  let byPlace = false;
  if (exact.length > 1) {
    const words = normName(item?.hint).split(' ').filter(w => w.length >= 3);
    const near = exact.filter(c => { const a = ' ' + normName(c.siege?.adresse) + ' '; return words.some(w => a.includes(' ' + w + ' ')); });
    if (near.length === 1) { exact = near; byPlace = true; }
  }
  const pool = exact.length ? exact : results;
  const pick = pool.find(isOpen) || pool[0];
  const active = isOpen(pick);
  const siegeClosed = pick.etat_administratif === 'A' && !active;

  out.official = pick.nom_complet || pick.nom_raison_sociale || '';
  out.siren = pick.siren || '';
  out.address = pick.siege?.adresse || '';
  out.created = frDate(pick.date_creation);
  out.closed = frDate(pick.date_fermeture || (siegeClosed ? pick.siege?.date_fermeture : ''));

  if (!exact.length) {
    out.status = 'à confirmer';
    out.reason = 'nom différent dans l\'annuaire — société la plus proche : ' + (active ? 'active' : 'fermée');
  } else if (exact.length > 1) {
    const nbActive = exact.filter(isOpen).length;
    out.status = 'à confirmer';
    out.reason = exact.length + ' sociétés portent ce nom (' + nbActive + ' active' + (nbActive > 1 ? 's' : '') + ') — ajoute le SIREN ou la ville sur la ligne pour trancher';
  } else if (active) {
    out.status = 'active';
    out.reason = bySiren && wanted && normName(out.official) !== wanted && normName(pick.nom_raison_sociale) !== wanted
      ? 'active, mais le nom officiel est différent du tien' : 'société active' + (byPlace ? ' (identifiée grâce à la ville)' : '');
  } else if (siegeClosed) {
    out.status = 'à confirmer';
    out.reason = 'société encore inscrite, mais son siège est fermé' + (out.closed ? ' depuis le ' + out.closed : '');
  } else {
    out.status = 'fermée';
    out.reason = 'société fermée' + (out.closed ? ' le ' + out.closed : '');
  }
  await enrich(out, item, pick, bySiren || exact.length === 1);
  return out;
}

/* ---------- Endpoints de vérification ---------- */
app.post('/api/verify-company', safe(async (req, res) => {
  const list = Array.isArray(req.body?.companies) ? req.body.companies.slice(0, 300) : [];
  res.json({ results: await Promise.all(list.map(verifyCompany)) }); // le débit vers l'annuaire est régulé par apiSlot()
}));

app.post('/api/verify-email', safe(async (req, res) => {
  const list = Array.isArray(req.body?.emails) ? req.body.emails.slice(0, 500) : [];
  const results = new Array(list.length);
  let next = 0; // 8 adresses à la fois : rapide, sans bousculer les serveurs
  await Promise.all(Array.from({ length: Math.min(8, list.length) }, async () => {
    while (next < list.length) { const i = next++; results[i] = await verifyEmail(list[i]); }
  }));
  res.json({ results });
}));

app.post('/api/verify-phone', (req, res) => {
  const list = Array.isArray(req.body?.phones) ? req.body.phones.slice(0, 2000) : [];
  const country = /^[A-Za-z]{2}$/.test(String(req.body?.country || '')) ? String(req.body.country).toUpperCase() : 'FR';
  res.json({ results: list.map(p => verifyPhone(p, country)) });
});

/* ---------- Prospection RSSI (voir prospection.js) ---------- */
const pros = registerProspection(app, { cached, apiSlot, safe, smtpProbe, EFFECTIF, formatsFile: (process.env.DATA_DIR ? process.env.DATA_DIR.replace(/\/+$/, '') + '/' : '') + 'formats-email.json' });
app.get('/api/prospects/sectors', (req, res) => res.json(Object.entries(SECTORS).map(([key, v]) => ({ key, label: v.label, group: v.group, cyber: !!v.cyber }))));

/* ---------- Envoi SMTP (contrôlé, message par message) ---------- */
let transporter = null;
// Signature DKIM faite par le CRM (facultative) : utile quand le fournisseur d'envoi ne signe pas avec ton domaine.
// Clé : DKIM_PRIVATE_KEY (texte PEM, retours à la ligne écrits \n) ou fichier dkim-private.pem (dans DATA_DIR) ; créée par scripts/dkim.mjs.
function dkimOptions() {
  const domainName = (process.env.DKIM_DOMAIN || '').trim().toLowerCase(), keySelector = (process.env.DKIM_SELECTOR || '').trim();
  if (!domainName || !keySelector) return null;
  let privateKey = (process.env.DKIM_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  if (!privateKey) { try { privateKey = fs.readFileSync((process.env.DATA_DIR ? process.env.DATA_DIR.replace(/\/+$/, '') + '/' : '') + 'dkim-private.pem', 'utf8').trim(); } catch {} }
  if (!/BEGIN (RSA )?PRIVATE KEY/.test(privateKey)) { console.warn('  DKIM : clé privée introuvable (DKIM_PRIVATE_KEY ou dkim-private.pem) — messages non signés par le CRM'); return null; }
  const from = (String(process.env.SMTP_FROM || '').match(/<([^>]+)>/) || [, process.env.SMTP_FROM || process.env.SMTP_USER || ''])[1];
  const fromDom = String(from).split('@')[1]?.trim().toLowerCase() || '';
  if (fromDom && fromDom !== domainName && !fromDom.endsWith('.' + domainName)) { console.warn('  DKIM : DKIM_DOMAIN (' + domainName + ') différent du domaine d\'envoi (' + fromDom + ') — signature désactivée (elle ne servirait pas à DMARC)'); return null; }
  return { domainName, keySelector, privateKey, headerFieldNames: 'from:to:subject:date:message-id:list-unsubscribe:list-unsubscribe-post:mime-version:content-type' };
}
function getTransport() {
  if (transporter) return transporter;
  const dkim = dkimOptions();
  transporter = nodemailer.createTransport({
    ...(dkim ? { dkim } : {}),
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE).toLowerCase() === 'true',
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000, // pas d'attente interminable si le serveur mail est injoignable
    auth: { user: process.env.SMTP_USER, pass: (process.env.SMTP_PASS || '').replace(/\s+/g, '') }, // Google affiche le mot de passe d'application avec des espaces
  });
  return transporter;
}

// Garde-fou : limite de débit en mémoire. La place est réservée AVANT l'envoi, pour que plusieurs personnes
// qui envoient en même temps ne dépassent pas la limite à elles toutes.
const sentTimes = [];
function rateTake() {
  const now = Date.now();
  while (sentTimes.length && now - sentTimes[0] > 60000) sentTimes.shift();
  if (sentTimes.length >= Number(process.env.SEND_MAX_PER_MIN || 20)) return false;
  sentTimes.push(now);
  return true;
}
// Anti-doublon de l'envoi automatique : une même adresse n'est pas recontactée dans les 24 heures,
// même si deux personnes lancent chacune un envoi automatique depuis leur navigateur.
const autoSent = new Map(); // adresse -> date du dernier envoi

// Liste des désinscrits : une adresse par ligne dans desinscrits.txt. Aucun envoi ne part vers ces adresses.
const DATA_PREFIX = process.env.DATA_DIR ? process.env.DATA_DIR.replace(/\/+$/, '') + '/' : ''; // DATA_DIR : dossier conservé par l'hébergeur
const UNSUB_FILE = DATA_PREFIX + 'desinscrits.txt';
if (!fs.existsSync(UNSUB_FILE)) {
  fs.writeFileSync(UNSUB_FILE, "# Adresses qui ont demandé à ne plus recevoir de messages (réponse STOP).\n# Une adresse par ligne. L'outil refuse tout envoi vers ces adresses.\n");
}
function unsubscribed() {
  try {
    return new Set(fs.readFileSync(UNSUB_FILE, 'utf8').split(/\r?\n/).map(l => l.trim().toLowerCase()).filter(l => l && !l.startsWith('#')));
  } catch { return new Set(); }
}
const EXAMPLE_IDENTITY = /Ma Société SARL|12 rue Exemple/i;
const identityOk = () => !!(process.env.SENDER_IDENTITY || '').trim() && !EXAMPLE_IDENTITY.test(process.env.SENDER_IDENTITY);

// Infos utiles à la page (aucun secret) : l'envoi est-il prêt, quelle limite de débit, etc.
app.get('/api/config', (req, res) => {
  const pass = (process.env.SMTP_PASS || '').replace(/\s+/g, '');
  const limited = req.session?.role === 'user'; // simple utilisateur : aucun envoi, aucune information sur le compte d'envoi
  if (limited) return res.json({ from: '', smtpReady: false, sendAllowed: false, identityOk: false, auth: true, pappersReady: !!(process.env.PAPPERS_API_KEY || '').trim(), ftReady: false, hunterReady: pros.hunterReady(), webReady: pros.webReady(), webProvider: pros.webProvider(), smtpProbe: false, maxPerMin: 0, unsubscribed: 0 });
  res.json({
    sendAllowed: true,
    from: process.env.SMTP_FROM || process.env.SMTP_USER || '',
    smtpReady: !!process.env.SMTP_HOST && !!pass && !/^COLLE_ICI|^motdepasse/i.test(pass),
    identityOk: identityOk(),
    auth: auth.enabled(),
    pappersReady: !!(process.env.PAPPERS_API_KEY || '').trim(),
    ftReady: pros.ftReady(),
    hunterReady: pros.hunterReady(),
    webReady: pros.webReady(),
    webProvider: pros.webProvider(),
    smtpProbe: String(process.env.SMTP_PROBE).toLowerCase() === 'true',
    banner: banner(),
    maxPerMin: Number(process.env.SEND_MAX_PER_MIN || 20),
    unsubscribed: unsubscribed().size,
    antispam: spam.status(),
  });
});

function addUnsub(email) {
  if (!unsubscribed().has(email)) fs.appendFileSync(UNSUB_FILE, email + '\n');
  pipe.markUnsub(email);
}
app.post('/api/unsubscribe', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'adresse invalide' });
  addUnsub(email);
  res.json({ ok: true, total: unsubscribed().size });
});

// Envoi d'UN message (premier contact ou relance) : contrôles communs, limite de débit, pied de page de conformité.
// Renvoie { ok:true, id } ou { ok:false, status, error }.
async function deliver({ to, subject, text, inReplyTo, references }) {
  if (!process.env.SMTP_HOST) return { ok: false, status: 400, error: 'SMTP non configuré (voir .env)' };
  const pass = (process.env.SMTP_PASS || '').replace(/\s+/g, '');
  if (!pass || /^COLLE_ICI|^motdepasse/i.test(pass)) return { ok: false, status: 400, error: "Mot de passe d'envoi manquant : mets ton mot de passe d'application dans SMTP_PASS (fichier .env), puis relance l'outil" };
  if (unsubscribed().has(to)) return { ok: false, status: 403, error: 'adresse désinscrite (liste desinscrits.txt) — aucun envoi' };
  // Anti-spam : contenu, quotas, doublons, rebonds, pause (la place est réservée avant l'envoi, rendue si rien ne part).
  const slot = spam.reserve({ to, subject, text, isReply: !!inReplyTo });
  if (slot.error) return { ok: false, status: slot.status, error: slot.error };
  if (!rateTake()) { slot.release(); return { ok: false, status: 429, error: 'Limite d\'envoi atteinte, réessaie dans une minute' }; }
  // Conformité : identité + désinscription ajoutées automatiquement (lien en un clic quand le CRM a une adresse publique https)
  const link = spam.unsubUrl(to);
  const foot = '\n\n—\n' + (process.env.SENDER_IDENTITY || '') + '\n' + (process.env.UNSUBSCRIBE || '') + (link ? '\nSe désinscrire en un clic : ' + link : '');
  const headers = spam.headers(to);
  try {
    const info = await getTransport().sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject, ...mailParts(text, foot), headers,
      ...(inReplyTo ? { inReplyTo, references: (references && references.length ? references : [inReplyTo]).slice(-10) } : {}), // relance : même fil de discussion
    });
    return { ok: true, id: info.messageId };
  } catch (e) {
    slot.release(); // rien n'est parti : la place est rendue
    if (e.code === 'EAUTH' || e.code === 'ECONNECTION' || e.code === 'ETIMEDOUT' || e.code === 'ESOCKET') transporter = null; // on repartira d'une connexion neuve
    const refused = spam.failure(to, e); // rebond (boîte inexistante) ou blocage pour spam : liste noire ou pause des envois
    if (refused) return { ok: false, status: /pause/.test(refused) ? 423 : 409, error: refused };
    const error = e.code === 'EAUTH'
      ? "Connexion refusée par le serveur mail : vérifie SMTP_USER et SMTP_PASS dans .env (pour Gmail, il faut un mot de passe d'application)"
      : e.code === 'ETIMEDOUT' || e.code === 'ECONNECTION' || e.code === 'ESOCKET'
        ? 'Serveur mail injoignable (' + (process.env.SMTP_HOST || '') + ':' + (process.env.SMTP_PORT || 587) + ')' + (HOSTED ? " : l'hébergeur bloque peut-être l'envoi d'emails (ports SMTP fermés)" : ' : vérifie la connexion Internet et les réglages SMTP dans .env')
        : e.message;
    return { ok: false, status: 500, error };
  }
}

/* ---------- Bannière HETIC en bas de chaque email (version HTML ; la version texte reste jointe) ----------
   Une seule image (public/hetic-banner.png, jointe à l'email) : les messageries en mode sombre recolorent les fonds
   et les textes, jamais les images. Pour changer le texte : scripts/banniere.sh "Nouveau texte".
   Réglages facultatifs (.env) : BANNER=off pour la retirer, BANNER_URL (lien sur la bannière). */
const BANNER_IMG = (() => { try { return fs.readFileSync('public/hetic-banner.png'); } catch { return null; } })();
const banner = () => {
  const on = !!BANNER_IMG && String(process.env.BANNER || '').toLowerCase() !== 'off';
  return { on, url: on ? (process.env.BANNER_URL || '').trim() : '' };
};
function bannerHtml({ url }, src) {
  const img = `<img src="${src}" width="600" alt="HETIC · Hack &amp; Hook · Mai 2027" style="display:block;width:100%;max-width:600px;height:auto;border:0;outline:none;text-decoration:none">`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:600px;margin-top:24px"><tr><td>${url ? `<a href="${esc(url)}">${img}</a>` : img}</td></tr></table>`;
}
// Texte → HTML : liens cliquables, retours à la ligne gardés, bannière, puis mentions légales en petit.
function mailParts(text, foot) {
  const b = banner();
  const html = t => esc(t).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, u => `<a href="${u}">${u}</a>`).replace(/\r?\n/g, '<br>');
  return {
    text: text + (foot || ''),
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222222">${html(text)}</div>${b.on ? bannerHtml(b, 'cid:hetic-banner') : ''}`
      + (foot ? `<p style="font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:1.4;color:#888888;margin-top:12px">${html(foot.replace(/^\s*—\s*/, ''))}</p>` : ''),
    ...(b.on ? { attachments: [{ filename: 'hetic-banner.png', content: BANNER_IMG, cid: 'hetic-banner', contentType: 'image/png' }] } : {}),
  };
}

// Message de service (identifiants d'un utilisateur) : sans pied de page de prospection ni liste de désinscription.
async function systemMail({ to, subject, text }) {
  if (!process.env.SMTP_HOST) return { ok: false, error: 'SMTP non configuré : les identifiants ne sont pas partis, transmets-les toi-même' };
  const pass = (process.env.SMTP_PASS || '').replace(/\s+/g, '');
  if (!pass || /^COLLE_ICI|^motdepasse/i.test(pass)) return { ok: false, error: "mot de passe d'envoi (SMTP_PASS) manquant : les identifiants ne sont pas partis" };
  try { const info = await getTransport().sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to, subject, ...mailParts(text, '') }); return { ok: true, id: info.messageId }; }
  catch (e) { if (['EAUTH', 'ECONNECTION', 'ETIMEDOUT', 'ESOCKET'].includes(e.code)) transporter = null; return { ok: false, error: 'envoi impossible : ' + (e.code === 'EAUTH' ? 'connexion refusée par le serveur mail' : e.message) }; }
}

/* ---------- Pipeline et relances (voir pipeline.js) ---------- */
const pipe = registerPipeline(app, { safe, file: DATA_PREFIX + 'pipeline.json', deliver, unsubscribed, identityOk, EMAIL_RE, journal });

app.post('/api/send', safe(async (req, res) => {
  const to = String(req.body?.to || '').trim().toLowerCase(), subject = String(req.body?.subject || '').replace(/[\r\n]+/g, ' ').trim(), text = String(req.body?.text || '');
  if (!to || !subject || !text.trim()) return res.status(400).json({ error: 'to, subject et text sont requis' });
  if (!EMAIL_RE.test(to)) return res.status(422).json({ error: 'adresse du destinataire invalide (une seule adresse par envoi)' });
  if (req.body?.auto && !identityOk()) return res.status(400).json({ error: "Envoi automatique bloqué : remplace d'abord SENDER_IDENTITY dans .env par ta vraie identité" });
  const now = Date.now();
  for (const [k, t] of autoSent) if (now - t > 24 * 3600 * 1000) autoSent.delete(k);
  if (req.body?.auto && autoSent.has(to)) return res.status(409).json({ error: 'déjà contacté il y a moins de 24 heures — envoi ignoré' });
  if (req.body?.auto && pipe.known(to)) return res.status(409).json({ error: 'déjà dans le pipeline (contacté auparavant) — envoi ignoré, les relances suivent leur cours' });
  if (req.body?.auto) autoSent.set(to, now); // réservé tout de suite : deux envois simultanés vers la même adresse ne partent pas en double
  const r = await deliver({ to, subject, text });
  if (!r.ok) { autoSent.delete(to); return res.status(r.status || 500).json({ error: r.error }); } // rien n'est parti : l'adresse reste disponible
  pipe.recordSend(to, req.body?.meta, subject, text, r.id);
  if (req.body?.meta?.person) pros.learn(to, req.body.meta.person, 'envoi'); // l'adresse envoyée apprend le format de son domaine
  res.json({ ok: true, id: r.id });
}));

// Demande mal formée ou erreur imprévue : réponse courte et lisible, sans détail technique.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const bad = err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large';
  if (!bad) console.error('Erreur :', err?.message || err);
  res.status(bad ? 400 : 500).json({ error: bad ? 'demande illisible ou trop volumineuse' : 'erreur interne du serveur' });
});

const server = app.listen(PORT, () => console.log(`\n  Outil de vérification + envoi : http://localhost:${PORT}\n  Accès : ${auth.enabled() ? 'protégé (' + [auth.adminOn() && 'administrateur', auth.legacy() && 'mot de passe d\'équipe', 'comptes utilisateurs'].filter(Boolean).join(', ') + ')' : 'OUVERT, sans mot de passe — ne partage pas le lien'}\n`));
server.on('error', e => {
  console.error(e.code === 'EADDRINUSE' ? `\n  Le port ${PORT} est déjà utilisé : l'outil tourne sans doute déjà (http://localhost:${PORT}).\n` : e.message);
  process.exit(1);
});
// Une erreur isolée ne doit pas arrêter l'outil pour tout le monde.
process.on('unhandledRejection', e => console.error('Erreur ignorée :', e?.message || e));
