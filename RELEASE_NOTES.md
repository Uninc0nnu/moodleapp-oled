### Améliorations de cette mise à jour (`v5.3.0`)

- **Animation de glissement directionnelle entre les onglets (Android & PC)** : transition horizontale fluide (`210 ms`, courbe `cubic-bezier(0.23, 1, 0.32, 1)`, GPU `transform`/`opacity` uniquement, interruptible, adaptée au sens de navigation dans le dock et respectueuse de *Reduced motion* / *Instantané 0 ms*).
- **Correction du corner radius sur « Filtrer mes cours »** : suppression du double cadre carré/arrondi pour un rayon unifié propre (`14 px` sur la recherche et `12 px` sur les boutons `Tout`, tri et grille).
