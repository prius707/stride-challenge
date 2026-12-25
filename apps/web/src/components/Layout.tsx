import { Footprints, KeyRound, LogOut, PlusCircle, Settings, ShieldCheck, Trophy } from 'lucide-react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.js';

export function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  async function handleLogout() {
    await logout();
    navigate('/auth');
  }

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
      isActive
        ? 'bg-emerald-50 text-emerald-700'
        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
    }`;

  return (
    <div className="flex min-h-screen flex-col bg-slate-50">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <Link to="/" className="flex items-center gap-2 font-semibold text-slate-900">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-600 text-white">
              <Footprints className="h-4 w-4" />
            </span>
            <span className="tracking-tight">Stride Challenge</span>
          </Link>

          <nav className="flex flex-wrap items-center gap-1">
            {user ? (
              <>
                <NavLink to="/" end className={navLinkClass}>
                  <Trophy className="h-4 w-4" />
                  Challenges
                </NavLink>
                <NavLink to="/challenges/new" className={navLinkClass}>
                  <PlusCircle className="h-4 w-4" />
                  New
                </NavLink>
                {user.role === 'admin' && (
                  <NavLink to="/admin/invites" className={navLinkClass}>
                    <KeyRound className="h-4 w-4" />
                    Invites
                  </NavLink>
                )}
                <NavLink to="/settings" className={navLinkClass}>
                  <Settings className="h-4 w-4" />
                  Settings
                </NavLink>
              </>
            ) : (
              <NavLink to="/auth" className={navLinkClass}>
                Sign In
              </NavLink>
            )}
            <NavLink to="/privacy" className={navLinkClass}>
              <ShieldCheck className="h-4 w-4" />
              Privacy
            </NavLink>
          </nav>

          {user && (
            <div className="flex items-center gap-2">
              <div className="hidden text-right sm:block">
                <div className="text-sm font-medium text-slate-900">{user.displayName}</div>
                <div className="text-xs text-slate-500">@{user.username}</div>
              </div>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                title="Sign out"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">
        <Outlet />
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-4 text-xs text-slate-500">
          <span>Self-hosted &amp; privacy-first: daily step &amp; distance totals only.</span>
          <Link to="/privacy" className="font-medium text-emerald-700 hover:underline">
            Privacy Policy &amp; 180-Day Retention
          </Link>
        </div>
      </footer>
    </div>
  );
}
