### Nouveautés de cette mise à jour (`v5.3.0`)

- **Placement automatique du bouton « Retour en haut »** : se place automatiquement dans une zone libre sans recouvrir de texte ni d'icône (nouvelle option `Automatique / Gauche / Droite` dans les paramètres).
- **Alignement du bouton Index du cours** : même gabarit (`48×48 px`) et alignement vertical exact avec la flèche « Retour en haut ».
- **Correction de l'en-tête de cours en thème Ciel dynamique** : fond opaque sur la page et l'en-tête du cours et désactivation du décalage `headerAutoHide` sur les pages à en-tête collapsible (plus d'aperçu de « Mes cours » derrière le titre à l'ouverture).
- **Ouverture des cours plus réactive** : les appels secondaires (`updateCourse`, `loadCourseFormatOptions`, `hasCourseBlocks`, `getCourseCommunicationRoom`) ne bloquent plus l'affichage des sections en cache, et le délai de grâce de `<core-loading>` est relevé (`150 ms` / `240 ms`).
