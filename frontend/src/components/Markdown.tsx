import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

// Séparé de ui.tsx : react-markdown + KaTeX sont lourds et ne doivent pas alourdir le bundle d'entrée.
export function Markdown({ children, onCite }: { children: string; onCite?: (ref: string) => void }) {
  // Raw HTML is never rendered (react-markdown escapes it): LLM/user content cannot inject markup.
  const text = onCite ? children.replace(/\[(S\d+)\]/g, '[$1](#cite-$1)') : children;
  return (
    <div className="prose-sv">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          a: ({ href, children: c }) => {
            if (href?.startsWith('#cite-')) {
              const ref = href.slice(6);
              return <button type="button" onClick={() => onCite?.(ref)} className="mx-0.5 rounded bg-accent-soft px-1 text-xs font-semibold text-accent no-underline hover:opacity-80">{String(c)}</button>;
            }
            return <a href={href} target="_blank" rel="noopener noreferrer">{c}</a>;
          },
          table: ({ children: c }) => <div className="overflow-x-auto"><table>{c}</table></div>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
