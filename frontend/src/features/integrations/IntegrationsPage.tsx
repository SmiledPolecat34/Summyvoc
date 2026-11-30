import { CardsSkeleton } from '../../components/LoadingSkeletons';
import { NotionImportPanel } from './NotionImportPanel';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ExternalLink, Plug } from 'lucide-react';
import { api } from '../../services/api';
import { errMsg, useAuth, useToast } from '../../hooks/core';
import { Badge, Button, Input, PageHeader, Select } from '../../components/ui';
import { useConfirm } from '../../components/Confirm';

interface Integ { provider: string; workspaceName: string | null; status: string; config: { destinationId?: string; destinationType?: 'page' | 'database'; destinationTitle?: string; autoExport?: boolean } }
interface Dest { id: string; type: 'page' | 'database'; title: string }

export default function IntegrationsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [sp, setSp] = useSearchParams();
  const q = useQuery({ queryKey: ['integrations'], queryFn: () => api<{ integrations: Integ[]; available: { notion: { configured: boolean; redirectUri?: string } } }>('/integrations') });
  const notion = q.data?.integrations.find((i) => i.provider === 'notion');
  const [search, setSearch] = useState('');
  const { me } = useAuth();
  const isAdmin = me?.user.role === 'ADMIN';

  useEffect(() => {
    const r = sp.get('notion');
    if (!r) return;
    toast(r === 'ready' ? 'Notion connecté et configuré : vos comptes rendus et fiches seront exportés automatiquement' : r === 'connected' ? 'Notion connecté : choisissez une destination' : r === 'denied' ? 'Connexion Notion refusée' : 'Échec de la connexion Notion', r === 'ready' || r === 'connected' ? 'ok' : 'error');
    sp.delete('notion');
    setSp(sp, { replace: true });
    void qc.invalidateQueries({ queryKey: ['integrations'] });
  }, [sp, setSp, toast, qc]);

  const dests = useQuery({ queryKey: ['notion-dest', search], enabled: Boolean(notion), queryFn: () => api<{ destinations: Dest[] }>(`/integrations/notion/destinations?q=${encodeURIComponent(search)}`), retry: false });
  const connect = useMutation({ mutationFn: () => api<{ url: string }>('/integrations/notion/connect'), onSuccess: (r) => { window.location.href = r.url; }, onError: (e) => toast(errMsg(e), 'error') });
  const disconnect = useMutation({ mutationFn: () => api('/integrations/notion', { method: 'DELETE' }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['integrations'] }) });
  const autoSetup = useMutation({
    mutationFn: () => api('/integrations/notion/auto-setup', { method: 'POST' }),
    onSuccess: () => { toast('Destination créée et export automatique activé', 'ok'); void qc.invalidateQueries({ queryKey: ['integrations'] }); },
    onError: (e) => toast(errMsg(e), 'error'),
  });
  const config = useMutation({
    mutationFn: (body: object) => api('/integrations/notion/config', { method: 'PUT', body }),
    onSuccess: () => { toast('Réglages enregistrés', 'ok'); void qc.invalidateQueries({ queryKey: ['integrations'] }); },
    onError: (e) => toast(errMsg(e), 'error'),
  });

  return (
    <>
      <PageHeader title="Intégrations" sub="Chaque utilisateur connecte son propre compte. Les jetons sont chiffrés côté serveur." />
      {q.isLoading ? <CardsSkeleton /> : (
        <div className="space-y-10">
          <section>
            <div className="mb-3 flex items-center gap-2"><h2 className="font-semibold">Notion</h2>{notion ? <Badge tone="ok">Connecté{notion.workspaceName ? ` · ${notion.workspaceName}` : ''}</Badge> : <Badge>Non connecté</Badge>}</div>
            {!q.data?.available.notion.configured ? (
              isAdmin ? (
                <div className="max-w-2xl space-y-3 text-sm">
                  <p className="text-muted">Notion n’est pas encore activé sur ce serveur. Cette étape se fait <strong className="text-ink">une seule fois</strong>, par l’administrateur ; ensuite chaque utilisateur se connecte en un clic (la connexion Notion peut se faire avec « Continuer avec Google »).</p>
                  <ol className="list-decimal space-y-1.5 pl-5 text-muted">
                    <li>Sur <a className="text-accent underline" href="https://www.notion.so/profile/integrations" target="_blank" rel="noopener noreferrer">notion.so/profile/integrations</a> : « Nouvelle intégration », type <strong className="text-ink">Public</strong>.</li>
                    <li>Dans « Redirect URIs », collez l’adresse ci-dessous (elle suit le site où vous êtes : localhost en développement, l’URL du site en production ; ajoutez-les toutes les deux si besoin) : <code className="break-all rounded bg-sunken px-1.5 py-0.5 text-ink">{q.data?.available.notion.redirectUri}</code></li>
                    <li>Copiez « OAuth client ID » et « OAuth client secret » dans les variables <code>NOTION_CLIENT_ID</code> et <code>NOTION_CLIENT_SECRET</code> du serveur. L’URI de redirection se règle toute seule, rien d’autre à configurer.</li>
                    <li>Redémarrez le serveur : le bouton « Connecter Notion » apparaît ici.</li>
                  </ol>
                </div>
              ) : <p className="max-w-xl text-sm text-muted">Notion n’est pas activé sur ce serveur. Demandez à l’administrateur de l’activer (opération unique) : vous pourrez ensuite vous connecter en un clic.</p>
            ) : !notion ? (
              <div className="max-w-xl"><p className="mb-3 text-sm text-muted">Un clic : Notion vous demande de vous connecter (vous pouvez utiliser votre compte Google) et de choisir les pages à partager. Summyvoc crée alors lui-même une page « Summyvoc », en fait la destination et active l’export automatique. Le contenu exporté est envoyé à Notion.</p><Button variant="primary" loading={connect.isPending} onClick={() => connect.mutate()}><Plug className="size-4" />Connecter Notion</Button></div>
            ) : (
              <div className="max-w-xl space-y-4">
                {!notion.config.destinationId && (
                  <div role="status" className="rounded-lg border border-warn/40 bg-warn/5 p-3 text-sm">
                    <p className="text-warn">Aucune page n’a encore été partagée avec Summyvoc.</p>
                    <p className="mt-1 text-muted">Dans Notion, ouvrez une page → « ••• » → « Connexions » → ajoutez Summyvoc, puis cliquez ci-dessous.</p>
                    <Button size="sm" className="mt-2" loading={autoSetup.isPending} onClick={() => autoSetup.mutate()}>Configurer automatiquement</Button>
                  </div>
                )}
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
                <Button variant="danger" size="sm" onClick={async () => { if (await confirm({ title: 'Déconnecter Notion ?', message: 'Les liens vers les pages déjà créées seront oubliés. Les pages restent dans Notion, rien n’y est supprimé.', confirmLabel: 'Déconnecter' })) disconnect.mutate(); }}>Déconnecter Notion</Button>
              </div>
            )}
          </section>
          <NotionImportPanel />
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
