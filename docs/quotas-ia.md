# Quotas du service d’IA

Tous les appels au fournisseur (Groq) passent par un **gestionnaire central** ([`limiter.ts`](../backend/src/modules/ai/limiter.ts)) partagé par tous les utilisateurs.

## Limites configurées (offre gratuite du compte)

| Modèles | Limites |
|---|---|
| `whisper-large-v3`, `whisper-large-v3-turbo` | 20 req/min · 2 000 req/jour · 7 200 s d’audio/heure · 28 800 s/jour |
| `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` | 30 req/min · 1 000 req/jour · 8 000 jetons/min · 200 000 jetons/jour |

Modifiables par `GROQ_LIMITS_JSON`. Chaque modèle a son propre quota : en cas de saturation du modèle principal, la requête passe au **modèle de repli** (`GROQ_TRANSCRIPTION_FALLBACKS`, `GROQ_GENERATION_FALLBACKS`) s’il a de la marge. Ce sont des modèles différents avec leurs propres quotas, une seule clé : les conditions d’utilisation ne sont pas contournées.

## Fonctionnement

1. **Limitation préventive** : avant chaque requête, la consommation des fenêtres glissantes (minute, heure, jour) est calculée depuis le journal d’usage persistant en PostgreSQL, plus les requêtes en cours, avec une **marge de sécurité** (`AI_LIMIT_MARGIN`, 85 % par défaut).
2. **Modèle disponible ?** sinon repli ; sinon attente courte (≤ 25 s) ou **pause** du job jusqu’à la réouverture de la fenêtre.
3. **Réponse du fournisseur** : en-têtes `x-ratelimit-*` et `retry-after` lus et enregistrés ; sur 429, le délai annoncé (en-tête ou « try again in … ») est respecté, le modèle est bloqué jusqu’à ce délai pour tous les utilisateurs, puis bascule/pause. Erreurs 5xx : backoff exponentiel avec jitter.
4. **Un 429 n’est jamais un échec définitif** : le job passe en `WAITING_QUOTA` (enregistrement : *Quota atteint*), sans consommer de tentative, et reprend seul à l’heure estimée.
5. **Reprise sans refaire** : l’audio est découpé en morceaux de 4 min (`AUDIO_SEGMENT_SECONDS`, ≈ 1 Mo chacun) ; chaque morceau transcrit est enregistré immédiatement. Après pause ou redémarrage, seuls les morceaux manquants sont envoyés (tant que le fichier temporaire existe). Pour les comptes rendus, les notes intermédiaires sont mémorisées en base.
6. **Longs textes** : résumé en étapes (`AI_MAX_INPUT_CHARS` par requête), réservation de jetons ajustée à la taille de la réponse.
7. **Relance** : bouton « Relancer la transcription » (échec) ou « Reprendre maintenant » (pause).

## Statuts

En attente · En traitement · Quota atteint (reprise automatique) · Terminé · Échec définitif.

## Tableau de bord

Accueil et Administration : pour chaque modèle, consommé / limite / reste par fenêtre, **estimé** (calculé depuis l’usage de Summyvoc ; il ignore l’usage de la même clé hors de l’application) et **mesuré** (renvoyé par le fournisseur), avec le dernier message de limite et l’heure de reprise estimée.

## Limites connues

- Le moteur de comptage est mono-instance (cas de Render Free). Plusieurs instances partageraient la base mais pas les réservations en cours.
- Whisper est facturé 10 s minimum par requête côté fournisseur ; c’est pris en compte.
- 7 200 s d’audio/heure ≈ 2 h d’audio par heure pour tout le monde : à cinq utilisateurs, les gros imports simultanés seront mis en file.
