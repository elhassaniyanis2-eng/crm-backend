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
import { metierList } from './metiers.js';

const RE_API = 'https://recherche-entreprises.api.gouv.fr/search';
const BODACC = 'https://bodacc-datadila.opendatasoft.com/api/explore/v2.1/catalog/datasets/annonces-commerciales/records';
const RATIOS = 'https://data.economie.gouv.fr/api/explore/v2.1/catalog/datasets/ratios_inpi_bce/records';

const REGIONS = { 11: 'Île-de-France', 84: 'Auvergne-Rhône-Alpes', 93: "Provence-Alpes-Côte d'Azur", 76: 'Occitanie', 75: 'Nouvelle-Aquitaine', 32: 'Hauts-de-France',
  44: 'Grand Est', 52: 'Pays de la Loire', 53: 'Bretagne', 28: 'Normandie', 24: 'Centre-Val de Loire', 27: 'Bourgogne-Franche-Comté', 94: 'Corse',
  '01': 'Guadeloupe', '02': 'Martinique', '03': 'Guyane', '04': 'La Réunion', '06': 'Mayotte' };
const DEPTS = Object.fromEntries(('01 Ain|02 Aisne|03 Allier|04 Alpes-de-Haute-Provence|05 Hautes-Alpes|06 Alpes-Maritimes|07 Ardèche|08 Ardennes|09 Ariège|10 Aube|11 Aude|12 Aveyron|13 Bouches-du-Rhône|14 Calvados|15 Cantal|16 Charente|17 Charente-Maritime|18 Cher|19 Corrèze|2A Corse-du-Sud|2B Haute-Corse|21 Côte-d\'Or|22 Côtes-d\'Armor|23 Creuse|24 Dordogne|25 Doubs|26 Drôme|27 Eure|28 Eure-et-Loir|29 Finistère|30 Gard|31 Haute-Garonne|32 Gers|33 Gironde|34 Hérault|35 Ille-et-Vilaine|36 Indre|37 Indre-et-Loire|38 Isère|39 Jura|40 Landes|41 Loir-et-Cher|42 Loire|43 Haute-Loire|44 Loire-Atlantique|45 Loiret|46 Lot|47 Lot-et-Garonne|48 Lozère|49 Maine-et-Loire|50 Manche|51 Marne|52 Haute-Marne|53 Mayenne|54 Meurthe-et-Moselle|55 Meuse|56 Morbihan|57 Moselle|58 Nièvre|59 Nord|60 Oise|61 Orne|62 Pas-de-Calais|63 Puy-de-Dôme|64 Pyrénées-Atlantiques|65 Hautes-Pyrénées|66 Pyrénées-Orientales|67 Bas-Rhin|68 Haut-Rhin|69 Rhône|70 Haute-Saône|71 Saône-et-Loire|72 Sarthe|73 Savoie|74 Haute-Savoie|75 Paris|76 Seine-Maritime|77 Seine-et-Marne|78 Yvelines|79 Deux-Sèvres|80 Somme|81 Tarn|82 Tarn-et-Garonne|83 Var|84 Vaucluse|85 Vendée|86 Vienne|87 Haute-Vienne|88 Vosges|89 Yonne|90 Territoire de Belfort|91 Essonne|92 Hauts-de-Seine|93 Seine-Saint-Denis|94 Val-de-Marne|95 Val-d\'Oise|971 Guadeloupe|972 Martinique|973 Guyane|974 La Réunion|976 Mayotte').split('|').map(s => [s.slice(0, s.indexOf(' ')), s.slice(s.indexOf(' ') + 1)]));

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
const SECTION_OF = [[1, 3, 'A'], [5, 9, 'B'], [10, 33, 'C'], [35, 35, 'D'], [36, 39, 'E'], [41, 43, 'F'], [45, 47, 'G'], [49, 53, 'H'], [55, 56, 'I'], [58, 63, 'J'], [64, 66, 'K'], [68, 68, 'L'], [69, 75, 'M'], [77, 82, 'N'], [84, 84, 'O'], [85, 85, 'P'], [86, 88, 'Q'], [90, 93, 'R'], [94, 96, 'S'], [97, 98, 'T'], [99, 99, 'U']];
function sectionOf(naf) { const d = parseInt(naf, 10); return (SECTION_OF.find(([a, b]) => d >= a && d <= b) || [])[2] || ''; }
// Catégories d'industrie, regroupées. naf = liste de codes NAF, section = section NAF entière (lettre).
// cyber: true = industrie où l'on trouve des équipes ou des métiers de cybersécurité (incluse dans le scan global « cyber »).
const G_ALL = 'Scan global', G_NUM = 'Numérique et cybersécurité', G_FIN = 'Banque, assurance, finance', G_CRIT = 'Infrastructures critiques (NIS2)',
  G_SANTE = 'Santé', G_IND = 'Industrie', G_SERV = 'Services aux entreprises', G_PUB = 'Secteur public, éducation, défense', G_COM = 'Commerce, médias, autres';
export const SECTORS = {
  cyber: { label: 'Toutes les industries où l\'on trouve de la cybersécurité', group: G_ALL, all: true },
  tous: { label: 'Tous secteurs, sans filtre', group: G_ALL },
  numerique: { label: 'Numérique : ESN, éditeurs, hébergeurs', tag: 'Numérique', group: G_NUM, cyber: true, naf: '62.01Z,62.02A,62.02B,62.03Z,62.09Z,63.11Z,63.12Z,58.21Z,58.29A,58.29B,58.29C' },
  esn: { label: 'ESN et conseil en systèmes informatiques', tag: 'ESN', group: G_NUM, naf: '62.02A,62.02B,62.03Z,62.09Z' },
  editeurs: { label: 'Éditeurs de logiciels', tag: 'Éditeur de logiciels', group: G_NUM, naf: '62.01Z,58.21Z,58.29A,58.29B,58.29C' },
  cloud: { label: 'Hébergement, cloud, data centers', tag: 'Cloud, hébergement', group: G_NUM, naf: '63.11Z,63.12Z' },
  telecom: { label: 'Télécoms', tag: 'Télécoms', group: G_NUM, cyber: true, naf: '61.10Z,61.20Z,61.30Z,61.90Z' },
  securite: { label: 'Sécurité et systèmes de sécurité', tag: 'Sécurité', group: G_NUM, cyber: true, naf: '80.10Z,80.20Z,80.30Z' },
  electronique: { label: 'Électronique, composants, matériel informatique', tag: 'Électronique', group: G_NUM, cyber: true, naf: '26.11Z,26.12Z,26.20Z,26.30Z,26.40Z,26.51A,26.51B,26.52Z,26.60Z,26.70Z,26.80Z' },
  finance: { label: 'Banque, assurance, finance (tout)', tag: 'Finance', group: G_FIN, cyber: true, section: 'K' },
  banque: { label: 'Banques', tag: 'Banque', group: G_FIN, naf: '64.11Z,64.19Z,64.20Z,64.30Z,64.91Z,64.92Z,64.99Z' },
  assurance: { label: 'Assurances, mutuelles', tag: 'Assurance', group: G_FIN, naf: '65.11Z,65.12Z,65.20Z,65.30Z,66.21Z,66.22Z,66.29Z' },
  marches: { label: 'Gestion d\'actifs, marchés, paiement', tag: 'Services financiers', group: G_FIN, naf: '66.11Z,66.12Z,66.19A,66.19B,66.30Z' },
  energie: { label: 'Énergie : électricité, gaz', tag: 'Énergie', group: G_CRIT, cyber: true, section: 'D' },
  petrole: { label: 'Pétrole, gaz, raffinage', tag: 'Pétrole et gaz', group: G_CRIT, cyber: true, naf: '06.10Z,06.20Z,09.10Z,19.20Z' },
  eau: { label: 'Eau, assainissement, déchets', tag: 'Eau, déchets', group: G_CRIT, cyber: true, section: 'E' },
  transport: { label: 'Transport, logistique (tout)', tag: 'Transport', group: G_CRIT, cyber: true, section: 'H' },
  aerien: { label: 'Transport aérien, aéroports', tag: 'Aérien', group: G_CRIT, naf: '51.10Z,51.21Z,51.22Z,52.23Z' },
  ferroviaire: { label: 'Ferroviaire, transport urbain', tag: 'Ferroviaire', group: G_CRIT, naf: '49.10Z,49.20Z,49.31Z,52.21Z' },
  maritime: { label: 'Maritime, ports', tag: 'Maritime', group: G_CRIT, naf: '50.10Z,50.20Z,50.30Z,50.40Z,52.22Z' },
  logistique: { label: 'Logistique, entreposage, poste', tag: 'Logistique', group: G_CRIT, naf: '52.10A,52.10B,52.24A,52.24B,52.29A,52.29B,53.10Z,53.20Z,49.41A,49.41B' },
  sante: { label: 'Santé et médico-social (tout)', tag: 'Santé', group: G_SANTE, cyber: true, section: 'Q' },
  hopitaux: { label: 'Hôpitaux et cliniques', tag: 'Hôpital, clinique', group: G_SANTE, naf: '86.10Z' },
  labos: { label: 'Laboratoires d\'analyses, imagerie', tag: 'Laboratoire', group: G_SANTE, naf: '86.90B,86.90A,86.22B' },
  pharma: { label: 'Pharmacie, dispositifs médicaux', tag: 'Pharmacie', group: G_SANTE, cyber: true, naf: '21.10Z,21.20Z,32.50A,32.50B,46.46Z' },
  industrie: { label: 'Industrie manufacturière (tout)', tag: 'Industrie', group: G_IND, cyber: true, section: 'C' },
  aero: { label: 'Aéronautique, spatial, défense', tag: 'Aéronautique, défense', group: G_IND, naf: '30.30Z,30.40Z,25.40Z,33.16Z' },
  auto: { label: 'Automobile', tag: 'Automobile', group: G_IND, naf: '29.10Z,29.20Z,29.31Z,29.32Z' },
  chimie: { label: 'Chimie', tag: 'Chimie', group: G_IND, naf: '20.11Z,20.12Z,20.13A,20.13B,20.14Z,20.15Z,20.16Z,20.17Z,20.20Z,20.30Z,20.41Z,20.42Z,20.51Z,20.52Z,20.53Z,20.59Z,20.60Z' },
  machines: { label: 'Machines, équipements électriques', tag: 'Machines', group: G_IND, naf: '27.11Z,27.12Z,27.20Z,27.31Z,27.32Z,27.33Z,27.40Z,27.51Z,27.52Z,27.90Z,28.11Z,28.12Z,28.13Z,28.14Z,28.15Z,28.21Z,28.22Z,28.23Z,28.24Z,28.25Z,28.29A,28.29B,28.30Z,28.41Z,28.49Z,28.91Z,28.92Z,28.93Z,28.94Z,28.95Z,28.96Z,28.99A,28.99B' },
  agro: { label: 'Agroalimentaire', tag: 'Agroalimentaire', group: G_IND, naf: '10.11Z,10.12Z,10.13A,10.13B,10.20Z,10.31Z,10.32Z,10.39A,10.39B,10.41A,10.51A,10.51B,10.51C,10.51D,10.52Z,10.61A,10.62Z,10.71A,10.71C,10.72Z,10.73Z,10.82Z,10.83Z,10.84Z,10.85Z,10.86Z,10.89Z,10.91Z,10.92Z,11.01Z,11.02A,11.02B,11.05Z,11.07A,11.07B' },
  conseil: { label: 'Conseil en management, audit', tag: 'Conseil, audit', group: G_SERV, cyber: true, naf: '70.22Z,70.21Z,69.20Z,74.90B' },
  ingenierie: { label: 'Ingénierie, essais, R&D', tag: 'Ingénierie, R&D', group: G_SERV, cyber: true, naf: '71.12A,71.12B,71.20A,71.20B,72.11Z,72.19Z' },
  juridique: { label: 'Juridique, notariat', tag: 'Juridique', group: G_SERV, naf: '69.10Z' },
  interim: { label: 'Intérim, recrutement', tag: 'Recrutement', group: G_SERV, naf: '78.10Z,78.20Z,78.30Z' },
  public: { label: 'Administration, collectivités (tout)', tag: 'Secteur public', group: G_PUB, cyber: true, section: 'O' },
  defense: { label: 'Défense, ordre public', tag: 'Défense', group: G_PUB, naf: '84.22Z,84.24Z,84.25Z' },
  enseignement: { label: 'Enseignement supérieur, recherche publique', tag: 'Enseignement, recherche', group: G_PUB, cyber: true, naf: '85.42Z,85.41Z,72.19Z' },
  ecommerce: { label: 'E-commerce, vente à distance', tag: 'E-commerce', group: G_COM, cyber: true, naf: '47.91A,47.91B' },
  distribution: { label: 'Grande distribution', tag: 'Grande distribution', group: G_COM, cyber: true, naf: '47.11D,47.11F,46.39B,46.90Z' },
  commerce: { label: 'Commerce (tout)', tag: 'Commerce', group: G_COM, section: 'G' },
  medias: { label: 'Médias, édition, audiovisuel', tag: 'Médias', group: G_COM, cyber: true, naf: '58.11Z,58.13Z,58.14Z,59.11A,59.11B,60.10Z,60.20A,60.20B,63.91Z' },
  jeux: { label: 'Jeux d\'argent, jeux vidéo', tag: 'Jeux', group: G_COM, cyber: true, naf: '92.00Z,58.21Z' },
  immobilier: { label: 'Immobilier, BTP', tag: 'Immobilier, BTP', group: G_COM, naf: '68.10Z,68.20A,68.20B,68.31Z,68.32A,41.20A,41.20B,42.11Z,42.22Z' },
};
// Scan « cyber » : sections entières + codes NAF hors de ces sections (deux requêtes à l'annuaire).
const CYBER = (() => {
  const cats = Object.values(SECTORS).filter(s => s.cyber);
  const sections = [...new Set(cats.filter(s => s.section).map(s => s.section))];
  const naf = [...new Set(cats.flatMap(s => s.naf ? s.naf.split(',') : []))].filter(n => !sections.includes(sectionOf(n)));
  return { cats, section: sections.join(','), naf: naf.join(',') };
})();
// Catégorie la plus précise d'un code NAF (liste de codes d'abord, puis section).
export function industryOf(naf) {
  if (!naf) return '';
  const cats = Object.values(SECTORS).filter(s => s.tag);
  const hit = cats.find(s => s.naf && s.naf.split(',').includes(naf) && !s.cyber) || cats.find(s => s.naf && s.naf.split(',').includes(naf)) || cats.find(s => s.section === sectionOf(naf));
  return hit ? hit.tag : '';
}
/* ----- Conformité : réglementations et certifications cyber de la société -----
   Déduites du code NAF, de l'effectif et du CA. Niveaux : oblig (obligatoire), probable (concernée), possible (sous conditions), indirect. */
const NIS2_HIGH = /^(35|36|37|06\.[12]|19\.20|49\.[125]|50\.|51\.|52\.2|61\.|63\.11|62\.0[239]|64\.1|66\.1|86\.|72\.11|21\.|84\.)/; // annexe I (secteurs hautement critiques)
const NIS2_OTHER = /^(53\.|38\.|20\.|10\.|11\.|46\.3|47\.11|32\.5|26\.|27\.|28\.|29\.|30\.|47\.91|72\.)/; // annexe II (autres secteurs critiques)
export function compliance({ naf, effCode, ca }) {
  naf = String(naf || ''); const r = SIZE_RANK[effCode] ?? 0, big = r >= 9 || ca > 5e7, mid = r >= 7 || ca > 1e7, out = [];
  const add = (id, label, level, why, more) => out.push({ id, label, level, why, more: more || '' });
  // NIS2
  if (/^84\./.test(naf)) add('nis2', 'NIS2', 'oblig', 'Administration : entité concernée par NIS2 (selon le type de collectivité)', 'Mesures de gestion des risques cyber, notification des incidents à l\'ANSSI, responsabilité de la direction.');
  else if (/^(61\.|63\.11)/.test(naf) && !big) add('nis2', 'NIS2', 'probable', 'Télécoms ou hébergement : entité concernée par NIS2 (certains services, comme le DNS, le sont quelle que soit la taille)', 'Mesures de gestion des risques cyber et notification des incidents.');
  else if (NIS2_HIGH.test(naf) && big) add('nis2', 'NIS2', 'oblig', 'Secteur hautement critique et grande taille : entité essentielle', 'Mesures de gestion des risques cyber, notification des incidents à l\'ANSSI, responsabilité de la direction.');
  else if ((NIS2_HIGH.test(naf) || NIS2_OTHER.test(naf)) && mid) add('nis2', 'NIS2', 'probable', 'Secteur critique et 50 salariés ou 10 M€ de CA au moins : entité importante', 'Mesures de gestion des risques cyber et notification des incidents.');
  else if (NIS2_HIGH.test(naf) || NIS2_OTHER.test(naf)) add('nis2', 'NIS2', 'possible', 'Secteur couvert par NIS2, mais taille sous les seuils (sauf cas particuliers)');
  // DORA (secteur financier, applicable depuis le 17 janvier 2025)
  if (/^(64\.19|64\.92|64\.99|65\.|66\.11|66\.12|66\.19B|66\.30)/.test(naf)) add('dora', 'DORA', 'oblig', 'Entité financière (banque, assurance, entreprise d\'investissement, gestion d\'actifs, paiement)', 'Applicable depuis le 17 janvier 2025 : gestion du risque informatique, tests de résilience, registre des prestataires TIC, notification des incidents.');
  else if (/^66\.22/.test(naf) && big) add('dora', 'DORA', 'probable', 'Intermédiaire d\'assurance de grande taille');
  else if (/^(62\.0|63\.11|58\.29)/.test(naf)) add('dora', 'DORA', 'indirect', 'Prestataire informatique : ses clients financiers lui imposent les exigences DORA (contrats, audits, tests)');
  // Cyber Resilience Act (produits comportant des éléments numériques)
  if (/^(26\.|58\.2|62\.01|27\.[19]|28\.2|32\.50)/.test(naf)) add('cra', 'Cyber Resilience Act', 'probable', 'Fabricant ou éditeur de produits numériques (matériel, logiciels)', 'Signalement des vulnérabilités exploitées à partir du 11 septembre 2026, application complète le 11 décembre 2027.');
  // HDS
  if (/^(63\.11|62\.0[239])/.test(naf)) add('hds', 'HDS (hébergeur de données de santé)', 'possible', 'Certification obligatoire si la société héberge des données de santé pour des tiers');
  else if (/^(86\.|87\.|21\.|72\.11|32\.50)/.test(naf)) add('hds', 'HDS (hébergeur de données de santé)', 'indirect', 'Traite des données de santé : doit les faire héberger par un hébergeur certifié HDS');
  // PCI DSS
  if (/^(47\.91|47\.11|64\.19|66\.19|55\.10|79\.|56\.10A)/.test(naf)) add('pci', 'PCI DSS', 'probable', 'Accepte ou traite des paiements par carte bancaire');
  // Secteur public : RGS, homologation ; cloud : SecNumCloud
  if (/^(84\.|85\.4)/.test(naf)) add('rgs', 'RGS et homologation de sécurité', 'oblig', 'Administration ou établissement public : homologation des systèmes d\'information');
  if (/^63\.11/.test(naf)) add('secnum', 'SecNumCloud', 'possible', 'Qualification ANSSI demandée pour héberger les données sensibles de l\'État et de certains opérateurs');
  // OIV (loi de programmation militaire) : liste confidentielle
  if (big && r >= 11 && /^(35|36|06\.|19\.20|49\.[125]|50\.|51\.|61\.|64\.19|86\.10|84\.)/.test(naf)) add('oiv', 'OIV (LPM)', 'possible', 'Grand acteur d\'un secteur d\'importance vitale : statut d\'opérateur d\'importance vitale à confirmer (liste confidentielle)');
  return out;
}

const inSector = (s, naf) => !s || s.all ? (!s?.all || CYBER.naf.split(',').includes(naf) || CYBER.section.split(',').includes(sectionOf(naf)))
  : (!s.section || (naf && s.section.split(',').includes(sectionOf(naf)))) && (!s.naf || s.naf.split(',').includes(naf));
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
  async function registry(params, path = '') {
    for (let attempt = 0; attempt < 4; attempt++) {
      await apiSlot();
      const r = await fetchJson((path ? RE_API.replace(/\/search$/, path) : RE_API) + '?' + new URLSearchParams(params), {}, 12000);
      if (r.status === 429) { await new Promise(res => setTimeout(res, 1000 * (attempt + 1))); continue; } // annuaire limité à 7 requêtes par seconde
      if (!r.ok) throw new Error('annuaire indisponible (erreur ' + r.status + ')');
      return r.json;
    }
    throw new Error('annuaire saturé, réessaie dans un instant');
  }

  /* ----- Localisation : communes (geo.api.gouv.fr, sans clé) ----- */
  const communes = q => cached('geo:' + norm(q), async () => {
    const r = await fetchJson('https://geo.api.gouv.fr/communes?' + new URLSearchParams({ nom: String(q).slice(0, 60), fields: 'nom,centre,codeDepartement,codesPostaux,population', boost: 'population', limit: '8' }), {}, 8000);
    if (!r.ok) throw new Error('géolocalisation indisponible');
    return (r.json || []).filter(x => x.centre?.coordinates).map(x => ({ name: x.nom, dep: x.codeDepartement, cp: (x.codesPostaux || [])[0] || '', lon: x.centre.coordinates[0], lat: x.centre.coordinates[1], pop: x.population || 0 }));
  }, v => v.length > 0); // une réponse vide n'est pas gardée en cache
  async function geocode(q) {
    const s = String(q || '').trim(), cp = s.match(/\b\d{5}\b/)?.[0], nm = s.replace(/\(.*?\)|\b\d{5}\b/g, '').trim();
    const list = await communes(nm || s).catch(() => []);
    return list.find(x => cp && x.cp === cp) || list.find(x => norm(x.name) === norm(nm)) || list[0] || null;
  }
  app.get('/api/prospects/cities', safe(async (req, res) => {
    const q = String(req.query.q || '').trim();
    res.json(q.length < 2 ? [] : (await communes(q).catch(() => [])).map(x => ({ name: x.name, dep: x.dep, cp: x.cp })));
  }));
  app.get('/api/prospects/regions', (req, res) => res.json(REGIONS));
  app.get('/api/prospects/metiers', (req, res) => res.json(metierList()));
  const km = (a, b) => { const R = 6371, rad = Math.PI / 180, dLa = (b.lat - a.lat) * rad, dLo = (b.lon - a.lon) * rad; const h = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };

  function company(c, near) {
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
    // Siège et, pour une recherche autour d'une ville, l'établissement le plus proche.
    const pt = (lat, lon) => (isFinite(+lat) && isFinite(+lon) && lat != null && lon != null && lat !== '' ? { lat: +lat, lon: +lon } : null);
    const hq = pt(c.siege?.latitude, c.siege?.longitude);
    const loc = {
      lat: hq?.lat ?? null, lon: hq?.lon ?? null, dep: c.siege?.departement || '', depName: DEPTS[c.siege?.departement] || '', region: REGIONS[c.siege?.region] || '',
      address: hidden(c.siege?.adresse) ? '' : c.siege?.adresse || '',
    };
    if (near) {
      const sites = [{ ...c.siege, hq: true }, ...(c.matching_etablissements || [])].map(e => ({ e, p: pt(e.latitude, e.longitude) })).filter(x => x.p).map(x => ({ ...x, d: km(near, x.p) })).sort((a, b) => a.d - b.d);
      const n = sites[0];
      if (n) loc.nearest = { city: titleCase(n.e.libelle_commune || ''), address: hidden(n.e.adresse) ? '' : n.e.adresse || '', km: Math.round(n.d * 10) / 10, lat: n.p.lat, lon: n.p.lon, hq: !!n.e.hq || n.e.est_siege === true, from: near.name };
      loc.localSites = (c.matching_etablissements || []).length;
    }
    return {
      info, loc,
      siren: c.siren, name: c.nom_complet || c.nom_raison_sociale || '', sigle: c.sigle || '',
      naf, industry: industryOf(naf), nis2: isNis2(naf), compliance: compliance({ naf, effCode: c.tranche_effectif_salarie, ca }), effCode: c.tranche_effectif_salarie || '', effectif: EFFECTIF[c.tranche_effectif_salarie] || 'effectif non publié',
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

  /* ----- BODACC : fusions, rachats, nouveaux établissements, augmentations de capital (5 dernières années) ----- */
  const EV_LABEL = { fusion: 'Fusion, absorption', rachat: 'Rachat, apport', etablissement: 'Nouvel établissement', capital: 'Augmentation de capital', transfert: 'Transfert du siège' };
  function bodaccEvents(siren) {
    return cached('bodev:' + siren, async () => {
      const since = new Date(Date.now() - 5 * 365.25 * 864e5).toISOString().slice(0, 10);
      const where = `registre like "${siren}" and familleavis in ("modification","vente","creation") and dateparution >= "${since}"`;
      const r = await fetchJson(BODACC + '?' + new URLSearchParams({ where, order_by: 'dateparution desc', limit: '60', select: 'dateparution,familleavis,modificationsgenerales,acte,listeetablissements,ville,listeprecedentproprietaire,listeprecedentexploitant' }), {}, 8000);
      if (!r.ok) throw new Error('BODACC ' + r.status);
      const J = v => { try { return JSON.parse(v || '{}') || {}; } catch { return {}; } };
      const out = [], seen = new Set();
      for (const x of r.json?.results || []) {
        const m = J(x.modificationsgenerales), a = J(x.acte), e = J(x.listeetablissements).etablissement || {};
        const text = [m.descriptif, a.descriptif, a.vente?.categorieVente, a.creation?.categorieCreation].filter(Boolean).join(' ').replace(/\s+/g, ' ');
        let type = '', detail = '';
        if (/fusion|absorption|scission|apport partiel/i.test(text)) {
          type = 'fusion';
          const who = text.match(/soci[ée]t[ée] absorb[ée]e\s*:\s*(.{2,60}?)\s+Forme/i) || text.match(/absorption de la soci[ée]t[ée]\s+(.{3,60}?)\s+par la soci[ée]t[ée]/i) || text.match(/op[ée]ration de fusion\s*:\s*(.{3,60}?)\s+(?:St[ée]|Soci[ée]t[ée]|SAS\b|SARL\b|SA\b|RCS)/i)
            || text.match(/(?:^|\s)([A-Z0-9][A-Z0-9 &'.-]{2,50}?)\s+(?:Soci[ée]t[ée]|SAS|SARL)[^()]{0,120}\(Soci[ée]t[ée] absorb[ée]e\)/);
          detail = who ? 'avec ' + who[1].trim() : '';
          if (/projet de (trait[ée] de )?fusion/i.test(text)) detail = ('projet de fusion ' + detail).trim();
        } else if (x.familleavis === 'vente') {
          type = 'rachat';
          const prev = String(x.listeprecedentproprietaire || x.listeprecedentexploitant || ''), seller = prev.match(/"denomination"\s*:\s*"([^"]{2,80})"/);
          const internal = prev.replace(/\s/g, '').includes(siren);
          detail = [String(a.vente?.categorieVente || '').replace(/\s*\(insertion provisoire\)/i, ''), internal ? '(opération interne)' : seller ? 'auprès de ' + seller[1] : ''].filter(Boolean).join(' ');
        }
        else if (x.familleavis === 'creation' && /secondaire|cr[ée]ation d'un [ée]tablissement|ouverture/i.test(text + ' ' + (e.qualiteEtablissement || ''))) { type = 'etablissement'; detail = [e.adresse?.ville || x.ville, e.activite].filter(Boolean).join(' — '); }
        else if (/capital \(augmentation\)|augmentation du capital/i.test(text)) type = 'capital';
        else if (/transfert (du|de) si[èe]ge/i.test(text)) type = 'transfert';
        if (!type) continue;
        const k = type + x.dateparution; if (seen.has(k)) continue; seen.add(k);
        out.push({ date: x.dateparution, type, label: EV_LABEL[type], detail: String(detail).slice(0, 160) });
      }
      return { events: out.slice(0, 15) };
    }).catch(() => ({ error: true, events: [] }));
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
        [c.procedure, c.fin, c.bodacc] = await Promise.all([procedure(c.siren), financials(c.siren), bodaccEvents(c.siren)]);
        const ly = c.fin?.years?.[c.fin.years.length - 1];
        if (ly) { // comptes plus détaillés que l'annuaire : on aligne CA, résultat et évolution sur le dernier vrai exercice
          c.ca = ly.ca; c.caYear = ly.year; c.resultat = ly.resultat; c.growth = c.fin.g1;
          c.compliance = compliance({ naf: c.naf, effCode: c.effCode, ca: c.ca });
        }
        if (offers) c.offers = offersFor(c, offers).slice(0, 8);
        c.jobLinks = jobLinks(c.sigle || c.name);
      }
    }));
    return list;
  }

  const kwList = s => String(s || '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
  const depList = s => String(s || '').split(/[\s,;]+/).map(x => x.trim().toUpperCase()).filter(x => /^(\d{2,3}|2A|2B)$/.test(x));

  // Plusieurs requêtes à l'annuaire fusionnées (sans doublon) ; les plus grandes sociétés d'abord quand il y en a plusieurs.
  async function registryAll(list, path) {
    if (list.length === 1) return registry(list[0], path);
    // Une industrie qui échoue (annuaire saturé, délai dépassé) n'empêche pas d'afficher les autres.
    const settled = [];
    for (let i = 0; i < list.length; i += 5) settled.push(...await Promise.allSettled(list.slice(i, i + 5).map(p => registry(p, path)))); // 5 requêtes à la fois
    const ds = settled.filter(x => x.status === 'fulfilled').map(x => x.value);
    if (!ds.length) throw settled[0].reason;
    if (ds.length < list.length) console.log(`  Annuaire : ${list.length - ds.length} recherche(s) sur ${list.length} en échec (${settled.find(x => x.status === 'rejected').reason.message})`);
    const seen = new Set(), results = [];
    for (const d of ds) for (const c of d.results || []) if (!seen.has(c.siren)) { seen.add(c.siren); results.push(c); }
    results.sort((a, b) => (SIZE_RANK[b.tranche_effectif_salarie] ?? 0) - (SIZE_RANK[a.tranche_effectif_salarie] ?? 0));
    return { results, failed: list.length - ds.length, total_results: ds.reduce((n, d) => n + (d.total_results || 0), 0), total_pages: Math.max(...ds.map(d => d.total_pages || 1)) };
  }

  // Recherche par secteur / taille / CA / zone (annuaire), avec le signal de recrutement si France Travail est configuré.
  app.post('/api/prospects/search', safe(async (req, res) => {
    const b = req.body || {}, sector = SECTORS[b.sector] || SECTORS.tous, deps = depList(b.deps);
    const params = { etat_administratif: 'A', per_page: '25', page: String(Math.max(1, Math.min(40, +b.page || 1))), q: String(b.q || '').slice(0, 80) };
    if (sector.naf) params.activite_principale = sector.naf;
    if (sector.section) params.section_activite_principale = sector.section;
    // Scan de toutes les industries « cyber » : une requête par industrie (quelques sociétés de chacune par page), résultats fusionnés.
    const variants = sector.all ? CYBER.cats.map(s => s.naf ? { activite_principale: s.naf } : { section_activite_principale: s.section }) : [{}];
    if (deps.length) params.departement = deps.join(',');
    if (REGIONS[b.region]) params.region = b.region;
    if (SIZES[b.size]?.length) params.tranche_effectif_salarie = SIZES[b.size].join(',');
    if (+b.caMin > 0) params.ca_min = String(+b.caMin);
    if (!params.q) delete params.q;
    // « Autour d'une ville » : sociétés ayant un établissement dans le rayon choisi.
    let near = null;
    if (String(b.city || '').trim()) {
      near = await geocode(b.city);
      if (!near) return res.status(400).json({ error: 'ville introuvable : « ' + String(b.city).slice(0, 60) + ' »' });
      near.radius = Math.min(50, Math.max(1, +b.radius || 20));
    }
    if (!near && !sector.all && !params.q && !params.activite_principale && !params.section_activite_principale && !params.departement && !params.region && !params.tranche_effectif_salarie && !params.ca_min) {
      return res.status(400).json({ error: 'choisis au moins un critère (secteur, zone, taille, chiffre d\'affaires ou nom)' });
    }
    let data;
    const perCat = near ? '5' : '3';
    if (near) {
      // La recherche géographique de l'annuaire ne filtre ni la taille ni le CA : on les applique ensuite.
      const np = { lat: String(near.lat), long: String(near.lon), radius: String(near.radius), per_page: '25', page: params.page };
      for (const k of ['activite_principale', 'section_activite_principale']) if (params[k]) np[k] = params[k];
      data = await registryAll(variants.map(v => ({ ...np, ...v, ...(sector.all ? { per_page: perCat } : {}) })), '/near_point');
      const minRank = Math.min(...(SIZES[b.size] || ['00']).map(c => SIZE_RANK[c] ?? 0));
      data.results = (data.results || []).filter(c => c.etat_administratif === 'A' && (!SIZES[b.size]?.length || (SIZE_RANK[c.tranche_effectif_salarie] ?? 0) >= minRank)
        && (!(+b.caMin > 0) || Object.values(c.finances || {}).some(f => f?.ca >= +b.caMin))
        && (!deps.length || deps.includes(c.siege?.departement) || (c.matching_etablissements || []).some(e => deps.includes(String(e.code_postal || '').slice(0, 2)))));
    } else data = await registryAll(variants.map(v => ({ ...params, ...v, ...(sector.all ? { per_page: perCat } : {}) })));
    let offers = null, ftError = '';
    if (ftReady() && b.withJobs !== false) {
      const ftDeps = deps.length ? deps : near?.dep ? [near.dep] : [];
      try { offers = await ftOffers(kwList(b.keywords).length ? kwList(b.keywords) : ['cybersécurité'], ftDeps); } catch (e) { ftError = e.message; }
    }
    const zone = !near && (params.region || deps.length) ? (params.region ? REGIONS[params.region] : 'départements ' + deps.join(', ')) : '';
    const list = await finish((data.results || []).map(c => {
      const x = company(c, near);
      // Filtre région / départements : l'annuaire retient les sociétés qui y ont au moins un établissement (pas forcément le siège).
      if (zone) {
        const es = (c.matching_etablissements || []).filter(e => e.etat_administratif !== 'F');
        x.loc.zone = { label: zone, count: es.length, cities: [...new Set(es.map(e => titleCase(e.libelle_commune || '')).filter(Boolean))].slice(0, 6), hqIn: es.some(e => e.est_siege) };
      }
      return x;
    }), offers);
    res.json({ results: list, total: data.total_results || 0, page: +params.page, pages: data.total_pages || 1, ftReady: ftReady(), ftError, offersSeen: offers ? offers.length : null, failed: data.failed || 0,
      near: near ? { name: near.name, radius: near.radius, filtered: list.length } : null });
  }));

  /* Offres d'alternance publiées sur LinkedIn, trouvées par le moteur de recherche configuré.
     LinkedIn n'ouvre pas ses offres par API (ni par « Se connecter avec LinkedIn ») : seuls les titres et extraits du moteur
     sont lus, aucune page LinkedIn n'est ouverte. Titre type : « Analyste SOC - alternance chez MGM Solutions — Bron ». */
  function linkedinOffers(keywords, place) {
    const kws = keywords.slice(0, 3), pl = String(place || '').trim();
    return cached('li:' + kws.join('|').toLowerCase() + ':' + pl.toLowerCase(), async () => {
      const qs = kws.map(k => `${k} alternance ${pl}`.trim()).concat(kws[0] ? [`alternant ${kws[0]} ${pl}`.trim()] : []);
      const runs = await Promise.all(qs.map(q => searchRaw(q, ['linkedin.com'], 20)));
      if (runs.every(r => r.error)) throw new Error(runs[0].error);
      const out = new Map();
      for (const x of runs.flatMap(r => r.results || [])) {
        if (!/linkedin\.com\/jobs\/view\//.test(x.url)) continue; // pages de liste et publications : pas des offres
        const key = x.url.split('?')[0];
        if (out.has(key)) continue;
        const t = x.title.replace(/\s*[|·-]\s*LinkedIn( Jobs)?\s*$/i, '').replace(/\s*(\.{3}|…)\s*$/, '').trim();
        const rec = t.match(/^(.+?) (?:recrute pour des postes de|hiring) (.+?)(?: (?:à|in) (.+))?$/i); // « Société recrute pour des postes de Intitulé »
        const m = rec ? null : t.match(/^(.*?)\s+(?:chez|at)\s+(.+?)(?:\s+[—–]\s+(.+))?$/);
        let title = rec ? rec[2] : m ? m[1] : t, company = rec ? rec[1] : m ? m[2] : '', where = rec ? rec[3] || '' : m ? m[3] || '' : '';
        const text = t + ' ' + x.description;
        if (!/alternan|apprenti|contrat (de )?pro|work[- ]study|apprentice/i.test(text) || /\b(stage|stagiaire|internship)\b/i.test(title) && !/alternan|apprenti/i.test(title)) continue; // offres d'alternance seulement
        if (!company) { const sl = decodeURIComponent(key).match(/-at-([a-z0-9-]+?)-\d{6,}$/i); if (sl) company = sl[1].replace(/-/g, ' '); }
        if (!company) continue;
        out.set(key, { id: key, title: title.replace(/\s*[-–]\s*$/, '').slice(0, 140), company: company.replace(/\s*[-–]\s*$/, '').trim(), siret: '', place: where.replace(/\s*([|·-]\s*LinkedIn.*|\.{3}.*|….*)$/i, '').trim(), date: String(x.date || '').slice(0, 10), contrat: 'alternance', source: 'LinkedIn', url: key });
      }
      return [...out.values()];
    }, v => v.length > 0);
  }

  // Recherche par les offres d'alternance publiées (LinkedIn, et France Travail si ses clés sont présentes), puis contrôle de chaque société dans l'annuaire.
  app.post('/api/prospects/recruiting', safe(async (req, res) => {
    if (!searchProvider() && !ftReady()) return res.status(400).json({ error: 'Recherche des offres LinkedIn désactivée : ajoute FIRECRAWL_API_KEY ou TAVILY_API_KEY (gratuit sur app.tavily.com) ou SERPER_API_KEY / BRAVE_API_KEY' });
    const b = req.body || {}, deps = depList(b.deps), kws = kwList(b.keywords).length ? kwList(b.keywords) : ['cybersécurité'];
    const place = String(b.city || '').replace(/\(.*?\)/g, '').trim() || REGIONS[b.region] || '';
    const parts = await Promise.allSettled([searchProvider() ? linkedinOffers(kws, place) : Promise.resolve([]), ftReady() ? ftOffers(kws, deps) : Promise.resolve([])]);
    const offers = parts.flatMap(p => p.status === 'fulfilled' ? p.value : []);
    if (!offers.length && parts.some(p => p.status === 'rejected')) return res.status(502).json({ error: parts.find(p => p.status === 'rejected').reason.message });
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
          const pick = (w.siren && rs.find(c => c.siren === w.siren)) || rs.find(c => norm(c.nom_complet) === norm(w.name) || norm(c.nom_raison_sociale) === norm(w.name) || norm(c.sigle) === norm(w.name))
            || rs.find(c => norm(w.name).length >= 5 && norm(c.nom_complet).includes(norm(w.name))) || null; // « MGM Solutions » ↔ « MGM SOLUTIONS (MGM) »
          if (pick && !found.has(pick.siren)) found.set(pick.siren, company(pick));
        } catch {}
      }
    }));
    const minRank = SIZE_RANK[(SIZES[b.size] || [])[0]] ?? 0, caMin = +b.caMin || 0;
    let list = [...found.values()].filter(c =>
      (!minRank || (SIZE_RANK[c.effCode] ?? 0) >= minRank) && (!caMin || c.ca == null || c.ca >= caMin) &&
      inSector(SECTORS[b.sector], c.naf));
    list = await finish(list, offers);
    res.json({ results: list, total: list.length, page: 1, pages: 1, ftReady: ftReady(), linkedin: offers.filter(o => o.source === 'LinkedIn').length, offersSeen: offers.length, anonymous: offers.filter(o => !o.company && !o.siret).length, employers: byName.size });
  }));

  /* ----- Contact RSSI ----- */
  const hunterKey = () => (process.env.HUNTER_API_KEY || '').trim();
  const braveKey = () => (process.env.BRAVE_API_KEY || '').trim();
  // Services de recherche web, dans l'ordre de préférence : le premier configuré est utilisé.
  const env = k => (process.env[k] || '').trim();
  // Outil Tavily en ligne de commande, connecté par « tvly login » (connexion OAuth gardée par Tavily, aucune clé à saisir).
  const tvlyBin = () => [env('TVLY_BIN'), os.homedir() + '/.tavily-cli/node_modules/.bin/tvly', '/usr/local/bin/tvly', '/opt/homebrew/bin/tvly'].find(b => b && fs.existsSync(b)) || '';
  const tvlyReady = () => !!tvlyBin() && fs.existsSync(os.homedir() + '/.tavily/config.json');
  // Firecrawl (https://www.firecrawl.dev) : API de recherche web v2, clé du type fc-…
  // Renvoie { ok, status, results: [{ title, url, description }] }.
  async function firecrawlSearch(query, domains = [], limit = 10) {
    const r = await fetchJson('https://api.firecrawl.dev/v2/search', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env('FIRECRAWL_API_KEY') },
      body: JSON.stringify({ query, limit: Math.min(100, Math.max(1, limit)), sources: [{ type: 'web' }], country: 'FR', location: 'France', ...(domains.length ? { includeDomains: domains } : {}) }) }, 30000);
    const d = r.json?.data;
    const rows = Array.isArray(d) ? d : (d?.web || []); // v2 : data.web ; ancienne v1 : data = liste
    return { ok: r.ok && r.json?.success !== false, status: r.status, results: rows.map(x => ({ title: x.title || x.metadata?.title || '', url: x.url || x.metadata?.sourceURL || '', description: x.description || x.metadata?.description || '' })) };
  }
  const SEARCH = [
    { id: 'firecrawl', label: 'Firecrawl', ready: () => !!env('FIRECRAWL_API_KEY') },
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
      : r.status === 402 || r.status === 429 || r.status === 432 ? { error: 'quota ' + p.label + ' atteint (réessaie plus tard ou le mois prochain)' }
      : !r.ok ? { error: 'recherche ' + p.label + ' indisponible (erreur ' + r.status + ')' } : null;
    let r;
    if (p.id === 'firecrawl') {
      const all = [];
      for (const query of tq) {
        r = await firecrawlSearch(query, ['linkedin.com'], 10);
        const bad = refused(r); if (bad) return bad;
        all.push(...r.results);
      }
      return { provider: p.label, results: all };
    }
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

  // Recherche web générique (une requête, limitée à une liste de sites) avec le service configuré.
  async function searchRaw(query, domains, max = 20) {
    const p = searchProvider();
    if (!p) return { error: 'aucun service de recherche web configuré (FIRECRAWL_API_KEY, TAVILY_API_KEY, SERPER_API_KEY, BRAVE_API_KEY ou SEARXNG_URL)' };
    const norm1 = x => ({ title: x.title || '', url: x.url || x.link || '', description: x.content || x.snippet || x.description || '', date: x.published_date || x.publishedDate || x.date || x.page_age || '' });
    const siteQ = domains.length ? query + ' (' + domains.map(d => 'site:' + d).join(' OR ') + ')' : query;
    let r;
    if (p.id === 'firecrawl') {
      r = await firecrawlSearch(query, domains, max);
      if (r.status === 402 || r.status === 429) return { error: 'quota Firecrawl atteint (crédits épuisés)' };
      return r.ok ? { provider: p.label, results: r.results.map(norm1) } : { error: 'recherche Firecrawl indisponible (erreur ' + r.status + ')' };
    }
    if (p.id === 'tavily') {
      r = await fetchJson('https://api.tavily.com/search', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env('TAVILY_API_KEY') },
        body: JSON.stringify({ api_key: env('TAVILY_API_KEY'), query, max_results: max, search_depth: 'basic', ...(domains.length ? { include_domains: domains } : {}) }) }, 15000);
      if (!r.ok) return { error: 'recherche Tavily indisponible (erreur ' + r.status + ')' };
      return { provider: p.label, results: (r.json?.results || []).map(norm1) };
    }
    if (p.id === 'tvly') {
      const out = await new Promise(res => execFile(tvlyBin(), ['search', query, ...(domains.length ? ['--include-domains', domains.join(',')] : []), '--max-results', String(max), '--json'],
        { timeout: 30000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, PATH: process.env.PATH + ':/usr/local/bin:/opt/homebrew/bin' } }, (err, stdout, stderr) => res({ err, stdout, stderr })));
      if (out.err) return { error: 'recherche Tavily impossible (' + String(out.stderr || out.err.message).split('\n')[0].slice(0, 120) + ')' };
      try { const j = JSON.parse(out.stdout); return { provider: p.label, results: (Array.isArray(j) ? j : [j]).flatMap(x => x?.results || []).map(norm1) }; } catch { return { error: 'réponse Tavily illisible' }; }
    }
    if (p.id === 'serper') {
      r = await fetchJson('https://google.serper.dev/search', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-KEY': env('SERPER_API_KEY') }, body: JSON.stringify({ q: siteQ, gl: 'fr', hl: 'fr', num: max }) }, 12000);
      return r.ok ? { provider: p.label, results: (r.json?.organic || []).map(norm1) } : { error: 'recherche Serper indisponible (erreur ' + r.status + ')' };
    }
    if (p.id === 'brave') {
      r = await fetchJson('https://api.search.brave.com/res/v1/web/search?' + new URLSearchParams({ q: siteQ, count: String(Math.min(20, max)), country: 'fr', search_lang: 'fr' }), { headers: { 'X-Subscription-Token': braveKey(), Accept: 'application/json' } }, 12000);
      return r.ok ? { provider: p.label, results: (r.json?.web?.results || []).map(norm1) } : { error: 'recherche Brave indisponible (erreur ' + r.status + ')' };
    }
    r = await fetchJson(env('SEARXNG_URL').replace(/\/+$/, '') + '/search?' + new URLSearchParams({ q: siteQ, format: 'json', language: 'fr' }), {}, 15000);
    return r.ok ? { provider: p.label, results: (r.json?.results || []).map(norm1) } : { error: 'recherche SearXNG indisponible (erreur ' + r.status + ')' };
  }

  /* ----- Offres d'alternance sur les sites de recrutement (via le moteur de recherche configuré) -----
     Seuls les titres et extraits renvoyés par le moteur sont lus : aucune page des sites d'emploi n'est ouverte. */
  const JOB_SITES = [
    ['linkedin.com', 'LinkedIn', /\/jobs\/view\//], ['labonnealternance.apprentissage.beta.gouv.fr', 'La Bonne Alternance', /\/emploi\//],
    ['welcometothejungle.com', 'Welcome to the Jungle', /\/companies\/[^/]+\/jobs\/[^/?#]+/], ['hellowork.com', 'Hellowork', /\/emplois\/\d+/],
    ['apec.fr', 'Apec', /detail-offre/], ['jobteaser.com', 'JobTeaser', /\/job-offers\/[^/?#]+/], ['francetravail.fr', 'France Travail', /\/detail\//],
    ['meteojob.com', 'Meteojob', /\/jobs?\/\d+|\/emploi-.*\d{5,}/], ['cadremploi.fr', 'Cadremploi', /detail_offre|\/emploi\/.*\d{6,}/], ['letudiant.fr', "L'Étudiant", /\/jobs?\/|\/offre/],
    ['monster.fr', 'Monster', /\/emploi\/.+|\/offre/], ['glassdoor.fr', 'Glassdoor', /job-listing|\/partner\//], ['jobijoba.com', 'Jobijoba', /\/annonce\//],
    ['indeed.com', 'Indeed', /viewjob|\/rc\/clk|\/pagead\//], ['alternance.emploi.gouv.fr', '1 jeune 1 solution', /\/offre/],
  ];
  const siteOf = url => { try { const h = new URL(url).hostname.replace(/^www\./, ''); return JOB_SITES.find(([d]) => h === d || h.endsWith('.' + d)); } catch { return null; } };
  const ALT = /\b(alternance|alternant|apprenti|apprentie|apprentissage|apprenticeship|contrat pro|professionnalisation|work[- ]study)\b/i;
  function webJobs(name, sigle, keywords) {
    const label = (String(sigle || '').length >= 3 ? sigle : String(name || '').replace(/\(.*?\)/g, ' ').replace(/\b(SA|SAS|SE|SARL|SASU|FRANCE)\b/g, '')).replace(/\s+/g, ' ').trim();
    const kw = (keywords || []).slice(0, 2).join(' ');
    return cached('jobs:' + label.toLowerCase() + ':' + kw.toLowerCase(), async () => {
      const names = [label, name, sigle].map(norm).filter(n => n.length >= 3);
      const domains = JOB_SITES.map(s => s[0]);
      // Deux requêtes : une avec les mots-clés du métier, une plus large sur l'alternance dans la société.
      const runs = await Promise.all([searchRaw(`${label} alternance ${kw}`.trim(), domains.filter(d => d !== 'indeed.com'), 20), searchRaw(`${label} alternance apprentissage`, domains, 20)]);
      const err = runs.every(r => r.error) ? runs[0].error : '';
      const offers = new Map(), pages = new Map();
      for (const x of runs.flatMap(r => r.results || [])) {
        const s = siteOf(x.url); if (!s) continue;
        const text = x.title + ' ' + x.description, nt = norm(text);
        if (!names.some(n => nt.includes(n))) continue; // la société doit être citée
        const isOffer = s[2].test(x.url);
        if (!isOffer) { if (!pages.has(s[1]) && /emploi|job|offre|recrut|alternance|carri/i.test(x.url + ' ' + x.title)) pages.set(s[1], { site: s[1], url: x.url, title: x.title.slice(0, 120) }); continue; }
        if (/linkedin\.com\/(in|posts)\//.test(x.url)) continue; // profils et publications : pas des offres
        const key = x.url.split('?')[0], tkey = s[1] + ':' + norm(x.title).replace(/\b(H F|F H|F M D|M F|H F X)\b/g, '').slice(0, 60);
        if (offers.has(key) || [...offers.values()].some(o => o.tkey === tkey)) continue; // même offre vue deux fois
        const kind = ALT.test(text) ? 'alternance' : /\bstage|internship|stagiaire\b/i.test(text) ? 'stage' : 'emploi';
        const place = (x.title.match(/\bà ([A-ZÀ-Ý][\p{L}'’-]+(?:[ -][\p{L}'’-]+){0,3})\s*(?:\(\d{2,3}\))?\s*$/u) || [])[1] || (x.title.match(/\s—\s([A-ZÀ-Ý][\p{L}'’ -]+)$/u) || [])[1] || (x.title.match(/\s([A-ZÀ-Ý][\p{L}'’-]+(?: [\p{L}'’-]+)?) \(\d{2,3}\)/u) || [])[1] || (text.match(/\b(Paris|Lyon|Lille|Toulouse|Nantes|Bordeaux|Marseille|Rennes|Strasbourg|Nice|Montpellier|Grenoble|Aix-en-Provence|Issy-les-Moulineaux|La Défense|Puteaux|Courbevoie|Boulogne-Billancourt|Nanterre|Sophia[- ]Antipolis)\b/) || [])[1] || '';
        offers.set(key, { tkey, site: s[1], url: x.url, title: x.title.replace(/\s*[|·]\s*(LinkedIn|Hellowork|Glassdoor|JobTeaser|Welcome to the Jungle).*$/i, '').replace(/^Offre d'emploi\s+/i, '').slice(0, 140), kind, place, snippet: x.description.replace(/\s+/g, ' ').slice(0, 180) });
      }
      const list = [...offers.values()].sort((a, b) => (a.kind === 'alternance' ? 0 : a.kind === 'stage' ? 1 : 2) - (b.kind === 'alternance' ? 0 : b.kind === 'stage' ? 1 : 2));
      list.forEach(o => delete o.tkey);
      return { offers: list.slice(0, 15), pages: [...pages.values()].slice(0, 8), alternance: list.filter(o => o.kind === 'alternance').length, provider: runs.find(r => r.provider)?.provider || '', error: err, at: Date.now() };
    }, v => !v.error);
  }
  app.post('/api/prospects/jobs', safe(async (req, res) => {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'nom de société manquant' });
    if (!searchProvider()) return res.status(400).json({ error: 'Scan des sites d\'emploi désactivé : ajoute FIRECRAWL_API_KEY ou TAVILY_API_KEY (gratuit sur app.tavily.com) ou SERPER_API_KEY / BRAVE_API_KEY' });
    res.json(await webJobs(String(b.name).slice(0, 120), String(b.sigle || '').slice(0, 40), kwList(b.keywords)));
  }));

  /* ----- Projets (rachats, fusions, nouveaux sites, investissements) et certifications cités sur le web -----
     Deux recherches par société ; seuls les titres et extraits du moteur sont lus. */
  const PROJ = [
    ['fusion', 'Fusion', /\bfusion|fusionn|rapprochement\b/i],
    ['acquisition', 'Rachat, acquisition', /\brach[eè]t|acqui[eè]r|acquisition|reprise de|reprend|prend le contr[ôo]le|takeover|acquires?\b/i],
    ['agrandissement', 'Agrandissement, nouveau site', /nouveau (site|si[èe]ge|campus|centre|data ?center|bureau)|nouvelle (usine|implantation|agence|site)|agrandi|extension|s'implante|implantation|inaugur|ouvre (un|une|son|sa)|ouverture d'(un|une)|d[ée]m[ée]nag/i],
    ['investissement', 'Investissement, levée de fonds', /\binvesti(t|ra|ssent)\b|plan d'investissement|investissement de \d|investir \d|l[èe]ve \d|lev[ée]e de fonds|tour de table/i],
    ['recrutement', 'Plan de recrutement', /recrute (plus de )?\d|embauch|\d+ (recrutements|postes|emplois)/i],
  ];
  const CERTS = [
    ['ISO 27001', /iso[\s/-]*(iec[\s-]*)?27001/i], ['ISO 27701', /iso[\s/-]*27701/i], ['ISO 22301', /iso[\s/-]*22301/i], ['HDS', /\bHDS\b|h[ée]bergeur de donn[ée]es de sant[ée]/i],
    ['SecNumCloud', /secnumcloud/i], ['PASSI', /\bPASSI\b/], ['PCI DSS', /pci[\s-]?dss/i], ['SOC 2', /soc ?2\b/i], ['TISAX', /tisax/i],
    ['DORA', /\bDORA\b/], ['NIS2', /\bNIS ?2\b/i], ['Cybersecurity Act / EUCS', /\bEUCS\b|cybersecurity act/i], ['ExpertCyber', /expertcyber/i],
  ];
  function webProjects(name, sigle) {
    const label = (String(sigle || '').length >= 3 ? sigle : String(name || '').replace(/\(.*?\)/g, ' ').replace(/\b(SA|SAS|SE|SARL|SASU|FRANCE)\b/g, '')).replace(/\s+/g, ' ').trim();
    return cached('proj:' + label.toLowerCase(), async () => {
      const names = [label, name, sigle].map(norm).filter(n => n.length >= 3);
      const runs = await Promise.all([
        searchRaw(`"${label}" rachat OR acquisition OR fusion OR "nouveau site" OR agrandissement OR implantation OR investissement`, [], 15),
        searchRaw(`"${label}" certification "ISO 27001" OR SecNumCloud OR HDS OR "PCI DSS" OR "SOC 2" OR TISAX OR DORA OR NIS2`, [], 15),
      ]);
      const err = runs.every(r => r.error) ? runs[0].error : '';
      const year = new Date().getFullYear(), news = [], certs = new Map(), seen = new Set();
      for (const [i, run] of runs.entries()) for (const x of run.results || []) {
        const text = (x.title + ' ' + x.description).replace(/\s+/g, ' '), nt = norm(text);
        if (!names.some(n => nt.includes(n)) || seen.has(x.url + i)) continue; // la société doit être citée
        seen.add(x.url + i);
        let site = ''; try { site = new URL(x.url).hostname.replace(/^www\./, ''); } catch {}
        if (/(^|\.)(linkedin|x|twitter|facebook|instagram|youtube|tiktok|tavily)\.com$/.test(site) || /forum|author at|company profile|stock performance/i.test(x.title)) continue; // réseaux sociaux, forums, fiches génériques
        for (const [c, re] of CERTS) if (re.test(text) && !certs.has(c)) certs.set(c, { name: c, url: x.url, site, snippet: x.description.replace(/\s+/g, ' ').slice(0, 200) });
        if (i !== 0) continue;
        const BUYBACK = /rach[aeè]t\w* d(e ses |['’]|es )actions|actions (propres|rachet[ée]es)|programme de rachat|share buyback|droits de vote|annul\w* (des )?actions|annule [\d,.]+ ?% du capital|auto-d[ée]tenues|r[ée]affectation d['’]actions/i; // rachat d'actions ≠ rachat de société
        if (BUYBACK.test(x.title) || /^https?:|\.pdf$/i.test(x.title.trim()) || /wikip[ée]dia|siret|siren|bilan gratuit|cours (de l['’])?action|cotation/i.test(x.title + ' ' + site)) continue;
        const clean = text.replace(new RegExp(BUYBACK.source, 'gi'), ' ');
        const types = PROJ.filter(([, , re]) => re.test(clean)).map(([id, lbl]) => ({ id, label: lbl }));
        if (!types.length) continue;
        // Année : celle de l'adresse de la page ou de la date de publication, sinon la plus récente citée dans le texte.
        const fromUrl = x.url.match(/[/_-](20[12]\d)[/_-](0[1-9]|1[0-2])\b/), fromDate = String(x.date).match(/\b20[12]\d\b/);
        const years = (text.match(/\b20[12]\d\b/g) || []).map(Number).filter(y => y <= year);
        const y = fromUrl ? +fromUrl[1] : fromDate ? +fromDate[0] : null, cited = years.length ? Math.max(...years) : null;
        if ((y || cited) && (y || cited) < year - 3) continue; // actualité trop ancienne
        const inTitle = PROJ.some(([, , re]) => re.test(x.title.replace(new RegExp(BUYBACK.source, 'gi'), ' '))); // un vrai article parle du projet dès son titre
        news.push({ inTitle, title: x.title.slice(0, 160), url: x.url, site, year: y, date: String(x.date || '').slice(0, 10), types, snippet: x.description.replace(/\s+/g, ' ').slice(0, 220) });
      }
      const AGG = /mergr|tracxn|fusacq|pitchbook|cbinsights|crunchbase|boursedirect|infinance|capitol|fashionunited/; // annuaires et fils génériques : après les vrais articles
      news.sort((a, b) => b.inTitle - a.inTitle || AGG.test(a.site) - AGG.test(b.site) || (b.year || 0) - (a.year || 0));
      return { news: news.slice(0, 8), certs: [...certs.values()], provider: runs.find(r => r.provider)?.provider || '', error: err, at: Date.now() };
    }, v => !v.error);
  }
  app.post('/api/prospects/projects', safe(async (req, res) => {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'nom de société manquant' });
    if (!searchProvider()) return res.status(400).json({ error: 'Recherche web désactivée : ajoute FIRECRAWL_API_KEY ou TAVILY_API_KEY (gratuit sur app.tavily.com) ou SERPER_API_KEY / BRAVE_API_KEY' });
    res.json(await webProjects(String(b.name).slice(0, 120), String(b.sigle || '').slice(0, 40)));
  }));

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
  /* Épuration des profils trouvés par la recherche web : on ne garde que le RSSI en poste de la société, en France.
     Mot de la société : mot entier (ou début de mot s'il fait 5 lettres ou plus : « Damart » dans « Damartex »). */
  const FR_PLACE = /\b(france|[îi]le[- ]de[- ]france|paris|lyon|marseille|toulouse|nice|nantes|strasbourg|montpellier|bordeaux|lille|rennes|reims|grenoble|rouen|toulon|dijon|angers|brest|tours|metz|nancy|caen|orl[ée]ans|clermont|limoges|amiens|perpignan|besan[çc]on|auvergne|bretagne|brittany|normandie|normandy|occitanie|nouvelle[- ]aquitaine|grand est|hauts[- ]de[- ]france|pays de la loire|provence|centre[- ]val de loire|bourgogne|burgundy|corse|corsica|la d[ée]fense|courbevoie|puteaux|nanterre|boulogne|issy|levallois|neuilly|saint[- ]denis|versailles|massy|rueil|guyancourt|v[ée]lizy|montrouge|ch[âa]tillon)\b/i;
  const NOT_RSSI = /\b(adjoint|adj\.|deputy|assistant|assistante|chief of staff|bras droit|fractional|virtual|v-?ciso|advisory|advisor|conseiller|consultant|consultante|freelance|ind[ée]pendant|retired|retrait[ée]|aspiring|student|[ée]tudiant|alternant|apprenti|stagiaire|intern|open to|[àa] l['’][ée]coute|opportunit[ée]s?|recherche (de |d['’]un )?(poste|emploi)|business (information )?security officer|biso)\b/i;
  const FOREIGN = /\b(gmbh|ag|s\.?p\.?a|ltd|limited|inc|llc|bv|nv|oy|plc|pty|italiane|italia|deutschland|espa[ñn]a|uk|usa|india|brasil|brazil|canada|belgium|belgique|nederland|norge|norway|sverige|sweden|scandinavia|nordics|poland|polska|portugal|maroc|morocco|tunisie|alg[ée]rie|suisse|switzerland|luxembourg|monaco)\b/i;
  const wordIn = (text, w) => w.length >= 5 ? new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(text) : new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z0-9])').test(text);
  // Employeur cité : partie « société » du titre et ce qui suit « at / chez / @ » dans l'accroche, le poste actuel et la dernière expérience.
  const employerOf = (...parts) => parts.flatMap(t => [...String(t || '').matchAll(/(?:\bat|\bchez|@|\bpour|\bfor)\s+([^|·,;()\n]+)/gi)].map(m => m[1].trim())).filter(Boolean);
  async function webFindRssi(companyName, sigle) {
    const label = (String(sigle || '').length >= 3 ? sigle : String(companyName || '').replace(/\(.*?\)/g, ' ').replace(/\b(SA|SAS|SE|SARL|SASU)\b/g, '')).replace(/\s+/g, ' ').trim();
    if (!label) return { contacts: [], error: '' };
    return cached('web:' + label.toLowerCase(), async () => {
      const r = await webSearch(label);
      if (r.error) return { contacts: [], error: r.error };
      const want = norm(label).split(' ').filter(w => w.length >= 3);
      const shortSigle = want.join('').length <= 4; // sigle court (CSF, EDF…) : il doit être cité comme employeur, pas n'importe où (« NIST CSF »)
      const has = (text, words) => words.length && words.every(w => wordIn(text, w));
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
        if (!has(p.nameOnly ? norm(it.title + ' ' + d) : ntext, want)) continue; // la société doit apparaître dans le poste de la personne (mot entier)
        // Épuration : poste exact, en France, chez cette société.
        const location = pick(/Location:\s*(.+?)(?=\s+(?:Experience|LinkedIn|Description|Seniority):|\n|$)/i);
        if (location && !FR_PLACE.test(location)) continue; // basé hors de France
        if (!location && !FR_PLACE.test(it.title + ' ' + d)) continue; // lieu inconnu et aucun indice de France dans le profil
        if (![p.role, headline, currentRole, firstExp].some(t => ROLE_WEB.test(t))) continue; // poste de sécurité lu seulement dans la description : trop incertain
        if (NOT_RSSI.test(p.role) || NOT_RSSI.test(headline) || NOT_RSSI.test(currentRole)) continue; // adjoint, assistant, consultant, ancien, en recherche…
        if ([p.role, currentRole].some(t => /^\s*(ex|former|ancien|anciennement|previously)\b/i.test(t))) continue; // ancien poste
        const employers = [p.company, ...employerOf(it.title, headline, currentRole, firstExp)].filter(Boolean);
        if (employers.some(e => FOREIGN.test(e) && !/\bfrance\b/i.test(e))) continue; // entité étrangère du groupe (Poste Italiane, Securitas nv…), sauf si la France est citée (« RSSI France & Maroc »)
        const ours = e => has(norm(e), want);
        if (shortSigle && !employers.some(ours)) continue;
        // Employeur actuel cité ailleurs (titre, accroche, poste actuel ; à défaut la dernière expérience) : s'il n'est pas cette société,
        // c'est un ancien poste (titre périmé) ou une autre société au nom proche (CNRS pour CNR).
        const real = e => /\p{L}{3}/u.test(e);
        const primary = employerOf(p.role, headline, currentRole).filter(real);
        if (primary.length && !primary.some(ours)) continue; // employeur actuel : une autre société
        if (!primary.length) { const last = employerOf(firstExp).filter(real); if (last.length && !last.some(ours)) continue; } // dernière expérience : une autre société
        const current = true;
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
    const canProbe = req.session?.role !== 'user'; // la sonde SMTP est réservée aux administrateurs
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
        const pr = canProbe ? await probe(d.domain, cands) : { note: 'non testée (sonde SMTP réservée aux administrateurs)' };
        out.guess = { email: pr.confirmed || cands[0], confirmed: !!pr.confirmed, candidates: cands.slice(0, 5),
          note: pr.confirmed ? pr.note : (out.pattern ? 'construit avec le format d\'adresse de la société (' + out.pattern + (out.patternSource ? ', ' + out.patternSource : '') + ')' : 'format le plus courant (prénom.nom), à confirmer') + ' — ' + pr.note };
      }
    }
    res.json(out);
  }));

  return { ftReady, hunterReady: () => !!hunterKey(), webReady: () => !!searchProvider(), webProvider: () => searchProvider()?.label || '', learn, parseProfileTitle };
}

