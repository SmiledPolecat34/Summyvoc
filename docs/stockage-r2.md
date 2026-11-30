# Stockage durable de l'audio (Cloudflare R2)

Sur Render Free, le disque est **éphémère** : un redémarrage, un déploiement ou une mise en veille efface l'audio
temporaire, parfois avant la fin de la transcription (par exemple pendant une pause de quota d'une heure). Avec R2,
l'audio est copié dans un stockage externe dès le début du traitement et récupéré automatiquement si le disque a été vidé.

## Ce qui est stocké, et pendant combien de temps

| Quoi | Quand | Disparaît |
|---|---|---|
| Le fichier importé (`recordings/<id>/source.*`) | Au début du traitement | **7 jours au plus après la transcription** (`AUDIO_RETENTION_DAYS`), ou plus tôt si l'utilisateur le supprime, ou avec l'enregistrement |
| Les segments d'un enregistrement en direct (`recordings/<id>/chunks/*`) | À chaque segment reçu | Dès la fin de la transcription (l'audio complet est alors conservé à leur place). Un enregistrement interrompu par un redémarrage est reconstitué depuis ces segments |
| La copie complète d'un direct (`recordings/<id>/live.webm`) | Au début de la transcription | Comme le fichier importé |

Après la transcription, l'audio reste **écoutable et téléchargeable** (fiche de l'enregistrement et page *Stockage*) jusqu'à
sa date de suppression automatique, affichée à l'utilisateur. Sans variables `R2_*`, l'audio est supprimé du serveur dès la fin
de la transcription, comme avant. La sauvegarde reste un filet de sécurité : si R2 est indisponible, le traitement continue sur
le disque local (un avertissement est journalisé).

## Téléchargement : aucun surcoût Cloudflare

Le bouton « Télécharger l'audio » redirige vers une **adresse R2 signée valable 2 minutes** : le fichier va de R2 au navigateur
sans passer par Render. Le transfert sortant (egress) de R2 est gratuit ; seule une lecture (opération de classe B, 10 millions
gratuits par mois) est comptée. Conserver l'audio ne coûte que son stockage, plafonné par les limites ci-dessous.

## Suppression automatique

- **Audio d'une transcription terminée** : conservé `AUDIO_RETENTION_DAYS` jours (7 au plus), puis supprimé par le ménage ci-dessous.
- **Suppression par l'utilisateur** : à tout moment, depuis la fiche de l'enregistrement (« Supprimer l'audio ») ou la page *Stockage*. La transcription est conservée.
- **Fichier inutilisable** (illisible, sans piste audio, trop gros) : supprimé dès l'échec, relancer ne servirait à rien.
- **Suppression d'un enregistrement** ou **remplacement du fichier** : supprimé aussitôt.
- **Ménage** (au démarrage puis toutes les heures, `cloud.ts`) : audio terminé depuis plus de 7 jours, copies d'enregistrements supprimés, échecs abandonnés depuis 3 jours, enregistrements ou envois jamais finalisés depuis 24 h. Un traitement en cours (y compris en pause quota) n'est jamais touché.
- **Règle de cycle de vie du bucket** (voir ci-dessous) : filet de sécurité à 7 jours, même si l'application ne tourne pas.

## Visibilité et limites (éviter tout surcoût)

La page **Stockage** du site affiche à chaque utilisateur sa section **Stockage cloud** : les fichiers audio conservés dans R2
(terminés, en attente du fichier, échec, non terminé), leur taille, leur date de suppression automatique, une jauge, un lien
**Télécharger**, et un bouton **Supprimer** par fichier ou **Tout libérer**. Supprimer la copie cloud ne supprime ni
l'enregistrement ni sa transcription ; une transcription interrompue ne pourra alors reprendre qu'en renvoyant le fichier.
La copie d'un traitement en cours n'est jamais supprimable.

L'audio conservé compte dans la limite de l'utilisateur : en l'atteignant, il doit supprimer des fichiers pour importer à nouveau.

| Variable | Défaut | Effet |
|---|---|---|
| `AUDIO_RETENTION_DAYS` | 7 (max 7) | Durée de conservation de l'audio après la transcription. Ne dépassez pas la règle de cycle de vie du bucket (7 jours) |
| `R2_USER_LIMIT_MB` | 500 | Au-delà, **les nouveaux imports, envois et enregistrements de cet utilisateur sont bloqués** (erreur `CLOUD_FULL`) jusqu'à ce qu'il libère de la place. Modifiable par personne (Administration → Limites). Alerte à 80 % |
| `R2_TOTAL_LIMIT_MB` | 9000 | Plafond du bucket entier (palier gratuit R2 : 10 Go de stockage). Au-delà, **les nouveaux imports de tous** sont refusés (erreur `CLOUD_SERVICE_FULL`, HTTP 503) pour ne jamais dépasser le gratuit |

## Mise en place (une fois, ~5 minutes)

1. **Cloudflare → R2 → Create bucket** (ex. `summyvoc-audio`). Le palier gratuit couvre 10 Go et un million d'écritures par mois.
2. **R2 → Manage API tokens → Create API token**, permission *Object Read & Write*, limitée à ce bucket. Notez l'*Access Key ID* et le *Secret Access Key* (affichés une seule fois), ainsi que l'*Account ID* (barre latérale de R2).
3. **Règle de cycle de vie (recommandé)** : sur le bucket, *Settings → Object lifecycle rules → Add rule*, préfixe `recordings/`, suppression après 7 jours. Cela efface les éventuels restes d'un traitement jamais terminé.
4. **Render → Summyvoc → Environment** : ajoutez
   - `R2_ACCOUNT_ID`
   - `R2_ACCESS_KEY_ID`
   - `R2_SECRET_ACCESS_KEY`
   - `R2_BUCKET`

   puis redéployez. Aucun code à modifier.

Sans ces variables, rien ne change : l'application fonctionne avec le disque local uniquement.

## Vérifier

Après un import, les journaux contiennent `Sauvegarde de l'audio` (étape visible dans le suivi du traitement). Pour tester la
reprise : lancez une longue transcription, redéployez le service pendant qu'elle tourne, puis regardez les journaux :
`audio restauré depuis le stockage durable`, et la transcription se poursuit sans « réimporter ».

## Limites

- Un fichier **non encore sauvegardé** (envoi par morceaux pas terminé, ou direct dont le tout premier segment n'est pas arrivé) reste perdu en cas de redémarrage : la sauvegarde commence à la fin de l'envoi ou à la réception du premier segment.
- Les erreurs R2 (réseau, droits) n'interrompent jamais un traitement ; cherchez `object storage:` dans les journaux.
