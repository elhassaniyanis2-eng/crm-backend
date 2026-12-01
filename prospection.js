/* ---------- Prospection RSSI ----------
   Trouve des entreprises qualifiées (secteur, taille, chiffre d'affaires, recrutement en alternance) puis
   cherche le contact du RSSI. Sources utilisées, toutes publiques ou avec ta propre clé :
   - Annuaire des entreprises (recherche-entreprises.api.gouv.fr) : sociétés actives, effectif, CA, résultat, dirigeants. Sans clé.
   - BODACC (bodacc-datadila.opendatasoft.com) : procédures collectives (redressement, liquidation). Sans clé.
   - Offres d'emploi France Travail (francetravail.io) : offres en apprentissage / professionnalisation. Clé gratuite (FT_CLIENT_ID / FT_CLIENT_SECRET).
   - Hunter.io : personnes et emails publics d'un domaine, avec leur poste. Clé gratuite limitée (HUNTER_API_KEY).
   - Domaine email de la société : suggestion publique Clearbit, puis contrôle du serveur mail (MX).
   Aucune page LinkedIn n'est lue automatiquement (interdit par ses conditions) : l'outil donne des liens de recherche. */
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import { execFile } from 'node:child_process';

const RE_API = 'https://recherche-entreprises.api.gouv.fr/search';
const BODACC = 'https://bodacc-datadila.opendatasoft.com/api/explore/v2.1/catalog/datasets/annonces-commerciales/records';
const RATIOS = 'https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/ratios_inpi_bce/records';

// Forme juridique à partir du code INSEE (catégorie juridique).
const legalForm = code => {
  const c = String(code || '');
  const exact = { 5710: 'SAS', 5720: 'SASU', 5498: 'EURL', 5499: 'SARL', 5785: 'SELAS', 5485: 'SELARL', 6540: 'SCI', 9220: 'Association' }[c];
  if (exact) return exact;
  return [[/^54/, 'SARL'], [/^5[56]/, 'SA'], [/^57/, 'SAS'], [/^52/, 'SNC'], [/^53/, 'Société en commandite'], [/^65/, 'Société civile'], [/^63/, 'Coopérative'],
    [/^92/, 'Association'], [/^7[1-4]/, 'Établissement public / administration'], [/^1/, 'Entrepreneur individuel'], [/^4/, 'Personne morale de droit public']].find(([re]) => re.test(c))?.[1] || '';
};

// Indicateur de croissance à partir des comptes annuels (du plus ancien au plus récent).
function growthOf(rows) {
  if (!rows.length) return { years: [] };
  const last = rows[rows.length - 1], prev = rows[rows.length - 2], first = rows[0];
  const g1 = prev && prev.ca > 0 && last.ca != null ? last.ca / prev.ca - 1 : null;
  const span = +last.year - +first.year;
  const cagr = span >= 2 && first.ca > 0 && last.ca > 0 ? Math.pow(last.ca / first.ca, 1 / span) - 1 : null;
  const g = cagr ?? g1; // tendance de fond si on a 3 ans ou plus, sinon dernière évolution
  let level = 'inconnu', label = 'Croissance inconnue';
  if (g != null) {
    if (g >= 0.10) { level = 'forte'; label = 'Forte croissance'; }
    else if (g >= 0.03) { level = 'hausse'; label = 'En croissance'; }
    else if (g > -0.03) { level = 'stable'; label = 'Stable'; }
    else if (g > -0.10) { level = 'baisse'; label = 'En recul'; }
    else { level = 'forte-baisse'; label = 'Fort recul'; }
  }
  // Rentabilité : nombre d'années bénéficiaires et tendance du résultat.
  const withRes = rows.filter(x => x.resultat != null), profitable = withRes.filter(x => x.resultat > 0).length;
  const resTrend = withRes.length >= 2 ? Math.sign(withRes[withRes.length - 1].resultat - withRes[0].resultat) : 0;
  return { years: rows, g1, cagr, span, g, level, label, profitable, profitYears: withRes.length, resTrend };
}

// Secteurs proposés. nis2 = secteur concerné par la directive NIS2 (obligations de cybersécurité renforcées → besoin de RSSI).
export const SECTORS = {
  tous: { label: 'Tous secteurs' },
  numerique: { label: 'Numérique : ESN, éditeurs, hébergeurs', naf: '62.01Z,62.02A,62.02B,62.03Z,62.09Z,63.11Z,63.12Z,58.29A,58.29B,58.29C' },
  telecom: { label: 'Télécoms', naf: '61.10Z,61.20Z,61.30Z,61.90Z' },
  finance: { label: 'Banque, assurance, finance', section: 'K' },
  sante: { label: 'Santé (hôpitaux, cliniques, labos)', section: 'Q' },
  energie: { label: 'Énergie', section: 'D' },
  eau: { label: 'Eau, déchets', section: 'E' },
  transport: { label: 'Transport, logistique', section: 'H' },
  industrie: { label: 'Industrie', section: 'C' },
  commerce: { label: 'Commerce, distribution', section: 'G' },
  conseil: { label: 'Conseil, ingénierie', naf: '70.22Z,71.12A,71.12B,74.90B' },
  public: { label: 'Administration, collectivités', section: 'O' },
};
// NAF concernés par NIS2 (entités essentielles ou importantes), par préfixe de division.
const NIS2_DIV = /^(35|36|37|38|39|49|50|51|52|53|61|62|63|64|65|66|84|86|20|21|26|27|28|29|30|10|11|80)\./;
const isNis2 = naf => NIS2_DIV.test(String(naf || ''));

const SIZES = {
  '': [],
  '20': ['12', '21', '22', '31', '32', '41', '42', '51', '52', '53'],
  '50': ['21', '22', '31', '32', '41', '42', '51', '52', '53'],
  '250': ['32', '41', '42', '51', '52', '53'],
  '1000': ['42', '51', '52', '53'],
};
const SIZE_RANK = { NN: 0, '00': 0, '01': 1, '02': 2, '03': 3, 11: 4, 12: 5, 21: 6, 22: 7, 31: 8, 32: 9, 41: 10, 42: 11, 51: 12, 52: 13, 53: 14 };

const strip = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const norm = s => strip(s).toUpperCase().replace(/[^A-Z0-9]+/g, ' ')
  .replace(/\b(SARL|SAS|SASU|SA|SE|EURL|SCI|SNC|GROUPE|GROUP|FRANCE|LA|LE|LES|DE|DU|DES|ET)\b/g, ' ').replace(/\s+/g, ' ').trim();
const slug = s => strip(s).toLowerCase().replace(/[^a-z]/g, '');
const titleCase = s => String(s || '').toLowerCase().replace(/(^|[\s\-'])\p{L}/gu, c => c.toUpperCase());

export function registerProspection(app, { cached, apiSlot, safe, smtpProbe, EFFECTIF, formatsFile }) {
  const fetchJson = async (url, opts = {}, ms = 10000) => {
    const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: r.status, ok: r.ok, json };
  };

  /* ----- Annuaire : recherche filtrée ----- */
  async function registry(params) {
    for (let attempt = 0; attempt < 4; attempt++) {
      await apiSlot();
      const r = await fetchJson(RE_API + '?' + new URLSearchParams(params), {}, 12000);
      if (r.status === 429) { await new Promise(res => setTimeout(res, 1000)); continue; }
      if (!r.ok) throw new Error('annuaire indisponible (erreur ' + r.status + ')');
      return r.json;
    }
    throw new Error('annuaire saturé, réessaie dans un instant');
  }

  function company(c) {
    const fin = c.finances || {}, years = Object.keys(fin).sort();
    const last = years[years.length - 1], prev = years[years.length - 2];
    const ca = last ? fin[last]?.ca ?? null : null, prevCa = prev ? fin[prev]?.ca ?? null : null;
    const naf = c.activite_principale || c.siege?.activite_principale || '';
    const hidden = v => /prot[ée]g[ée]/i.test(String(v || '')); // personne ou adresse non diffusée (opposition à la diffusion)
    const cp = c.complements || {};
    const info = {
      forme: legalForm(c.nature_juridique), effYear: c.annee_tranche_effectif_salarie || '',
      opco: !!c.siege?.a_opco, formation: !!cp.est_organisme_formation, qualiopi: !!cp.est_qualiopi,
      egapro: !!cp.egapro_renseignee, ges: !!cp.bilan_ges_renseigne, ess: !!cp.est_ess, mission: !!cp.est_societe_mission,
      idcc: (cp.liste_idcc || []).filter(x => x && x !== '9999').slice(0, 4), tva: (c.tva || [])[0] || '',
      etabsTotal: c.nombre_etablissements || 0, region: c.siege?.region || '', dep: c.siege?.departement || '',
    };
    return {
      info,
      siren: c.siren, name: c.nom_complet || c.nom_raison_sociale || '', sigle: c.sigle || '',
      naf, nis2: isNis2(naf), effCode: c.tranche_effectif_salarie || '', effectif: EFFECTIF[c.tranche_effectif_salarie] || 'effectif non publié',
      categorie: c.categorie_entreprise || '', ca, caYear: last || '', resultat: last ? fin[last]?.resultat_net ?? null : null,
      growth: ca && prevCa ? ca / prevCa - 1 : null,
      address: hidden(c.siege?.adresse) ? '' : c.siege?.adresse || '', city: hidden(c.siege?.libelle_commune) ? '' : c.siege?.libelle_commune || '', cp: c.siege?.code_postal || '',
      created: /^1900-01-01/.test(c.date_creation || '') ? '' : c.date_creation || '', etabs: c.nombre_etablissements_ouverts || 0,
      leaders: (c.dirigeants || []).filter(d => d.type_dirigeant === 'personne physique' && d.nom && !hidden(d.nom))
        .slice(0, 6).map(d => ({ name: titleCase(((d.prenoms || '').split(/[ ,]+/)[0] + ' ' + d.nom).trim()), role: d.qualite || '' })),
      active: c.etat_administratif === 'A',
    };
  }

  /* ----- Comptes sur plusieurs années (ratios BCE / INPI, data.economie.gouv.fr, sans clé) ----- */
  function financials(siren) {
    return cached('fin:' + siren, async () => {
      const r = await fetchJson(RATIOS + '?' + new URLSearchParams({ where: `siren="${siren}"`, order_by: 'date_cloture_exercice desc', limit: '12' }), {}, 9000);
      if (!r.ok) throw new Error('ratios ' + r.status);
      // Un exercice par année (le plus récent), du plus ancien au plus récent.
      const byYear = new Map();
      for (const x of r.json?.results || []) {
        const y = String(x.date_cloture_exercice || '').slice(0, 4);
        if (/^\d{4}$/.test(y) && x.chiffre_d_affaires != null && !byYear.has(y)) byYear.set(y, x);
      }
      let rows = [...byYear.entries()].sort((a, b) => a[0] - b[0]).map(([year, x]) => ({
        year, ca: x.chiffre_d_affaires, resultat: x.resultat_net ?? null, ebe: x.ebe ?? null, margeEbe: x.marge_ebe ?? null,
        autonomie: x.autonomie_financiere ?? null, endettement: x.taux_d_endettement ?? null, liquidite: x.ratio_de_liquidite ?? null,
        clients: x.credit_clients_jours ?? null,
      }));
      // Un exercice recopié à l'identique de l'année précédente (comptes pas encore déposés) n'est pas un vrai exercice.
      rows = rows.filter((x, i) => !(i && x.ca === rows[i - 1].ca && x.resultat === rows[i - 1].resultat && x.ebe === rows[i - 1].ebe));
      return growthOf(rows.slice(-5));
    }).catch(() => null);
  }

  /* ----- BODACC : dernière procédure collective ----- */
  function procedure(siren) {
    return cached('bodacc:' + siren, async () => {
      const where = `registre like "${siren}" and familleavis="collective"`;
      const r = await fetchJson(BODACC + '?' + new URLSearchParams({ where, order_by: 'dateparution desc', limit: '1', select: 'dateparution,jugement' }), {}, 8000);
      if (!r.ok) throw new Error('BODACC ' + r.status);
      const rec = r.json?.results?.[0];
      if (!rec) return { none: true };
      let j = {};
      try { j = JSON.parse(rec.jugement || '{}'); } catch {}
      const nature = j.nature || j.famille || 'procédure collective';
      const date = /^\d{4}-\d{2}-\d{2}/.test(j.date || '') ? j.date : rec.dateparution; // la date du jugement est parfois écrite en toutes lettres
      const ageYears = (Date.now() - new Date(date).getTime()) / (365.25 * 864e5);
      // Seuls l'ouverture d'une sauvegarde, d'un redressement ou d'une liquidation comptent (pas les « autres jugements », ni les clôtures).
      const serious = /(ouverture|redressement|liquidation|sauvegarde|conversion|cessation|plan de cession)/i.test(nature) && !/cl[ôo]ture|homologation|fin de|rapport|r[ée]solution du plan/i.test(nature);
      return { nature, date, recent: serious && ageYears < 3, liquidation: serious && /liquidation/i.test(nature) && ageYears < 5 };
    }).catch(() => ({ error: true }));
  }

  /* ----- France Travail : offres en alternance ----- */
  const ftReady = () => !!(process.env.FT_CLIENT_ID || '').trim() && !!(process.env.FT_CLIENT_SECRET || '').trim();
  let ftToken = null;
  async function ftAuth() {
    if (ftToken && ftToken.exp > Date.now()) return ftToken.v;
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: process.env.FT_CLIENT_ID.trim(), client_secret: process.env.FT_CLIENT_SECRET.trim(), scope: 'api_offresdemploiv2 o2dsoffre' });
    const r = await fetchJson('https://entreprise.francetravail.fr/connexion/oauth2/access_token?realm=%2Fpartenaire', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (!r.ok || !r.json?.access_token) throw new Error('clés France Travail refusées (vérifie FT_CLIENT_ID et FT_CLIENT_SECRET)');
    ftToken = { v: r.json.access_token, exp: Date.now() + ((r.json.expires_in || 1400) - 60) * 1000 };
    return ftToken.v;
  }
  // Offres en apprentissage (E2) et professionnalisation (FS) pour les mots-clés et départements donnés.
  function ftOffers(keywords, deps) {
    const kws = keywords.slice(0, 3), dp = deps.slice(0, 5).join(',');
    return cached('ft:' + kws.join('|') + ':' + dp, async () => {
      const token = await ftAuth();
      const all = new Map();
      for (const kw of kws) {
        for (const nature of ['E2', 'FS']) {
          const p = { motsCles: kw, natureContrat: nature, range: '0-149', sort: '1' };
          if (dp) p.departement = dp;
          const r = await fetchJson('https://api.francetravail.io/partenaire/offresdemploi/v2/offres/search?' + new URLSearchParams(p), { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } });
          if (r.status === 204) continue;
          if (r.status === 401) { ftToken = null; throw new Error('accès France Travail refusé'); }
          if (!r.ok) throw new Error('France Travail indisponible (erreur ' + r.status + ')');
          for (const o of r.json?.resultats || []) {
            if (all.has(o.id)) continue;
            all.set(o.id, {
              id: o.id, title: o.intitule || '', date: (o.dateCreation || '').slice(0, 10), place: o.lieuTravail?.libelle || '',
              company: o.entreprise?.nom || '', siret: o.entreprise?.siret || '', contrat: nature === 'E2' ? 'apprentissage' : 'professionnalisation',
              url: o.origineOffre?.urlOrigine || ('https://candidat.francetravail.fr/offres/recherche/detail/' + o.id),
            });
          }
        }
      }
      return [...all.values()];
    });
  }
  // Rattache des offres à une société : par SIREN si l'offre le donne, sinon par le nom.
  function offersFor(c, offers) {
    const names = [c.name, c.sigle].map(norm).filter(n => n.length >= 3);
    return offers.filter(o => (o.siret && o.siret.slice(0, 9) === c.siren) || (o.company && names.some(n => { const on = norm(o.company); return on === n || (on.length >= 4 && (on.includes(n) || n.includes(on))); })));
  }
  const jobLinks = name => {
    const q = encodeURIComponent(name + ' alternance');
    return {
      francetravail: 'https://candidat.francetravail.fr/offres/recherche?motsCles=' + q,
      indeed: 'https://fr.indeed.com/emplois?q=' + q,
      wttj: 'https://www.welcometothejungle.com/fr/jobs?query=' + q,
      linkedin: 'https://www.linkedin.com/jobs/search/?keywords=' + q,
    };
  };

  async function finish(list, offers) {
    // BODACC + offres pour chaque société (5 à la fois).
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(5, list.length) }, async () => {
      while (next < list.length) {
        const c = list[next++];
        [c.procedure, c.fin] = await Promise.all([procedure(c.siren), financials(c.siren)]);
        const ly = c.fin?.years?.[c.fin.years.length - 1];
        if (ly) { // comptes plus détaillés que l'annuaire : on aligne CA, résultat et évolution sur le dernier vrai exercice
          c.ca = ly.ca; c.caYear = ly.year; c.resultat = ly.resultat; c.growth = c.fin.g1;
        }
        if (offers) c.offers = offersFor(c, offers).slice(0, 8);
        c.jobLinks = jobLinks(c.sigle || c.name);
      }
    }));
    return list;
  }

  const kwList = s => String(s || '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
  const depList = s => String(s || '').split(/[\s,;]+/).map(x => x.trim().toUpperCase()).filter(x => /^(\d{2,3}|2A|2B)$/.test(x));

  // Recherche par secteur / taille / CA / zone (annuaire), avec le signal de recrutement si France Travail est configuré.
  app.post('/api/prospects/search', safe(async (req, res) => {
    const b = req.body || {}, sector = SECTORS[b.sector] || SECTORS.tous, deps = depList(b.deps);
    const params = { etat_administratif: 'A', per_page: '25', page: String(Math.max(1, Math.min(40, +b.page || 1))), q: String(b.q || '').slice(0, 80) };
    if (sector.naf) params.activite_principale = sector.naf;
    if (sector.section) params.section_activite_principale = sector.section;
    if (deps.length) params.departement = deps.join(',');
    if (SIZES[b.size]?.length) params.tranche_effectif_salarie = SIZES[b.size].join(',');
    if (+b.caMin > 0) params.ca_min = String(+b.caMin);
    if (!params.q) delete params.q;
    if (!params.q && !params.activite_principale && !params.section_activite_principale && !params.departement && !params.tranche_effectif_salarie && !params.ca_min) {
      return res.status(400).json({ error: 'choisis au moins un critère (secteur, zone, taille, chiffre d\'affaires ou nom)' });
    }
    const data = await registry(params);
    let offers = null, ftError = '';
    if (ftReady() && b.withJobs !== false) {
      try { offers = await ftOffers(kwList(b.keywords).length ? kwList(b.keywords) : ['cybersécurité'], deps); } catch (e) { ftError = e.message; }
    }
    const list = await finish((data.results || []).map(company), offers);
    res.json({ results: list, total: data.total_results || 0, page: +params.page, pages: data.total_pages || 1, ftReady: ftReady(), ftError, offersSeen: offers ? offers.length : null });
  }));

  // Recherche par les offres d'alternance publiées (France Travail), puis contrôle de chaque société dans l'annuaire.
  app.post('/api/prospects/recruiting', safe(async (req, res) => {
    if (!ftReady()) return res.status(400).json({ error: 'Clés France Travail manquantes : ajoute FT_CLIENT_ID et FT_CLIENT_SECRET dans .env (gratuit sur francetravail.io), puis relance l\'outil' });
    const b = req.body || {}, deps = depList(b.deps), kws = kwList(b.keywords).length ? kwList(b.keywords) : ['cybersécurité'];
    const offers = await ftOffers(kws, deps);
    // Une société par nom d'employeur (les offres anonymes sont ignorées).
    const byName = new Map();
    for (const o of offers) {
      const k = o.siret ? 'S' + o.siret.slice(0, 9) : 'N' + norm(o.company);
      if (k === 'N' || !o.company && !o.siret) continue;
      if (!byName.has(k)) byName.set(k, { name: o.company, siren: o.siret ? o.siret.slice(0, 9) : '' });
    }
    const wanted = [...byName.values()].slice(0, 60), found = new Map();
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, wanted.length) }, async () => {
      while (next < wanted.length) {
        const w = wanted[next++];
        try {
          const d = await registry({ q: w.siren || w.name, per_page: '5', etat_administratif: 'A' });
          const rs = d.results || [];
          const pick = (w.siren && rs.find(c => c.siren === w.siren)) || rs.find(c => norm(c.nom_complet) === norm(w.name) || norm(c.nom_raison_sociale) === norm(w.name) || norm(c.sigle) === norm(w.name)) || null;
          if (pick && !found.has(pick.siren)) found.set(pick.siren, company(pick));
        } catch {}
      }
    }));
    const minRank = SIZE_RANK[(SIZES[b.size] || [])[0]] ?? 0, caMin = +b.caMin || 0;
    let list = [...found.values()].filter(c =>
      (!minRank || (SIZE_RANK[c.effCode] ?? 0) >= minRank) && (!caMin || c.ca == null || c.ca >= caMin) &&
      (!SECTORS[b.sector]?.section || (c.naf && sectionOf(c.naf) === SECTORS[b.sector].section)) &&
      (!SECTORS[b.sector]?.naf || SECTORS[b.sector].naf.split(',').includes(c.naf)));
    list = await finish(list, offers);
    res.json({ results: list, total: list.length, page: 1, pages: 1, ftReady: true, offersSeen: offers.length, anonymous: offers.filter(o => !o.company && !o.siret).length, employers: byName.size });
  }));

  /* ----- Contact RSSI ----- */
  const hunterKey = () => (process.env.HUNTER_API_KEY || '').trim();
  const braveKey = () => (process.env.BRAVE_API_KEY || '').trim();
  // Services de recherche web, dans l'ordre de préférence : le premier configuré est utilisé.
  const env = k => (process.env[k] || '').trim();
  // Outil Tavily en ligne de commande, connecté par « tvly login » (connexion OAuth gardée par Tavily, aucune clé à saisir).
  const tvlyBin = () => [env('TVLY_BIN'), os.homedir() + '/.tavily-cli/node_modules/.bin/tvly', '/usr/local/bin/tvly', '/opt/homebrew/bin/tvly'].find(b => b && fs.existsSync(b)) || '';
  const tvlyReady = () => !!tvlyBin() && fs.existsSync(os.homedir() + '/.tavily/config.json');
  const SEARCH = [
    { id: 'tavily', label: 'Tavily', ready: () => !!env('TAVILY_API_KEY') },
    { id: 'tvly', label: 'Tavily (connexion tvly)', ready: tvlyReady },
    { id: 'serper', label: 'Serper (Google)', ready: () => !!env('SERPER_API_KEY') },
    { id: 'brave', label: 'Brave Search', ready: () => !!braveKey() },
    { id: 'searxng', label: 'SearXNG', ready: () => /^https?:\/\//.test(env('SEARXNG_URL')) },
  ];
  const searchProvider = () => SEARCH.find(p => p.ready()) || null;
  // Lance la recherche et renvoie une liste uniforme { title, url, description } (ou { error }).
  async function webSearch(label) {
    const p = searchProvider();
    if (!p) return { error: 'aucun service de recherche web configuré' };
    const roles = '("RSSI" OR "CISO" OR "Responsable sécurité des systèmes d\'information" OR "Chief Information Security Officer")';
    // Formulations testées sur de vraies recherches : « Société CISO » et « Société RSSI » limitées aux profils LinkedIn.
    const tq = [`${label} CISO site:linkedin.com/in`, `${label} RSSI site:linkedin.com/in`];
    const tvlyResults = j => (Array.isArray(j) ? j : [j]).flatMap(x => x?.results || []).map(x => ({ title: x.title, url: x.url, description: x.content || '' }));
    const refused = r => r.status === 401 || r.status === 403 ? { error: 'clé ' + p.label + ' refusée (vérifie la clé dans .env)' }
      : r.status === 429 || r.status === 432 ? { error: 'quota ' + p.label + ' atteint (réessaie plus tard ou le mois prochain)' }
      : !r.ok ? { error: 'recherche ' + p.label + ' indisponible (erreur ' + r.status + ')' } : null;
    let r;
    if (p.id === 'tavily') {
      const all = [];
      for (const query of tq) {
        r = await fetchJson('https://api.tavily.com/search', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env('TAVILY_API_KEY') },
          body: JSON.stringify({ api_key: env('TAVILY_API_KEY'), query, max_results: 10, search_depth: 'basic', include_domains: ['linkedin.com'] }) }, 15000);
        const bad = refused(r); if (bad) return bad;
        all.push(...tvlyResults(r.json));
      }
      return { provider: p.label, results: all };
    }
    if (p.id === 'tvly') {
      const out = await new Promise(res => execFile(tvlyBin(), ['search', ...tq, '--include-domains', 'linkedin.com', '--max-results', '10', '--json'],
        { timeout: 30000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, PATH: process.env.PATH + ':/usr/local/bin:/opt/homebrew/bin' } },
        (err, stdout, stderr) => res({ err, stdout, stderr })));
      if (out.err) {
        const msg = String(out.stderr || out.err.message || '');
        return { error: /auth|login|401|unauthor/i.test(msg) ? 'connexion Tavily expirée : relance « tvly login »' : /quota|limit|429/i.test(msg) ? 'quota Tavily atteint' : 'recherche Tavily impossible (' + msg.split('\n')[0].slice(0, 120) + ')' };
      }
      try { return { provider: p.label, results: tvlyResults(JSON.parse(out.stdout)) }; } catch { return { error: 'réponse Tavily illisible' }; }
    }
    const q = `site:linkedin.com/in ${roles} "${label}"`;
    if (p.id === 'serper') {
      r = await fetchJson('https://google.serper.dev/search', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-KEY': env('SERPER_API_KEY') },
        body: JSON.stringify({ q, gl: 'fr', hl: 'fr', num: 20 }) }, 12000);
      return refused(r) || { provider: p.label, results: (r.json?.organic || []).map(x => ({ title: x.title, url: x.link, description: x.snippet || '' })) };
    }
    if (p.id === 'brave') {
      r = await fetchJson('https://api.search.brave.com/res/v1/web/search?' + new URLSearchParams({ q, count: '20', country: 'fr', search_lang: 'fr' }),
        { headers: { 'X-Subscription-Token': braveKey(), Accept: 'application/json' } }, 12000);
      return refused(r) || { provider: p.label, results: (r.json?.web?.results || []).map(x => ({ title: x.title, url: x.url, description: x.description || '' })) };
    }
    r = await fetchJson(env('SEARXNG_URL').replace(/\/+$/, '') + '/search?' + new URLSearchParams({ q, format: 'json', language: 'fr' }), {}, 15000);
    if (r.status === 403) return { error: 'SearXNG refuse le format JSON : active « json » dans les formats de ton instance' };
    return refused(r) || { provider: p.label, results: (r.json?.results || []).map(x => ({ title: x.title, url: x.url, description: x.content || '' })) };
  }

  /* ----- Recherche web du nom du RSSI (Brave Search, ~1 000 recherches/mois offertes) -----
     Une recherche par société dans les profils LinkedIn PUBLICS indexés par le moteur (« Prénom Nom - RSSI - Société | LinkedIn »).
     Seuls le titre et l'extrait renvoyés par le moteur sont lus : aucune page LinkedIn n'est ouverte. */
  const ROLE_WEB = /\b(rssi|ciso|cso|chief information security officer|chief security officer|responsable (de la )?s[ée]curit[ée] des syst[èe]mes d'information|head of (cyber ?)?security|directeur (de la )?(cyber)?s[ée]curit[ée]|director of (information )?security|information security (officer|manager|director))\b/i;
  // Découpe un titre de résultat : « Prénom Nom - Poste - Société | LinkedIn » (séparateurs - – — |).
  function parseProfileTitle(title) {
    const t = String(title || '').replace(/\s*[|·]\s*LinkedIn.*$/i, '').replace(/\s*-\s*LinkedIn.*$/i, '').trim();
    const parts = t.split(/\s+[-–—|]\s+/).map(x => x.trim()).filter(Boolean);
    if (!parts.length) return null; // un titre réduit au nom (« Prénom Nom ») est accepté : le poste sera lu dans l'extrait
    const name = parts[0].replace(/\s*\(.*?\)\s*/g, ' ').replace(/,.*$/, '').trim();
    const words = name.split(/\s+/);
    // Un nom de personne : 2 à 4 mots, lettres uniquement, pas de mot-clé de poste ou de société.
    if (words.length < 2 || words.length > 4 || !words.every(w => /^[\p{Lu}][\p{L}'’.-]*$/u.test(w) || /^(de|du|des|van|von|der|le|la|di|da|el|ben)$/i.test(w))) return null;
    if (ROLE_WEB.test(name) || /\b(group|groupe|sas|france|consulting|security|cyber|linkedin)\b/i.test(name)) return null;
    if (words.some(w => /^\p{Lu}\.?$/u.test(w))) return null; // nom abrégé (« Quentin B. ») : pas assez pour construire un email
    // Nom de famille écrit en premier et en majuscules (« GANNE Christophe ») : on remet le prénom devant.
    const isCaps = w => w.length > 1 && w === w.toUpperCase() && /\p{L}/u.test(w);
    let ordered = words;
    if (isCaps(words[0]) && !isCaps(words[words.length - 1])) { const k = words.findIndex(w => !isCaps(w)); ordered = [...words.slice(k), ...words.slice(0, k)]; }
    const pretty = ordered.map(w => w.length > 2 && isCaps(w) ? w.charAt(0) + w.slice(1).toLowerCase() : w).join(' '); // « GANNE Christophe » → « Christophe Ganne »
    return { name: pretty, role: parts[1] || '', company: parts.slice(2).join(' - '), nameOnly: parts.length < 2 };
  }
  async function webFindRssi(companyName, sigle) {
    const label = (String(sigle || '').length >= 3 ? sigle : String(companyName || '').replace(/\(.*?\)/g, ' ').replace(/\b(SA|SAS|SE|SARL|SASU)\b/g, '')).replace(/\s+/g, ' ').trim();
    if (!label) return { contacts: [], error: '' };
    return cached('web:' + label.toLowerCase(), async () => {
      const r = await webSearch(label);
      if (r.error) return { contacts: [], error: r.error };
      const want = norm(label).split(' ').filter(w => w.length >= 3);
      // Classement : RSSI groupe / global en tête ; adjoint, BISO, CISO de pays ou de région après ; bonus si basé en France.
      const rank = (base, role, desc) => {
        let c = base;
        if (/\b(group|groupe|global|corporate)\b/i.test(role) && ROLE_WEB.test(role)) c += 15;
        if (/\b(deputy|adjoint|business (information )?security officer|biso|uk|india|usa|us|nao|apac|emea|eemea|latam|belux|benelux|germany|spain|italy|brazil|china|country|pays|r[ée]gional)\b/i.test(role)) c -= 15;
        if (/\b(france|paris|lyon|lille|nantes|toulouse|bordeaux|marseille|[ÎI]le-de-France)\b/i.test(desc)) c += 5;
        return Math.max(10, Math.min(90, c));
      };
      const seen = new Set(), contacts = [];
      for (const it of r.results) {
        if (!/linkedin\.com\/in\//i.test(it.url || '')) continue; // uniquement des profils de personnes
        const p = parseProfileTitle(it.title);
        if (!p) continue;
        const d = String(it.description || '');
        const pick = re => (d.match(re) || [, ''])[1].trim();
        const headline = pick(/Headline:\s*(.+?)(?=\s+(?:Current role|Seniority|Location|Description):|\n|$)/i);
        const currentRole = pick(/Current role:\s*(.+?)(?=\s+(?:Seniority|Location|Description):|\n|$)/i);
        const firstExp = pick(/##\s*Experience\s*-\s*([^\n]+)/i);
        // Seules ces parties décrivent le poste de la personne (pas « aimé par », ni les posts partagés).
        const about = [p.role, p.company, headline, currentRole, firstExp].join(' ');
        const ntext = norm(it.title + ' ' + headline + ' ' + currentRole + ' ' + firstExp);
        const roleInTitle = ROLE_WEB.test(p.role) || ROLE_WEB.test(headline) || ROLE_WEB.test(currentRole);
        if (!roleInTitle && !ROLE_WEB.test(about) && !(p.nameOnly && ROLE_WEB.test(d))) continue; // le poste doit être un poste de sécurité
        if (!ROLE_WEB.test(p.role) && (ROLE_WEB.test(headline) || ROLE_WEB.test(currentRole))) p.role = ROLE_WEB.test(headline) ? headline : currentRole; // « VP Security » dans le titre, « Group CISO » dans l'accroche
        if (!p.role) p.role = headline || currentRole;
        if (!p.role) p.role = (d.match(ROLE_WEB) || [''])[0].toUpperCase().replace(/^RESPONSABLE.*/, 'Responsable sécurité des SI');
        if (!want.length || !want.every(w => (p.nameOnly ? norm(it.title + ' ' + d) : ntext).includes(w))) continue; // la société doit apparaître dans le poste de la personne
        const current = !/\b(ex|former|ancien|anciennement|previously)\b/i.test(p.role) && (!p.company || want.some(w => norm(about).includes(w)));
        const key = norm(p.name);
        if (seen.has(key)) continue;
        seen.add(key);
        const w = p.name.split(/\s+/);
        const position = p.role.replace(/\s+(at|chez|@)\s+.*$/i, '').replace(/\s+and much more$/i, '').trim() || 'RSSI';
        contacts.push({ name: p.name, first: w[0], last: w.slice(1).join(' '), position, linkedin: it.url || '',
          kind: 'rssi', confidence: rank(!roleInTitle ? 40 : current ? 60 : 35, position, d), current, source: 'recherche web ' + r.provider + ' (profil LinkedIn public' + (!roleInTitle ? ', poste lu dans l\'extrait, à vérifier' : current ? '' : ', poste peut-être ancien') + ')' });
      }
      contacts.sort((a, b) => b.confidence - a.confidence);
      return { contacts: contacts.slice(0, 5), error: '' };
    }, v => !v.error);
  }
  const ROLE_RSSI = /\b(rssi|ciso|cso|ssi|s[ée]curit[ée] (des )?(syst[èe]mes? d'information|informatique|si)|information security|security officer|cyber ?s[ée]curit[ée]|cybersecurity|head of security|security manager|responsable s[ée]curit[ée])\b/i;
  const ROLE_IT = /\b(dsi|cio|cto|directeur (des )?syst[èe]mes? d'information|directeur informatique|it director|head of it|directeur technique|responsable informatique|infrastructure|r[ée]seaux?)\b/i;

  async function hasMx(domain) {
    return cached('mxok:' + domain, async () => { // clé distincte du cache « mx: » de la vérification d'email (qui y range la liste des serveurs)
      try { return ((await dns.resolveMx(domain)) || []).length > 0; } catch (e) { if (e.code === 'ENOTFOUND' || e.code === 'ENODATA') return false; throw e; }
    }).catch(() => false);
  }
  // Domaine email de la société : suggestion publique, puis contrôle qu'un serveur mail y répond.
  async function findDomain(name, sigle) {
    const clean = String(name || '').replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim(); // « SOCIETE GENERALE (SG) » → « SOCIETE GENERALE »
    const full = slug(norm(clean)), sig = slug(sigle);
    // 1er mot distinctif : « CAPGEMINI TECHNOLOGY SERVICES » → « capgemini »
    const first = slug(norm(clean).replace(/\b(SOCIETE|COMPAGNIE|CIE|BANQUE|CAISSE|TECHNOLOGY|TECHNOLOGIES|SERVICES|SOLUTIONS|SYSTEMS|SYSTEMES|CONSULTING|INTERNATIONAL|HOLDING|INDUSTRIES|PARTICIPATIONS)\b/g, ' ').trim().split(' ')[0]);
    return cached('dom:' + full + ':' + sig, async () => {
      let cands = [];
      // Un domaine n'est retenu que s'il correspond nettement au nom : « societegenerale.fr » oui, « sgproof.com » non.
      const fit = s => {
        const label = s.domain.toLowerCase().split('.')[0].replace(/-/g, '');
        if (label === full || (sig.length >= 3 && label === sig)) return 3;
        if (norm(s.name) === norm(clean)) return 2;
        if (first.length >= 4 && label === first) return 2;
        if (full.length >= 5 && label.length >= 4 && (label.includes(full) || full.includes(label))) return 1;
        return 0;
      };
      for (const query of [...new Set([clean, sig.length >= 3 ? sigle : '', first.length >= 4 && first !== full ? first : ''].filter(Boolean))]) {
        try {
          const r = await fetchJson('https://autocomplete.clearbit.com/v1/companies/suggest?query=' + encodeURIComponent(query), {}, 6000);
          if (r.ok && Array.isArray(r.json)) cands.push(...r.json.filter(s => s.domain && fit(s) > 0).map(s => ({ domain: s.domain.toLowerCase(), source: 'suggestion Clearbit', fit: fit(s) })));
        } catch {}
      }
      cands.sort((a, b) => (b.fit - a.fit) || (/\.fr$/.test(b.domain) - /\.fr$/.test(a.domain)) || (/\.com$/.test(b.domain) - /\.com$/.test(a.domain)));
      // Ordre d'essai : suggestions sûres en .fr/.com, puis nom.fr / nom.com, puis le reste (domaines étrangers en dernier).
      const strong = cands.filter(c => c.fit >= 2 && /\.(fr|com)$/.test(c.domain));
      const guessed = [full, sig.length >= 3 ? sig : '', first.length >= 4 ? first : ''].filter(b => b && b.length >= 3)
        .flatMap(b => [{ domain: b + '.fr', source: 'déduit du nom' }, { domain: b + '.com', source: 'déduit du nom' }]);
      cands = [...strong, ...guessed, ...cands.filter(c => !strong.includes(c))];
      cands = cands.filter((c, i) => cands.findIndex(x => x.domain === c.domain) === i);
      for (const c of cands.slice(0, 10)) if (await hasMx(c.domain)) return c;
      return null;
    });
  }

  const PATTERNS = ['{first}.{last}', '{f}{last}', '{first}{last}', '{f}.{last}', '{first}', '{last}.{first}', '{first}_{last}', '{first}-{last}', '{last}'];
  const applyPattern = (p, first, last, domain) => {
    const f = slug(first), l = slug(last);
    if (!f || !l) return '';
    return p.replace('{first}', f).replace('{last}', l).replace('{f}', f[0]).replace('{l}', l[0]) + '@' + domain;
  };
  /* ----- Mémoire des formats d'adresse (gratuit, illimité) -----
     Chaque adresse nominative connue (fichier importé, saisie, envoi, Hunter) apprend le format de son domaine :
     prenom.nom, pnom, prenom… Les emails construits ensuite pour ce domaine utilisent le format appris. */
  let FORMATS = null;
  const formats = () => {
    if (!FORMATS) { try { FORMATS = JSON.parse(fs.readFileSync(formatsFile, 'utf8')); } catch { FORMATS = {}; } }
    return FORMATS;
  };
  const saveFormats = () => {
    try { const dir = formatsFile.includes('/') ? formatsFile.replace(/\/[^/]+$/, '') : ''; if (dir) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(formatsFile + '.tmp', JSON.stringify(FORMATS, null, 1)); fs.renameSync(formatsFile + '.tmp', formatsFile); } catch {}
  };
  // Retrouve le format d'une adresse à partir du nom de la personne (essaie aussi l'ordre « Nom Prénom »).
  function inferPattern(email, person) {
    const [local, domain] = String(email || '').toLowerCase().split('@');
    const words = String(person || '').trim().split(/\s+/).filter(Boolean);
    if (!local || !domain || words.length < 2) return null;
    const tries = [[words[0], words.slice(1).join(' ')], [words[words.length - 1], words.slice(0, -1).join(' ')]];
    const flat = local.replace(/-/g, '');
    for (const [f, l] of tries) for (const p of PATTERNS) {
      const cand = applyPattern(p, f, l, domain).split('@')[0];
      if (cand && (cand === local || (!p.includes('-') && cand === flat))) return { domain, pattern: p };
    }
    return null;
  }
  function learn(email, person, source) {
    const r = inferPattern(email, person);
    if (!r || r.pattern === '{first}' || r.pattern === '{last}') return false; // un prénom seul ne suffit pas à fixer un format
    const db = formats(), cur = db[r.domain];
    if (cur && cur.pattern === r.pattern) { cur.count = (cur.count || 1) + 1; cur.at = Date.now(); }
    else if (!cur || (cur.count || 1) <= 1 || source === 'Hunter') db[r.domain] = { pattern: r.pattern, count: 1, source, at: Date.now() };
    else return false; // format déjà confirmé plusieurs fois : une adresse isolée ne le remplace pas
    saveFormats();
    return true;
  }
  app.post('/api/formats/learn', (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 2000) : [];
    let n = 0;
    for (const it of items) if (learn(it.email, it.person, 'fichier ou saisie')) n++;
    res.json({ learned: n, domains: Object.keys(formats()).length });
  });

  // Teste les adresses par le serveur mail (si SMTP_PROBE=true) : refuse-t-il une adresse inventée ? Accepte-t-il le candidat ?
  async function probe(domain, cands) {
    if (String(process.env.SMTP_PROBE).toLowerCase() !== 'true') return { note: 'non testée (sonde SMTP désactivée dans .env)' };
    let mx;
    try { mx = (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority)[0]?.exchange; } catch { return { note: 'serveur mail introuvable' }; }
    try {
      const fake = await smtpProbe(mx, 'zz-' + Math.random().toString(36).slice(2, 10) + '@' + domain);
      if (fake.ok) return { note: 'le serveur accepte toutes les adresses (catch-all) : impossible de confirmer' };
      for (const c of cands.slice(0, 4)) {
        const r = await smtpProbe(mx, c);
        if (r.ok) return { confirmed: c, note: 'adresse acceptée par le serveur mail' };
      }
      return { note: 'aucune variante acceptée par le serveur mail' };
    } catch (e) { return { note: 'sonde SMTP impossible (' + (e.message || 'délai dépassé') + ')' }; }
  }

  async function hunterDomain(domain) {
    return cached('hd:' + domain, async () => {
      const call = async extra => fetchJson('https://api.hunter.io/v2/domain-search?' + new URLSearchParams({ domain, limit: '10', api_key: hunterKey(), ...extra }), {}, 12000);
      let r = await call({ department: 'it' });
      if (r.status === 401) throw new Error('clé Hunter refusée (vérifie HUNTER_API_KEY)');
      if (r.status === 429) throw new Error('quota Hunter atteint pour ce mois');
      if (!r.ok) throw new Error('Hunter indisponible (erreur ' + r.status + ')');
      let emails = r.json?.data?.emails || [];
      const pattern = r.json?.data?.pattern || '';
      if (!emails.some(e => ROLE_RSSI.test(e.position || ''))) { // personne côté IT avec un poste sécurité : on regarde la direction
        const r2 = await call({ department: 'executive' });
        if (r2.ok) emails = emails.concat(r2.json?.data?.emails || []);
      }
      return { pattern, emails };
    }, v => !v.error);
  }

  app.post('/api/rssi', safe(async (req, res) => {
    const b = req.body || {}, name = String(b.name || '').slice(0, 120), sigle = String(b.sigle || '').slice(0, 40);
    const first = String(b.first || '').trim(), last = String(b.last || '').trim();
    const out = { domain: '', domainSource: '', pattern: '', contacts: [], guess: null, hunter: hunterKey() ? '' : 'non configuré', notes: [] };
    const q = name.replace(/\(.*?\)/g, ' ').replace(/\b(SA|SAS|SE|SARL)\b/g, '').replace(/\s+/g, ' ').trim();
    const label = sigle.length >= 4 ? sigle : titleCase(q);
    out.links = {
      linkedin: 'https://www.linkedin.com/search/results/people/?keywords=' + encodeURIComponent('RSSI ' + label),
      google: 'https://www.google.com/search?q=' + encodeURIComponent(`site:linkedin.com/in ("RSSI" OR "CISO" OR "responsable sécurité des systèmes d'information") "${label}"`),
    };
    let d = null;
    const given = String(b.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    if (given) d = (await hasMx(given)) ? { domain: given, source: "repris de l'email de la ligne ou saisi" } : null;
    if (!d && given) out.notes.push('aucun serveur mail sur ' + given);
    if (!d && !given) d = await findDomain(name, sigle);
    // Domaine déjà vu dans tes contacts pour la même société (ex. decathlon.com connu, decathlon.fr deviné) : on garde celui qui est prouvé.
    if (d && !given && !formats()[d.domain]) {
      const label = d.domain.split('.')[0], seen = Object.keys(formats()).find(k => k.split('.')[0] === label);
      if (seen) d = { domain: seen, source: 'domaine déjà vu dans tes contacts' };
    }
    if (!d) { out.notes.push('domaine email introuvable : saisis-le (ex. societe.fr)'); return res.json(out); }
    out.domain = d.domain; out.domainSource = d.source;

    if (!out.pattern && formats()[d.domain]) { const k = formats()[d.domain]; out.pattern = k.pattern; out.patternSource = k.source === 'Hunter' ? 'Hunter' : 'appris sur ' + k.count + ' adresse' + (k.count > 1 ? 's' : ''); }
    if (hunterKey()) {
      try {
        const h = await hunterDomain(d.domain);
        out.pattern = h.pattern;
        if (h.pattern && !/[{]l[}]|[{]f[}]\.?[{]l[}]/.test(h.pattern)) { const db = formats(); if (!db[d.domain] || db[d.domain].source !== 'Hunter') { db[d.domain] = { pattern: h.pattern, count: 1, source: 'Hunter', at: Date.now() }; saveFormats(); } }
        out.contacts = h.emails.filter(e => e.value && e.type !== 'generic').map(e => ({
          name: [e.first_name, e.last_name].filter(Boolean).join(' '), first: e.first_name || '', last: e.last_name || '',
          position: e.position || '', email: e.value, confidence: e.confidence || 0,
          verified: e.verification?.status === 'valid', linkedin: e.linkedin || '', sources: (e.sources || []).length,
          kind: ROLE_RSSI.test(e.position || '') ? 'rssi' : ROLE_IT.test(e.position || '') ? 'it' : 'autre', source: 'Hunter.io (sources publiques : ' + (e.sources || []).length + ')',
        })).sort((a, b) => ({ rssi: 0, it: 1, autre: 2 }[a.kind] - { rssi: 0, it: 1, autre: 2 }[b.kind]) || b.confidence - a.confidence).slice(0, 8);
        if (!out.contacts.some(c => c.kind === 'rssi')) out.notes.push('aucun RSSI publié sur ' + d.domain + ' : cherche le nom sur LinkedIn puis saisis-le pour générer son email');
      } catch (e) { out.hunter = e.message; }
    }

    // Pas de RSSI trouvé par Hunter : recherche web du nom, puis email construit au format de la société.
    if (searchProvider() && !(first && last) && !out.contacts.some(c => c.kind === 'rssi')) {
      const w = await webFindRssi(name, sigle);
      if (w.error) out.web = w.error;
      const pats = out.pattern ? [out.pattern] : ['{first}.{last}'];
      const found = w.contacts.map(c => ({ ...c, email: applyPattern(pats[0], c.first, c.last, d.domain), verified: false,
        source: c.source + ' · email construit au format ' + (out.pattern ? out.pattern + (out.patternSource ? ' (' + out.patternSource + ')' : '') : 'prénom.nom, à confirmer') }))
        .filter(c => c.email);
      out.contacts = [...found, ...out.contacts];
      if (!found.length && !w.error) out.notes.push('aucun profil public de RSSI trouvé par la recherche web');
    }
    out.webReady = !!searchProvider();

    if (first && last) { // nom saisi : on construit l'email
      if (hunterKey() && !String(out.hunter).startsWith('clé')) {
        try {
          const r = await fetchJson('https://api.hunter.io/v2/email-finder?' + new URLSearchParams({ domain: d.domain, first_name: first, last_name: last, api_key: hunterKey() }), {}, 12000);
          if (r.ok && r.json?.data?.email) { out.guess = { email: r.json.data.email, confidence: r.json.data.score || 0, note: 'trouvé par Hunter (score ' + (r.json.data.score || 0) + '/100)', candidates: [r.json.data.email] }; learn(r.json.data.email, first + ' ' + last, 'Hunter'); }
        } catch {}
      }
      if (!out.guess) {
        const known = formats()[d.domain];
        if (!out.pattern && known) { out.pattern = known.pattern; out.patternSource = known.source === 'Hunter' ? 'Hunter' : 'appris sur ' + known.count + ' adresse' + (known.count > 1 ? 's' : '') + ' connue' + (known.count > 1 ? 's' : ''); }
        const pats = out.pattern ? [out.pattern, ...PATTERNS.filter(p => p !== out.pattern)] : PATTERNS;
        const cands = [...new Set(pats.map(p => applyPattern(p, first, last, d.domain)).filter(Boolean))];
        const pr = await probe(d.domain, cands);
        out.guess = { email: pr.confirmed || cands[0], confirmed: !!pr.confirmed, candidates: cands.slice(0, 5),
          note: pr.confirmed ? pr.note : (out.pattern ? 'construit avec le format d\'adresse de la société (' + out.pattern + (out.patternSource ? ', ' + out.patternSource : '') + ')' : 'format le plus courant (prénom.nom), à confirmer') + ' — ' + pr.note };
      }
    }
    res.json(out);
  }));

  return { ftReady, hunterReady: () => !!hunterKey(), webReady: () => !!searchProvider(), webProvider: () => searchProvider()?.label || '', learn, parseProfileTitle };
}

const SECTION_OF = [[1, 3, 'A'], [5, 9, 'B'], [10, 33, 'C'], [35, 35, 'D'], [36, 39, 'E'], [41, 43, 'F'], [45, 47, 'G'], [49, 53, 'H'], [55, 56, 'I'], [58, 63, 'J'], [64, 66, 'K'], [68, 68, 'L'], [69, 75, 'M'], [77, 82, 'N'], [84, 84, 'O'], [85, 85, 'P'], [86, 88, 'Q'], [90, 93, 'R'], [94, 96, 'S'], [97, 98, 'T'], [99, 99, 'U']];
function sectionOf(naf) { const d = parseInt(naf, 10); return (SECTION_OF.find(([a, b]) => d >= a && d <= b) || [])[2] || ''; }
