/* Générateur d'invitation « Hack & Hook » (mai 2027).
   Chaque message s'adapte au poste du contact (famille de métier), à son entreprise, à son secteur d'activité,
   aux réglementations cyber auxquelles elle est soumise (NIS2, DORA : niveau « obligatoire » uniquement) et à un rapprochement récent (BODACC).
   Les détails de l'événement (dates, lieu, lien, signature…) se règlent dans le CRM et sont gardés dans ce navigateur.
   Variables utilisables dans l'objet et le message : {salutation} {hh_objet} {hh_accroche} {hh_evenement}
   {hh_interet} {hh_appel} {hh_signature} {industrie}. */
(function (root) {
  'use strict';

  const KEY = 'crm_hh';
  const DEFAULTS = {
    org: 'HETIC',
    dates: '[jour] mai 2027',
    lieu: '[lieu, ville]',
    lien: '[lien d\'inscription]',
    desc: 'Cette journée réunit décideurs, experts et jeunes talents de la cybersécurité autour de défis techniques et d\'échanges entre pairs.',
    signature: 'L\'équipe HETIC',
  };
  function config() {
    let saved = {};
    try { saved = JSON.parse(root.localStorage.getItem(KEY) || '{}') || {}; } catch { saved = {}; }
    const c = { ...DEFAULTS };
    for (const k of Object.keys(DEFAULTS)) if (typeof saved[k] === 'string') c[k] = saved[k];
    return c;
  }
  function save(c) { try { root.localStorage.setItem(KEY, JSON.stringify(c)); } catch { /* navigateur privé : réglages non gardés */ } }
  // Passages encore entre crochets dans les réglages (à compléter avant d'envoyer).
  function missing(c = config()) {
    const names = { org: 'organisation', dates: 'dates', lieu: 'lieu', lien: 'lien d\'inscription', desc: 'présentation', signature: 'signature' };
    return Object.keys(names).filter(k => /\[[^\]\n]{2,}\]/.test(c[k] || '')).map(k => names[k]);
  }

  /* ---------- Outils de langue ---------- */
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const vowel = s => /^[aeiouyh]/i.test(norm(s).replace(/^[^a-z]+/, ''));
  const de = name => (vowel(name) ? 'd\'' : 'de ') + name;            // de Thales / d'Airbus
  // FNV-1a + mélange final : chaque variante est tirée indépendamment des autres.
  const hash = s => { let h = 2166136261; for (const ch of String(s || '')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } h ^= h >>> 16; h = Math.imul(h, 2246822507); h ^= h >>> 13; h = Math.imul(h, 3266489909); h ^= h >>> 16; return h >>> 0; };
  const pick = (list, seed, salt) => list[(hash(seed + '|' + salt)) % list.length];
  const cleanTitle = t => String(t || '').replace(/\s+/g, ' ').trim();
  // « Responsable Sécurité » → « responsable sécurité » (les sigles restent en capitales).
  const softTitle = t => cleanTitle(t).split(' ').map(w => w.split(/(['’-])/).map(s => (/^[A-ZÀ-Ý][a-zà-ÿ]+$/.test(s) ? s.toLowerCase() : s)).join('')).join(' ');
  const join = list => list.length < 2 ? (list[0] || '') : list.slice(0, -1).join(', ') + ' et ' + list[list.length - 1];

  /* ---------- Familles de métier ---------- */
  // Ordre important : la famille la plus précise d'abord.
  const FAMILIES = [
    { id: 'soc', label: 'expert en cybersécurité', re: /\b(soc|cert|csirt|pentest\w*|red team|blue team|purple team|threat|forensi\w*|analyste (cyber|securite)|ingenieur (cyber|securite)|consultant (cyber|securite)|auditeur (cyber|securite|technique)|security (analyst|engineer|consultant)|hacker|incident response)\b/ },
    { id: 'secu', label: 'responsable de la sécurité des systèmes d\'information', re: /\b(rssi|ciso|dssi|cso|rsi)\b|securite des systemes d.information|(responsable|directeur|directrice|chef|manager|head)[^,]{0,25}(cyber|securite)|cybersecurite|security (officer|manager|director|lead)|head of security/ },
    { id: 'grc', label: 'responsable conformité et risques', re: /\b(dpo|grc|rgpd|gdpr|compliance|conformite|risques?|risk|controle interne|audit interne|juridique|legal|protection des donnees)\b/ },
    { id: 'dsi', label: 'directeur des systèmes d\'information', re: /\b(dsi|cio|cto|cdo)\b|directeur (des )?(systemes d.information|informatique|technique|du numerique|digital|des technologies)|directrice (des )?(systemes d.information|informatique|technique|du numerique|digital)|chief (information|technology|digital)|vp (engineering|technology|it)|head of (it|engineering|technology)/ },
    { id: 'infra', label: 'responsable infrastructures', re: /\b(infrastructures?|infra|reseaux?|network|systemes?|sysadmin|administrateur|it manager|responsable informatique|exploitation|cloud|devops|production informatique|support it)\b/ },
    { id: 'dev', label: 'responsable des développements', re: /\b(developpe\w*|developer|dev|lead tech|tech lead|architecte|architect|ingenieur logiciel|software|devsecops|produit|product)\b/ },
    { id: 'rh', label: 'responsable des ressources humaines', re: /\b(drh|rh|hr|ressources humaines|human resources|recrut\w*|talent\w*|campus|relations? ecoles?|marque employeur|people|chro)\b/ },
    { id: 'fin', label: 'directeur administratif et financier', re: /\b(daf|cfo|financ\w*|tresor\w*|comptab\w*|achats?|procurement)\b/ },
    { id: 'dir', label: 'dirigeant', re: /\b(pdg|dg|ceo|coo|president\w*|gerant\w*|fondat\w*|founder|co-?fondat\w*|directeur general|directrice generale|managing director|general manager|associe\w*|owner|dirigeant\w*)\b/ },
  ];
  function family(title) {
    const t = norm(title);
    // Sécurité au sens hygiène / sûreté (QHSE) : pas un poste cyber.
    const physical = /\b(qhse|hse|hygiene|surete|securite (au travail|des personnes|incendie))\b/.test(t) && !/cyber|information|informatique|numerique/.test(t);
    return (t && FAMILIES.find(f => !(physical && (f.id === 'secu' || f.id === 'soc')) && f.re.test(t))) || { id: 'gen', label: '' };
  }

  /* ---------- Contexte de l'entreprise ---------- */
  const ENJEUX = [
    [/banque|finance|assurance|services financiers/i, 'la résilience opérationnelle numérique et la lutte contre la fraude'],
    [/hopital|clinique|sante|pharmacie|laboratoire/i, 'la continuité des soins face aux rançongiciels et la protection des données de santé'],
    [/defense|aeronautique/i, 'la protection des informations sensibles et de la chaîne de sous-traitance'],
    [/energie|petrole|eau, dechets/i, 'la protection d\'infrastructures critiques'],
    [/industrie|automobile|machines|chimie|electronique|agroalimentaire|ingenierie/i, 'la sécurité des systèmes industriels et de la chaîne d\'approvisionnement'],
    [/transport|logistique|aerien|ferroviaire|maritime/i, 'la continuité des opérations et la sécurité des systèmes connectés'],
    [/commerce|distribution/i, 'la sécurité des paiements et des données clients'],
    [/esn|conseil|cloud|editeur|numerique|telecoms/i, 'la sécurité des services que vous opérez pour vos clients'],
    [/secteur public/i, 'la continuité des services rendus aux usagers'],
    [/enseignement|recherche/i, 'la protection des travaux de recherche et des données personnelles'],
    [/medias|jeux/i, 'la protection des plateformes et des audiences'],
  ];
  function context(x) {
    const c = (x && x.ctx) || {}, co = (x && x.co) || {};
    const industry = c.industry || co.industry || '';
    const regs = c.regs || (co.compliance || []).filter(r => r.level === 'oblig').map(r => r.label);
    const hit = ENJEUX.find(([re]) => re.test(norm(industry)));
    return { industry, regs: [...new Set(regs)].filter(r => /^(NIS2|DORA)$/.test(r)), enjeu: hit ? hit[1] : '', deal: c.deal || null };
  }

  /* ---------- Contenu par famille ---------- */
  const T = {
    secu: {
      objet: ['Invitation · Hack & Hook, {dates} · échanges entre RSSI', 'Hack & Hook ({mois}) : une invitation pour la sécurité {de}'],
      accroche: (p) => `En tant que ${p.poste} ${p.de}, vous portez au quotidien ${p.enjeu || 'la protection des actifs et la maîtrise des risques cyber de l\'organisation'}.`,
      interet: (p) => [
        'des retours d\'expérience concrets de RSSI sur la gestion des incidents et la remédiation',
        p.regs.length ? `des échanges entre pairs sur la mise en conformité ${join(p.regs)} et le pilotage des risques` : 'des échanges entre pairs sur la gouvernance, le pilotage des risques et le reporting à la direction',
        'une rencontre avec les talents cyber de demain, pour renforcer vos équipes',
      ],
      appel: ['Votre regard enrichirait les échanges : ce serait un plaisir de vous compter parmi nos invités.', 'Votre présence et celle de votre équipe seraient un réel atout pour les échanges.'],
    },
    soc: {
      objet: ['Hack & Hook, {dates} : défis techniques et échanges entre experts cyber', 'Invitation · Hack & Hook ({mois}) pour les équipes cyber {de}'],
      accroche: (p) => `Votre rôle de ${p.poste} ${p.chez} vous place au cœur de la détection et de la réponse aux menaces${p.enjeu ? ', avec un enjeu fort : ' + p.enjeu : ''}.`,
      interet: () => [
        'des défis techniques (CTF) à relever en équipe',
        'des ateliers sur la détection, la réponse à incident et la chasse aux menaces',
        'des échanges avec des experts et des équipes SOC d\'autres organisations',
      ],
      appel: ['Ce serait un plaisir de vous y accueillir, vous et vos collègues.', 'N\'hésitez pas à relayer l\'invitation à votre équipe : les défis se jouent aussi en groupe.'],
    },
    dsi: {
      objet: ['Invitation · Hack & Hook, {dates} : sécurité et systèmes d\'information', 'Hack & Hook ({mois}) : une invitation pour la direction des SI {de}'],
      accroche: (p) => `En tant que ${p.poste} ${p.de}, vous arbitrez en permanence entre performance du système d'information, transformation numérique et sécurité${p.enjeu ? ', notamment sur ' + p.enjeu : ''}.`,
      interet: (p) => [
        'une vision claire des menaces qui pèsent aujourd\'hui sur les systèmes d\'information et des priorités d\'investissement',
        p.regs.length ? `des retours d'expérience sur l'impact de ${join(p.regs)} sur les projets et les prestataires informatiques` : 'des retours d\'expérience de DSI et de RSSI sur la sécurité du cloud et des projets de transformation',
        'un temps d\'échange avec des décideurs confrontés aux mêmes arbitrages',
      ],
      appel: ['Votre présence, accompagnée le cas échéant de votre responsable sécurité, serait très appréciée.', 'Ce serait un plaisir de vous compter parmi nos invités.'],
    },
    infra: {
      objet: ['Hack & Hook, {dates} : attaques et défense des infrastructures', 'Invitation · Hack & Hook ({mois}) pour les équipes infrastructure {de}'],
      accroche: (p) => `En tant que ${p.poste} ${p.chez}, vous êtes garant de la disponibilité et de la robustesse des infrastructures, qui restent la première cible des attaquants.`,
      interet: () => [
        'des retours d\'expérience sur la sécurisation des infrastructures (annuaire Active Directory, cloud, réseau)',
        'des ateliers pratiques de durcissement et de supervision',
        'des échanges avec des équipes techniques qui partagent vos contraintes d\'exploitation',
      ],
      appel: ['Ce serait un plaisir de vous y accueillir, ainsi que les membres de votre équipe.', 'Votre retour d\'expérience terrain aurait toute sa place dans les échanges.'],
    },
    grc: {
      objet: ['Invitation · Hack & Hook, {dates} : conformité et risques cyber', 'Hack & Hook ({mois}) : NIS2, DORA et gestion des risques'],
      accroche: (p) => p.regs.length
        ? `En tant que ${p.poste} ${p.de}, vous êtes directement concerné par les exigences ${join(p.regs)} auxquelles votre organisation est soumise.`
        : `En tant que ${p.poste} ${p.de}, vous êtes en première ligne face au renforcement des exigences réglementaires en matière de cybersécurité.`,
      interet: () => [
        'un décryptage opérationnel de NIS2, de DORA et des exigences ISO 27001',
        'des retours d\'expérience sur la cartographie des risques et la gestion des incidents à notifier',
        'des échanges avec des RSSI et des responsables conformité confrontés aux mêmes échéances',
      ],
      appel: ['Votre regard sur ces sujets enrichirait les échanges : ce serait un plaisir de vous compter parmi nos invités.', 'Ce serait un plaisir de vous y accueillir.'],
    },
    dev: {
      objet: ['Hack & Hook, {dates} : sécurité applicative et DevSecOps', 'Invitation · Hack & Hook ({mois}) pour les équipes de développement {de}'],
      accroche: (p) => `En tant que ${p.poste} ${p.chez}, vous savez que la sécurité se joue désormais dès la conception et dans chaque étape de la chaîne de développement.`,
      interet: () => [
        'des retours d\'expérience sur la sécurité applicative et la chaîne d\'approvisionnement logicielle',
        'des ateliers DevSecOps : revue de code, gestion des secrets, sécurité des chaînes d\'intégration continue',
        'des échanges avec des experts en sécurité applicative',
      ],
      appel: ['Ce serait un plaisir de vous y accueillir, vous et votre équipe.', 'N\'hésitez pas à partager l\'invitation avec vos développeurs.'],
    },
    rh: {
      objet: ['Hack & Hook, {dates} : rencontrez les talents de la cybersécurité', 'Invitation · Hack & Hook ({mois}) : recrutement et talents cyber'],
      accroche: (p) => `En tant que ${p.poste} ${p.chez}, vous savez combien les profils en cybersécurité sont rares et convoités.`,
      interet: () => [
        'une rencontre avec des étudiants et de jeunes talents en cybersécurité, dont des profils en recherche d\'alternance',
        'une visibilité pour votre marque employeur auprès d\'une communauté technique ciblée',
        'des échanges avec les écoles et les équipes sécurité sur les compétences les plus recherchées',
      ],
      appel: ['Si le sujet vous intéresse, nous vous proposons un court échange pour vous présenter les profils présents et les formats de participation.', 'Ce serait un plaisir de vous y accueillir, avec un membre de votre équipe sécurité si vous le souhaitez.'],
    },
    fin: {
      objet: ['Invitation · Hack & Hook, {dates} : le risque cyber vu par la direction financière', 'Hack & Hook ({mois}) : risque cyber, fraude et arbitrages budgétaires'],
      accroche: (p) => `En tant que ${p.poste} ${p.de}, vous mesurez l'impact financier d'un incident cyber, de l'interruption d'activité à la fraude au virement.`,
      interet: (p) => [
        'l\'évaluation du risque cyber en termes financiers et assurantiels',
        'des retours d\'expérience sur la fraude au président et la compromission des paiements',
        p.regs.includes('DORA') ? 'les implications concrètes de DORA pour la direction financière' : 'les arbitrages budgétaires de la sécurité, présentés par des RSSI et des dirigeants',
      ],
      appel: ['Ce serait un plaisir de vous compter parmi nos invités.', 'Votre présence apporterait un éclairage précieux aux échanges.'],
    },
    dir: {
      objet: ['Invitation · Hack & Hook, {dates} : le risque cyber à l\'agenda de la direction', 'Hack & Hook ({mois}) : une invitation pour la direction {de}'],
      accroche: (p) => `En tant que ${p.poste} ${p.de}, vous savez que le risque cyber est devenu un risque d'entreprise à part entière${p.enjeu ? ', en particulier pour ' + p.enjeu : ''}.`,
      interet: (p) => [
        'une lecture claire des menaces actuelles et de leur impact sur l\'activité',
        p.regs.includes('NIS2') ? 'les responsabilités que NIS2 confie désormais à la direction, et la manière de les piloter' : 'les leviers de gouvernance pour piloter la sécurité sans freiner l\'activité',
        'des échanges avec des dirigeants et des experts qui ont traversé une crise cyber',
      ],
      appel: ['Votre présence, accompagnée le cas échéant de votre responsable sécurité, serait un honneur.', 'Ce serait un plaisir de vous compter parmi nos invités.'],
    },
    gen: {
      objet: ['Invitation · Hack & Hook, {dates}', 'Hack & Hook ({mois}) : une invitation pour {entreprise}'],
      accroche: (p) => `Nous nous adressons à vous en tant que ${p.poste} ${p.chez}${p.enjeu ? ', une organisation pour laquelle ' + p.enjeu + ' constitue un enjeu majeur' : ''}.`,
      interet: () => [
        'un panorama concret des menaces actuelles',
        'des retours d\'expérience d\'organisations comparables à la vôtre',
        'des échanges avec des experts et de jeunes talents de la cybersécurité',
      ],
      appel: ['Ce serait un plaisir de vous compter parmi nos invités.', 'Votre présence serait très appréciée.'],
    },
  };

  /* ---------- Assemblage ---------- */
  function vars(x, person) {
    const c = config(), f = family(x && x.title), t = T[f.id], ctx = context(x);
    const company = (x && x.company) || 'votre organisation', named = !!(x && x.company);
    const parts = String(person || '').trim().split(/\s+/).filter(Boolean);
    const poste = softTitle(x && x.title) || f.label || 'responsable';
    const seed = (x && (x.rawEmail || x.company)) || '';
    const mois = (c.dates.match(/[a-zéû]+\s+\d{4}/i) || ['mai 2027'])[0];
    const p = { poste, enjeu: ctx.enjeu, regs: ctx.regs, de: named ? de(company) : 'de votre organisation', chez: named ? 'chez ' + company : 'au sein de votre organisation' };
    const fill = s => s.replace(/\{dates\}/g, c.dates).replace(/\{mois\}/g, mois).replace(/\{de\}/g, p.de).replace(/\{entreprise\}/g, company).replace(/\{org\}/g, c.org.trim() || 'HETIC');

    let accroche = t.accroche(p);
    if (ctx.regs.length && !['grc', 'dir', 'fin', 'secu', 'dsi'].includes(f.id) && f.id !== 'rh')
      accroche += ` Dans un contexte où ${join(ctx.regs)} renforce${ctx.regs.length > 1 ? 'nt' : ''} les exigences de sécurité, le sujet n'a jamais été aussi concret.`;
    else if (ctx.regs.length && f.id === 'secu')
      accroche += ` Avec ${join(ctx.regs)}, ces sujets sont désormais suivis au plus haut niveau de l'organisation.`;
    if (ctx.deal && ['secu', 'dsi', 'dir', 'grc', 'infra'].includes(f.id))
      accroche += ` Le récent ${ctx.deal === 'fusion' ? 'rapprochement' : 'développement par acquisition'} ${de(company)} pose par ailleurs la question de l'intégration sécurisée des systèmes d'information.`;

    const lieu = c.lieu.trim() ? ' à ' + c.lieu.trim().replace(/^(à|a)\s+/i, '') : '';
    const org = c.org.trim() || 'HETIC', ecole = /^hetic$/i.test(org) ? 'l\'école HETIC' : org;
    const evenement = pick([
      `${org} organise Hack & Hook, le ${c.dates}${lieu}. ${c.desc}`,
      `Nous avons le plaisir de vous inviter à Hack & Hook, organisé par ${ecole} le ${c.dates}${lieu}. ${c.desc}`,
      `${ecole.charAt(0).toUpperCase() + ecole.slice(1)} a le plaisir de vous inviter à Hack & Hook, qui se tiendra le ${c.dates}${lieu}. ${c.desc}`,
      `Le ${c.dates}${lieu}, ${ecole} accueille Hack & Hook. ${c.desc}`,
    ], seed, 'ev');

    const intro = pick(['Le programme a été conçu pour des profils comme le vôtre :', 'Vous y trouverez notamment :', 'Au programme, des temps pensés pour votre fonction :', 'Pour vous, l\'événement sera l\'occasion de découvrir :'], seed, 'in');
    const items = t.interet(p), r = hash(seed + '|ord') % items.length; // ordre des points variable
    const interet = intro + '\n' + items.slice(r).concat(items.slice(0, r)).map(s => '– ' + s).join(' ;\n') + '.';

    const lien = c.lien.trim();
    const appel = fill(pick(t.appel, seed, 'ap')) + (lien ? `\n\nProgramme et inscription : ${lien}` : '') +
      '\n\n' + pick(['Nous restons à votre disposition pour tout complément d\'information ou pour vous réserver une place.', 'Nous nous tenons à votre disposition pour vous en dire davantage ou pour vous réserver une place.', 'N\'hésitez pas à nous répondre directement : nous vous réserverons une place et vous ferons parvenir le programme détaillé.', 'Nous restons disponibles pour un court échange en amont si vous souhaitez en savoir plus.'], seed, 'cl');

    return {
      salutation: parts.length ? 'Bonjour ' + parts[0] + ',' : 'Madame, Monsieur,',
      hh_objet: fill(pick(t.objet.concat('{org} vous invite à Hack & Hook, {dates}'), seed, 'ob')),
      hh_accroche: accroche,
      hh_evenement: evenement,
      hh_interet: interet,
      hh_appel: appel,
      hh_signature: c.signature,
      industrie: ctx.industry || 'votre secteur',
      _famille: f.id,
    };
  }

  const TEMPLATE = {
    subject: '{hh_objet}',
    body: '{salutation}\n\n{hh_accroche}\n\n{hh_evenement}\n\n{hh_interet}\n\n{hh_appel}\n\nBien cordialement,\n\n{hh_signature}',
  };

  root.HH = { config, save, missing, family, context, vars, TEMPLATE, DEFAULTS, FAMILIES: FAMILIES.map(f => f.id).concat('gen') };
})(typeof window !== 'undefined' ? window : globalThis);
