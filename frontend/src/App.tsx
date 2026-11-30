import { lazy, Suspense } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './hooks/core';
import { AppLayout } from './layouts/AppLayout';
import { PageSkeleton } from './components/LoadingSkeletons';
import { PageErrorBoundary } from './components/PageErrorBoundary';
import { hasConsented } from './features/legal/consent';

const Login = lazy(() => import('./features/auth/Login'));
const Dashboard = lazy(() => import('./features/dashboard/Dashboard'));
const RecordPage = lazy(() => import('./features/recording/RecordPage'));
const ImportPage = lazy(() => import('./features/recording/ImportPage'));
const RecordingsList = lazy(() => import('./features/transcription/RecordingsList'));
const RecordingPage = lazy(() => import('./features/transcription/RecordingPage'));
const StudyHub = lazy(() => import('./features/study/StudyHub'));
const QuizPlayer = lazy(() => import('./features/quizzes/QuizPlayer'));
const ChatPage = lazy(() => import('./features/chat/ChatPage'));
const FoldersPage = lazy(() => import('./features/dashboard/FoldersPage'));
const IntegrationsPage = lazy(() => import('./features/integrations/IntegrationsPage'));
const SettingsPage = lazy(() => import('./features/auth/SettingsPage'));
const AdminPage = lazy(() => import('./features/admin/AdminPage'));
const StoragePage = lazy(() => import('./features/storage/StoragePage'));
const ReportPage = lazy(() => import('./features/report/ReportPage'));
const HelpPage = lazy(() => import('./features/help/HelpPage'));
const JobsPage = lazy(() => import('./features/jobs/JobsPage'));
const LegalPage = lazy(() => import('./features/legal/LegalPage'));
const ConsentPage = lazy(() => import('./features/legal/ConsentPage'));

function Fallback() {
  const { pathname } = useLocation();
  return <PageSkeleton path={pathname} />;
}

function Protected() {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Fallback />;
  if (!me) return <Navigate to="/login" replace />;
  // Gate order: temporary password -> acceptance of the terms/privacy/recording duties -> app (+ tutorial).
  // While the password must be changed, ONLY /settings is reachable: the consent gate must not bounce the user back to
  // /consent from there (that made the two redirects ping-pong forever).
  if (me.user.mustChangePassword) {
    if (loc.pathname !== '/settings') return <Navigate to="/settings" replace />;
  } else {
    if (!hasConsented(me.user.preferences)) return loc.pathname === '/consent' ? <Suspense fallback={<Fallback />}><Outlet /></Suspense> : <Navigate to="/consent" replace />;
    if (loc.pathname === '/consent') return <Navigate to="/" replace />;
  }
  return <AppLayout><PageErrorBoundary key={loc.pathname}><Suspense fallback={<Fallback />}><Outlet /></Suspense></PageErrorBoundary></AppLayout>;
}

function AdminOnly() {
  const { me } = useAuth();
  return me?.user.role === 'ADMIN' ? <Outlet /> : <Navigate to="/" replace />;
}

export function App() {
  return (
    <Suspense fallback={<Fallback />}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/legal/:doc" element={<LegalPage />} />
        <Route element={<Protected />}>
          <Route index element={<Dashboard />} />
          <Route path="record" element={<RecordPage />} />
          <Route path="import" element={<ImportPage />} />
          <Route path="recordings" element={<RecordingsList mode="all" />} />
          <Route path="favorites" element={<RecordingsList mode="favorites" />} />
          <Route path="summaries" element={<RecordingsList mode="SUMMARY" />} />
          <Route path="study-sheets" element={<RecordingsList mode="STUDY_SHEET" />} />
          <Route path="recordings/:id" element={<RecordingPage />} />
          <Route path="study" element={<StudyHub />} />
          <Route path="quizzes/:id" element={<QuizPlayer />} />
          <Route path="chat" element={<ChatPage />} />
          <Route path="chat/:id" element={<ChatPage />} />
          <Route path="folders" element={<FoldersPage />} />
          <Route path="storage" element={<StoragePage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
          <Route path="consent" element={<ConsentPage />} />
          <Route path="help" element={<HelpPage />} />
          <Route path="report" element={<ReportPage />} />
          <Route path="jobs" element={<JobsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route element={<AdminOnly />}>
            <Route path="admin" element={<AdminPage />} />
          </Route>
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
