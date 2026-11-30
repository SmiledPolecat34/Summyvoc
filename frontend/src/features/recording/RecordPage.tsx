import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Check, Headphones, Mic, Monitor, Pause, Play, Square, Trash2, Wifi, WifiOff, AppWindow, RefreshCw } from 'lucide-react';
import { api } from '../../services/api';
import type { Folder } from '../../services/types';
import { errMsg, fmtClock, useToast } from '../../hooks/core';
import { useConfirm } from '../../components/Confirm';
import { Button, Field, Input, PageHeader, Select } from '../../components/ui';
import { TranscriptionOptions, useTranscriptionOptions } from './TranscriptionOptions';
import { capabilities, CaptureError, listMics, LiveRecorder, openCapture, readLevel, type Capture, type LinkStatus, type SourceMode } from './capture';
import { Waveform } from './Waveform';
import { flatFolders, folderLabel } from '../dashboard/folderTree';

const MODES: { id: SourceMode; label: string; desc: string; icon: typeof Mic; needsDisplay: boolean }[] = [
  { id: 'MICROPHONE', label: 'Microphone', desc: 'Votre voix : notes vocales, cours, entretiens, brainstorming.', icon: Mic, needsDisplay: false },
  { id: 'SYSTEM', label: 'Audio système', desc: 'Le son de l’ordinateur : Teams, Discord, lecteurs multimédias.', icon: Monitor, needsDisplay: true },
  { id: 'TAB', label: 'Onglet du navigateur', desc: 'Le son d’un seul onglet : YouTube, podcast, formation en ligne.', icon: AppWindow, needsDisplay: true },
  { id: 'MIC_SYSTEM', label: 'Micro + audio système', desc: 'Réunion Teams avec casque : votre voix et celle des autres.', icon: Headphones, needsDisplay: true },
];

type Phase = 'setup' | 'testing' | 'recording' | 'saving';

export default function RecordPage() {
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const caps = capabilities();
  const [mode, setMode] = useState<SourceMode>('MICROPHONE');
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [micId, setMicId] = useState('');
  const [title, setTitle] = useState('');
  const [language, setLanguage] = useState('');
  const [folderId, setFolderId] = useState('');
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<Phase>('setup');
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [level, setLevel] = useState(0);
  const [signalSeen, setSignalSeen] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [paused, setPaused] = useState(false);
  const [link, setLink] = useState<{ status: LinkStatus; uploaded: number; pending: number }>({ status: 'connected', uploaded: 0, pending: 0 });

  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const tOpts = useTranscriptionOptions();
  const [saveError, setSaveError] = useState<string | null>(null);
  const stopRef = useRef<() => void>(() => undefined);
  const capture = useRef<Capture | null>(null);
  const recorder = useRef<LiveRecorder | null>(null);
  const recId = useRef<string | null>(null);
  const startedAt = useRef(0);
  const accumulated = useRef(0);
  const silentSince = useRef<number | null>(null);

  const folders = useQuery({ queryKey: ['folders'], queryFn: () => api<{ folders: Folder[] }>('/folders') });

  useEffect(() => {
    if (!caps.mic) return;
    listMics().then((l) => setMics(l)).catch(() => undefined);
  }, [caps.mic, phase]);

  // Level meter + silence detection loop (runs while a capture is open).
  useEffect(() => {
    if (phase !== 'testing' && phase !== 'recording') return;
    const buf = new Uint8Array(new ArrayBuffer(1024));
    let raf = 0;
    let lastUi = 0;
    const tick = (now: number) => {
      const c = capture.current;
      if (c) {
        const l = readLevel(c.analyser, buf);
        // Detection logic runs every frame, but React state only changes when something visibly changes (no 60 fps re-render).
        if (l > 0.012) { setSignalSeen(true); silentSince.current = null; setWarnings((w) => (w.some((x) => x.startsWith('Aucun signal')) ? w.filter((x) => !x.startsWith('Aucun signal')) : w)); }
        else if (!paused) {
          silentSince.current ??= performance.now();
          if (performance.now() - silentSince.current > 8000) setWarnings((w) => (w.some((x) => x.startsWith('Aucun signal')) ? w : [...w, 'Aucun signal audio détecté depuis 8 s. Vérifiez le micro, le volume ou la source partagée.']));
        }
        if (now - lastUi > 90) {
          lastUi = now;
          setLevel((prev) => (Math.abs(prev - l) > 0.008 ? l : prev));
          if (phase === 'recording' && !paused) setElapsed(Math.floor((accumulated.current + (performance.now() - startedAt.current) / 1000) * 4) / 4);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, paused]);

  // Leaving the page must release devices and warn if a recording is live.
  // (Le nettoyage de la capture ne doit PAS dépendre de `phase` : sinon chaque changement de phase
  // coupe le micro / le partage et ferme l'AudioContext, d'où un enregistrement muet.)
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (phase === 'recording') e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [phase]);
  useEffect(() => () => { capture.current?.stop(); }, []);

  const open = useCallback(async () => {
    setError(null);
    setWarnings([]);
    setSignalSeen(false);
    silentSince.current = null;
    const c = await openCapture(mode, micId || undefined, {
      onSourceEnded: (which) => {
        const label = which === 'system' ? 'Le partage du son (système/onglet) a été arrêté' : 'Le microphone a été déconnecté';
        setWarnings((w) => [...w, `${label}. ${which === 'system' && mode === 'MIC_SYSTEM' ? 'L’enregistrement continue avec le micro seul.' : 'L’enregistrement va être terminé.'}`]);
        if (!(which === 'system' && mode === 'MIC_SYSTEM')) setTimeout(() => stopRef.current(), 300);
      },
    });
    capture.current = c;
    setAnalyser(c.analyser);
    setNotes(c.notes);
    return c;
  }, [mode, micId]);

  const test = async () => {
    try {
      await open();
      setPhase('testing');
    } catch (e) {
      setError(e instanceof CaptureError ? { message: e.message, hint: e.hint } : { message: errMsg(e) });
    }
  };
  const endTest = () => { capture.current?.stop(); capture.current = null; setAnalyser(null); setPhase('setup'); setLevel(0); };

  const start = async () => {
    try {
      if (!capture.current) await open();
      const c = capture.current!;
      const created = await api<{ recording: { id: string } }>('/recordings', { body: { source: mode, title: title || undefined, language: language || undefined, folderId: folderId || undefined, glossary: tOpts.glossary || undefined, highQuality: tOpts.highQuality || undefined } });
      recId.current = created.recording.id;
      const r = new LiveRecorder(c.stream, created.recording.id, (status, uploaded, pending) => setLink({ status, uploaded, pending }));
      recorder.current = r;
      r.start();
      accumulated.current = 0;
      startedAt.current = performance.now();
      setElapsed(0);
      setPaused(false);
      setPhase('recording');
    } catch (e) {
      capture.current?.stop();
      capture.current = null;
      setError(e instanceof CaptureError ? { message: e.message, hint: e.hint } : { message: errMsg(e) });
      setPhase('setup');
    }
  };

  const togglePause = () => {
    const r = recorder.current;
    if (!r) return;
    if (paused) { r.resume(); startedAt.current = performance.now(); setPaused(false); }
    else { r.pause(); accumulated.current += (performance.now() - startedAt.current) / 1000; setPaused(true); }
  };

  const stop = useCallback(async () => {
    const r = recorder.current;
    const id = recId.current;
    if (!r || !id || phase === 'saving') return;
    setPhase('saving');
    setSaveError(null);
    const duration = paused ? accumulated.current : accumulated.current + (performance.now() - startedAt.current) / 1000;
    try {
      await r.stop();
      capture.current?.stop();
      capture.current = null;
      await api(`/recordings/${id}/finalize`, { body: { durationSec: Math.round(duration), language: language || undefined } });
      nav(`/recordings/${id}`);
    } catch (e) {
      // Nothing is lost: the audio stays queued. Freeze the clock and offer a retry button.
      accumulated.current = duration;
      setElapsed(duration);
      setPaused(true);
      setSaveError(errMsg(e));
      toast(`Envoi incomplet : ${errMsg(e)}`, 'error');
      setPhase('recording');
    }
  }, [language, nav, paused, phase, toast]);
  useEffect(() => { stopRef.current = () => void stop(); }, [stop]);

  const cancel = async () => {
    if (!(await confirm({ title: 'Annuler cet enregistrement ?', message: 'L’enregistrement en cours sera supprimé définitivement : l’audio déjà capté sera perdu.', confirmLabel: 'Supprimer l’enregistrement', cancelLabel: 'Continuer d’enregistrer' }))) return;
    capture.current?.stop();
    capture.current = null;
    if (recId.current) await api(`/recordings/${recId.current}/cancel`, { method: 'POST' }).catch(() => undefined);
    recorder.current = null;
    recId.current = null;
    setPhase('setup');
  };

  const selected = MODES.find((m) => m.id === mode)!;
  const unsupported = !caps.mic || !caps.recorder || (selected.needsDisplay && !caps.display);

  if (phase === 'recording' || phase === 'saving') {
    return (
      <div className="mx-auto max-w-2xl">
        <PageHeader title={paused ? 'En pause' : 'Enregistrement en cours'} sub={selected.label} />
        <div className="rounded-xl border border-line bg-surface p-6">
          <div className="flex items-baseline justify-between">
            <span className="font-mono text-4xl font-semibold tabular-nums tracking-tight" aria-live="off">{fmtClock(elapsed)}</span>
            <span className={`flex items-center gap-1.5 text-xs ${link.status === 'connected' ? 'text-muted' : 'text-warn'}`}>
              {link.status === 'connected' ? <Wifi className="size-3.5" /> : <WifiOff className="size-3.5" />}
              {link.status === 'connected' ? `Sauvegarde progressive · ${link.uploaded} segment(s)` : link.status === 'retrying' ? `Connexion perdue, nouvelle tentative… (${link.pending} en attente)` : 'Le serveur refuse les données'}
            </span>
          </div>
          <Waveform analyser={analyser} active={!paused} />
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-sunken" aria-label="Niveau sonore" role="meter" aria-valuenow={Math.round(level * 100)} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-accent transition-[width] duration-75" style={{ width: `${Math.min(100, level * 260)}%` }} />
          </div>
          {saveError && <p role="alert" className="mt-3 rounded-lg border border-danger/40 bg-danger/5 p-3 text-sm text-danger">L’envoi de l’enregistrement a échoué : {saveError}. Votre audio est conservé : cliquez sur « Relancer l’envoi » (gardez cette page ouverte).</p>}
          {warnings.map((w) => <p key={w} role="alert" className="mt-3 flex gap-2 text-sm text-warn"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{w}</p>)}
          <div className="mt-6 flex items-center gap-2">
            <Button variant="primary" onClick={() => void stop()} loading={phase === 'saving'}>{saveError ? <><RefreshCw className="size-4" />Relancer l’envoi</> : <><Square className="size-4" />Terminer et transcrire</>}</Button>
            {!saveError && <Button onClick={togglePause} disabled={phase === 'saving'}>{paused ? <><Play className="size-4" />Reprendre</> : <><Pause className="size-4" />Pause</>}</Button>}
            <Button variant="ghost" className="ml-auto" onClick={() => void cancel()} disabled={phase === 'saving'}><Trash2 className="size-4" />Annuler</Button>
          </div>
          <p className="mt-4 text-xs text-muted">La transcription démarre à la fin de l’enregistrement. Seul l’audio est capté ; aucune image n’est conservée.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Nouvel enregistrement" sub="Choisissez la source audio, testez, puis démarrez." />
      <fieldset data-tour="record-sources" className="mb-6">
        <legend className="mb-2 text-sm font-medium">Source audio</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {MODES.map((m) => {
            const off = m.needsDisplay && !caps.display;
            return (
              <label key={m.id} className={`flex cursor-pointer gap-3 rounded-xl border p-3.5 transition-colors ${mode === m.id ? 'border-accent bg-accent-soft' : 'border-line bg-surface hover:bg-sunken'} ${off ? 'opacity-50' : ''}`}>
                <input type="radio" name="mode" className="sr-only" checked={mode === m.id} disabled={off} onChange={() => { setMode(m.id); setError(null); }} />
                <m.icon className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
                <span><span className="block text-sm font-medium">{m.label}</span><span className="block text-xs text-muted">{m.desc}</span></span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {selected.needsDisplay && (
        <div className="mb-6 rounded-lg border border-line bg-sunken p-3.5 text-sm">
          <p className="font-medium">Avant de démarrer</p>
          <p className="mt-1 text-muted">{mode === 'TAB' ? 'Choisissez l’onglet à capter et cochez « Partager l’audio de l’onglet ».' : 'Dans la fenêtre du navigateur, choisissez « Écran entier » et cochez « Partager l’audio du système ».'} L’image n’est jamais enregistrée.</p>
          {!caps.chromium && <p className="mt-2 text-warn">Ce navigateur ne transmet généralement pas le son du système. Utilisez Chrome ou Edge sous Windows.</p>}
          {!caps.windows && caps.chromium && mode !== 'TAB' && <p className="mt-2 text-warn">Le son du système n’est capté que sous Windows (et ChromeOS). Sur macOS/Linux, seul le son d’un onglet est disponible.</p>}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Titre (optionnel)"><Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Réunion du lundi" maxLength={200} /></Field>
        <Field label="Langue parlée"><Select value={language} onChange={(e) => setLanguage(e.target.value)}><option value="">Détection automatique</option><option value="fr">Français</option><option value="en">Anglais</option><option value="es">Espagnol</option><option value="de">Allemand</option><option value="it">Italien</option><option value="pt">Portugais</option></Select></Field>
        {(mode === 'MICROPHONE' || mode === 'MIC_SYSTEM') && (
          <Field label="Microphone"><Select value={micId} onChange={(e) => setMicId(e.target.value)}><option value="">Par défaut du système</option>{mics.map((m, i) => <option key={m.deviceId} value={m.deviceId}>{m.label || `Microphone ${i + 1}`}</option>)}</Select></Field>
        )}
        <Field label="Dossier"><Select value={folderId} onChange={(e) => setFolderId(e.target.value)}><option value="">Aucun</option>{flatFolders(folders.data?.folders ?? []).map((f) => <option key={f.id} value={f.id}>{folderLabel(f)}</option>)}</Select></Field>
      </div>

      <TranscriptionOptions {...tOpts} />

      {phase === 'testing' && (
        <div className="mt-6 rounded-xl border border-line bg-surface p-4">
          <Waveform analyser={analyser} active />
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunken"><div className="h-full rounded-full bg-accent transition-[width] duration-75" style={{ width: `${Math.min(100, level * 260)}%` }} /></div>
          <p className="mt-2 flex items-center gap-1.5 text-sm">{signalSeen ? <><Check className="size-4 text-ok" />Signal détecté — la source fonctionne.</> : <span className="text-muted">Parlez ou lancez un son… aucun signal pour l’instant.</span>}</p>
          {notes.map((n) => <p key={n} className="mt-2 text-sm text-warn">{n}</p>)}
          {warnings.map((w) => <p key={w} role="alert" className="mt-2 text-sm text-warn">{w}</p>)}
          <div className="mt-3 flex gap-2"><Button variant="primary" onClick={() => void start()} disabled={!consent}>Démarrer l’enregistrement</Button><Button onClick={endTest}>Arrêter le test</Button></div>
        </div>
      )}

      {error && (
        <div role="alert" className="mt-6 rounded-lg border border-danger/40 bg-danger/5 p-3.5 text-sm">
          <p className="font-medium text-danger">{error.message}</p>
          {error.hint && <p className="mt-1 text-muted">{error.hint}</p>}
          {selected.needsDisplay && mode !== 'MICROPHONE' && <p className="mt-2 text-muted">Alternative : enregistrez avec « Microphone », ou exportez l’audio depuis l’application source puis utilisez « Importer un fichier ».</p>}
        </div>
      )}
      {unsupported && <p className="mt-6 text-sm text-danger">Cette source n’est pas disponible dans ce navigateur. Utilisez Chrome ou Edge (HTTPS requis).</p>}

      <label data-tour="record-consent" className="mt-6 flex cursor-pointer items-start gap-2.5 text-sm">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 size-4 accent-[var(--accent)]" />
        <span>J’ai informé les participants que la conversation est enregistrée et transcrite, et j’ai leur accord lorsque la loi l’exige. <span className="text-muted">L’audio est envoyé temporairement à l’IA pour la transcription, puis supprimé du serveur Summyvoc.</span></span>
      </label>

      {phase === 'setup' && (
        <div className="mt-5 flex flex-wrap gap-2">
          <Button onClick={() => void test()} disabled={unsupported}>Tester l’audio</Button>
          <Button variant="primary" onClick={() => void start()} disabled={unsupported || !consent}><Mic className="size-4" />Démarrer</Button>
        </div>
      )}
    </div>
  );
}
