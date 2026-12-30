'use strict';

(() => {
    const qc = {
        'Choose photo folder': 'Choisir un dossier de photos', 'Choose photo folders': 'Choisir des dossiers de photos', Navigation: 'Navigation',
        Library: 'Bibliothèque', People: 'Personnes', 'My albums': 'Mes albums', Folders: 'Dossiers',
        Years: 'Années', Months: 'Mois', Days: 'Jours', 'All photos': 'Toutes les photos',
        Performers: 'Interprètes', Gallery: 'Galerie', Celebrities: 'Célébrités', 'Show all': 'Tout afficher',
        'Search photos: beach at sunset…': 'Rechercher : plage au coucher du soleil…', 'Search photos': 'Rechercher des photos',
        'More like this': 'Photos semblables', Search: 'Recherche', Hide: 'Masquer', Hidden: 'Masquées', '‹ Library': '‹ Bibliothèque',
        'Search needs the catalog; it is offline.': 'La recherche nécessite le catalogue; il est hors ligne.',
        'Search is not available right now.': 'La recherche n’est pas disponible pour le moment.',
        'Only photos of the iCloud album can be compared.': 'Seules les photos de l’album iCloud peuvent être comparées.',
        'This photo is not in the catalog yet.': 'Cette photo n’est pas encore dans le catalogue.', 'Shown again.': 'De nouveau affichées.',
        'Hidden. The files are still on disk; find them under Hidden.': 'Masquées. Les fichiers restent sur le disque, sous Masquées.',
        'Search people…': 'Rechercher des personnes…', 'No albums yet': 'Aucun album',
        'No subfolders': 'Aucun sous-dossier', 'Choose a photo folder in Settings': 'Choisissez un dossier de photos',
        'Choose photo folders above.': 'Choisissez des dossiers de photos ci-dessus.',
        'Choose photo folders in Settings.': 'Choisissez des dossiers de photos dans les paramètres.',
        'Choose your photo folders in Settings (Photo Albums folder).': 'Choisissez votre dossier de photos.',
        'New album': 'Nouvel album', 'New album name': 'Nom du nouvel album',
        'Rename album': 'Renommer l’album', 'Choose cover…': 'Choisir une couverture…',
        'Reset cover': 'Réinitialiser la couverture', 'Delete album': 'Supprimer l’album',
        'No photos here.': 'Aucune photo ici.', 'Nobody matches.': 'Aucun résultat.',
        'People need the catalog (vault-raggae).': 'Les personnes nécessitent le catalogue (vault-raggae).',
        'People require the gateway.': 'Les personnes nécessitent la passerelle.',
        'Select a photo to see its details.': 'Sélectionnez une photo pour voir ses détails.',
        'Nobody recognised.': 'Aucune personne reconnue.', 'Loading…': 'Chargement…',
        'No indexed matches. Check the gallery index or run recognition.':
            'Aucune correspondance indexée. Vérifiez l’index de la galerie ou lancez la reconnaissance.',
        'Loading people…': 'Chargement des personnes…', 'Loading photos…': 'Chargement des photos…',
        'Loading person’s photos…': 'Chargement des photos de la personne…',
        'Catalog offline: photos from the folders on disk, by file date; People unavailable.':
            'Catalogue hors ligne : photos des dossiers locaux, par date de fichier; personnes indisponibles.',
        'This album is empty. Select photos and use “Add to album”.':
            'Cet album est vide. Sélectionnez des photos et utilisez « Ajouter à un album ».',
        'Add to album': 'Ajouter à un album', Favorite: 'Favori', Edit: 'Modifier', Upscale: 'Agrandir', 'Upscale 4x': 'Agrandir 4x',
        'Info / people': 'Infos / personnes', 'Show in folder': 'Afficher dans le dossier',
        Delete: 'Supprimer', 'Remove from album': 'Retirer de l’album', Retry: 'Réessayer',
        '‹ People': '‹ Personnes', '‹ All years': '‹ Toutes les années', 'Rename…': 'Renommer…',
        Taken: 'Date', Camera: 'Appareil', Lens: 'Objectif', Exposure: 'Exposition',
        Size: 'Taille', Place: 'Lieu', 'Live Photo': 'Photo animée', Folder: 'Dossier',
        ISO: 'ISO', Aperture: 'Ouverture', Shutter: 'Vitesse', 'Focal length': 'Focale',
        Filters: 'Filtres', 'All cameras': 'Tous les appareils', 'All lenses': 'Tous les objectifs',
        'Any location': 'Tous les lieux', From: 'Du', To: 'Au', 'Clear filters': 'Effacer les filtres',
        Places: 'Lieux', Country: 'Pays', 'Zoom in': 'Zoom avant', 'Zoom out': 'Zoom arrière',
        'Show every place': 'Afficher tous les lieux', 'Map of places': 'Carte des lieux', 'Loading places…': 'Chargement des lieux…',
        'Position recorded, no town nearby': 'Position enregistrée, aucune ville à proximité',
        Location: 'Lieu', Content: 'Contenu', 'NSFW shows everything.': 'NSFW affiche tout.',
        'SFW shows only photos tagged safe, and hides the People and Performers galleries. New photos appear once the daily tagging reaches them.':
            'SFW n’affiche que les photos marquées sûres et masque les galeries Personnes et Interprètes. Les nouvelles photos apparaissent une fois traitées par le marquage quotidien.',
        'Photo details': 'Détails de la photo',
        'Catalog offline: file date only.': 'Catalogue hors ligne : date du fichier seulement.',
        'Catalog offline: filters need the catalog; showing the folders on disk, by file date.':
            'Catalogue hors ligne : les filtres nécessitent le catalogue; dossiers locaux, par date de fichier.',
        Settings: 'Paramètres', 'Settings (Ctrl+,)': 'Paramètres (Ctrl+,)', 'Photo folders': 'Dossiers de photos', 'None yet': 'Aucun pour l’instant',
        Content: 'Contenu', Language: 'Langue', 'Pointer marker': 'Repère du pointeur', Viewer: 'Visionneuse', Editor: 'Éditeur',
        Keyboard: 'Clavier', 'Photo details': 'Détails de la photo', 'Previous / next photo': 'Photo précédente / suivante',
        'Zoom in / out / fit': 'Zoom avant / arrière / ajuster', 'Double-click': 'Double-clic', 'Fit / actual size': 'Ajuster / taille réelle',
        'Undo, redo (editor)': 'Annuler, rétablir (éditeur)', 'Save copy (editor)': 'Enregistrer une copie (éditeur)',
        'Photo strip (editor)': 'Bande de photos (éditeur)', 'Close editor': 'Fermer l’éditeur', Undo: 'Annuler', Redo: 'Rétablir',
        'Undo (Ctrl+Z)': 'Annuler (Ctrl+Z)', 'Redo (Ctrl+Y)': 'Rétablir (Ctrl+Y)', 'Save copy (Ctrl+S)': 'Enregistrer une copie (Ctrl+S)',
        'Photo strip': 'Bande de photos', 'Photo strip (F)': 'Bande de photos (F)', Unsaved: 'Non enregistré', 'Tool options': 'Options de l’outil',
        More: 'Plus', 'Close (Esc)': 'Fermer (Échap)', 'Info (I)': 'Infos (I)', 'Zoom In (+)': 'Agrandir (+)', 'Zoom Out (-)': 'Réduire (-)',
        'Fit (0)': 'Ajuster (0)', 'Slideshow (Space)': 'Diaporama (Espace)',
        'Keep editing': 'Continuer la modification', 'Discard changes': 'Abandonner les modifications', App: 'Application',
        'Nothing to redo': 'Rien à rétablir', 'has unsaved changes.': 'a des modifications non enregistrées.',
        'Close the editor without saving them?': 'Fermer l’éditeur sans les enregistrer?',
        'Open another photo without saving them?': 'Ouvrir une autre photo sans les enregistrer?', 'Close Vault Photos without saving them?': 'Fermer Vault Photos sans les enregistrer?', 'Redone (Ctrl+Y)': 'Rétabli (Ctrl+Y)',
        'Photo editor': 'Éditeur de photos', 'Save copy': 'Enregistrer une copie', Close: 'Fermer',
        Layers: 'Calques', History: 'Historique', Photo: 'Photo', Open: 'Ouverture', Edit: 'Modification', Flatten: 'Aplatir',
        'Reset adjustments': 'Réinitialiser les réglages', 'Layers and history': 'Calques et historique',
        'Hide layers and history': 'Masquer les calques et l’historique', 'Show layers and history': 'Afficher les calques et l’historique',
        'Drag to move around the photo. Scroll to zoom.': 'Glissez pour vous déplacer dans la photo. Défilez pour zoomer.',
        'Drag over the photo to choose the area to keep.': 'Glissez sur la photo pour choisir la zone à garder.',
        'Paint on the photo.': 'Peignez sur la photo.', 'Drag to draw an arrow.': 'Glissez pour tracer une flèche.',
        'Click where the text goes, type it, then press Enter.': 'Cliquez où placer le texte, tapez-le, puis appuyez sur Entrée.',
        'Click the photo to pick up a colour.': 'Cliquez sur la photo pour prendre une couleur.',
        Move: 'Déplacer', Fit: 'Ajuster la vue', Crop: 'Rogner', Rotate: 'Pivoter', Flip: 'Inverser',
        Brush: 'Pinceau', Arrow: 'Flèche', Text: 'Texte', Adjust: 'Réglages',
        'Sample color': 'Pipette', Denoise: 'Débruiter', 'Edge detect': 'Détection des contours',
        'Font search': 'Rechercher une police', Font: 'Police', 'Sample size': 'Taille de l’échantillon',
        'Indicator size': 'Taille de l’indicateur', Brightness: 'Luminosité', Contrast: 'Contraste',
        Saturation: 'Saturation', Blur: 'Flou', Sharpen: 'Netteté', Highlights: 'Hautes lumières',
        Shadows: 'Ombres', Warmth: 'Chaleur', Grayscale: 'Niveaux de gris', Sepia: 'Sépia',
        Invert: 'Inverser', Reset: 'Réinitialiser', Zoom: 'Zoom', Cancel: 'Annuler', Confirm: 'Confirmer',
        'Apply Crop': 'Appliquer le recadrage', 'Drag on the image to select': 'Glissez sur l’image pour sélectionner',
        'Type text, then Enter': 'Saisissez le texte, puis Entrée',
        'Zoom In': 'Agrandir', 'Zoom Out': 'Réduire', Slideshow: 'Diaporama', 'Edit Photo': 'Modifier la photo',
        'AI Core': 'Moteur IA', 'Super-Res': 'Super-résolution',
        'Recognize people': 'Reconnaître les personnes',
        'Hide names': 'Masquer les noms', 'No faces found.': 'Aucun visage trouvé.', 'Unknown': 'Inconnu', 'Recognizing people…': 'Reconnaissance des personnes…',
        'Nothing to undo': 'Rien à annuler',
        'Selection too small': 'Sélection trop petite', Cropped: 'Photo recadrée',
        'Text added': 'Texte ajouté', 'Arrow added': 'Flèche ajoutée',
        'Failed to load image file': 'Impossible de charger le fichier image',
        'Editing a gateway-converted copy; the original is unchanged.':
            'Modification d’une copie convertie par la passerelle; l’original reste inchangé.',
        'No images available to view': 'Aucune image à afficher',
        'Square tiles': 'Vignettes carrées', River: 'Mosaïque', 'Tile size (Ctrl + wheel)': 'Taille des vignettes (Ctrl + molette)',
        'Info (I)': 'Infos (I)', 'New album / gallery name:': 'Nom du nouvel album :',
        'Close (Esc)': 'Fermer (Échap)', 'Previous Image (Left Arrow)': 'Image précédente (flèche gauche)',
        'Next Image (Right Arrow)': 'Image suivante (flèche droite)',
        'Zoom In (+)': 'Agrandir (+)', 'Zoom Out (-)': 'Réduire (-)', 'Reset View': 'Réinitialiser la vue',
        'Toggle Auto Slideshow': 'Activer ou arrêter le diaporama',
        'Open in Canvas Photo Editor': 'Ouvrir dans l’éditeur de photos',
        'Recognition gallery': 'Galerie de reconnaissance', 'Brush size': 'Taille du pinceau',
        'Brush color': 'Couleur du pinceau',
        'Photo viewer': 'Visionneuse de photos', 'Previous image': 'Image précédente', 'Next image': 'Image suivante',
        'Photo details': 'Détails de la photo',
        'Search people': 'Rechercher des personnes', 'Tile size': 'Taille des vignettes', Info: 'Infos',
        'People unavailable: gateway offline.': 'Personnes indisponibles : passerelle hors ligne.',
        'Photo details unavailable: gateway offline.': 'Détails de la photo indisponibles : passerelle hors ligne.',
        'Not this person': 'Ce n’est pas cette personne',
        'Clear selection (Esc)': 'Effacer la sélection (Échap)',
        'Open': 'Ouvrir', 'Add to album…': 'Ajouter à un album…', '+ New album…': '+ Nouvel album…',
        'Failed to load enhanced image file': 'Impossible de charger l’image améliorée',
        'Some gallery paths are not configured in the gateway; corrections are unavailable.':
            'Certains chemins de galerie ne sont pas configurés dans la passerelle; les corrections sont indisponibles.',
        'Slideshow stopped': 'Diaporama arrêté', 'Slideshow started (3.5s per image)': 'Diaporama démarré (3,5 s par image)',
        'Undone (Ctrl+Z)': 'Annulé (Ctrl+Z)', 'Upscale done': 'Agrandissement terminé',
        'Also show crops, thumbnails, training sets and renders': 'Afficher aussi les recadrages, miniatures, jeux d’entraînement et rendus',
        Select: 'Sélectionner', Effects: 'Effets', Retouch: 'Retoucher', 'AI Vision': 'Vision IA',
        'Document actions': 'Actions du document', 'Layer actions': 'Actions du calque',
        New: 'Nouveau', 'Import layer': 'Importer un calque', Resize: 'Redimensionner', Canvas: 'Canevas',
        Color: 'Couleur', Background: 'Arrière-plan', Line: 'Trait', Tool: 'Outil', 'Text size': 'Taille du texte', Export: 'Exporter', Project: 'Projet', Compare: 'Comparer', Grid: 'Grille', Rulers: 'Règles',
        Histogram: 'Histogramme', 'Auto Enhance': 'Amélioration auto', 'Load LUT': 'Charger une LUT',
        'Preset intensity': 'Intensité du style', Looks: 'Styles', 'Color & Tone': 'Couleur et tonalité',
        Whites: 'Blancs', Blacks: 'Noirs', Gamma: 'Gamma', Luminosity: 'Luminosité', Tint: 'Teinte',
        Vibrance: 'Vibrance', Hue: 'Teinte', 'HDR look': 'Rendu HDR', 'Tone map': 'Mappage tonal',
        'LUT strength': 'Intensité LUT', Curves: 'Courbes', 'Curves channel': 'Canal des courbes',
        None: 'Aucun', Red: 'Rouge', Green: 'Vert', Blue: 'Bleu',
        'New raster layer': 'Nouveau calque matriciel', 'New adjustment layer': 'Nouveau calque de réglage',
        'New text layer': 'Nouveau calque de texte', 'New shape layer': 'Nouveau calque de forme',
        'Add or toggle layer mask': 'Ajouter ou basculer le masque', 'Duplicate layer': 'Dupliquer le calque',
        'Merge down': 'Fusionner vers le bas', 'Delete layer': 'Supprimer le calque',
        'Blend mode': 'Mode de fusion', 'Layer opacity': 'Opacité du calque',
        'Hide layer': 'Masquer le calque', 'Show layer': 'Afficher le calque', 'Edit layer mask': 'Modifier le masque',
        'Blur mode': 'Mode de flou', 'Sharpen & Clarity': 'Netteté et clarté', 'Denoise & Blur': 'Débruitage et flou',
        'Warp & Stylize': 'Déformation et style', 'Luma sharpen': 'Netteté luma', Clarity: 'Clarté',
        Structure: 'Structure', Dehaze: 'Correction du voile', 'High pass': 'Passe-haut',
        'Denoise luma': 'Débruitage luma', 'Denoise color': 'Débruitage couleur', 'Motion angle': 'Angle de mouvement',
        'Lens distort': 'Distorsion optique', Swirl: 'Tourbillon', 'Pinch / Bulge': 'Pincement / Gonflement',
        Wave: 'Onde', Vignette: 'Vignette', 'Film grain': 'Grain photo', 'Chroma shift': 'Aberration chromatique',
        Pixelate: 'Pixéliser', 'Oil paint': 'Peinture à l’huile', Emboss: 'Estampage', Halftone: 'Trame',
        Posterize: 'Postériser', 'Selection mode': 'Mode de sélection', 'Selection operation': 'Opération de sélection',
        'Selection tolerance': 'Tolérance de sélection', Rectangle: 'Rectangle', Ellipse: 'Ellipse',
        Lasso: 'Lasso', 'Fuzzy wand': 'Baguette magique', 'Smart select': 'Sélection intelligente',
        'Selection brush': 'Pinceau de sélection', Replace: 'Remplacer', Add: 'Ajouter', Subtract: 'Soustraire',
        Intersect: 'Intersection', Clear: 'Effacer', 'To mask': 'Vers masque',
        'Retouch tool': 'Outil de retouche', 'Retouch size': 'Taille de retouche',
        Eraser: 'Gomme', 'Spot heal': 'Correcteur localisé', 'Clone stamp': 'Tampon de duplication',
        Dodge: 'Densité -', Burn: 'Densité +', Sponge: 'Éponge', Smudge: 'Doigt', 'Red-eye': 'Yeux rouges',
        Gradient: 'Dégradé', 'Remove background': 'Supprimer l’arrière-plan', 'Smart upscale': 'Agrandissement IA',
        'Enhance details': 'Améliorer les détails', 'AI denoise': 'Débruitage IA', 'Restore faces': 'Restaurer les visages',
        'Depth bokeh': 'Bokeh de profondeur', 'Inpaint selection': 'Remplir la sélection',
        'Object prompt': 'Requête d’objet', 'Object prompt (SAM3)…': 'Requête d’objet (SAM3)…',
        'BG model': 'Modèle fond', 'Background removal model': 'Modèle de suppression d’arrière-plan',
        'Select object': 'Sélectionner l’objet', Check: 'Vérifier',
        'Checking vision service…': 'Vérification du service de vision…',
        'Vision service online': 'Service de vision en ligne',
        'Vision service offline': 'Service de vision hors ligne',
        'Drag to select an area, or click with Wand / Smart Select.': 'Glissez pour sélectionner une zone, ou cliquez avec la baguette / sélection intelligente.',
        'Blur, sharpen, denoise, warp and stylize.': 'Flou, netteté, débruitage, déformation et style.',
        'Heal, clone, dodge, burn, erase or remove red-eye.': 'Corriger, dupliquer, éclaircir, assombrir, gommer ou corriger les yeux rouges.',
        'Smart segmentation, background removal and restoration.': 'Segmentation intelligente, suppression de l’arrière-plan et restauration.',
        'New canvas': 'Nouveau canevas', 'Resize image': 'Redimensionner l’image', 'Resize canvas': 'Redimensionner le canevas',
        'Color profile': 'Profil colorimétrique', 'Export as': 'Exporter sous',
        // Edit and Select commands
        'Hand': 'Main', 'All': 'Tout', 'Deselect': 'Désélectionner', 'Reselect': 'Resélectionner', 'Inverse': 'Intervertir',
        'Layer pixels': 'Pixels du calque', 'Feather': 'Contour progressif', 'Feather…': 'Contour progressif…', 'Harden edge': 'Durcir le contour',
        'Smooth': 'Lisser', 'Smooth…': 'Lisser…', 'Expand': 'Dilater', 'Expand…': 'Dilater…', 'Contract': 'Contracter', 'Contract…': 'Contracter…',
        'Border': 'Bordure', 'Border…': 'Bordure…', 'Remove holes': 'Supprimer les trous', 'Rounded rectangle': 'Rectangle arrondi',
        'Rounded rectangle…': 'Rectangle arrondi…', 'Quick mask': 'Masque rapide',
        'Layer mask from selection': 'Masque de calque d’après la sélection', 'Select all': 'Tout sélectionner',
        'Selection from layer': 'Sélection d’après le calque', 'Selection from mask': 'Sélection d’après le masque',
        'Selection to mask': 'Sélection vers masque', 'Selection': 'Sélection', 'Copy': 'Copier', 'Copy merged': 'Copier avec fusion',
        'Cut': 'Couper', 'Paste': 'Coller', 'Paste in place': 'Coller sur place', 'Paste into': 'Coller dedans',
        'Paste into selection': 'Coller dans la sélection', 'Fill': 'Remplir', 'Fill with brush color': 'Remplir avec la couleur du pinceau',
        'Fill with background color': 'Remplir avec la couleur d’arrière-plan', 'Remove object (AI fill)': 'Supprimer l’objet (remplissage IA)',
        'Stroke': 'Contour', 'Stroke selection': 'Tracer le contour', 'Stroke selection…': 'Tracer le contour…',
        'Layer via copy': 'Calque par copier', 'Layer via cut': 'Calque par couper', 'Crop to selection': 'Rogner selon la sélection',
        'Pasted': 'Collé', 'Radius (px)': 'Rayon (px)', 'By (px)': 'De (px)', 'Width (px)': 'Épaisseur (px)', 'Radius (%)': 'Rayon (%)',
        'Tolerance': 'Tolérance', 'Contiguous': 'Pixels contigus', 'Selection feather': 'Contour progressif de la sélection',
        'Background color': 'Couleur d’arrière-plan', 'Move layer': 'Déplacer le calque', 'Move selection': 'Déplacer la sélection',
        'Move selection outline': 'Déplacer le contour de sélection', 'Duplicate selection': 'Dupliquer la sélection',
        'Paint mask': 'Peindre le masque', 'Layer mask': 'Masque de calque', 'Nothing to paste': 'Rien à coller',
        'Make a selection first': 'Faites d’abord une sélection', 'No earlier selection to bring back': 'Aucune sélection précédente à rétablir',
        'The selected area is empty on this layer': 'La zone sélectionnée est vide sur ce calque', 'This layer is empty': 'Ce calque est vide',
        'This layer is locked': 'Ce calque est verrouillé', 'This layer has no pixels to edit': 'Ce calque n’a aucun pixel à modifier',
        'This layer has no pixels to move': 'Ce calque n’a aucun pixel à déplacer',
        'No pixel is more than half selected, so the outline is hidden': 'Aucun pixel n’est sélectionné à plus de la moitié : le contour est masqué',
        'Alt-click the area to copy from first': 'Cliquez d’abord sur la zone source en maintenant Alt',
        'Clone source set': 'Source de duplication définie', 'Another AI job is still running': 'Une autre tâche IA est en cours',
        'Drag to move the layer or the selected pixels. Alt copies them, arrow keys nudge.': 'Glissez pour déplacer le calque ou les pixels sélectionnés. Alt les copie, les flèches les décalent.',
        'Shift adds, Alt subtracts, both intersect. Drag inside a selection to move it.': 'Maj ajoute, Alt soustrait, les deux croisent. Glissez dans une sélection pour la déplacer.',
        'Quick mask: paint to mask, hold Alt to unmask, Q to finish.': 'Masque rapide : peignez pour masquer, Alt pour démasquer, Q pour terminer.',
        // Free Transform, Select and Mask, Color Range, saved selections, object selection, pen
        'Free transform': 'Transformation manuelle', 'Transform selection': 'Transformer la sélection', 'Width (%)': 'Largeur (%)',
        'Height (%)': 'Hauteur (%)', 'Angle (°)': 'Angle (°)', 'Flip horizontal': 'Symétrie horizontale', 'Flip vertical': 'Symétrie verticale',
        'Rotate left': 'Pivoter à gauche', 'Rotate right': 'Pivoter à droite', 'Apply': 'Appliquer', 'Enter': 'Entrée', 'Esc': 'Échap',
        'Drag the handles to resize and outside the box to rotate. Shift frees the proportions, Alt resizes from the center.':
            'Glissez les poignées pour redimensionner, hors du cadre pour pivoter. Maj libère les proportions, Alt redimensionne depuis le centre.',
        'Select and Mask': 'Sélectionner et masquer', 'Select and Mask…': 'Sélectionner et masquer…',
        'Refine the edge of the selection. Refine hair finds single hairs with the Vision service.':
            'Affinez le contour de la sélection. « Affiner les cheveux » trouve chaque cheveu avec le service Vision.',
        'View': 'Affichage', 'Overlay': 'Incrustation', 'Outline': 'Contour', 'On black': 'Sur noir', 'On white': 'Sur blanc',
        'Black and white': 'Noir et blanc', 'Edge radius': 'Rayon du contour', 'Shift edge': 'Décaler le contour',
        'Refine hair (AI)': 'Affiner les cheveux (IA)', 'Refine hair': 'Affiner les cheveux', 'Output to': 'Sortie vers', 'New layer': 'Nouveau calque',
        'Select and Mask was closed in the meantime': '« Sélectionner et masquer » a été fermé entre-temps', 'No mask returned': 'Aucun masque reçu',
        'Color range': 'Plage de couleurs', 'Color range…': 'Plage de couleurs…', 'Sampled colors': 'Échantillons',
        'Midtones': 'Tons moyens', 'Fuzziness': 'Tolérance',
        'Click a color in the photo. Shift-click adds a color, Alt-click takes one away.':
            'Cliquez une couleur dans la photo. Maj-clic en ajoute une, Alt-clic en retire une.',
        'No color was chosen, so nothing changed': 'Aucune couleur choisie : rien n’a changé',
        'Save selection': 'Enregistrer la sélection', 'Save selection…': 'Enregistrer la sélection…',
        'Load selection': 'Charger une sélection', 'Load selection…': 'Charger une sélection…', 'Name': 'Nom', 'Operation': 'Opération',
        'Saved selections and paths': 'Sélections et tracés enregistrés', 'Delete selection': 'Supprimer la sélection', 'Delete path': 'Supprimer le tracé',
        'Load this selection (Shift adds, Alt subtracts)': 'Charger cette sélection (Maj ajoute, Alt soustrait)',
        'Edit this path with the pen': 'Modifier ce tracé avec la plume',
        'Object': 'Objet', 'Object selection': 'Sélection d’objet', 'Find objects': 'Trouver les objets',
        'Click an object, or drag a box around it.': 'Cliquez un objet, ou tracez un cadre autour.', 'no object was found there': 'aucun objet trouvé à cet endroit',
        'Pen': 'Plume', 'Path': 'Tracé', 'New path': 'Nouveau tracé', 'Make selection': 'Créer une sélection', 'Close path': 'Fermer le tracé',
        'Click for corners, drag for curves, click the first point to close. Ctrl moves points, Alt converts them.':
            'Cliquez pour un angle, glissez pour une courbe, cliquez le premier point pour fermer. Ctrl déplace les points, Alt les convertit.',
        'Edit path': 'Modifier le tracé', 'Add anchor': 'Ajouter un point', 'Delete anchor': 'Supprimer un point',
        'Stroke path': 'Contour du tracé', 'Stroke path…': 'Contour du tracé…', 'Fill path': 'Remplir le tracé',
        'Path from selection': 'Tracé d’après la sélection', 'Path from selection…': 'Tracé d’après la sélection…',
        'Selection from path': 'Sélection d’après le tracé', 'Tolerance (px)': 'Tolérance (px)', 'Draw a path with the pen first': 'Dessinez d’abord un tracé avec la plume',
        'The selection is too small or too soft for a path': 'La sélection est trop petite ou trop floue pour un tracé',
        // What the detector can name
        'person': 'personne', 'bicycle': 'vélo', 'car': 'voiture', 'motorcycle': 'moto', 'airplane': 'avion', 'bus': 'autobus', 'train': 'train',
        'truck': 'camion', 'boat': 'bateau', 'traffic light': 'feu de circulation', 'fire hydrant': 'borne d’incendie', 'stop sign': 'panneau d’arrêt',
        'parking meter': 'parcomètre', 'bench': 'banc', 'bird': 'oiseau', 'cat': 'chat', 'dog': 'chien', 'horse': 'cheval', 'sheep': 'mouton', 'cow': 'vache',
        'elephant': 'éléphant', 'bear': 'ours', 'zebra': 'zèbre', 'giraffe': 'girafe', 'backpack': 'sac à dos', 'umbrella': 'parapluie',
        'handbag': 'sac à main', 'tie': 'cravate', 'suitcase': 'valise', 'frisbee': 'frisbee', 'skis': 'skis', 'snowboard': 'planche à neige',
        'sports ball': 'ballon', 'kite': 'cerf-volant', 'baseball bat': 'bâton de baseball', 'baseball glove': 'gant de baseball',
        'skateboard': 'planche à roulettes', 'surfboard': 'planche de surf', 'tennis racket': 'raquette de tennis', 'bottle': 'bouteille',
        'wine glass': 'verre à vin', 'cup': 'tasse', 'fork': 'fourchette', 'knife': 'couteau', 'spoon': 'cuillère', 'bowl': 'bol', 'banana': 'banane',
        'apple': 'pomme', 'sandwich': 'sandwich', 'orange': 'orange', 'broccoli': 'brocoli', 'carrot': 'carotte', 'hot dog': 'hot-dog', 'pizza': 'pizza',
        'donut': 'beigne', 'cake': 'gâteau', 'chair': 'chaise', 'couch': 'canapé', 'potted plant': 'plante en pot', 'bed': 'lit',
        'dining table': 'table', 'toilet': 'toilette', 'tv': 'télé', 'laptop': 'ordinateur portable', 'mouse': 'souris', 'remote': 'télécommande',
        'keyboard': 'clavier', 'cell phone': 'cellulaire', 'microwave': 'micro-ondes', 'oven': 'four', 'toaster': 'grille-pain', 'sink': 'évier',
        'refrigerator': 'réfrigérateur', 'book': 'livre', 'clock': 'horloge', 'vase': 'vase', 'scissors': 'ciseaux', 'teddy bear': 'ourson en peluche',
        'hair drier': 'sèche-cheveux', 'toothbrush': 'brosse à dents',
    };
    const textState = new WeakMap();
    const attributeState = new WeakMap();
    let locale = 'en';

    function translate(value) {
        if (locale !== 'qc') return value;
        const fixed = qc[value];
        if (fixed) return fixed;
        const selected = /^(\d+) selected$/.exec(value);
        if (selected) return `${selected[1]} sélectionné(s)`;
        const recognized = /^Recognized: (.+?)(?: \+ (\d+) unknown)?$/.exec(value);
        if (recognized) return `Reconnu : ${recognized[1]}${recognized[2] ? ` + ${recognized[2]} inconnu(s)` : ''}`;
        const nobody = /^(\d+) faces, nobody known in this gallery\.$/.exec(value);
        if (nobody) return `${nobody[1]} visage(s), personne de connu dans cette galerie.`;
        const shortcut = /^(.+?) \(([^)]+)\)$/.exec(value);
        if (shortcut && qc[shortcut[1]]) return `${qc[shortcut[1]]} (${shortcut[2]})`;
        const deleteAlbum = /^Delete album "(.+)"\? Photos remain on disk\.$/.exec(value);
        if (deleteAlbum) return `Supprimer l’album « ${deleteAlbum[1]} »? Les photos restent sur le disque.`;
        const deletePhotos = /^Send (\d+) photos? to the Recycle Bin\?$/.exec(value);
        if (deletePhotos) return `Envoyer ${deletePhotos[1]} photo(s) à la corbeille?`;
        const renamePerson = /^Rename (.+):$/.exec(value);
        if (renamePerson) return `Renommer ${renamePerson[1]} :`;
        const sentTo = /^Sent to KFC: not (.+)$/.exec(value);
        if (sentTo) return `Envoyé à KFC : pas ${sentTo[1]}`;
        const remove = /^Delete (.+)$/.exec(value);
        if (remove) return `Supprimer ${remove[1]}`;
        const job = /^(.+?) (done|cancelled|failed: (.*))$/.exec(value);
        if (job && qc[job[1]]) {
            const outcome = job[2] === 'done' ? 'terminé' : job[2] === 'cancelled' ? 'annulé' : `échec : ${translate(job[3])}`;
            return `${qc[job[1]]} : ${outcome}`;
        }
        const prefixes = [
            ['People unavailable: ', 'Personnes indisponibles : '],
            ['Photo details unavailable: ', 'Détails de la photo indisponibles : '],
            ['Recognition failed: ', 'Échec de la reconnaissance : '],
            ['Could not load photos (', 'Impossible de charger les photos ('],
            ['The photos\' dates are not read yet in vault-raggae', 'Les dates des photos ne sont pas encore lues dans vault-raggae'],
            ['Could not load dates (', 'Impossible de charger les dates ('],
            ['Could not scan folders: ', 'Impossible de parcourir les dossiers : '],
            ['Gallery mapping unavailable: ', 'Correspondance de galerie indisponible : '],
            ['People unavailable (', 'Personnes indisponibles ('],
            ['Could not file it: ', 'Impossible d’envoyer la correction : '],
            ['Rename failed: ', 'Échec du renommage : '],
            ['Failed to load image: ', 'Impossible de charger l’image : '],
            ['Could not load installed fonts: ', 'Impossible de charger les polices installées : '],
            ['Could not save settings: ', 'Impossible d’enregistrer les paramètres : '],
            ['Saved copy: ', 'Copie enregistrée : '],
            ['Save failed: ', 'Échec de l’enregistrement : '],
            ['Paste failed: ', 'Échec du collage : '],
            ['Clipboard failed: ', 'Échec du presse-papiers : '],
        ];
        for (const [source, target] of prefixes) if (value.startsWith(source)) return target + value.slice(source.length);
        return value;
    }

    function skip(element) {
        if (!element || element.closest('script, style, [data-no-i18n], .pl-person__name, .pl-info__name, .pl-info__person > span, .iv-filename, .iv-face:not(.is-unknown), #font-select')) return true;
        if (element.id === 'pl-title' && ['person', 'album', 'folder'].includes(window.photosLibraryState?.view)) return true;
        const side = element.closest('.pl-side__item');
        return !!side && !['library', 'places', 'people', 'hidden'].includes(side.dataset.key);
    }

    function visit(node) {
        if (node.nodeType === Node.TEXT_NODE) {
            if (skip(node.parentElement) || !node.nodeValue.trim()) return;
            const previous = textState.get(node);
            const original = previous && node.nodeValue === previous.rendered ? previous.original : node.nodeValue;
            const trimmed = original.trim();
            const rendered = original.replace(trimmed, translate(trimmed));
            textState.set(node, { original, rendered });
            if (node.nodeValue !== rendered) node.nodeValue = rendered;
        } else if (node.nodeType === Node.ELEMENT_NODE && !skip(node)) {
            for (const name of ['title', 'placeholder', 'aria-label']) {
                if (!node.hasAttribute(name) || node.classList.contains('pl-tile')) continue;
                let values = attributeState.get(node);
                if (!values) { values = {}; attributeState.set(node, values); }
                const current = node.getAttribute(name);
                const previous = values[name];
                const original = previous && current === previous.rendered ? previous.original : current;
                const rendered = translate(original);
                values[name] = { original, rendered };
                if (current !== rendered) node.setAttribute(name, rendered);
            }
            node.childNodes.forEach(visit);
        }
    }

    window.setLanguage = value => {
        locale = value === 'qc' ? 'qc' : 'en';
        document.documentElement.lang = locale === 'qc' ? 'fr-CA' : 'en';
        document.querySelectorAll('[data-lang]').forEach(button => {
            button.classList.toggle('is-on', button.dataset.lang === locale);
            button.setAttribute('aria-checked', String(button.dataset.lang === locale));
        });
        visit(document.body);
    };
    window.photoLocale = () => locale === 'qc' ? 'fr-CA' : 'en-CA';
    document.addEventListener('DOMContentLoaded', () => {
        new MutationObserver(records => records.forEach(record => {
            if (record.type === 'characterData') visit(record.target);
            else record.addedNodes.forEach(visit);
        })).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
})();
