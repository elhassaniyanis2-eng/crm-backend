/* ---------- Anti-spam : tout ce qui évite que nos emails arrivent dans les spams des destinataires ----------
   1. Quotas : par jour (avec montée en charge progressive d'une adresse neuve), par domaine destinataire, écart minimum entre deux envois.
   2. Anti-doublon : le même message n'est jamais renvoyé à la même adresse (7 jours).
   3. Rebonds : une adresse refusée par son serveur (boîte inexistante) n'est plus jamais contactée.
   4. Coupe-circuit : si le serveur d'envoi signale un blocage pour spam ou un quota dépassé, tous les envois s'arrêtent (24 h par défaut).
   5. Contenu : variables non remplacées, objet en majuscules ou trompeur (« RE: » sans conversation), liens raccourcis, trop de liens,
      vocabulaire publicitaire, texte en majuscules.
   6. Désinscription en un clic (RFC 8058, exigée par Gmail et Yahoo) : en-têtes List-Unsubscribe et List-Unsubscribe-Post, page /u/…
   7. Diagnostic DNS du domaine d'envoi : SPF, DKIM, DMARC, MX, alignement de l'adresse d'envoi.
   État conservé dans envois.json (DATA_DIR), jamais publié sur Git. */
import fs from 'node:fs';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import express from 'express';

const num = (k, d) => { const v = Number(process.env[k]); return Number.isFinite(v) && v >= 0 ? v : d; };
const today = () => new Date().toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' }); // AAAA-MM-JJ, heure de Paris
const domainOf = e => String(e || '').split('@')[1]?.toLowerCase().replace(/>.*$/, '') || '';

const SHORTENERS = /\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|cutt\.ly|rebrand\.ly|shorturl\.at|tiny\.cc|lnkd\.in|rb\.gy|s\.id)\//i;
const SPAM_WORDS = [/gratuit/i, /100\s?%/, /garanti/i, /urgent/i, /offre (exclusive|limit[ée]e|sp[ée]ciale)/i, /cliquez ici/i, /click here/i, /gagn(ez|er) (de l'argent|gros)/i,
  /sans engagement/i, /\bpromo(tion)?\b/i, /remise exceptionnelle/i, /prix (choc|cass[ée])/i, /derni[èe]re chance/i, /act now/i, /\bfree\b/i, /\$\$+|€€+/, /!{3,}/,
  /\b(viagra|casino|crypto|bitcoin|loterie|lottery)\b/i, /meilleur prix/i, /satisfait ou rembours[ée]/i, /argent facile/i, /sans frais/i, /ne manquez pas/i, /f[ée]licitations/i];

export function registerAntispam(app, { file, secretFile, esc, unsubscribed, unsubscribe, dkimKey }) {
  /* ----- État persistant ----- */
  let st = { day: today(), count: 0, perDomain: {}, firstDay: '', lastAt: 0, recent: {}, bounces: [], pausedUntil: 0, pauseReason: '' };
  try { st = { ...st, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  const save = () => { try { fs.writeFileSync(file + '.tmp', JSON.stringify(st)); fs.renameSync(file + '.tmp', file); } catch {} };
  const roll = () => {
    if (st.day !== today()) { st.day = today(); st.count = 0; st.perDomain = {}; }
    const week = Date.now() - 7 * 864e5;
    for (const [k, t] of Object.entries(st.recent)) if (t < week) delete st.recent[k];
  };

  /* ----- Réglages (.env) ----- */
  const cfg = () => ({
    maxDay: num('SEND_MAX_PER_DAY', 100),
    maxDomain: num('SEND_MAX_PER_DOMAIN', 5),
    minGap: num('SEND_MIN_GAP_SEC', 20),
    warmup: String(process.env.SEND_WARMUP || 'on').toLowerCase() !== 'off',
    pauseHours: num('SEND_PAUSE_HOURS', 24),
  });
  // Montée en charge : une adresse qui n'a jamais envoyé commence à 20 messages le 1er jour, +20 par jour, jusqu'au maximum.
  const dayCap = () => {
    const c = cfg();
    if (!c.warmup || !st.firstDay) return c.warmup ? Math.min(c.maxDay, 20) : c.maxDay;
    const days = Math.max(0, Math.round((Date.parse(today()) - Date.parse(st.firstDay)) / 864e5));
    return Math.min(c.maxDay, 20 * (days + 1));
  };
  const fingerprint = (to, subject, text) => crypto.createHash('sha256').update(to + '\n' + subject.trim().toLowerCase() + '\n' + text.replace(/\s+/g, ' ').trim().toLowerCase()).digest('hex').slice(0, 24);

  /* ----- Analyse du contenu ----- */
  function content({ subject, text, isReply }) {
    const block = [], warn = [];
    const all = subject + '\n' + text;
    const vars = all.match(/\{\s*[a-z_]+\s*\}/i), brackets = all.match(/\[[^\]\n]{2,}\]/);
    if (vars) block.push('variable non remplacée : ' + vars[0]);
    if (brackets) block.push('passage à compléter entre crochets : ' + brackets[0]);
    const letters = subject.replace(/[^A-Za-zÀ-ÿ]/g, '');
    if (letters.length >= 8 && letters.replace(/[^A-ZÀ-Þ]/g, '').length / letters.length > 0.7) block.push('objet en majuscules');
    if ((subject.match(/!/g) || []).length >= 2) block.push("objet avec plusieurs points d'exclamation");
    if (subject.length > 120) block.push('objet trop long (plus de 120 caractères)');
    if (!isReply && /^\s*(re|tr|fwd?|fw)\s*:/i.test(subject)) block.push('objet « RE: » ou « TR: » sans conversation en cours (trompeur)');
    if (SHORTENERS.test(text)) block.push('lien raccourci (bit.ly…) : les filtres le bloquent, mets le lien complet');
    const links = (text.match(/https?:\/\/\S+/g) || []).length;
    if (links > 3) block.push(links + ' liens dans le message (3 au maximum)');
    const tl = text.replace(/[^A-Za-zÀ-ÿ]/g, '');
    if (tl.length >= 40 && tl.replace(/[^A-ZÀ-Þ]/g, '').length / tl.length > 0.3) block.push('trop de texte en majuscules');
    const words = SPAM_WORDS.filter(re => re.test(all)).map(re => (all.match(re) || [''])[0]);
    if (words.length >= 3) block.push('vocabulaire publicitaire : ' + words.join(', '));
    else if (words.length) warn.push('mot souvent filtré : ' + words.join(', '));
    if (text.replace(/\s+/g, ' ').trim().length < 80) warn.push('message très court');
    if (/<\s*(a|img|div|table|script)\b/i.test(text)) block.push('code HTML dans le texte');
    return { block, warn };
  }

  /* ----- Avant l'envoi : contrôles + réservation de la place (renvoie null si l'envoi peut partir) ----- */
  function reserve({ to, subject, text, isReply }) {
    roll();
    const c = cfg(), now = Date.now(), dom = domainOf(to);
    if (st.pausedUntil > now) return { status: 423, error: 'Envois en pause jusqu\'au ' + new Date(st.pausedUntil).toLocaleString('fr-FR', { timeZone: 'Europe/Paris' }) + ' : ' + st.pauseReason };
    if (st.bounces.includes(to)) return { status: 409, error: 'adresse refusée par son serveur lors d\'un envoi précédent (boîte inexistante) — plus aucun envoi' };
    const k = content({ subject, text, isReply });
    if (k.block.length) return { status: 422, error: 'Message bloqué par l\'anti-spam : ' + k.block.join(' ; ') };
    const fp = fingerprint(to, subject, text);
    if (st.recent[fp]) return { status: 409, error: 'ce message exact a déjà été envoyé à cette adresse il y a moins de 7 jours' };
    const cap = dayCap();
    if (st.count >= cap) return { status: 423, error: 'Quota du jour atteint (' + cap + ' messages' + (c.warmup && cap < c.maxDay ? ', montée en charge progressive de l\'adresse d\'envoi' : '') + ') : reprise demain' };
    if (c.maxDomain && (st.perDomain[dom] || 0) >= c.maxDomain) return { status: 409, error: 'déjà ' + c.maxDomain + ' messages vers ' + dom + ' aujourd\'hui : la suite partira demain' };
    const wait = Math.ceil((st.lastAt + c.minGap * 1000 - now) / 1000);
    if (wait > 0) return { status: 429, error: 'Trop rapide : attends ' + wait + ' s entre deux messages (anti-spam)' };
    st.count++; st.perDomain[dom] = (st.perDomain[dom] || 0) + 1; st.lastAt = now; st.recent[fp] = now;
    if (!st.firstDay) st.firstDay = today();
    save();
    return { release() { st.count = Math.max(0, st.count - 1); st.perDomain[dom] = Math.max(0, (st.perDomain[dom] || 1) - 1); delete st.recent[fp]; save(); } };
  }

  /* ----- Après un refus du serveur : rebond (boîte inexistante) ou coupe-circuit (blocage spam, quota) ----- */
  function failure(to, e) {
    const code = Number(e?.responseCode) || 0, resp = String(e?.response || e?.message || '');
    const spamBlock = /\b5\.7\.\d|spam|blocked|blacklist|block list|reputation|policy|unsolicited|abuse|daily (user )?sending quota|limit exceeded|too many|rate limit|4\.7\.0/i.test(resp);
    if (spamBlock && (code >= 421 || /quota|limit/i.test(resp))) {
      st.pausedUntil = Date.now() + cfg().pauseHours * 3600e3;
      st.pauseReason = 'le serveur d\'envoi a refusé un message (' + resp.replace(/\s+/g, ' ').slice(0, 140) + ')';
      save();
      return 'Envois mis en pause ' + cfg().pauseHours + ' h pour protéger l\'adresse d\'envoi : ' + st.pauseReason;
    }
    if ((code === 550 || code === 551 || code === 553 || /\b5\.1\.[0-3]\b|user unknown|no such user|does not exist|mailbox unavailable|invalid recipient|introuvable/i.test(resp)) && /RCPT|recipient|user|mailbox|5\.1\./i.test(String(e?.command || '') + resp)) {
      if (!st.bounces.includes(to)) { st.bounces.push(to); save(); }
      return 'adresse refusée par son serveur (boîte inexistante) : ajoutée à la liste des rebonds, plus aucun envoi vers elle';
    }
    return '';
  }

  /* ----- Désinscription en un clic ----- */
  let secret = (process.env.UNSUB_SECRET || '').trim();
  if (!secret) {
    try { secret = fs.readFileSync(secretFile, 'utf8').trim(); } catch {}
    if (!secret) { secret = crypto.randomBytes(32).toString('hex'); try { fs.writeFileSync(secretFile, secret + '\n', { mode: 0o600 }); } catch {} }
  }
  const sign = email => crypto.createHmac('sha256', secret).update(email).digest('base64url').slice(0, 22);
  const tokenOf = email => Buffer.from(email).toString('base64url') + '.' + sign(email);
  const emailOf = token => {
    const [b, s] = String(token || '').split('.');
    let email = ''; try { email = Buffer.from(b || '', 'base64url').toString('utf8').toLowerCase(); } catch { return ''; }
    const want = sign(email);
    return s && s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)) ? email : '';
  };
  // Adresse publique du CRM (lien de désinscription) : PUBLIC_URL, ou l'adresse donnée par Render. Sans https, seul le « répondez STOP » reste.
  const base = () => (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  const unsubUrl = email => /^https:\/\//.test(base()) ? base() + '/u/' + tokenOf(email) : '';
  function headers(to) {
    const url = unsubUrl(to), mail = '<mailto:' + (process.env.SMTP_USER || '') + '?subject=STOP>';
    return url ? { 'List-Unsubscribe': '<' + url + '>, ' + mail, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : { 'List-Unsubscribe': mail };
  }

  const pageU = (title, body) => `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Helvetica Neue",Arial,sans-serif;background:#f5f5f7;color:#1d1d1f;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px;letter-spacing:-.01em}main{background:#fff;border-radius:22px;padding:40px 36px;max-width:440px;text-align:center;box-shadow:0 2px 6px rgba(0,0,0,.03),0 12px 40px rgba(0,0,0,.07)}h1{font-size:26px;font-weight:700;letter-spacing:-.03em;margin:0 0 12px}p{color:#424245;line-height:1.5;font-size:15px}button{background:#0071e3;color:#fff;border:0;border-radius:980px;padding:12px 24px;font-size:15px;font-weight:500;cursor:pointer;margin-top:8px}button:hover{background:#0077ed}</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`;
  const done = email => { unsubscribe(email); return pageU('Désinscription confirmée', `<p>L'adresse <b>${esc(email)}</b> ne recevra plus aucun message de notre part.</p>`); };
  // Page publique (avant la connexion) : GET montre un bouton (les antivirus qui ouvrent les liens ne désinscrivent personne), POST désinscrit.
  app.get('/u/:token', (req, res) => {
    const email = emailOf(req.params.token);
    res.set('Cache-Control', 'no-store');
    if (!email) return res.status(404).send(pageU('Lien invalide', '<p>Ce lien de désinscription n\'est pas valide. Répondez simplement STOP au message reçu.</p>'));
    if (unsubscribed().has(email)) return res.send(pageU('Déjà désinscrit', `<p>L'adresse <b>${esc(email)}</b> est déjà désinscrite.</p>`));
    res.send(pageU('Se désinscrire', `<p>Ne plus recevoir de messages à l'adresse <b>${esc(email)}</b> ?</p><form method="post"><button>Me désinscrire</button></form>`));
  });
  app.post('/u/:token', express.urlencoded({ extended: false, limit: '1kb' }), (req, res) => {
    const email = emailOf(req.params.token);
    res.set('Cache-Control', 'no-store');
    if (!email) return res.status(404).send(pageU('Lien invalide', '<p>Ce lien de désinscription n\'est pas valide.</p>'));
    res.send(done(email)); // désinscription en un clic des messageries (List-Unsubscribe=One-Click) ou bouton de la page
  });

  /* ----- Diagnostic DNS du domaine d'envoi ----- */
  const txt = async name => { try { return (await dns.resolveTxt(name)).map(r => r.join('')); } catch { return []; } };
  let diagCache = null;
  async function diagnose() {
    const from = (String(process.env.SMTP_FROM || '').match(/<([^>]+)>/) || [, process.env.SMTP_FROM || process.env.SMTP_USER || ''])[1].trim().toLowerCase();
    const dom = domainOf(from), userDom = domainOf(process.env.SMTP_USER);
    const key = dom + '|' + userDom;
    if (diagCache && diagCache.key === key && Date.now() - diagCache.at < 3600e3) return diagCache.v;
    const checks = [];
    const add = (ok, label, detail) => checks.push({ ok, label, detail });
    if (!dom) { add(false, 'Adresse d\'envoi', 'SMTP_FROM / SMTP_USER manquant'); return { domain: '', checks }; }
    const free = /^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|orange|free|laposte|gmx|proton(mail)?)\./.test(dom);
    add(!userDom || dom === userDom, 'Alignement', dom === userDom || !userDom ? 'l\'adresse affichée (' + dom + ') est celle du compte d\'envoi' : 'l\'adresse affichée (' + dom + ') diffère du compte d\'envoi (' + userDom + ') : risque d\'échec DMARC, utilise la même adresse');
    if (free) {
      add(true, 'SPF / DKIM / DMARC', dom + ' est une messagerie grand public : elle signe elle-même les messages');
      add(false, 'Domaine', 'adresse grand public : pour de la prospection, un domaine à ton nom (ex. hetic.net) inspire plus confiance et a sa propre réputation');
    } else {
      const spf = (await txt(dom)).find(t => /^v=spf1/i.test(t));
      add(!!spf, 'SPF', spf ? spf.slice(0, 120) : 'aucun enregistrement SPF : ajoute « v=spf1 include:… ~all » chez l\'hébergeur du domaine');
      const dmarc = (await txt('_dmarc.' + dom)).find(t => /^v=DMARC1/i.test(t));
      add(!!dmarc, 'DMARC', dmarc ? dmarc.slice(0, 120) : 'aucun enregistrement DMARC : ajoute au minimum « v=DMARC1; p=none; rua=mailto:… » sur _dmarc.' + dom);
      const sel = (process.env.DKIM_SELECTOR || '').trim();
      const sels = sel ? [sel] : ['google', 'default', 'selector1', 'selector2', 'k1', 's1', 's2', 'mail', 'dkim', 'smtp', 'mx'];
      let dkim = '', published = '';
      for (const s of sels) { const t = (await txt(s + '._domainkey.' + dom)).find(t => /p=/.test(t)); if (t) { dkim = s; published = (t.match(/p=([^;\s]+)/) || [, ''])[1]; break; } }
      add(!!dkim, 'DKIM', dkim ? 'clé publiée (sélecteur « ' + dkim + ' »)' : 'aucune clé DKIM trouvée : active la signature DKIM chez ton fournisseur mail, ou lance « node scripts/dkim.mjs ' + dom + ' » et publie l\'enregistrement affiché');
      // Signature faite par le CRM : la clé publiée doit correspondre à la clé privée du CRM.
      const own = dkimKey && dkimKey();
      if (own) {
        let mine = '';
        try { mine = crypto.createPublicKey(own.privateKey).export({ type: 'spki', format: 'der' }).toString('base64'); } catch {}
        const ok = !!mine && own.domainName === dom && (await txt(own.keySelector + '._domainkey.' + dom)).some(t => t.replace(/\s+/g, '').includes('p=' + mine));
        add(ok, 'Signature du CRM', ok ? 'le CRM signe avec « ' + own.keySelector + ' » et la clé publiée correspond' : 'le CRM signe avec « ' + own.keySelector + '._domainkey.' + own.domainName + ' » mais la clé publique n\'est pas (encore) publiée dans le DNS : les messages échoueront à DKIM');
      }
      if (dmarc && /p=none/i.test(dmarc)) add(true, 'Politique DMARC', 'p=none (surveillance) : bien pour démarrer ; passe à p=quarantine une fois les rapports propres');
      let mx = []; try { mx = await dns.resolveMx(dom); } catch {}
      add(mx.length > 0, 'MX', mx.length ? 'le domaine reçoit les réponses' : 'le domaine ne reçoit pas d\'emails : les réponses et les STOP se perdent');
    }
    const v = { domain: dom, checks };
    diagCache = { key, at: Date.now(), v };
    return v;
  }

  function status() {
    roll();
    const c = cfg();
    return { today: st.count, cap: dayCap(), maxDay: c.maxDay, warmup: c.warmup, maxDomain: c.maxDomain, minGap: c.minGap, bounces: st.bounces.length,
      paused: st.pausedUntil > Date.now() ? { until: st.pausedUntil, reason: st.pauseReason } : null, oneClick: !!unsubUrl('a@b.c') };
  }
  // Routes de l'outil (après la connexion) : montées par mountApi(), une fois le contrôle d'accès en place.
  const mountApi = app => {
  app.get('/api/antispam', async (req, res) => res.json({ ...status(), dns: await diagnose().catch(() => null) }));
  app.post('/api/antispam/check', express.json({ limit: '200kb' }), (req, res) => res.json(content({ subject: String(req.body?.subject || ''), text: String(req.body?.text || ''), isReply: false })));
  app.post('/api/antispam/resume', (req, res) => { st.pausedUntil = 0; st.pauseReason = ''; save(); res.json(status()); });
  };

  return { reserve, failure, headers, unsubUrl, status, mountApi };
}
