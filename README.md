# Summyvoc

Plateforme **privée** de transcription et de synthèse de conversations, pour 4 à 5 utilisateurs : enregistrement ou import audio/vidéo, transcription Whisper (Groq), comptes rendus, fiches de révision, quiz, flashcards, chat avec citations, recherche globale, exports et Notion.

> V2. L’ancien prototype (clés Groq exposées dans le navigateur, Web Speech API) est conservé dans [`legacy/`](legacy) pour mémoire. Voir [docs/architecture.md](docs/architecture.md#analyse-du-dépôt-existant) pour l’analyse.

## Fonctionnalités

| Domaine | Statut |
|---|---|
| Comptes privés, rôles ADMIN/USER, Argon2id, sessions en cookie HttpOnly, verrouillage après 5 échecs, CSRF | Implémenté, testé |
| Administration : création, (dés)activation, réinitialisation, suppression, limites, consommation (sans accès au contenu) | Implémenté, testé |
| Capture : micro, audio système, onglet, micro + système (Chrome/Edge, Windows 11), niveau, forme d’onde, pause, test audio, sauvegarde progressive | Implémenté ; **non validé sur de vrais périphériques** (voir [docs/audio-et-integrations.md](docs/audio-et-integrations.md)) |
| Import WAV/MP3/M4A/AAC/OGG/FLAC/WebM/MP4/MOV, extraction audio FFmpeg, découpage par 10 min, nettoyage | Implémenté, testé (vrai FFmpeg) |
| Transcription Groq Whisper, segments horodatés, détection de langue, correction manuelle, recherche, reprise sur erreur | Implémenté ; Groq **simulé** dans les tests |
| Comptes rendus (11 types), langue/longueur/ton/instructions, éditeur riche, versions, restauration, comparaison, régénération d’une section, protection des modifications manuelles | Implémenté, testé (IA simulée) |
| Fiches de révision (3 niveaux) | Implémenté (IA simulée en test) |
| Quiz (5 types), correction serveur, historique, notions faibles, refaire les ratées ; flashcards (Leitner) | Implémenté, testé |
| Chat IA (un ou plusieurs enregistrements), streaming SSE, citations `[S1]` cliquables, RAG léger PostgreSQL FTS, historique | Implémenté, testé (IA simulée) |
| Recherche globale (Ctrl+K), insensible aux accents/casse, extraits surlignés, filtres, tri | Implémenté, testé |
| Exports PDF, DOCX, Markdown, TXT, SRT + options | Implémenté, testé |
| Notion OAuth 2.0, export manuel/auto, mise à jour sans doublon, jetons chiffrés AES-256-GCM | Implémenté ; **API Notion simulée**, jamais validée avec un vrai compte |
| NotebookLM | **Pas d’API pour les comptes personnels** : export manuel guidé, aucune fausse connexion |
| Diarisation des intervenants | **Non fournie** (Whisper seul ne sait pas la faire) |

## Lancement local

Prérequis : Node 22+, PostgreSQL (Docker **ou** le script intégré), FFmpeg (fourni par `@ffmpeg-installer/ffmpeg` en développement).

```powershell
npm install
Copy-Item .env.example backend\.env      # puis renseigner SESSION_SECRET, ENCRYPTION_KEY, ADMIN_*, GROQ_API_KEY
```

Générer les secrets :

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Base de données (au choix) :

```powershell
docker compose up -d db                  # PostgreSQL 17 sur le port 5432
```
```powershell
node backend/scripts/dev-db.mjs 54330    # PostgreSQL embarqué (sans Docker) ; adapter DATABASE_URL en conséquence
```

Puis :

```powershell
npm run db:migrate                       # applique les migrations Prisma
npm run dev                              # API :3000 + Vite :5173 (proxy /api)
```

Ouvrir <http://localhost:5173> et se connecter avec `ADMIN_EMAIL` / `ADMIN_PASSWORD` (créé au premier démarrage uniquement s’il n’existe aucun administrateur).

## Qualité

```powershell
npm run lint ; npm run typecheck ; npm test ; npm run build
npx playwright test                      # e2e (Edge installé ; E2E_CHANNEL=chromium en CI)
```

Détails de ce qui est réel ou simulé : [docs/tests-et-limites.md](docs/tests-et-limites.md).

## Déploiement

Render (Docker, plan Free) + Neon (PostgreSQL) + Groq : guide pas à pas dans [docs/deploiement.md](docs/deploiement.md). Le `render.yaml` et le `Dockerfile` sont à la racine.

## Variables d’environnement

Voir [.env.example](.env.example) et [docs/deploiement.md](docs/deploiement.md#variables-denvironnement). Aucune clé n’est jamais exposée au navigateur ; aucun identifiant par défaut n’existe.

## Structure

```
backend/        Express + Prisma + modules (auth, recordings, transcription, documents, quizzes, chat, search, exports, integrations, jobs, admin)
frontend/       React + Vite + Tailwind (features/ par domaine)
packages/shared Schémas Zod et utilitaires partagés
tests/e2e/      Playwright (+ faux serveur Groq)
docs/           Architecture, déploiement, audio, limites
```
