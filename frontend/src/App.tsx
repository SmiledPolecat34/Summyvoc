import { lazy, Suspense } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './hooks/core';
import { AppLayout } from './layouts/AppLayout';
import { Skeleton } from './components/ui';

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

const Fallback = () => (
  <div className="space-y-3 p-8"><Skeleton className="h-6 w-48" /><Skeleton className="h-32 w-full" /><Skeleton className="h-32 w-full" /></div>
);

function Protected() {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return <Fallback />;
  if (!me) return <Navigate to="/login" replace />;
  if (me.user.mustChangePassword && loc.pathname !== '/settings') return <Navigate to="/settings" replace />;
  return <AppLayout><Suspense fallback={<Fallback />}><Outlet /></Suspense></AppLayout>;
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
          <Route path="integrations" element={<IntegrationsPage />} />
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
