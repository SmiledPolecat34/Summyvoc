# Tests, validations et limites

## Ce qui est réellement exécuté

| Suite | Contenu | Réel | Simulé |
|---|---|---|---|
| `npm test -w backend` (Vitest, **43 tests**) | Auth (Argon2id, cookie, verrouillage, CSRF, sessions), administration, **isolation IDOR sur 17 routes**, import WAV/MP4/MP3, découpage > 10 min avec horodatages rebasés, enregistrement progressif, reprise après redémarrage / fichier perdu / réimport, 429 + backoff, comptes rendus, versions, section, protection des modifications manuelles, recherche (accents, filtres), quiz, flashcards, chat SSE + citations, exports PDF/DOCX/MD/TXT/SRT, Notion, quotas, suppression en cascade | PostgreSQL 18 embarqué (les **migrations** sont appliquées à vide à chaque run), FFmpeg, Express, Prisma | Groq (transcription + LLM) et Notion : `fetch` remplacé par des réponses fixes |
| `npm test -w frontend` (**7 tests**) | Capture audio : contexte non sécurisé, navigateur sans `getDisplayMedia`, flux partagé sans piste audio, choix du format, niveau RMS ; diff de versions ; formats | — | API média du navigateur |
| `npx playwright test` (**5 parcours**, Edge) | Connexion (refus/acceptation), import WAV → transcription → compte rendu → modification → confirmation d’écrasement → recherche Ctrl+K → fiche, quiz corrigé, chat avec citation, 5 exports téléchargés, import MP4, création de compte + changement de mot de passe forcé + isolation entre deux comptes | Navigateur, serveur en mode production (cookie Secure), PostgreSQL, FFmpeg | Groq (`tests/e2e/fake-groq.mjs`) |
| Lint / typecheck / build | ESLint (0 problème), `tsc --strict` (0 erreur), `vite build` + `tsup` | oui | — |

Une vérification manuelle a aussi été faite dans le navigateur intégré : connexion, tableau de bord, page d’enregistrement, palette Ctrl+K, thème sombre.

## Ce qui n’a PAS été validé

- **Aucun appel réel à Groq** (pas de clé dans l’environnement de développement) : la qualité de transcription, des résumés, des quiz et du chat, ainsi que les limites réelles de débit, restent à constater en usage.
- **Aucun appel réel à Notion** (pas d’intégration créée).
- **Capture audio réelle** (micro, partage système/onglet, Teams) : non exercée ; voir [audio-et-integrations](audio-et-integrations.md).
- **Image Docker** : le démon Docker n’était pas démarré ; le `Dockerfile`, `docker-compose.yml` et `render.yaml` n’ont pas été construits/déployés. Le job `docker` de la CI les construit ; `npm ci --dry-run` valide le fichier de verrouillage.
- **Déploiement Render/Neon** : non effectué.
- Accessibilité WCAG 2.2 AA : bonnes pratiques appliquées (libellés, rôles ARIA, focus visible, navigation clavier, lien d’évitement, `prefers-reduced-motion`, contrastes sobres) mais **aucun audit** (axe, lecteur d’écran) n’a été réalisé.
- Un `Channel closed` intermittent de Vitest a été observé une fois à la fermeture d’un run (les tests étaient verts au run suivant) ; non reproduit ensuite.

## Limites fonctionnelles connues

- Pas de diarisation (qui parle) : Whisper ne la fournit pas ; aucune solution gratuite fiable n’a été ajoutée.
- Transcription non temps réel (voir audio).
- Quiz « question ouverte » : auto-évaluation.
- Notion : listes imbriquées aplaties ; pas de relecture bidirectionnelle (Summyvoc → Notion uniquement).
- Les documents ne sont pas régénérés automatiquement après une correction de la transcription.
- Les formules sont rendues dans les réponses du chat et les documents via KaTeX (`$…$`) ; l’éditeur riche ne les édite pas visuellement.
- PDF : polices PDF standard (alphabet latin) ; les caractères hors Latin-1 sont retirés.
- Quotas par utilisateur calculés sur le jour UTC.
