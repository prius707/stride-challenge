import { Database, Lock, ShieldCheck, Smartphone, Trash2 } from 'lucide-react';

export function PrivacyPolicyPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-6">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-emerald-700">
          <ShieldCheck className="h-4 w-4" />
          Public Privacy Policy &amp; Data Minimization Commitment
        </div>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-slate-900">
          Stride Challenge Privacy Policy
        </h1>
        <p className="mt-2 text-sm text-slate-700">
          Stride Challenge is a private, self-hosted step and distance challenge platform built for
          friends and coworkers. We intentionally collect the bare minimum data needed to score
          friendly challenges—and nothing else.
        </p>
      </div>

      <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-700 shadow-xs">
        <section className="space-y-2">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Smartphone className="h-4 w-4 text-emerald-600" />
            1. Strict Health Permissions (Read-Only)
          </h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong>Apple HealthKit (iOS):</strong> Read-only access strictly to{' '}
              <code>StepCount</code> and <code>DistanceWalkingRunning</code>. We never request
              write permissions, heart rate, sleep, weight, location, or workout routes.
            </li>
            <li>
              <strong>Google Health Connect (Android):</strong> Read-only access strictly to{' '}
              <code>Steps</code> and <code>Distance</code>.
            </li>
            <li>
              <strong>On-Device Aggregation:</strong> Your phone calculates a single daily total per
              local calendar date (excluding manually entered health records) and transmits ONLY{' '}
              <code>{'{ date, steps, distance_meters }'}</code>. Raw timestamped samples and device
              metadata never leave your device.
            </li>
            <li>
              <strong>In-App Privacy &amp; Sync Log:</strong> The mobile app retains the last 5
              exact outbound JSON payloads locally on your device so you can inspect everything sent
              to the server.
            </li>
          </ul>
        </section>

        <section className="space-y-2 border-t border-slate-100 pt-4">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Lock className="h-4 w-4 text-emerald-600" />
            2. Pseudonymous Accounts &amp; Database-Enforced Isolation
          </h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              Accounts require only an invite code, a chosen username, display name, and password.
              We never collect email addresses, phone numbers, or real names.
            </li>
            <li>
              The database&apos;s <code>daily_activity</code> table is strictly limited to 7
              columns: <code>id</code>, <code>user_id</code>, <code>activity_date</code>,{' '}
              <code>steps</code>, <code>distance_meters</code>, <code>source</code>, and{' '}
              <code>synced_at</code>.
            </li>
            <li>
              PostgreSQL Row Level Security (RLS) ensures you can only write your own rows and can
              only read totals of other members for dates inside a challenge you both belong to.
            </li>
            <li>
              If you optionally connect Strava, the server extracts only daily walk/run/hike{' '}
              <code>distance</code> and <code>start_date_local</code> in memory and immediately
              discards GPS polylines, heart rate, and activity titles without logging or storing
              them.
            </li>
          </ul>
        </section>

        <section className="space-y-2 border-t border-slate-100 pt-4">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Database className="h-4 w-4 text-emerald-600" />
            3. Automatic 180-Day Physical Purge
          </h2>
          <p>
            An automated daily retention job permanently deletes all daily activity totals and
            expired challenge standings older than <strong>180 days (6 months)</strong> and runs{' '}
            <code>VACUUM (FULL, ANALYZE)</code> so deleted rows are physically rewritten and purged
            from disk.
          </p>
        </section>

        <section className="space-y-2 border-t border-slate-100 pt-4">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Trash2 className="h-4 w-4 text-emerald-600" />
            4. Your Data Controls (No Ads, No Selling, No Soft Deletes)
          </h2>
          <p>
            We never sell, rent, or share data with advertisers or third parties. Inside Settings,
            you can export all your stored records as JSON with one tap or permanently delete your
            account and immediately cascade-delete every associated record.
          </p>
        </section>
      </div>
    </div>
  );
}
