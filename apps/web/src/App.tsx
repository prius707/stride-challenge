import type { ReactNode } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout.js';
import { AuthProvider, useAuth } from './context/AuthContext.js';
import { AdminInvitesPage } from './pages/AdminInvitesPage.js';
import { AuthPage } from './pages/AuthPage.js';
import { ChallengeDetailPage } from './pages/ChallengeDetailPage.js';
import { ChallengesPage } from './pages/ChallengesPage.js';
import { CreateChallengePage } from './pages/CreateChallengePage.js';
import { PrivacyPolicyPage } from './pages/PrivacyPolicyPage.js';
import { SettingsPage } from './pages/SettingsPage.js';

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return <div className="py-16 text-center text-sm text-slate-500">Loading session...</div>;
  }
  if (!user) {
    return <Navigate to="/auth" replace />;
  }
  return <>{children}</>;
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return <div className="py-16 text-center text-sm text-slate-500">Loading session...</div>;
  }
  if (!user) {
    return <Navigate to="/auth" replace />;
  }
  if (user.role !== 'admin') {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

function PublicOnlyAuth() {
  const { user, isLoading } = useAuth();
  if (isLoading) {
    return <div className="py-16 text-center text-sm text-slate-500">Loading session...</div>;
  }
  if (user) {
    return <Navigate to="/" replace />;
  }
  return <AuthPage />;
}

export function App() {
  return (
    <AuthProvider>
      <HashRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/auth" element={<PublicOnlyAuth />} />
            <Route path="/privacy" element={<PrivacyPolicyPage />} />

            <Route
              path="/"
              element={
                <RequireAuth>
                  <ChallengesPage />
                </RequireAuth>
              }
            />
            <Route
              path="/challenges/new"
              element={
                <RequireAuth>
                  <CreateChallengePage />
                </RequireAuth>
              }
            />
            <Route
              path="/challenges/:challengeId"
              element={
                <RequireAuth>
                  <ChallengeDetailPage />
                </RequireAuth>
              }
            />
            <Route
              path="/settings"
              element={
                <RequireAuth>
                  <SettingsPage />
                </RequireAuth>
              }
            />
            <Route
              path="/admin/invites"
              element={
                <RequireAdmin>
                  <AdminInvitesPage />
                </RequireAdmin>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </AuthProvider>
  );
}
