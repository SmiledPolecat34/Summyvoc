# Summyvoc

Summyvoc est une application web qui effectue la transcription et le résumé en temps réel de la parole en texte. Vous parlez, et l'application transcrit non seulement vos mots, mais en génère également un résumé structuré et un plan d'action potentiel.

## Fonctionnalités

- **Transcription en temps réel :** Utilise l'API de reconnaissance vocale du navigateur pour une transcription instantanée (Français).
- **Résumé intelligent :** Envoie le texte transcrit à l'API Groq pour générer un résumé concis et pertinent en utilisant le modèle Llama 3.1.
- **Formatage structuré :** Le résumé est présenté sous forme de listes à puces claires, séparant le résumé général de la planification d'actions.
- **Contrôles intuitifs :** Démarrez, mettez en pause, reprenez ou recommencez le processus de transcription à tout moment.

## Technologies

- **Frontend :** React, Vite
- **API IA :** Groq Cloud (pour le modèle Llama 3.1)
- **Reconnaissance vocale :** API `SpeechRecognition` du navigateur web.

## Installation et Démarrage

Suivez ces étapes pour lancer le projet en local.

### 1. Prérequis

- Node.js (version 18 ou supérieure)
- Un navigateur web compatible avec l'API `SpeechRecognition` (Google Chrome, Edge, etc.).

### 2. Cloner le dépôt

```bash
git clone <URL_DU_DEPOT>
cd summyvoc--template
```

### 3. Installer les dépendances

```bash
npm install
```

### 4. Configurer les clés d'API

L'application utilise l'API Groq pour la génération de résumés. Vous devez fournir au moins une clé d'API.

1.  Créez un fichier `.env` à la racine du projet en copiant l'exemple :

    ```bash
    cp .env.example .env
    ```

2.  Ouvrez le fichier `.env` et ajoutez votre (ou vos) clé(s) d'API Groq. Le projet est configuré pour utiliser plusieurs clés afin de répartir la charge et éviter les limitations de taux.

    ```env
    # .env

    # Remplacez gsk_... par votre véritable clé d'API
    VITE_GROQ_API_KEY_1=gsk_...
    VITE_GROQ_API_KEY_2=gsk_...
    # Vous pouvez en ajouter jusqu'à 30
    ```
    
    *Note : Les variables d'environnement doivent commencer par `VITE_` pour être accessibles dans le code côté client, et le système recherche spécifiquement les clés commençant par `gsk_`.*

### 5. Lancer l'application

Une fois la configuration terminée, lancez le serveur de développement :

```bash
npm run dev
```

L'application devrait maintenant être accessible à l'adresse `http://localhost:5173` (ou un autre port si celui-ci est déjà utilisé).