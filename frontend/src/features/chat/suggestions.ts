import type { ChatMsg } from '../../services/types';

/** Local follow-ups: no extra AI request and no change to the selected sources. */
export function followUpSuggestions(messages: ChatMsg[]): string[] {
  const last = messages.at(-1);
  if (last?.role !== 'assistant' || !last.content.trim()) return [];
  const asked = new Set(messages.filter((m) => m.role === 'user').map((m) => m.content.trim().toLocaleLowerCase('fr')));
  const topic = last.content.split('\n').find((line) => /^#{1,3}\s/.test(line))
    ?.replace(/^#+\s*/, '').replace(/\[S\d+\]|[*_`]/g, '').trim().slice(0, 80);
  const pool = [
    ...(topic ? [`Explique « ${topic} » avec un exemple concret.`] : []),
    'Quels points de cette réponse dois-je retenir en priorité ?',
    'Pose-moi trois questions pour vérifier ma compréhension.',
    'Quels passages des sources justifient cette réponse ?',
    'Transforme ces explications en fiche de révision.',
    'Reformule cette réponse plus simplement.',
    'Quels liens peut-on faire entre les notions évoquées ?',
    'Distingue les faits, les exemples et les interprétations.',
    'Résume notre échange en cinq points.',
  ];
  const offset = Math.max(0, messages.filter((m) => m.role === 'assistant').length - 1) % pool.length;
  return [...pool.slice(offset), ...pool.slice(0, offset)].filter((s) => !asked.has(s.toLocaleLowerCase('fr'))).slice(0, 3);
}
