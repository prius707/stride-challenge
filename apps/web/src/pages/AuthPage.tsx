import { Footprints, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client.js';
import { api } from '../api/endpoints.js';
import { useAuth } from '../context/AuthContext.js';

type AuthTab = 'login' | 'signup' | 'reset';

export function AuthPage() {
  const [searchParams] = useSearchParams();
  const initialMode = searchParams.get('mode');
  const initialInvite = searchParams.get('invite') ?? '';

  const [tab, setTab] = useState<AuthTab>(
    initialMode === 'signup' ? 'signup' : initialMode === 'reset' ? 'reset' : 'login',
  );
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState(initialInvite);
  const [resetCode, setResetCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { login, signup } = useAuth();
  const navigate = useNavigate();

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);

    try {
      if (tab === 'login') {
        await login(username.trim(), password);
        navigate('/');
      } else if (tab === 'signup') {
        await signup({
          inviteCode: inviteCode.trim(),
          username: username.trim(),
          displayName: displayName.trim(),
          password,
        });
        navigate('/');
      } else {
        await api.resetPassword({
          username: username.trim(),
          resetCode: resetCode.trim(),
          newPassword: password,
        });
        setNotice('Password updated! You can now sign in with your new password.');
        setPassword('');
        setResetCode('');
        setTab('login');
      }
    } catch (err) {
      if (err instanceof ApiError) {
        const firstIssue = err.issues?.[0]?.message;
        setError(firstIssue ? `${err.message}: ${firstIssue}` : err.message);
      } else {
        setError('Could not reach the Stride Challenge API server.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-md py-6">
      <div className="mb-6 text-center">
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-sm">
          <Footprints className="h-6 w-6" />
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Stride Challenge</h1>
        <p className="mt-1 text-sm text-slate-600">
          Private step &amp; distance challenges. Zero emails, zero tracking.
        </p>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
        <div className="mb-5 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 text-xs font-semibold">
          {(
            [
              ['login', 'Sign In'],
              ['signup', 'Invite Signup'],
              ['reset', 'Reset'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setTab(key);
                setError(null);
              }}
              className={`rounded-lg py-2 transition-colors ${
                tab === key
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {notice && (
          <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            {notice}
          </div>
        )}

        {error && (
          <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {tab === 'signup' && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">Invite Code</label>
              <input
                type="text"
                required
                value={inviteCode}
                onChange={(e) => setInviteCode(e.target.value)}
                placeholder="STRIDE-XXXXXXXX"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Username (pseudonymous — no email needed)
            </label>
            <input
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="trail_walker"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
            />
          </div>

          {tab === 'signup' && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Leaderboard Display Name
              </label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Shown on leaderboards"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
              />
            </div>
          )}

          {tab === 'reset' && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Admin-Issued One-Time Reset Code
              </label>
              <input
                type="text"
                required
                value={resetCode}
                onChange={(e) => setResetCode(e.target.value)}
                placeholder="RST-XXXXXXXXXX"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm uppercase focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              {tab === 'reset' ? 'New Password (10+ characters)' : 'Password'}
            </label>
            <input
              type="password"
              required
              minLength={tab === 'login' ? 1 : 10}
              autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={tab === 'login' ? '••••••••••' : 'At least 10 characters'}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-200"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
          >
            {submitting
              ? 'Please wait...'
              : tab === 'login'
                ? 'Sign In'
                : tab === 'signup'
                  ? 'Create Pseudonymous Account'
                  : 'Update Password'}
          </button>
        </form>

        <div className="mt-5 flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          <span>
            Only daily step counts and daily distance ever leave your phone, automatically purged
            after 180 days.{' '}
            <Link to="/privacy" className="font-medium text-emerald-700 underline">
              Read our privacy guarantees
            </Link>
            .
          </span>
        </div>
      </div>
    </div>
  );
}
