# Stockage durable de l'audio (Cloudflare R2)

Sur Render Free, le disque est **éphémère** : un redémarrage, un déploiement ou une mise en veille efface l'audio
temporaire, parfois avant la fin de la transcription (par exemple pendant une pause de quota d'une heure). Avec R2,
l'audio est copié dans un stockage externe dès le début du traitement et récupéré automatiquement si le disque a été vidé.

## Ce qui est stocké, et pendant combien de temps

| Quoi | Quand | Disparaît |
|---|---|---|
| Le fichier importé (`recordings/<id>/source.*`) | Au début du traitement | Dès la fin de la transcription, ou à la suppression de l'enregistrement |
| Les segments d'un enregistrement en direct (`recordings/<id>/chunks/*`) | À chaque segment reçu | Idem. Un enregistrement interrompu par un redémarrage est reconstitué depuis ces segments |
| La copie complète d'un direct (`recordings/<id>/live.webm`) | Au début de la transcription | Idem |

L'audio n'est donc jamais conservé durablement. Un simple filet de sécurité : si R2 est indisponible, le traitement continue
sur le disque local (un avertissement est journalisé), comme avant.

## Suppression automatique

- **Fin de transcription** : la copie cloud est supprimée immédiatement (elle ne sert plus à rien).
- **Fichier inutilisable** (illisible, sans piste audio, trop gros) : supprimée dès l'échec, relancer ne servirait à rien.
- **Suppression d'un enregistrement** ou **remplacement du fichier** : supprimée aussitôt.
- **Ménage** (au démarrage puis toutes les heures, `cloud.ts`) : copies d'enregistrements supprimés ou terminés, échecs abandonnés depuis 3 jours, enregistrements ou envois jamais finalisés depuis 24 h. Un traitement en cours (y compris en pause quota) n'est jamais touché.
- **Règle de cycle de vie du bucket** (voir ci-dessous) : filet de sécurité supplémentaire à 7 jours.

## Visibilité et limites (éviter tout surcoût)

La page **Stockage** du site affiche à chaque utilisateur sa section **Stockage cloud** : les fichiers audio qui restent
dans R2 (en attente du fichier, échec, non terminé), leur taille, une jauge, et un bouton **Supprimer** par fichier ou
**Tout libérer**. Supprimer la copie cloud ne supprime ni l'enregistrement ni sa transcription ; une transcription
interrompue ne pourra alors reprendre qu'en renvoyant le fichier. La copie d'un traitement en cours n'est jamais supprimable.

| Variable | Défaut | Effet |
|---|---|---|
| `R2_USER_LIMIT_MB` | 500 | Au-delà, **les nouveaux imports, envois et enregistrements de cet utilisateur sont bloqués** (erreur `CLOUD_FULL`) jusqu'à ce qu'il libère de la place. Alerte à 80 % |
| `R2_TOTAL_LIMIT_MB` | 9000 | Plafond du bucket entier (palier gratuit R2 : 10 Go). Au-delà, **les nouveaux imports de tous** sont refusés (erreur `CLOUD_SERVICE_FULL`, HTTP 503) pour ne jamais dépasser le gratuit |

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
