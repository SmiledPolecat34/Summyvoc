import type { Folder } from '../../services/types';

export interface FolderNode extends Folder { depth: number; children: FolderNode[] }

/** Profondeur maximale de l'arborescence (identique au serveur). */
export const FOLDER_MAX_DEPTH = 8;

const byName = (a: Folder, b: Folder) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });

/** Arbre trié par nom. Un dossier dont le parent est introuvable est traité comme un dossier racine. */
export function buildTree(folders: Folder[]): FolderNode[] {
  const ids = new Set(folders.map((f) => f.id));
  const kids = new Map<string | null, Folder[]>();
  for (const f of folders) {
    const key = f.parentId && ids.has(f.parentId) ? f.parentId : null;
    kids.set(key, [...(kids.get(key) ?? []), f]);
  }
  const make = (f: Folder, depth: number, seen: Set<string>): FolderNode => ({
    ...f, depth,
    children: seen.has(f.id) ? [] : [...(kids.get(f.id) ?? [])].sort(byName).map((c) => make(c, depth + 1, new Set([...seen, f.id]))),
  });
  return [...(kids.get(null) ?? [])].sort(byName).map((f) => make(f, 0, new Set()));
}

/** Liste à plat dans l'ordre d'affichage (parent puis enfants), avec la profondeur. */
export function flattenTree(nodes: FolderNode[]): FolderNode[] {
  return nodes.flatMap((n) => [n, ...flattenTree(n.children)]);
}

export const flatFolders = (folders: Folder[]) => flattenTree(buildTree(folders));

/** Libellé indenté pour une liste déroulante : « ↳ Sous-dossier ». */
export const folderLabel = (f: { name: string; depth: number }) => `${'  '.repeat(f.depth)}${f.depth ? '↳ ' : ''}${f.name}`;

/** Le dossier et tous ses descendants. */
export function descendantIds(folders: Folder[], id: string): string[] {
  const node = flatFolders(folders).find((f) => f.id === id);
  const out: string[] = [];
  const walk = (n: FolderNode) => { out.push(n.id); n.children.forEach(walk); };
  if (node) walk(node);
  else out.push(id);
  return out;
}

/** « Parent / Enfant » : chemin lisible d'un dossier. */
export function folderPath(folders: Folder[], id: string | null | undefined): string {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const parts: string[] = [];
  const seen = new Set<string>();
  for (let cur = id ? byId.get(id) : undefined; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) { seen.add(cur.id); parts.unshift(cur.name); }
  return parts.join(' / ');
}

/** Hauteur du sous-arbre d'un dossier (lui compris). */
export function subtreeHeight(folders: Folder[], id: string): number {
  const node = flatFolders(folders).find((f) => f.id === id);
  const h = (n: FolderNode): number => 1 + Math.max(0, ...n.children.map(h));
  return node ? h(node) : 1;
}
