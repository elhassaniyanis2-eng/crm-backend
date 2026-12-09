# Jeux de test — Hack & Hook (G2)

## G205 — imports de test pour la recette CRM du G4 (G4-03)
- `import-test-A-G205.csv` : 20 contacts fictifs (sociétés et domaines en `.example`, téléphones en +33 1 99 00, plage réservée à la fiction), état « nouveau ».
- `import-test-B-G205.csv` : 10 nouveaux contacts + 5 cas de recette, décrits dans la colonne `commentaire` :
  1. opposition reçue → doit rester bloquée, même après réimport ;
  2. doublon exact d'une fiche de l'import A → pas de deuxième fiche ;
  3. changement de fonction → mise à jour, pas de doublon ;
  4. demande d'effacement → fiche supprimée ou anonymisée ;
  5. email mal formé → ligne rejetée avec son motif.
Aucune donnée réelle : à utiliser uniquement dans le CRM de travail (stanley-future-lab).

## Jeu de test indépendant du contrôleur (point 3 de Julien)
- `jeu-test-independant-controleur.csv` : 40 lignes avec la réponse attendue (16 OK, 12 refusées, 12 à contrôler). Sociétés réelles (SIREN publics), personnes et adresses **fictives** : aucun envoi, jamais.
- `jeu-test-independant-A-IMPORTER.csv` : les mêmes lignes **sans** les réponses, à importer dans le CRM.
- `score_controleur.py` : compare l'export du CRM aux réponses et donne précision, rappel et F1.

Règle : ce jeu n'a jamais servi à régler les seuils et ne doit jamais y servir. On règle sur un autre jeu (calibrage), on mesure ici une seule fois, et on donne ce F1-là.

## Point 2 — fichier de G1 (`test 45.txt`)
- `resultat-controle-fichier-G1-45-lignes.csv` : verdict et motif pour chacune des 45 lignes, selon les règles du contrôleur (hors contrôle en ligne de l'annuaire, à confirmer dans l'outil).
