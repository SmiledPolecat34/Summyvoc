import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ExternalLink, Plug } from 'lucide-react';
import { api } from '../../services/api';
import { errMsg, useToast } from '../../hooks/core';
import { Badge, Button, Input, PageHeader, Select, Skeleton } from '../../components/ui';

interface Integ { provider: string; workspaceName: string | null; status: string; config: { destinationId?: string; destinationType?: 'page' | 'database'; destinationTitle?: string; autoExport?: boolean } }
interface Dest { id: string; type: 'page' | 'database'; title: string }

export default function IntegrationsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const q = useQuery({ queryKey: ['integrations'], queryFn: () => api<{ integrations: Integ[]; available: { notion: { configured: boolean } } }>('/integrations') });
  const notion = q.data?.integrations.find((i) => i.provider === 'notion');
  const [search, setSearch] = useState('');

  useEffect(() => {
    const r = sp.get('notion');
    if (!r) return;
    toast(r === 'connected' ? 'Notion connecté' : r === 'denied' ? 'Connexion Notion refusée' : 'Échec de la connexion Notion', r === 'connected' ? 'ok' : 'error');
    sp.delete('notion');
    setSp(sp, { replace: true });
    void qc.invalidateQueries({ queryKey: ['integrations'] });
  }, [sp, setSp, toast, qc]);

  const dests = useQuery({ queryKey: ['notion-dest', search], enabled: Boolean(notion), queryFn: () => api<{ destinations: Dest[] }>(`/integrations/notion/destinations?q=${encodeURIComponent(search)}`), retry: false });
  const connect = useMutation({ mutationFn: () => api<{ url: string }>('/integrations/notion/connect'), onSuccess: (r) => { window.location.href = r.url; }, onError: (e) => toast(errMsg(e), 'error') });
  const disconnect = useMutation({ mutationFn: () => api('/integrations/notion', { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['integrations'] }) });
  const config = useMutation({
    mutationFn: (body: object) => api('/integrations/notion/config', { method: 'PUT', body }),
    onSuccess: () => { toast('Réglages enregistrés', 'ok'); void qc.invalidateQueries({ queryKey: ['integrations'] }); },
    onError: (e) => toast(errMsg(e), 'error'),
  });

  return (
    <>
      <PageHeader title="Intégrations" sub="Chaque utilisateur connecte son propre compte. Les jetons sont chiffrés côté serveur." />
      {q.isLoading ? <Skeleton className="h-40 w-full" /> : (
        <div className="space-y-10">
          <section>
            <div className="mb-3 flex items-center gap-2"><h2 className="font-semibold">Notion</h2>{notion ? <Badge tone="ok">Connecté{notion.workspaceName ? ` · ${notion.workspaceName}` : ''}</Badge> : <Badge>Non connecté</Badge>}</div>
            {!q.data?.available.notion.configured ? (
              <p className="max-w-xl text-sm text-muted">Ce serveur n’a pas d’intégration Notion configurée (variables <code>NOTION_CLIENT_ID</code>, <code>NOTION_CLIENT_SECRET</code>, <code>NOTION_REDIRECT_URI</code>). Voir la documentation de déploiement.</p>
            ) : !notion ? (
              <div className="max-w-xl"><p className="mb-3 text-sm text-muted">Autorisez Summyvoc à créer des pages dans votre espace Notion. Vous choisirez les pages partagées sur l’écran d’autorisation de Notion. Le contenu des exports est envoyé à Notion.</p><Button variant="primary" loading={connect.isPending} onClick={() => connect.mutate()}><Plug className="size-4" />Connecter Notion</Button></div>
            ) : (
              <div className="max-w-xl space-y-4">
                <div>
                  <p className="mb-1.5 text-sm font-medium">Destination des exports {notion.config.destinationTitle && <span className="font-normal text-muted">— actuelle : {notion.config.destinationTitle}</span>}</p>
                  <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Rechercher une page ou une base partagée…" aria-label="Rechercher une destination" />
                  {dests.isError && <p role="alert" className="mt-2 text-sm text-danger">{errMsg(dests.error)}</p>}
                  <Select className="mt-2" aria-label="Destination" size={1} value={notion.config.destinationId ?? ''} onChange={(e) => { const d = dests.data?.destinations.find((x) => x.id === e.target.value); if (d) config.mutate({ destinationId: d.id, destinationType: d.type, destinationTitle: d.title }); }}>
                    <option value="" disabled>{dests.isLoading ? 'Chargement…' : 'Choisir…'}</option>
                    {notion.config.destinationId && !dests.data?.destinations.some((d) => d.id === notion.config.destinationId) && <option value={notion.config.destinationId}>{notion.config.destinationTitle}</option>}
                    {dests.data?.destinations.map((d) => <option key={d.id} value={d.id}>{d.type === 'database' ? 'Base · ' : 'Page · '}{d.title}</option>)}
                  </Select>
                  {dests.data?.destinations.length === 0 && <p className="mt-2 text-xs text-muted">Aucun résultat. Dans Notion : « ••• → Connexions → Ajouter » sur la page voulue pour la partager avec Summyvoc.</p>}
                </div>
                <label className="flex items-start gap-2.5 text-sm"><input type="checkbox" className="mt-1 accent-[var(--accent)]" checked={Boolean(notion.config.autoExport)} disabled={!notion.config.destinationId} onChange={(e) => config.mutate({ autoExport: e.target.checked })} /><span>Exporter automatiquement les comptes rendus et fiches dès leur génération<span className="block text-xs text-muted">Les pages existantes sont mises à jour, jamais dupliquées.</span></span></label>
                <Button variant="danger" size="sm" onClick={() => window.confirm('Déconnecter Notion ? Les liens vers les pages déjà créées seront oubliés (les pages restent dans Notion).') && disconnect.mutate()}>Déconnecter Notion</Button>
              </div>
            )}
          </section>
          <section>
            <div className="mb-3 flex items-center gap-2"><h2 className="font-semibold">NotebookLM</h2><Badge>Export manuel</Badge></div>
            <p className="max-w-xl text-sm text-muted">Google ne propose pas d’API pour les comptes NotebookLM personnels (seule l’édition Enterprise, via Google Cloud, en a une). Summyvoc n’affiche donc aucune fausse connexion : exportez en PDF, Markdown ou TXT depuis l’onglet « Exports » d’un enregistrement, puis ajoutez le fichier comme source dans NotebookLM.</p>
            <a href="https://notebooklm.google.com/" target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-sm text-accent hover:underline"><ExternalLink className="size-3.5" />Ouvrir NotebookLM</a>
          </section>
        </div>
      )}
    </>
  );
}
