# Stride Challenge

Private, self-hosted step & distance challenge platform for friends and coworkers (50–500 users), designed with strict data minimization and zero-PII accounts.

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the full design specification and [`schema.sql`](./schema.sql) for the canonical PostgreSQL 16 schema and Row Level Security (RLS) policies.

## Privacy Guarantees

- **Strict OS Permissions:** iOS requests read-only `StepCount` + `DistanceWalkingRunning`; Android Health Connect requests read-only `Steps` + `Distance`.
- **On-Device Aggregation:** Only `{ date, steps, distance_meters }` per local calendar day leaves the device. Manual entries (`HKWasUserEntered` / `RECORDING_METHOD_MANUAL_ENTRY`) are excluded on-device.
- **Strict 7-Column `daily_activity` Table:** Contains only `id`, `user_id`, `activity_date`, `steps`, `distance_meters`, `source`, and `synced_at`, protected by PostgreSQL `ENABLE`/`FORCE ROW LEVEL SECURITY`.
- **Pseudonymous Accounts:** Private invite-code + username/password signup with no email address or real name.
- **180-Day Physical Purge:** Automated daily cron deletes rows older than 180 days and runs `VACUUM (FULL, ANALYZE)`.
- **One-Tap User Control:** Instant JSON export and hard cascade account deletion (no soft deletes).

## Repository Structure

```text
stride-challenge/
├── apps/
│   ├── api/            # PostgreSQL 16 migrations + Fastify TypeScript API (Unraid)
│   ├── web/            # Companion Vite + React SPA -> GitHub Pages (Milestone 3)
│   └── mobile/         # Expo Dev Client iOS/Android app (Milestone 4)
├── packages/
│   ├── shared/         # Zod validation schemas, date/grace-period math, 5 scoring engines
│   └── tsconfig/       # Shared TypeScript configs
├── docker-compose.yml  # Unraid single-volume (/data) stack (postgres + api)
├── .env.example        # Documented environment variables
├── ARCHITECTURE.md     # Approved architecture & milestone roadmap
└── schema.sql          # Canonical PostgreSQL 16 schema & RLS policies
```

## Quick Start (Local Development)

### Prerequisites
- Node.js `>= 20`
- `pnpm` `10.x`
- Docker (only needed to run PostgreSQL locally)

### Install & Run Checks
```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

### Local PostgreSQL + Migrations
```bash
cp .env.example .env
# Edit .env with local passwords & secrets, then start Postgres:
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres

# Apply SQL migrations and configure the least-privilege `stride_app` role:
pnpm db:migrate

# Check applied migration status:
pnpm db:migrate:status
```

## Unraid Self-Hosting Setup

1. Create the single persistent data directory on Unraid:
   ```bash
   mkdir -p /mnt/user/appdata/stride-challenge/data
   ```
2. Copy `.env.example` to `.env` and fill in strong random values (`openssl rand -hex 32`) for:
   - `POSTGRES_OWNER_PASSWORD`
   - `POSTGRES_APP_PASSWORD`
   - `JWT_SECRET`
   - `TOKEN_ENCRYPTION_KEY`
   - `CORS_ORIGINS` (your GitHub Pages origin, e.g. `https://<user>.github.io`)
3. Start the stack (via Unraid Docker Compose Manager or SSH):
   ```bash
   docker compose up -d
   ```
4. Expose `http://<unraid-lan-ip>:3001` over HTTPS using **SWAG** (Nginx) or **Cloudflare Tunnel** (`TRUST_PROXY=true` is enabled by default so rate limiting keys off the real client IP).

> Detailed SWAG / Cloudflare Tunnel snippets, GitHub Pages CI/CD, EAS Build, and optional Strava OAuth v3 setup checklists will be added as Milestones 2–5 land.

## Milestone Status

- [x] **Milestone 1 (PR #1):** Monorepo foundation, Unraid Docker Compose, PostgreSQL 16 schema + RLS migration runner, `packages/shared` schemas & 5 scoring domains with Vitest suite.
- [x] **Milestone 2 (PR #2):** Unraid Fastify API (`apps/api`) — auth, 14-day sync, challenges/teams/paginated leaderboards, export/delete, 180-day `VACUUM FULL` cron.
- [ ] **Milestone 3 (PR #3):** Companion Web SPA (`apps/web`) + GitHub Pages Actions workflow.
- [ ] **Milestone 4 (PR #4):** Mobile app (`apps/mobile`) — Expo Dev Client, Mock provider, Privacy & Sync Log, HealthKit & Health Connect.
- [ ] **Milestone 5 (PR #5):** Optional Strava OAuth v3 + full production Unraid / EAS runbook.
