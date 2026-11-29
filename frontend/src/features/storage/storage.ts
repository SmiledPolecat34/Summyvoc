export interface StorageSummary {
  quotaBytes: number; usedBytes: number; remainingBytes: number;
  breakdown: { transcripts: number; documents: number; flashcards: number; quizzes: number; chats: number; other: number };
}

/** Taille lisible en français (1 Ko = 1024 o). */
export function fmtBytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} o`;
  const units = ['Ko', 'Mo', 'Go'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2).replace('.', ',')} ${units[i]}`;
}
