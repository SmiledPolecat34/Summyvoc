import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { render } from '@testing-library/react';
import { vi } from 'vitest';
import { AuthProvider, ToastProvider } from '../src/hooks/core';
import { ConfirmProvider } from '../src/components/Confirm';

export const USER = {
  user: { id: 'u1', name: 'Alice', email: 'alice@test.io', role: 'USER', mustChangePassword: false, preferences: {} },
  quota: { limits: { dailyAudioMinutes: 120, dailyLlmRequests: 200, storageMb: 100 }, used: { audioMinutes: 0, llmRequests: 0 } },
};
export const ADMIN = { ...USER, user: { ...USER.user, id: 'a1', name: 'Admin', email: 'admin@test.io', role: 'ADMIN' } };

export type Handler = (ctx: { path: string; query: URLSearchParams; body: unknown; method: string }) => unknown;
export interface Call { method: string; path: string; query: string; body: unknown }

/** Faux serveur HTTP : une entrée « METHODE /chemin » → réponse JSON, Response brute, ou fonction. */
export function mockApi(routes: Record<string, Handler | unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.pathname.replace(/^\/api/, '');
    let body: unknown;
    if (typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    calls.push({ method, path, query: url.search, body });
    const h = routes[`${method} ${path}`];
    if (h === undefined) return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: `non simulé : ${method} ${path}` } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    const out = typeof h === 'function' ? await (h as Handler)({ path, query: url.searchParams, body, method }) : h;
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  return calls;
}

export const apiError = (status: number, message: string, code = 'ERROR', details?: unknown) =>
  new Response(JSON.stringify({ error: { code, message, details } }), { status, headers: { 'Content-Type': 'application/json' } });
export const noContent = () => new Response(null, { status: 204 });

/** Affiche une page dans les mêmes fournisseurs que l'application (requêtes, routes, notifications, session). */
export function renderPage(ui: ReactElement, opts: { route?: string; path?: string; extra?: ReactElement } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0, gcTime: 0 }, mutations: { retry: false } } });
  const route = opts.route ?? '/';
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <ToastProvider>
          <ConfirmProvider><AuthProvider>
            {opts.extra}
            <Routes>
              <Route path={opts.path ?? '*'} element={ui} />
              <Route path="*" element={<div data-testid="elsewhere">ailleurs</div>} />
            </Routes>
          </AuthProvider></ConfirmProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
