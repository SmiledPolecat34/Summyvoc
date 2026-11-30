# Architecture et décisions

## Analyse du dépôt existant

Le dépôt d’origine (`summyvoc--template`, désormais [`legacy/`](../legacy)) était une SPA Vite + React 19 en JavaScript d’environ 300 lignes :

- transcription par **Web Speech API** (Chrome uniquement, qualité variable, pas d’horodatage, pas de reprise) ;
- résumé par `fetch` direct vers Groq (`llama-3.1-8b-instant`) depuis le navigateur ;
- aucune persistance, aucune authentification, aucun test, aucune API.

**Problèmes de sécurité identifiés**

| Problème | Gravité | Traitement en V2 |
|---|---|---|
| Jusqu’à 30 clés Groq lues via `import.meta.env.VITE_GROQ_API_KEY_*` : toute variable `VITE_` est **incluse dans le bundle JS public** | Critique | Aucune clé côté client ; toutes les requêtes IA passent par le serveur |
| Rotation de clés pour contourner les limites 429 | Conditions d’utilisation | Supprimée : une clé, retries avec backoff, quotas par utilisateur |
| Contenu de la transcription injecté tel quel dans le prompt | Moyenne | Contenu balisé `<transcript>` et déclaré non fiable dans chaque prompt système |
| Pas d’authentification | Critique si publié | Comptes privés, sessions, rôles |

**Réutilisé** : idée de découpage en segments (`chunker.js`), format de sortie structuré. **Refactorisé** : tout le reste. Le prototype n’est pas supprimé (historique Git + `legacy/`).

## Choix techniques

| Sujet | Décision | Raison |
|---|---|---|
| Structure | Monolithe modulaire, npm workspaces | 5 utilisateurs : un seul service Render, déploiement simple |
| Prisma | **6.19** (stable) | La v7/8 est en pré-version et change la configuration |
| TypeScript | 5.9 strict + `noUncheckedIndexedAccess` | L’écosystème (typescript-eslint, tsup) n’est pas encore prêt pour TS 7 |
| Sessions | Table `Session` (jeton aléatoire, **haché HMAC** en base), cookie HttpOnly/Secure/SameSite=Lax, expiration glissante 7 j | Révocables côté serveur (désactivation, changement de mot de passe), pas de JWT à invalider |
| CSRF | SameSite=Lax + en-tête obligatoire `X-Requested-With` + contrôle `Origin` | Sans CORS, un site tiers ne peut pas poser cet en-tête |
| Mots de passe | Argon2id | Demandé ; vérification factice pour un e-mail inconnu (pas d’énumération par le temps) |
| File de jobs | Table `ProcessingJob` + `FOR UPDATE SKIP LOCKED`, concurrence `MAX_CONCURRENT_JOBS`, backoff exponentiel | Pas de Redis ; survit aux redémarrages |
| Reprise | Au démarrage les jobs `RUNNING` repassent en file ; la transcription reprend à la dernière tranche enregistrée **si le fichier existe encore**, sinon l’enregistrement passe en « En attente du fichier » (`needsReimport`) ; le même fichier renvoyé (durée + taille identiques) relance la transcription à la suite des segments conservés, un autre fichier repart de zéro | Le disque Render Free est éphémère : on ne prétend pas pouvoir reprendre sans le fichier. Un auto-ping (`keepalive.ts`) évite la veille tant que des jobs sont en attente |
| Transcription | FFmpeg → mono 16 kHz MP3 32 kbit/s, tranches de 10 min (≈2,4 Mo), `whisper-large-v3-turbo` | Reste très en dessous des limites de taille ; ≈14 Mo/heure |
| Horodatages | Chaque tranche est rebasée sur `index × 600 s` | Dérive < 0,05 s/tranche (trames MP3) |
| IA | `openai/gpt-oss-120b` par défaut, modèles configurables par variables | Demandé |
| Textes longs | Map-reduce (notes par fragment de 18 000 car. puis synthèse) | Limites de jetons/minute des offres gratuites |
| RAG | Texte court : contexte complet. Long : segments classés par **PostgreSQL FTS** + voisins | Demandé ; pas de pgvector (coût/complexité non justifiés) |
| Recherche | Colonne `searchText` normalisée côté application (sans accents, **même longueur** que l’original) + index GIN `to_tsvector('simple')` | Fonctionne sur Neon sans extension `unaccent`, et permet un surlignage exact |
| Format des documents | Markdown canonique (éditeur TipTap avec `@tiptap/markdown`) | Un seul format pour recherche, exports et Notion |
| Quiz ouverts | Auto-évaluation par l’utilisateur | Une correction automatique de réponse libre est peu fiable |
| Exports | PDFKit, docx, `marked` (analyse Markdown → blocs) | Bibliothèques open source demandées |
| Notion | API REST directe, version `2022-06-28`, OAuth public, jetons chiffrés AES-256-GCM | Pas de dépendance SDK ; version stable |
| Logs | pino, champs sensibles masqués, jamais de contenu | Exigence confidentialité |

## Modèle de données

`User, Session, Folder, Recording, TranscriptSegment, Document, DocumentVersion, Quiz, QuizAttempt, Flashcard, ChatConversation, ChatMessage, Integration, ExternalExport, ProcessingJob, UsageLog` (voir [`schema.prisma`](../backend/prisma/schema.prisma)). Les questions de quiz et la configuration sont en JSONB. Toutes les relations vers `User` sont en `ON DELETE CASCADE` : supprimer un compte supprime ses données.

## Sécurité

- Toute route de données filtre par `userId` ; un identifiant étranger renvoie **404** (test d’isolation sur 17 routes).
- Validation Zod de chaque entrée ; fichiers : extension autorisée, taille limitée, nom généré côté serveur (jamais utilisé comme chemin), validation réelle par FFmpeg.
- Helmet + CSP stricte (`script-src 'self'`), HSTS en production, limitation de débit (général + connexion).
- Le contenu Markdown n’est jamais rendu en HTML brut côté client.
- L’administrateur ne voit que des métadonnées et des compteurs.
- Suppression des données : par enregistrement, « supprimer toutes mes données », suppression du compte (confirmées par mot de passe).
