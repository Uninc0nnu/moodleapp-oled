### Amélioration de cette mise à jour (`v5.3.0`)

- **Ouverture instantanée des cours (Android & PC)** :
  - Correction de la clé de préchargement (`getSections(id, false, true)` + `courseUsesGuestAccessInfo`) pour un hit cache RAM à 100 % dès le premier clic.
  - Déblocage de l'ouverture des cours : la synchronisation (`syncCourse`) passe en arrière-plan et le chargement des sections ne bloque plus sur `getCourse`.
  - Suppression du flash de chargement (`<core-loading>`) lorsque les données arrivent depuis le cache RAM (< 90 ms).
