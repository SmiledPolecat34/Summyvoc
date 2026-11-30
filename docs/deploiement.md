# Déploiement : Render + Neon + Groq (+ Notion)

Coût visé : **0 €/mois**. Les limites ci-dessous ont été relevées le 28/11/2026 ; elles changent, **vérifiez-les** avant de vous engager.

## 1. Neon (PostgreSQL)

1. Créez un compte sur <https://neon.com> (e-mail ou GitHub) puis un projet, région **Europe (Frankfurt)** de préférence.
2. Dans *Connect*, copiez deux chaînes de connexion :
   - **Pooled** (hôte contenant `-pooler`) → `DATABASE_URL`
   - **Direct** (désactivez « Connection pooling ») → `DIRECT_URL` (utilisée par `prisma migrate deploy`)
3. Limites du plan Free (source : FAQ Neon) : ≈1 Go de stockage et 100 CU-heures de calcul par mois et par projet ; la base **se met en veille après 5 minutes** d’inactivité (première requête = quelques centaines de ms de démarrage à froid).

## 2. Groq

1. Compte sur <https://console.groq.com> → *API Keys* → *Create API Key* → `GROQ_API_KEY`.
2. Limites gratuites courantes (sources secondaires, **à vérifier** dans <https://console.groq.com/docs/rate-limits>) : Whisper ≈ 20 requêtes/min, 2 000 requêtes/jour, 7 200 s d’audio/heure et 28 800 s/jour. À 10 min par tranche, une heure d’audio consomme l’intégralité du quota horaire : **deux utilisateurs qui transcrivent en même temps se ralentiront** (les 429 sont gérés par backoff, pas contournés).
3. **Plus de quota : rotation de clés.** Renseignez `GROQ_API_KEYS=gsk_aaa,gsk_bbb,gsk_ccc` : chaque clé a ses propres quotas côté Groq, l’app répartit les appels entre elles, passe à la suivante quand une est saturée (429) ou refusée (401) et affiche le quota total (limite × nombre de clés) dans le tableau de bord. Vérifiez que les conditions d’utilisation de Groq autorisent votre usage (plusieurs comptes gratuits peuvent être restreints) ; le plan payant reste l’option la plus sûre.
4. Les modèles sont configurables (`GROQ_TRANSCRIPTION_MODEL`, `GROQ_GENERATION_MODEL`). Vérifiez leur disponibilité dans la console ; changez la variable si un modèle est retiré.

## 3. Notion (optionnel)

1. <https://www.notion.so/profile/integrations> → *New integration* → type **Public**.
2. *Redirect URI* : `https://<votre-app>.onrender.com/api/integrations/notion/callback` (en local : `http://localhost:5173/api/integrations/notion/callback`).
3. Copiez *OAuth client ID* → `NOTION_CLIENT_ID` et *OAuth client secret* → `NOTION_CLIENT_SECRET` ; l’URI de redirection est déduite automatiquement de l’adresse du site (aucune variable à régler ; `NOTION_REDIRECT_URI` n’est utile que pour la forcer).
4. Une intégration publique peut exiger des champs d’organisation (nom, lien de confidentialité…) dans la fiche Notion. Chaque utilisateur Summyvoc clique ensuite sur « Connecter Notion », choisit les pages partagées, puis sélectionne la destination dans *Intégrations*.

## 3 bis. E-mail des signalements (optionnel, Resend)

Les messages de la rubrique « Signaler un problème » arrivent dans Administration et, si l’e-mail est configuré, dans votre boîte.

1. Compte gratuit sur <https://resend.com>, créé **avec l’adresse qui doit recevoir les messages**.
2. *API Keys* → *Create API Key* (droit « Sending access ») → copiez la clé `re_…` (elle ne s’affiche qu’une fois).
3. Sur Render → *Environment* : `RESEND_API_KEY` = la clé, `REPORT_TO_EMAIL` = **la même adresse que le compte Resend**.
4. Redéployez. Dans *Administration* → « Service e-mail » : l’état passe à *Configuré* ; cliquez sur *Envoyer un e-mail de test*, puis sur *Renvoyer l’e-mail* pour les signalements restés en attente.

Sans domaine vérifié, Resend n’autorise que l’expéditeur `onboarding@resend.dev` et seulement vers l’adresse du compte : c’est suffisant pour recevoir les signalements. Pour envoyer vers une autre adresse, vérifiez un domaine dans Resend et changez `REPORT_FROM_EMAIL`. L’adresse du destinataire n’est jamais affichée aux utilisateurs (masquée aussi pour l’administrateur).

## 4. Render

1. Compte sur <https://render.com>, connectez GitHub.
2. *New → Blueprint*, choisissez ce dépôt et la branche à déployer : Render lit `render.yaml` (service **Web Service Docker, plan Free**).
3. Renseignez les variables demandées (voir tableau). Générez `ENCRYPTION_KEY` :
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
4. Déployez. Au démarrage le conteneur exécute `prisma migrate deploy` (via `DIRECT_URL`) puis lance le serveur. Santé : `/health`.
5. `APP_URL` doit être l’URL publique exacte (HTTPS) : elle sert au contrôle d’origine (CSRF) et aux redirections OAuth.
6. Premier administrateur : au premier démarrage, si aucun administrateur n’existe, il est créé depuis `ADMIN_EMAIL`/`ADMIN_PASSWORD` (12 caractères minimum). Connectez-vous, **changez le mot de passe**, puis supprimez `ADMIN_PASSWORD` des variables Render. Créez ensuite les autres comptes dans *Administration* ; chacun devra changer son mot de passe temporaire.

### Déploiement continu (CD) : seulement quand tout est au vert

Le pipeline `.github/workflows/ci.yml` vérifie à chaque push et pull request : lint, types, build, tests backend et frontend (avec couverture),
tests de bout en bout dans un vrai navigateur, build **et démarrage réel** de l'image Docker (migrations + `/health`), audit des dépendances.
Deux façons de ne déployer que du code vérifié (choisir **une seule**) :

1. **Recommandé, sans configuration GitHub** : dans Render → votre service → *Settings* → *Build & Deploy* → **Auto-Deploy : « After CI checks pass »**.
   Render attend que les vérifications GitHub de la branche `main` soient vertes avant de déployer (`autoDeployTrigger: checksPass` dans `render.yaml`).
2. **Déclenchement par le pipeline** : Render → *Settings* → *Deploy Hook* (copier l'URL) ; GitHub → *Settings* → *Secrets and variables* → *Actions* :
   secret `RENDER_DEPLOY_HOOK` (l'URL du hook), variables `RENDER_DEPLOY_VIA_HOOK=true` et `APP_URL=https://<votre-app>.onrender.com`.
   Dans Render, mettre alors *Auto-Deploy* sur **Off**. Le job `deploy` déclenche le hook, puis attend que `/health` renvoie le **commit déployé** :
   le pipeline échoue si la nouvelle version n'est pas en ligne au bout de 10 minutes.

Protégez aussi la branche `main` (GitHub → *Settings* → *Branches* → règle : « Require status checks to pass » avec `Lint, types, build, tests`,
`Tests de bout en bout (navigateur)` et `Image Docker (build + démarrage réel)`).

### Limites de Render Free à connaître

- Mise en veille après 15 min sans trafic ; réveil jusqu’à ~1 min. Tant qu’un traitement est en file, en cours ou en pause quota, l’instance s’appelle elle-même toutes les 10 min (`RENDER_EXTERNAL_URL`, fournie par Render) pour ne pas s’endormir : sans cela, une pause quota d’une heure efface l’audio temporaire.
- Système de fichiers **éphémère** : l’audio temporaire est perdu à chaque redémarrage/déploiement, **sauf si le stockage durable R2 est configuré** (variables `R2_*`, voir [stockage-r2.md](stockage-r2.md)) : l’audio est alors restauré automatiquement. L’enregistrement passe alors en « En attente du fichier » (pas en échec définitif) ; en renvoyant le même fichier (même durée et même taille), la transcription reprend à la suite des morceaux déjà transcrits.
- RAM limitée (512 Mo annoncés dans la documentation courante — non confirmé par mes recherches) : c’est pourquoi `MAX_CONCURRENT_JOBS=1` et `NODE_OPTIONS=--max-old-space-size=384` sont définis, et FFmpeg traite les fichiers en flux.
- 750 h d’instance gratuites par mois et par espace de travail.
- Render ne compte comme activité que le **trafic entrant** : un traitement en arrière-plan ne maintient pas le service éveillé. Tant que la page de suivi reste ouverte, son interrogation régulière suffit ; si vous fermez l’onglet, le service peut se mettre en veille après 15 min et interrompre un très long traitement (l’enregistrement passe alors en *Échec* et peut être réimporté).

### Variables d’environnement

| Variable | Obligatoire | Rôle |
|---|---|---|
| `NODE_ENV` | oui | `production` |
| `PORT` | non | 3000 (Render fournit la sienne) |
| `APP_URL` | oui | URL publique HTTPS |
| `DATABASE_URL` | oui | Neon, chaîne *pooled* |
| `DIRECT_URL` | oui | Neon, chaîne *directe* (migrations) |
| `SESSION_SECRET` | oui | ≥ 32 caractères (généré par Render) |
| `ENCRYPTION_KEY` | oui | 64 caractères hexadécimaux (jetons OAuth) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | 1er démarrage | Création du premier administrateur |
| `GROQ_API_KEYS` | non | Plusieurs clés Groq séparées par des virgules : rotation circulaire, bascule automatique si une clé est saturée ou refusée, quota total = somme des clés. S’ajoute à `GROQ_API_KEY` ; ne jamais committer ni partager les clés |
| `GROQ_API_KEY` | pour l’IA | Sans elle, l’app démarre mais les traitements IA répondent 503 |
| `GROQ_TRANSCRIPTION_MODEL` | non | défaut `whisper-large-v3-turbo` |
| `GROQ_GENERATION_MODEL` | non | défaut `openai/gpt-oss-120b` |
| `NOTION_CLIENT_ID/SECRET/REDIRECT_URI` | pour Notion | Sinon Notion est affiché « non configuré » |
| `MAX_UPLOAD_SIZE_MB` | non | défaut 200 (100 dans `render.yaml`) |
| `MAX_CONCURRENT_JOBS` | non | défaut 2 (1 dans `render.yaml`) |
| `DEFAULT_DAILY_AUDIO_MINUTES`, `DEFAULT_DAILY_LLM_REQUESTS` | non | Limites par utilisateur (modifiables par l’admin) |
| `DEFAULT_STORAGE_MB` | non | Stockage par utilisateur en Mo (défaut 100, modifiable par l’admin). Neon gratuit = 512 Mo au total |
| `RESEND_API_KEY`, `REPORT_TO_EMAIL` | non | Signalements des utilisateurs envoyés par e-mail (clé API Resend gratuite). Sans elles, les signalements sont quand même enregistrés et visibles dans Administration. `REPORT_FROM_EMAIL` : expéditeur (défaut `onboarding@resend.dev`, qui ne peut écrire qu’à l’adresse du compte Resend) |
| `GROQ_BASE_URL` | non | **Tests uniquement** |
| `FFMPEG_PATH`, `TMP_DIR` | non | Définis par le Dockerfile |

### Coûts

Render Free + Neon Free + Groq Free + GitHub Actions (dépôt public ou quota gratuit) = **0 €**, tant que les quotas ci-dessus suffisent. Ce qui peut casser la gratuité totale : le quota horaire de Whisper (usage intensif à plusieurs), les 100 CU-heures Neon (un service qui interroge la base toute la journée), la mise en veille de Render (latence, pas de coût). Aucun service payant n’est requis.

### Lancer la même image en local

```powershell
docker compose --profile app up --build
```
(nécessite un `.env` à la racine avec les secrets ; le Dockerfile n’a pas pu être construit dans l’environnement de développement de cette V2 — voir [tests-et-limites](tests-et-limites.md) ; le job `docker` de la CI le construit.)
