# Sound Voyage — Operations, Backup Recovery, Privacy & Release Runbook

This document defines production-readiness, backup/recovery, privacy governance, and release procedures for **Sound Voyage** without making unverified compliance claims.

---

## 1. Database Backups & Data Recovery (Phase 7)

> **Status**: Dashboard verification required. Automated backups and PITR depend on the active Supabase project tier and dashboard configuration.

### 1.1 Automated Backup Schedule & PITR Recommendation
- **Automated Daily Backups (Baseline)**: Enable automated daily physical backups in **Supabase Dashboard -> Project Settings -> Database -> Backups** (retained 7+ days depending on plan).
- **Point-in-Time Recovery (PITR — Strongly Recommended for Clinical Telemetry)**: Enable **PITR** (available on Supabase Pro / Team plans) for WAL archiving and RPO <= 5 minutes.
- **Logical Export Snapshot (Pre-Migration Gate)**: Before applying any migration or destructive cleanup on production, capture a schema/data dump using `supabase db dump` (stored securely offline, never committed to Git).

### 1.2 Database Backups vs. Application File Backups
| Asset Category | Primary Store | Backup Mechanism | Notes |
|---|---|---|---|
| Relational clinical & auth data (`auth.users`, `practitioners`, `parents`, `progressors`, `game_sessions`, `admins`, audit & telemetry tables) | Supabase PostgreSQL | Supabase Automated Backups + PITR | Must be tested in staging before relying on RPO/RTO |
| Uploaded avatar images (`avatars` bucket) | Supabase Storage | Not included in `pg_dump`; require separate object-storage sync or manual bucket archive | Only public avatar paths/URLs referenced |
| Frontend, API routes, migrations, Service Worker (`src/`, `api/`, `supabase/migrations/`) | GitHub (`sushaaanthh/sound-voyage`) + Vercel Deployments | Git commit history + immutable Vercel Deployment snapshots | Code rollback via Vercel Instant Rollback |

### 1.3 Staging Restoration Test & SQL Verification Procedure
1. **Never restore directly into production** without taking a fresh safety export first.
2. Restore the target backup timestamp/snapshot into a dedicated **staging Supabase project** (`staging`).
3. Apply any pending migrations (`supabase/migrations/*.sql`) in chronological filename order.
4. Verify schema, RLS, and referential integrity in SQL Editor:
   ```sql
   SELECT tablename, rowsecurity
   FROM pg_tables
   WHERE schemaname = 'public'
     AND tablename IN (
       'practitioners', 'parents', 'progressors', 'progressor_ids',
       'game_sessions', 'api_rate_limits', 'security_audit_logs',
       'push_subscriptions', 'admins', 'admin_audit_logs',
       'platform_settings', 'platform_announcements', 'push_delivery_logs',
       'push_dispatch_dedups', 'api_telemetry_events'
     );
   ```
5. Verify no orphaned `progressors.practitioner_id` links and run `pnpm run test:integration` against staging before approving cutover.

### 1.4 Migration Rollback Strategy
- All hardening and Admin migrations (`20261129_*.sql`) are additive (`IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION`).
- **Preferred rollback**: For application/API issues, promote the prior healthy deployment via **Vercel -> Deployments -> Instant Rollback**. For SQL defects, deploy a targeted forward-fix migration (`CREATE OR REPLACE FUNCTION` / policy update) after validating on staging. Only restore to pre-migration PITR snapshot if corrupt data writes occurred.

---

## 2. Staging, Deployment & Monitoring (Phases 6 & 10)

### Environment Separation
- **Staging (`staging` branch / Vercel Preview)**: Dedicated staging Supabase project, staging `APP_ORIGIN`, test VAPID keys, and capped API keys.
- **Production (`main` branch / Vercel Production)**: Production Supabase project, production `APP_ORIGIN`, `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`, `GEMINI_API_KEY`, `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION`, `SUPABASE_SERVICE_ROLE_KEY` (server-only), and optional `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`.
- **TTS pre-auth rate limiter**: Upstash is optional; when it is unconfigured or unavailable, `/api/tts` uses the Supabase `consume_preauth_rate_limit` RPC, which requires `SUPABASE_SERVICE_ROLE_KEY` and the deployed security-remediation migration. Production fails closed with `503 PREAUTH_RATE_LIMITER_UNAVAILABLE` if both providers fail. Inspect `rateLimitDiagnosticsVersion`, `rateLimitConfiguration`, and `rateLimitProviders` in the event for safe provider configuration and failure diagnostics; configure the missing variable or restore the provider/RPC rather than disabling shared rate limiting.
- **Legacy Client Keys to Remove**: Remove any legacy `VITE_GEMINI_API_KEY`, `VITE_AZURE_SPEECH_KEY`, `VITE_AZURE_SPEECH_REGION`, or `VITE_HF_API_KEY` entries from local `.env` and Vercel, and rotate exposed provider keys.

### Pre-Deploy Gates & Telemetry
- CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) runs `pnpm install --frozen-lockfile`, `pnpm audit --audit-level=high`, secret pattern scanning, strict TypeScript checks, `pnpm run build`, and `pnpm test`.
- Health probe: point external uptime monitors at `GET /api/health` (`200` healthy, `503` degraded).
- `api_telemetry_events`, `push_delivery_logs`, and `security_audit_logs` supply live 24h/7d Gemini/TTS call & error counts, rate-limit events, server 5xx errors, auth failures, and push delivery outcomes. External billing quotas (Google Cloud / Azure Billing) remain unavailable until an external billing/log-drain integration is connected.

---

## 3. Child Data Privacy & Governance (Phase 9)

### Technical Privacy Controls Implemented
- **Parent/Guardian Confirmation**: Progressor self-claim (`LandingPage.tsx` and `claim_progressor_id` RPC) requires adult confirmation for account creation and `parent_email` for users under 13.
- **Practitioner & Parent Access Boundaries**: Row Level Security enforces strict tenant isolation between unrelated practitioners, parents, and children; deactivated profiles (`is_active = false`) are blocked at PostgreSQL RLS level.
- **Data Minimization**: Progressors authenticate with practitioner-issued IDs (`@student.soundvoyage.local` internal proxy). Admin activity monitoring omits granular pronunciation/diagnostic details.
- **Non-Sensitive Notifications & Logs**: Web Push payloads (`/api/push/send`, `/api/admin/notifications`) omit child PII, diagnoses, and scores. Server logs and `security_audit_logs` scrub Bearer tokens, JWTs, passwords, secrets, and email addresses.
- **Safe Account Deletion**: Enforces `request -> approve -> execute` state transitions with confirmation ID matching, practitioner assignment checks, Supabase Auth user deletion (`service_role`), dependent cleanup (`push_subscriptions`, `game_sessions`, `progressor_ids`, unlinked parent refs), and audit log preservation.
- **Browser Storage & TTS Cache Isolation**: `sessionStorage` caches only temporary gameplay identifiers and level arrays (cleared on logout/expiry via `clearVoyageSessionStorage()`), while `localStorage` stores non-sensitive UI preferences (`voyage_push_disabled`, `viewedBadgesCount`, read assignment keys). `/api/tts` returns `Cache-Control: private, no-store` and `clearVoyageSessionStorage()` clears the in-memory TTS audio blob cache (`clearTTSAudioCache()`) on sign-out so generated audio is never shared across sessions on clinic devices.

### Manual Admin MFA Verification SQL (Run in Supabase SQL Editor)
```sql
SELECT email, role, is_active, mfa_enforced, updated_at
FROM public.admins
WHERE lower(email) = 'sushanthsapare@gmail.com';
```

### Third-Party Data Flows
- **Google Gemini API (`/api/gemini`)**: Receives sanitized curriculum/word-generation prompts (no child name, age, or clinical identifiers).
- **Azure Cognitive Services Speech (`/api/tts`)**: Receives sanitized word/phoneme SSML strings solely to synthesize `en-IN-NeerjaNeural` audio.

### Policy Decisions Requiring Samvidh Psychological Services Approval
1. **Retention Schedule**: Finalize retention periods and scheduled purge intervals for `game_sessions`, inactive `progressors`, `api_telemetry_events`, `security_audit_logs`, and `admin_audit_logs` (e.g., 1–7 years per applicable clinical/educational recordkeeping policy).
2. **Parental Consent & Data Export SLA**: Verify offline/digital clinic consent workflows match `TermsOfUse.tsx`, and define the manual/automated process & SLA for parent data-export and erasure requests.
3. **External Billing / Log Drain Governance**: Approve data-retention DPA terms before enabling any third-party Vercel Log Drain.
