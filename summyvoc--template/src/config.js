// Combine toutes les clés Vite en les lisant dynamiquement
const keys = Object.values(import.meta.env)
  .filter((v) => typeof v === "string")
  .filter((v) => v.startsWith("gsk_")); // filtre seulement les vraies clés Groq

// Système de rotation anti 429
let keyIndex = 0;

export function getGroqKey() {
  if (keys.length === 0) {
    throw new Error("Aucune clé Groq n'est définie dans .env !");
  }

  const key = keys[keyIndex];

  // Rotation circulaire
  keyIndex = (keyIndex + 1) % keys.length;

  return key;
}

// Modèle LLaMA
export const LLAMA_MODEL = "llama-3.1-8b-instant";
// export const LLAMA_MODEL = "llama-3.1-70b-versatile";
// export const LLAMA_MODEL = "llama-3.1-70b-instruct";
// export const LLAMA_MODEL = "mixtral-8x7b-32768";
