import { ListSkeleton } from '../../components/LoadingSkeletons';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { api } from '../../services/api';
import type { Doc, DocVersion } from '../../services/types';
import { errMsg, useToast } from '../../hooks/core';
import { Button, EmptyState, Select } from '../../components/ui';
import { useConfirm } from '../../components/Confirm';

const SRC: Record<string, string> = { GENERATED: 'Générée par l’IA', MANUAL: 'Modification manuelle', RESTORED: 'Restaurée', SECTION: 'Section régénérée' };

/** Line-level LCS diff — enough to compare two versions of a short document. */
export function diffLines(a: string, b: string): { t: 'same' | 'add' | 'del'; s: string }[] {
  const x = a.split('\n'), y = b.split('\n');
  const dp = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: { t: 'same' | 'add' | 'del'; s: string }[] = [];
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { out.push({ t: 'same', s: x[i]! }); i++; j++; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ t: 'del', s: x[i++]! });
    else out.push({ t: 'add', s: y[j++]! });
  }
  while (i < x.length) out.push({ t: 'del', s: x[i++]! });
  while (j < y.length) out.push({ t: 'add', s: y[j++]! });
  return out;
}

export function VersionsTab({ recordingId }: { recordingId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const docs = useQuery({ queryKey: ['documents', recordingId], queryFn: () => api<{ documents: Doc[] }>(`/recordings/${recordingId}/documents`) });
  const [docId, setDocId] = useState('');
  const doc = docs.data?.documents.find((d) => d.id === docId) ?? docs.data?.documents[0];
  const vq = useQuery({ queryKey: ['versions', doc?.id], enabled: Boolean(doc), queryFn: () => api<{ current: number; versions: DocVersion[] }>(`/documents/${doc!.id}/versions`) });
  const [cmp, setCmp] = useState<number | null>(null);
  const restore = useMutation({
    mutationFn: (v: number) => api(`/documents/${doc!.id}/versions/${v}/restore`, { method: 'POST' }),
    onSuccess: () => { toast('Version restaurée', 'ok'); void qc.invalidateQueries({ queryKey: ['documents', recordingId] }); void qc.invalidateQueries({ queryKey: ['versions'] }); },
    onError: (e) => toast(errMsg(e), 'error'),
  });

  if (docs.isLoading) return <ListSkeleton rows={3} />;
  if (!doc) return <EmptyState icon={<RotateCcw />} title="Aucun historique">Générez un compte rendu ou une fiche : chaque génération et modification crée une version.</EmptyState>;
  const versions = vq.data?.versions ?? [];
  const other = versions.find((v) => v.version === cmp);
  const current = versions.find((v) => v.version === vq.data?.current);

  return (
    <div className="space-y-5">
      {docs.data!.documents.length > 1 && <div className="max-w-xs"><Select value={doc.id} onChange={(e) => { setDocId(e.target.value); setCmp(null); }} aria-label="Document">{docs.data!.documents.map((d) => <option key={d.id} value={d.id}>{d.type === 'SUMMARY' ? 'Compte rendu' : 'Fiche de révision'}</option>)}</Select></div>}
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {versions.map((v) => (
          <li key={v.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
            <span className="w-10 font-mono text-xs text-muted">v{v.version}</span>
            <span className="flex-1">{SRC[v.source] ?? v.source}{v.note ? <span className="text-muted"> — {v.note}</span> : null}</span>
            <span className="text-xs text-muted">{new Date(v.createdAt).toLocaleString('fr-FR')}</span>
            {v.version === vq.data?.current ? <span className="text-xs font-medium text-accent">Actuelle</span> : (
              <>
                <Button size="sm" variant={cmp === v.version ? 'primary' : 'secondary'} onClick={() => setCmp(cmp === v.version ? null : v.version)}>Comparer</Button>
                <Button size="sm" onClick={async () => { if (await confirm({ title: `Restaurer la version ${v.version} ?`, message: 'La version actuelle reste dans l’historique : vous pourrez y revenir.', confirmLabel: 'Restaurer', tone: 'neutral' })) restore.mutate(v.version); }}><RotateCcw className="size-3.5" />Restaurer</Button>
              </>
            )}
          </li>
        ))}
      </ul>
      {other && current && (
        <div>
          <p className="mb-2 text-sm font-medium">Différences : v{other.version} → v{current.version} (actuelle)</p>
          <pre className="max-h-96 overflow-auto rounded-lg border border-line bg-surface p-3 font-mono text-xs leading-relaxed">
            {diffLines(other.contentMd, current.contentMd).map((l, i) => (
              <div key={i} className={l.t === 'add' ? 'bg-ok/10 text-ok' : l.t === 'del' ? 'bg-danger/10 text-danger line-through' : 'text-muted'}>{l.t === 'add' ? '+ ' : l.t === 'del' ? '- ' : '  '}{l.s || ' '}</div>
            ))}
          </pre>
        </div>
      )}
    </div>
  );
}
