/**
 * Study sheets put each exam question's answer in a block quote starting with "> **Corrigé :**".
 * This hides those blocks so the learner can test themselves, and shows them again on demand.
 */
const ANSWER_BLOCK = /(?:^|\n)(?:> \*\*Corrigé[^\n]*(?:\n>[^\n]*)*)/g;

export const hasAnswers = (md: string): boolean => /(^|\n)> \*\*Corrigé/.test(md);

export function hideAnswers(md: string): string {
  return md.replace(ANSWER_BLOCK, '\n> *Corrigé masqué : cliquez sur « Afficher les corrigés ».*');
}
