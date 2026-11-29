# Capture audio et intégrations

## Capture audio : ce qui est garanti, ce qui ne l’est pas

| Mode | Technique | Exigences |
|---|---|---|
| Microphone | `getUserMedia` (écho/bruit/gain activés) | Autorisation du micro |
| Audio système | `getDisplayMedia({video:true, audio})` ; la piste vidéo est **arrêtée immédiatement** | Chrome/Edge sur Windows, « Écran entier » + « Partager l’audio du système » |
| Onglet | idem | Chrome/Edge, choisir un onglet + « Partager l’audio de l’onglet » |
| Micro + système | les deux flux sont mélangés dans un `AudioContext` → `MediaStreamDestination` → `MediaRecorder` (WebM/Opus 64 kbit/s) | Casque recommandé |

Le code **vérifie** : contexte sécurisé (HTTPS/localhost), présence de `MediaRecorder` et `getDisplayMedia`, présence réelle d’une **piste audio** dans le flux partagé (sinon message explicite + conseil + alternative), type de surface partagée (`monitor`/`window`/`browser`), arrêt du partage en cours d’enregistrement (le micro continue ; l’avertissement est affiché), absence de signal pendant 8 s, perte de connexion (segments mis en attente et renvoyés, jamais abandonnés).

**Limites assumées**

- Teams Desktop : le son est capté via l’audio système de Windows (« Écran entier »). C’est la seule voie fiable dans un navigateur ; **le partage d’une fenêtre ne transmet pas le son sous Windows**. Sous macOS/Linux, Chrome ne fournit pas l’audio système (seulement celui d’un onglet). Firefox/Safari : non pris en charge.
- Avec des haut-parleurs, le micro recapte le son système (écho) : utilisez un casque (affiché dans l’interface).
- La transcription démarre **à la fin** de l’enregistrement (par tranches de 10 min, visibles au fur et à mesure) : ce n’est pas du temps réel mot à mot.
- Les segments sont stockés sur le disque éphémère du serveur pendant l’enregistrement ; si le serveur redémarre en pleine session, l’enregistrement devra être refait.
- L’extraction audio côté client des gros fichiers vidéo n’est **pas** implémentée : elle exigerait de charger le fichier en mémoire navigateur. L’extraction est faite par FFmpeg côté serveur, en flux.
- **Non validé** : aucune capture réelle (micro, partage d’écran) n’a pu être exercée dans l’environnement de développement automatisé. Le comportement des navigateurs est couvert par des tests unitaires avec des API simulées uniquement. À tester manuellement sous Windows 11 + Chrome/Edge avant usage réel.
- Compagnon desktop léger (évolution optionnelle) : non développé. Il ne serait utile que si la capture navigateur de Teams s’avérait insuffisante.

## Notion

OAuth 2.0 « public integration » : l’utilisateur autorise l’accès et choisit les pages partagées ; le jeton est chiffré (AES-256-GCM, `ENCRYPTION_KEY`) et ne quitte jamais le serveur. Export manuel ou automatique (à chaque génération de compte rendu/fiche). Une page existante est **mise à jour** (blocs remplacés), jamais dupliquée ; si elle a été supprimée dans Notion, elle est recréée. L’identifiant et l’URL sont enregistrés (`ExternalExport`) et affichés via « Ouvrir dans Notion ».

Gestion des limites : textes découpés en éléments ≤ 1 900 caractères, ajouts par lots de 90 blocs, appels espacés (~3 requêtes/s) et retry sur 429. Les listes imbriquées sont aplaties.

**Statut de validation** : testé uniquement contre une API Notion **simulée** (création, mise à jour sans doublon, chiffrement du jeton, état OAuth invalide). Aucun test avec un vrai espace Notion. Les valeurs « 100 blocs par requête » et « 3 requêtes/s » proviennent de la documentation Notion telle que je la connais et n’ont pas pu être revérifiées ici. Notion ne propose pas d’API pour déclencher Notion AI : non implémenté.

## NotebookLM

Vérification (documentation Google Cloud) : il existe une **API NotebookLM Enterprise** (création de carnets, ajout de sources) réservée à Google Cloud / Gemini Enterprise ; aucune API documentée n’existe pour les comptes personnels. Pas de scraping, pas de cookies Google, pas d’API privée. Summyvoc propose donc un **flux manuel honnête** : export PDF/Markdown/TXT, copie de la transcription, bouton « Ouvrir NotebookLM » et mode d’emploi. Aucune connexion n’est affichée. L’intégration Enterprise optionnelle n’est pas implémentée (elle nécessite un projet Google Cloud, OAuth et une licence payante) ; elle pourrait être ajoutée derrière une variable de configuration si vous disposez de cette édition.
