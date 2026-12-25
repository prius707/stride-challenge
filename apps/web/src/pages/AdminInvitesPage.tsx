import { Ban, Check, Copy, KeyRound, Link2, PlusCircle, ShieldAlert, Users } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError } from '../api/client.js';
import { api } from '../api/endpoints.js';
import type { InviteCode, PublicUser } from '../api/types.js';
import { formatRelativeSyncTime } from '../lib/format.js';

function getInviteStatus(invite: InviteCode): { label: string; className: string } {
  if (invite.revokedAt) {
    return { label: 'Revoked', className: 'bg-rose-100 text-rose-800' };
  }
  if (invite.expiresAt && new Date(invite.expiresAt).getTime() <= Date.now()) {
    return { label: 'Expired', className: 'bg-slate-200 text-slate-700' };
  }
  if (invite.usesCount >= invite.maxUses) {
    return { label: 'Exhausted', className: 'bg-amber-100 text-amber-800' };
  }
  return { label: 'Active', className: 'bg-emerald-100 text-emerald-800' };
}

export function AdminInvitesPage() {
  const [invites, setInvites] = useState<InviteCode[]>([]);
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [label, setLabel] = useState('');
  const [maxUses, setMaxUses] = useState(10);
  const [expiresInDays, setExpiresInDays] = useState<string>('14');
  const [creating, setCreating] = useState(false);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [issuedReset, setIssuedReset] = useState<{
    username: string;
    resetCode: string;
    expiresAt: string;
  } | null>(null);

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [invitesRes, usersRes] = await Promise.all([api.listInvites(), api.listAdminUsers()]);
      setInvites(invitesRes.invites);
      setUsers(usersRes.users);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load admin data');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  async function handleCreateInvite(event: FormEvent) {
    event.preventDefault();
    setCreating(true);
    setError(null);
    try {
      const days = expiresInDays.trim() ? Number.parseInt(expiresInDays, 10) : undefined;
      await api.createInvite({
        label: label.trim() || undefined,
        maxUses,
        expiresInDays: days,
      });
      setLabel('');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create invite code');
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(inviteId: string) {
    setError(null);
    try {
      await api.revokeInvite(inviteId);
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not revoke invite');
    }
  }

  async function handleCopyText(id: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  }

  function buildInviteLink(code: string): string {
    const base = `${window.location.origin}${window.location.pathname}`;
    return `${base}#/auth?mode=signup&invite=${encodeURIComponent(code)}`;
  }

  async function handleIssueResetCode(targetUser: PublicUser) {
    setError(null);
    try {
      const res = await api.issuePasswordResetCode(targetUser.id);
      setIssuedReset({
        username: res.username,
        resetCode: res.resetCode,
        expiresAt: res.expiresAt,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not issue reset code');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Admin Invites &amp; Member Directory
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Mint private signup codes and issue email-free one-time password reset codes. By design,
          this panel never displays personal step or distance data.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {/* Newly issued reset code banner */}
      {issuedReset && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              <ShieldAlert className="h-4 w-4 text-amber-700" />
              One-Time Password Reset Code for @{issuedReset.username}
            </div>
            <button
              type="button"
              onClick={() => setIssuedReset(null)}
              className="text-xs font-medium text-amber-800 underline"
            >
              Dismiss
            </button>
          </div>
          <p className="mt-1 text-xs text-amber-900">
            Share this code out-of-band (valid until{' '}
            {new Date(issuedReset.expiresAt).toLocaleString()}). It is stored hashed and cannot be
            viewed again.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <code className="rounded-lg bg-white px-3 py-1.5 font-mono text-sm font-bold text-slate-900 ring-1 ring-amber-200">
              {issuedReset.resetCode}
            </code>
            <button
              type="button"
              onClick={() => void handleCopyText('reset-code', issuedReset.resetCode)}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800"
            >
              {copiedId === 'reset-code' ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Code
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Create invite form */}
      <form
        onSubmit={(e) => void handleCreateInvite(e)}
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <KeyRound className="h-4 w-4 text-emerald-600" />
          Generate Private Invite Code
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Label (optional)
            </label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Engineering Dept / Friends"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">Max Uses</label>
            <input
              type="number"
              min={1}
              max={500}
              required
              value={maxUses}
              onChange={(e) => setMaxUses(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Expires In (days)
            </label>
            <input
              type="number"
              min={1}
              max={365}
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
              placeholder="No expiry"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="mt-4 flex justify-end">
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <PlusCircle className="h-4 w-4" />
            {creating ? 'Generating...' : 'Create Invite Code'}
          </button>
        </div>
      </form>

      {/* Invites table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="border-b border-slate-200 px-5 py-3.5 text-sm font-semibold text-slate-900">
          Invite Codes ({invites.length})
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Label</th>
                <th className="px-4 py-3">Usage</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                    Loading invite codes...
                  </td>
                </tr>
              ) : invites.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                    No invite codes yet. Generate one above to invite friends or coworkers.
                  </td>
                </tr>
              ) : (
                invites.map((invite) => {
                  const status = getInviteStatus(invite);
                  return (
                    <tr key={invite.id}>
                      <td className="whitespace-nowrap px-4 py-3 font-mono font-semibold text-slate-900">
                        {invite.code}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{invite.label ?? '—'}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-slate-700">
                        {invite.usesCount} / {invite.maxUses}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${status.className}`}
                        >
                          {status.label}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopyText(`code-${invite.id}`, invite.code)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            title="Copy invite code"
                          >
                            {copiedId === `code-${invite.id}` ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            Code
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopyText(
                                `link-${invite.id}`,
                                buildInviteLink(invite.code),
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            title="Copy signup link"
                          >
                            {copiedId === `link-${invite.id}` ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Link2 className="h-3.5 w-3.5" />
                            )}
                            Link
                          </button>
                          {!invite.revokedAt && (
                            <button
                              type="button"
                              onClick={() => void handleRevoke(invite.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                            >
                              <Ban className="h-3.5 w-3.5" />
                              Revoke
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pseudonymous Member Directory (zero health data) */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex items-center gap-2 border-b border-slate-200 px-5 py-3.5 text-sm font-semibold text-slate-900">
          <Users className="h-4 w-4 text-slate-500" />
          Pseudonymous Accounts ({users.length})
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">Display Name</th>
                <th className="px-4 py-3">Username</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Sync Status</th>
                <th className="px-4 py-3 text-right">Recovery</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((member) => (
                <tr key={member.id}>
                  <td className="px-4 py-3 font-medium text-slate-900">{member.displayName}</td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">@{member.username}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                        member.role === 'admin'
                          ? 'bg-purple-100 text-purple-800'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {member.role}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">
                    {formatRelativeSyncTime(member.lastSyncedAt)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => void handleIssueResetCode(member)}
                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Issue Reset Code
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
