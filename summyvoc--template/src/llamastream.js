import { getGroqKey, LLAMA_MODEL } from "./config";
import { chunkText, delay } from "./utils/chunker.js";

const SYSTEM_PROMPT = `
Tu génères UNE SEULE réponse, au format Markdown STRICT.

FORMAT EXACT (respect obligatoire) :

**Résumé :**
- ...
- ...

**Planification :**
- ...
- ...
- ...
(Si aucune demande d'organisation → remplacer toute la section par : "**Planification :**\\n- Aucune action nécessaire.")

RÈGLES STRICTES :
- AUCUNE introduction ("Voici", "Résumé du texte", etc.).
- Résultat final UNIQUEMENT sous forme de listes à puces.
- Retour à la ligne OBLIGATOIRE après chaque section.
- Jamais de texte sur une seule ligne.
- Pas de répétition ni reformulation multiple.
- Pas d’explication de ta méthode.
- Le résumé doit toujours exister.
- La planification n’apparait QUE si l’utilisateur demande : organiser, planifier, ordre, choix, aide, comment faire.
- Respect total des retours à la ligne Markdown (\\n\\n).
`;

export async function safeStreamSummary(fullText, onSummary) {
  try {
    const chunks = chunkText(fullText, 1500);

    let rebuilt = "";
    for (const chunk of chunks) {
      rebuilt += chunk + " ";
      await delay(10);
    }

    const final = await streamSummary(rebuilt.trim());
    if (!final) return;

    // Respect strict des retours à la ligne
    onSummary(final.replace(/\\n/g, "\n"));
  } catch (err) {
    console.error("Erreur safeStreamSummary :", err);
  }
}

export async function streamSummary(text) {
  try {
    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getGroqKey()}`,
        },
        body: JSON.stringify({
          model: LLAMA_MODEL,
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: text },
          ],
          stream: false,
        }),
      }
    );

    if (!response.ok) return null;

    const data = await response.json();
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch (err) {
    console.error("Erreur streamSummary :", err);
    return null;
  }
}
