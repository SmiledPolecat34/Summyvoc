import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Mic } from 'lucide-react';
import { useAuth, errMsg } from '../../hooks/core';
import { api } from '../../services/api';
import { Button, Field, Input, PasswordInput } from '../../components/ui';

export default function Login() {
  const { me, loading, refresh } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!loading && me) return <Navigate to="/" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/auth/login', { body: { email, password } });
      await refresh();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-full place-items-center px-4 py-12">
      <form onSubmit={(e) => void submit(e)} className="w-full max-w-sm space-y-5">
        <div className="mb-8 flex items-center gap-2.5">
          <span className="grid size-9 place-items-center rounded-xl bg-accent text-accent-ink"><Mic className="size-5" aria-hidden /></span>
          <span className="text-lg font-semibold tracking-tight">Summyvoc</span>
        </div>
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Connexion</h1>
          <p className="mt-1 text-sm text-muted">Espace privé. Les comptes sont créés par un administrateur.</p>
        </div>
        <Field label="Adresse e-mail"><Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></Field>
        <Field label="Mot de passe"><PasswordInput autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <Button type="submit" variant="primary" loading={busy} className="w-full">Se connecter</Button>
        <p className="pt-2 text-center text-xs text-muted"><Link to="/legal/privacy" className="hover:text-ink hover:underline">Confidentialité</Link> · <Link to="/legal/terms" className="hover:text-ink hover:underline">Conditions</Link> · <Link to="/legal/cookies" className="hover:text-ink hover:underline">Cookies</Link></p>
      </form>
    </div>
  );
}
