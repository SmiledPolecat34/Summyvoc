// Découpage pour éviter les "Too Many Requests"
export function chunkText(text, maxSize = 1500) {
  const chunks = [];
  let current = "";

  for (const word of text.split(" ")) {
    if ((current + word).length > maxSize) {
      chunks.push(current.trim());
      current = "";
    }
    current += word + " ";
  }

  if (current.trim().length > 0) chunks.push(current.trim());
  return chunks;
}

export function delay(ms) {
  return new Promise((res) => setTimeout(res, ms));
}
