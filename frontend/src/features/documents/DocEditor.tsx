import { useEffect, useRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Bold, Heading2, Italic, List, ListOrdered, Redo2, Undo2 } from 'lucide-react';

function Btn({ on, active, label, children }: { on: () => void; active?: boolean; label: string; children: React.ReactNode }) {
  return (
    <button type="button" onClick={on} aria-label={label} aria-pressed={active} className={`rounded-md p-1.5 hover:bg-sunken ${active ? 'bg-sunken text-accent' : 'text-muted'}`}>{children}</button>
  );
}

/** Rich-text editor. Markdown is the stored format, so exports/search/Notion all read the same source. */
export function DocEditor({ value, onChange }: { value: string; onChange: (md: string) => void }) {
  const last = useRef(value);
  const editor = useEditor({
    extensions: [StarterKit, Markdown, Table, TableRow, TableHeader, TableCell],
    content: value,
    contentType: 'markdown',
    editorProps: { attributes: { class: 'prose-sv', 'aria-label': 'Éditeur du document', role: 'textbox', 'aria-multiline': 'true' } },
    onUpdate: ({ editor: e }) => {
      const md = e.getMarkdown();
      last.current = md;
      onChange(md);
    },
  });

  // External changes (restore a version, regeneration) replace the editor content.
  useEffect(() => {
    if (editor && value !== last.current) {
      last.current = value;
      editor.commands.setContent(value, { contentType: 'markdown' });
    }
  }, [value, editor]);

  if (!editor) return null;
  return (
    <div className="rounded-lg border border-line bg-surface">
      <div className="flex items-center gap-0.5 border-b border-line px-2 py-1.5" role="toolbar" aria-label="Mise en forme">
        <Btn label="Gras" active={editor.isActive('bold')} on={() => editor.chain().focus().toggleBold().run()}><Bold className="size-4" /></Btn>
        <Btn label="Italique" active={editor.isActive('italic')} on={() => editor.chain().focus().toggleItalic().run()}><Italic className="size-4" /></Btn>
        <Btn label="Titre de section" active={editor.isActive('heading', { level: 2 })} on={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 className="size-4" /></Btn>
        <Btn label="Liste à puces" active={editor.isActive('bulletList')} on={() => editor.chain().focus().toggleBulletList().run()}><List className="size-4" /></Btn>
        <Btn label="Liste numérotée" active={editor.isActive('orderedList')} on={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered className="size-4" /></Btn>
        <span className="mx-1 h-4 w-px bg-line" />
        <Btn label="Annuler" on={() => editor.chain().focus().undo().run()}><Undo2 className="size-4" /></Btn>
        <Btn label="Rétablir" on={() => editor.chain().focus().redo().run()}><Redo2 className="size-4" /></Btn>
      </div>
      <div className="px-5 py-4"><EditorContent editor={editor} /></div>
    </div>
  );
}
