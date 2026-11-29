# Sound Voyage — Operations, Recovery, Cost & Privacy Runbook

This document defines production-readiness procedures for **Sound Voyage** without altering application UI or clinical workflows.

---

## 1. Database Backup & Recovery (Supabase)

> **Status**: Manual Supabase Dashboard verification required (live project access is external to this repository).

### Verification Checklist
1. Open **Supabase Dashboard -> Project Settings -> Database -> Backups**.
2. Verify **Automated Daily Backups** are active (and **Point-in-Time Recovery (PITR)** if on Pro/Team plan, recommended for clinical telemetry RPO <= 5 minutes).
3. Record current backup schedule, retention window (e.g., 7 days daily / 7–30 days PITR), and target RPO/RTO.

### Restoration & Consistency Procedure (Test in Staging Only)
1. **Never restore directly over production** without exporting a snapshot first.
2. Restore the backup into a **staging Supabase project** (or paused branch).
3. Run post-restore integrity checks in SQL Editor:
   - Verify row counts for `practitioners`, `parents`, `progressors`, `progressor_ids`, `game_sessions`, and `security_audit_logs`.
   - Verify RLS is enabled on all public tables:
     ```sql
     SELECT tablename, rowsecurity
     FROM pg_tables
     WHERE schemaname = 'public'
       AND tablename IN ('practitioners', 'parents', 'progressors', 'progressor_ids', 'game_sessions', 'api_rate_limits', 'security_audit_logs');
     ```
   - Verify no orphan references (`progressors.practitioner_id`, `game_sessions.progressor_id`).
   - Run a smoke login & dashboard fetch against the staging URL before cutting over.

---

## 2. Staging, Deployment & Rollback Workflow

### Environment Separation
- **Staging (`staging` branch / Vercel Preview)**:
  - Uses dedicated staging Supabase project (`VITE_DB_URL`, `VITE_DB_ANON_KEY`), staging `APP_ORIGIN`, and capped staging API keys.
  - Database migrations (`supabase/migrations/*.sql`) must be applied and verified on **staging first** before running on production.
- **Production (`main` branch / Vercel Production)**:
  - Uses production Supabase project, production `APP_ORIGIN` (`https://<production-domain>`), and production-only `GEMINI_API_KEY` / `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION`.
  - Never set `VITE_GEMINI_API_KEY`, `VITE_AZURE_SPEECH_KEY`, `VITE_AZURE_SPEECH_REGION`, or `VITE_HF_API_KEY` in any environment.

### Pre-Deploy Gates & Rollback
1. GitHub Actions CI ([.github/workflows/ci.yml](../.github/workflows/ci.yml)) runs `pnpm audit --audit-level=high`, strict TypeScript checks, `pnpm run build`, and `pnpm test`.
2. Availability monitoring: point uptime checks (BetterStack / UptimeRobot / Vercel Monitors) at `GET /api/health` (returns `200` when Supabase is reachable, `503` when degraded).
3. **Rollback**:
   - Application code: In **Vercel -> Deployments**, promote the previous healthy deployment (**Instant Rollback**).
   - Database migrations: All Phase 1–3 migrations are additive and backward-compatible (`IF NOT EXISTS`, no destructive column/table drops).

---

## 3. Performance & Cost Monitoring

### Built-In Protections
- **Azure Speech TTS (`/api/tts`)**:
  - Client `Blob` cache + in-flight request deduplication in `src/lib/ttsClient.ts` and `ObjectURL` cleanup in `src/hooks/useAudioCache.ts` eliminate duplicate synthesis calls and browser memory leaks.
  - Shared per-user rate limit: `120 requests / 60s`; `10s` upstream timeout; max 1 retry on `502`/`503`.
- **Gemini API (`/api/gemini`)**:
  - Shared per-user rate limit: `30 requests / 60s`; `15s` upstream timeout; `0` automatic retries to prevent duplicate charges.

### Recommended Provider Budgets & Alerts (Manual Dashboard Setup)
| Provider | Recommended Alert / Hard Cap | Where to Configure |
|---|---|---|
| Google Gemini API | Daily/monthly spend alert at 50%, 80%, 100% + token quota cap | Google Cloud Billing / AI Studio Quotas |
| Azure Cognitive Services (Speech) | Cost alert at 50%, 80%, 100% of monthly budget + S0/F0 quota monitoring | Azure Portal -> Cost Management -> Budgets |
| Supabase | Database size, egress, and MAU usage alerts at 75% plan limit | Supabase Dashboard -> Organization -> Billing / Usage |
| Vercel | Serverless function invocation & bandwidth spend management cap | Vercel Dashboard -> Team Settings -> Spend Management |

---

## 4. Child Data Privacy & Consent Verification (COPPA / Clinical Governance)

### Current Technical Safeguards Verified
- **Adult Confirmation & Parental Email (<13)**: `LandingPage.tsx` and `claim_progressor_id` RPC enforce adult confirmation (`signupIsAdultCreating`), valid age (`1–120`), and mandatory `parent_email` for children under 13.
- **Minimal Child Data Collection**: Progressors log in via practitioner-issued `Progressor ID` (`@student.soundvoyage.local` proxy), avoiding public student email exposure.
- **Access Restriction**: RLS isolates child profiles and `game_sessions` strictly to the child (`auth_user_id = auth.uid()`), verified linked parent (`parent_id = auth.uid()`), and assigned practitioner.
- **Telemetry & Audit Privacy**: `security_audit_logs` and `/api/telemetry` scrub credentials/emails and record changed field names without logging child names, ages, or clinical details.

### Items Requiring Clinic Approval / Legal Review
1. **Retention & Deletion Policy**: Define exact retention periods for `game_sessions`, `progressors`, avatars, and `security_audit_logs`, plus a clinic-approved cascade/anonymization procedure (including deleting the associated `auth.users` record and `avatars` storage object when a family requests deletion).
2. **Written Parental Consent Audit**: Confirm physical/digital clinic consent records align with the `TermsOfUse` and Privacy Policy disclosures for under-13 Progressors.
3. **Log Drain Retention**: If connecting Vercel Log Drains to an external observability provider, ensure retention matches clinic data governance requirements.
