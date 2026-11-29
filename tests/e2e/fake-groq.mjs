// Minimal fake of the Groq API used ONLY by the Playwright suite (GROQ_BASE_URL points here).
// These end-to-end tests therefore validate Summyvoc's own pipeline, NOT Groq's real behaviour.
import http from 'node:http';

const SUMMARY = '# Réunion produit\n\n## Résumé général\nL’équipe a validé le budget [00:00:01].\n\n## Décisions prises\n- Lancer la bêta en mars\n';
const QUIZ = { questions: [
  { type: 'mcq_single', question: 'Quand la bêta est-elle lancée ?', options: ['Janvier', 'Mars', 'Juin'], answer: [1], explanation: 'Décision de lancer en mars.', topic: 'Planning', sourceSeconds: 1 },
  { type: 'true_false', question: 'Le budget est validé.', answer: true, explanation: 'Dit au début.', topic: 'Budget', sourceSeconds: 2 },
] };

const readBody = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
const json = (res, data) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

http.createServer(async (req, res) => {
  const body = await readBody(req);
  if (req.url?.endsWith('/audio/transcriptions')) {
    return json(res, { language: 'french', text: 'Bonjour à tous. Le budget est validé.', segments: [{ start: 0, end: 1.5, text: ' Bonjour à tous.' }, { start: 1.5, end: 3, text: ' Le budget est validé.' }] });
  }
  if (req.url?.endsWith('/chat/completions')) {
    const b = JSON.parse(body.toString());
    const sys = b.messages?.[0]?.content ?? '';
    if (b.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const t of ['Le budget a été validé ', '[S1].']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    let content = SUMMARY;
    if (sys.includes('génères un quiz')) content = JSON.stringify(QUIZ);
    else if (sys.includes('flashcards')) content = JSON.stringify({ cards: [{ front: 'Quand la bêta ?', back: 'En mars' }] });
    else if (sys.includes('fiche de révision')) content = '# Fiche de révision : Produit\n\n## Concepts essentiels\n- Bêta\n';
    return json(res, { choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } });
  }
  res.writeHead(404).end();
}).listen(3199, () => console.log('fake groq on 3199'));
