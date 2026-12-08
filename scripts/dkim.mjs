#!/usr/bin/env node
/* Prépare DKIM et DMARC pour le domaine d'envoi du CRM.
   Usage : node scripts/dkim.mjs <domaine> [sélecteur] [adresse des rapports DMARC]
   Exemple : node scripts/dkim.mjs mondomaine.fr crm dmarc@mondomaine.fr

   - Crée une paire de clés RSA 2048 : la clé privée va dans dkim-private.pem (dans DATA_DIR s'il est défini),
     jamais publiée sur Git ; la clé publique est affichée sous forme d'enregistrement DNS.
   - Affiche les enregistrements DNS à ajouter chez l'hébergeur du domaine (DKIM, DMARC) et un rappel SPF.
   - Ne touche à aucun DNS et n'envoie rien : c'est à toi (ou au service informatique) de publier les enregistrements. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import dns from 'node:dns/promises';

const [domain, selector = 'crm', rua = ''] = process.argv.slice(2).map(s => String(s).trim().toLowerCase());
if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
  console.error('Usage : node scripts/dkim.mjs <domaine> [sélecteur] [adresse des rapports DMARC]\nExemple : node scripts/dkim.mjs mondomaine.fr crm dmarc@mondomaine.fr');
  process.exit(1);
}
if (!/^[a-z0-9-]+$/.test(selector)) { console.error('Sélecteur invalide (lettres, chiffres, tirets) : ' + selector); process.exit(1); }

const dir = process.env.DATA_DIR ? process.env.DATA_DIR.replace(/\/+$/, '') + '/' : '';
const file = dir + 'dkim-private.pem';
let privatePem;
if (fs.existsSync(file)) {
  privatePem = fs.readFileSync(file, 'utf8');
  console.log(`Clé existante réutilisée : ${file} (supprime-la pour en créer une nouvelle).\n`);
} else {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  fs.writeFileSync(file, privatePem, { mode: 0o600 });
  console.log(`Clé privée créée : ${file} (garde-la secrète, ne l'envoie à personne).\n`);
}
const pub = crypto.createPublicKey(privatePem).export({ type: 'spki', format: 'der' }).toString('base64');

const txt = async n => { try { return (await dns.resolveTxt(n)).map(r => r.join('')); } catch { return []; } };
const spf = (await txt(domain)).find(t => /^v=spf1/i.test(t));
const dmarc = (await txt('_dmarc.' + domain)).find(t => /^v=DMARC1/i.test(t));
const report = rua || 'dmarc@' + domain;

console.log('=== 1. DKIM : enregistrement à ajouter dans le DNS de ' + domain + ' ===');
console.log('Type  : TXT');
console.log('Nom   : ' + selector + '._domainkey' + '   (soit ' + selector + '._domainkey.' + domain + ')');
console.log('Valeur: v=DKIM1; k=rsa; p=' + pub);
console.log('(Si l\'interface limite la longueur, découpe la valeur en morceaux de 255 caractères entre guillemets.)\n');

console.log('=== 2. DMARC ===');
if (dmarc) console.log('Déjà en place : ' + dmarc + '\n(Rien à faire. Quand les rapports sont propres, passe à p=quarantine.)\n');
else {
  console.log('Type  : TXT');
  console.log('Nom   : _dmarc   (soit _dmarc.' + domain + ')');
  console.log('Valeur: v=DMARC1; p=none; rua=mailto:' + report + '; adkim=r; aspf=r; fo=1');
  console.log('(Commence par p=none pour observer 2 à 4 semaines, puis p=quarantine.)\n');
}

console.log('=== 3. SPF ===');
console.log(spf ? 'Déjà en place : ' + spf + '\nVérifie qu\'il autorise ton serveur d\'envoi (ex. include:_spf.google.com pour Gmail / Google Workspace, include:spf.protection.outlook.com pour Microsoft 365).\n'
  : 'Aucun SPF : ajoute un TXT sur ' + domain + ' du type « v=spf1 include:<fournisseur d\'envoi> ~all ».\n');

console.log('=== 4. Réglages du CRM ===');
console.log('DKIM_DOMAIN=' + domain);
console.log('DKIM_SELECTOR=' + selector);
console.log('En local : la clé ' + file + ' est lue automatiquement.');
console.log('Sur Render : ajoute la variable DKIM_PRIVATE_KEY (Environment) en y collant le contenu de ' + file + ',');
console.log('ou dépose le fichier dans le disque du service (' + '/var/data/dkim-private.pem' + ').');
console.log('\nPuis, à l\'étape d\'envoi du CRM, le panneau « Délivrabilité » confirme que la clé publiée correspond (la propagation DNS peut prendre jusqu\'à 1 heure).');
