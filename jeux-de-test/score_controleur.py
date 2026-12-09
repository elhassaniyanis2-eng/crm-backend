"""Calcule le F1 du contrôleur d'imports sur le jeu de test indépendant.

Usage : python3 score_controleur.py jeu-test-independant-controleur.csv export-crm.csv

- jeu-test-independant-controleur.csv : les réponses attendues (colonne verdict_attendu).
- export-crm.csv : l'export du CRM après avoir importé jeu-test-independant-A-IMPORTER.csv
  (colonnes email, entreprise, motifs_refus, points_a_controler).
Règle : ce jeu ne sert QU'À MESURER. On ne règle jamais un seuil ou une règle en le regardant.
"""
import csv, sys, collections

def lire(path):
    with open(path, encoding="utf-8-sig") as fh:
        sample = fh.read(2048); fh.seek(0)
        return list(csv.DictReader(fh, delimiter=";" if sample.count(";") >= sample.count(",") else ","))

def verdict_export(r):
    if (r.get("motifs_refus") or "").strip(): return "refusée"
    if (r.get("points_a_controler") or "").strip(): return "à contrôler"
    return "OK"

def cle(r): return ((r.get("entreprise") or "").strip().lower(), (r.get("email") or "").strip().lower())

ref = {cle(r): r["verdict_attendu"] for r in lire(sys.argv[1])}
pred = {cle(r): verdict_export(r) for r in lire(sys.argv[2])}
manq = [k for k in ref if k not in pred]
if manq: print(f"Attention : {len(manq)} lignes du jeu absentes de l'export (comptées en erreur).")
classes = ["OK", "à contrôler", "refusée"]
mat = collections.Counter((ref[k], pred.get(k, "absente")) for k in ref)
print("\nMatrice (attendu -> obtenu)")
for a in classes: print(f"  {a:12}", {p: mat[(a, p)] for p in classes + ['absente'] if mat[(a, p)]})
f1s = []
for c in classes:
    tp = mat[(c, c)]; fp = sum(mat[(a, c)] for a in classes if a != c); fn = sum(v for (a, p), v in mat.items() if a == c and p != c)
    pr = tp / (tp + fp) if tp + fp else 0; rc = tp / (tp + fn) if tp + fn else 0
    f1 = 2 * pr * rc / (pr + rc) if pr + rc else 0; f1s.append(f1)
    print(f"{c:12} précision {pr:.2f}  rappel {rc:.2f}  F1 {f1:.2f}")
print(f"\nF1 macro (3 classes) : {sum(f1s)/3:.2f}")
# Vue binaire « la ligne doit-elle être bloquée ? » (refusée = positif)
tp = mat[("refusée", "refusée")]; fp = sum(mat[(a, "refusée")] for a in classes if a != "refusée")
fn = sum(v for (a, p), v in mat.items() if a == "refusée" and p != "refusée")
pr = tp / (tp + fp) if tp + fp else 0; rc = tp / (tp + fn) if tp + fn else 0
print(f"F1 binaire « refusée » : {2*pr*rc/(pr+rc) if pr+rc else 0:.2f}")
