import { Component, type ReactNode } from 'react';
import { Button } from './ui';

export class PageErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override render() {
    if (!this.state.failed) return this.props.children;
    return <div role="alert" className="mx-auto max-w-lg rounded-xl border border-line bg-surface p-6"><h1 className="text-lg font-semibold">Cette page n’a pas pu s’afficher</h1><p className="mb-4 mt-2 text-sm text-muted">Rechargez la page pour réessayer. Si le problème persiste, signalez-le depuis le menu.</p><Button onClick={() => window.location.reload()}>Recharger la page</Button></div>;
  }
}
