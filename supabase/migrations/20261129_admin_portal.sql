-- =============================================================================
-- Sound Voyage — Complete Admin Portal Migration
-- Dedicated admins table, one-time initial admin provisioning, immutable admin
-- audit logs, platform settings & announcements, push delivery logs, account
-- activation/soft-deletion controls, and server-verified Admin RPCs.
-- =============================================================================

BEGIN;

-- 1. Dedicated admins table (completely isolated from public user roles)
CREATE TABLE IF NOT EXISTS public.admins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  email text UNIQUE NOT NULL,
  full_name text NOT NULL,
  role text NOT NULL DEFAULT 'admin' CHECK (role = 'admin'),
  is_active boolean NOT NULL DEFAULT true,
  mfa_enforced boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.admins ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'admins'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.admins', pol.policyname);
  END LOOP;
END $$;

CREATE POLICY "Active admins can view own admin record"
  ON public.admins FOR SELECT
  USING (auth.uid() IS NOT NULL AND auth_user_id = auth.uid() AND is_active = true);

-- 2. Backward-compatible status, deletion-workflow & timestamp columns on user tables
ALTER TABLE IF EXISTS public.practitioners
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamptz,
  ADD COLUMN IF NOT EXISTS deactivated_reason text,
  ADD COLUMN IF NOT EXISTS deletion_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS deletion_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now());

ALTER TABLE IF EXISTS public.parents
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamptz,
  ADD COLUMN IF NOT EXISTS deactivated_reason text,
  ADD COLUMN IF NOT EXISTS deletion_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS deletion_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now());

ALTER TABLE IF EXISTS public.progressors
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS deactivated_at timestamptz,
  ADD COLUMN IF NOT EXISTS deactivated_reason text,
  ADD COLUMN IF NOT EXISTS deletion_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS deletion_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now());

-- Performance indexes for Admin reporting & filtering
CREATE INDEX IF NOT EXISTS idx_progressors_practitioner_id ON public.progressors (practitioner_id);
CREATE INDEX IF NOT EXISTS idx_progressors_parent_id ON public.progressors (parent_id);
CREATE INDEX IF NOT EXISTS idx_progressors_is_active ON public.progressors (is_active);
CREATE INDEX IF NOT EXISTS idx_progressors_created_at ON public.progressors (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_sessions_progressor_created ON public.game_sessions (progressor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_sessions_game_id ON public.game_sessions (game_id);
CREATE INDEX IF NOT EXISTS idx_game_sessions_created_at ON public.game_sessions (created_at DESC);

-- 3. Platform Settings & Announcements
CREATE TABLE IF NOT EXISTS public.platform_settings (
  id text PRIMARY KEY DEFAULT 'global' CHECK (id = 'global'),
  maintenance_mode boolean NOT NULL DEFAULT false,
  maintenance_message text NOT NULL DEFAULT 'Sound Voyage is currently undergoing scheduled maintenance. Please check back shortly.',
  push_notifications_enabled boolean NOT NULL DEFAULT true,
  enabled_games text[] NOT NULL DEFAULT ARRAY['phoneme-pop', 'position-pilot', 'sound-trail', 'sound-synk', 'sound-sorter'],
  updated_by uuid REFERENCES auth.users(id),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

INSERT INTO public.platform_settings (id) VALUES ('global') ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'platform_settings'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.platform_settings', pol.policyname);
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS public.platform_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  body text NOT NULL,
  target_role text NOT NULL CHECK (target_role IN ('all', 'practitioner', 'parent', 'progressor')),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.platform_announcements ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'platform_announcements'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.platform_announcements', pol.policyname);
  END LOOP;
END $$;

-- 4. Push Delivery Logs (non-PII notification metrics)
CREATE TABLE IF NOT EXISTS public.push_delivery_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL,
  target_role text,
  total_targets integer NOT NULL DEFAULT 0,
  sent_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  expired_removed_count integer NOT NULL DEFAULT 0,
  actor_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_push_delivery_logs_created_at
  ON public.push_delivery_logs (created_at DESC);

ALTER TABLE public.push_delivery_logs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'push_delivery_logs'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.push_delivery_logs', pol.policyname);
  END LOOP;
END $$;

-- 5. Immutable Admin Audit Logs
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action_type text NOT NULL,
  admin_user_id uuid,
  admin_email text,
  target_type text,
  target_id text,
  status text NOT NULL CHECK (status IN ('success', 'failure', 'denied')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_at
  ON public.admin_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_action_type
  ON public.admin_audit_logs (action_type, created_at DESC);

ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'admin_audit_logs'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.admin_audit_logs', pol.policyname);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.prevent_admin_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'Admin audit logs are immutable';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_admin_audit_mutation ON public.admin_audit_logs;
CREATE TRIGGER trg_prevent_admin_audit_mutation
  BEFORE UPDATE OR DELETE ON public.admin_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_admin_audit_mutation();

-- 6. Admin Authorization & Role Exclusivity Helpers
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.admins a
      WHERE a.auth_user_id = auth.uid()
        AND a.role = 'admin'
        AND a.is_active = true
    );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

CREATE OR REPLACE FUNCTION public.has_any_profile(p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    EXISTS (SELECT 1 FROM public.practitioners WHERE auth_user_id = p_uid)
    OR EXISTS (SELECT 1 FROM public.parents WHERE id = p_uid)
    OR EXISTS (SELECT 1 FROM public.progressors WHERE auth_user_id = p_uid)
    OR EXISTS (SELECT 1 FROM public.admins WHERE auth_user_id = p_uid);
$$;

-- Enforce is_active = true in existing role helper checks without weakening any RLS
CREATE OR REPLACE FUNCTION public.is_practitioner()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.practitioners
      WHERE auth_user_id = auth.uid()
        AND is_active = true
    );
$$;

CREATE OR REPLACE FUNCTION public.is_parent()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.parents
      WHERE id = auth.uid()
        AND is_active = true
    );
$$;

CREATE OR REPLACE FUNCTION public.owns_progressor_as_practitioner(p_progressor_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.progressors p
      JOIN public.practitioners pr ON pr.id::text = p.practitioner_id::text
      WHERE p.id = p_progressor_id
        AND pr.auth_user_id = auth.uid()
        AND pr.is_active = true
        AND p.is_active = true
    );
$$;

CREATE OR REPLACE FUNCTION public.owns_progressor_as_parent(p_progressor_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.progressors p
      JOIN public.parents pa ON pa.id = p.parent_id
      WHERE p.id = p_progressor_id
        AND p.parent_id = auth.uid()
        AND pa.is_active = true
        AND p.is_active = true
    );
$$;

CREATE OR REPLACE FUNCTION public.owns_progressor_as_student(p_progressor_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.progressors p
      WHERE p.id = p_progressor_id
        AND p.auth_user_id = auth.uid()
        AND p.is_active = true
    );
$$;

-- Update SELECT policies on user tables so deactivated users are blocked at DB level
DROP POLICY IF EXISTS "Practitioners can view own profile" ON public.practitioners;
CREATE POLICY "Practitioners can view own profile"
  ON public.practitioners FOR SELECT
  USING (auth.uid() IS NOT NULL AND auth_user_id = auth.uid() AND is_active = true);

DROP POLICY IF EXISTS "Parents can view own profile" ON public.parents;
CREATE POLICY "Parents can view own profile"
  ON public.parents FOR SELECT
  USING (auth.uid() IS NOT NULL AND id = auth.uid() AND is_active = true);

DROP POLICY IF EXISTS "Authorized roles can view permitted progressors" ON public.progressors;
CREATE POLICY "Authorized roles can view permitted progressors"
  ON public.progressors FOR SELECT
  USING (
    auth.uid() IS NOT NULL
    AND is_active = true
    AND (
      auth_user_id = auth.uid()
      OR (parent_id = auth.uid() AND public.is_parent())
      OR public.owns_progressor_as_practitioner(id)
    )
  );

-- Extend rate limit allowlist to include 'admin'
CREATE OR REPLACE FUNCTION public.consume_api_rate_limit(
  p_endpoint text,
  p_max_requests integer,
  p_window_seconds integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := clock_timestamp();
  v_window_start timestamptz;
  v_rate_key text;
  v_count integer;
  v_retry_after integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_endpoint NOT IN ('tts', 'gemini', 'push', 'admin') THEN
    RAISE EXCEPTION 'Invalid rate limit endpoint';
  END IF;

  IF p_max_requests < 1 OR p_max_requests > 1000 OR p_window_seconds < 1 OR p_window_seconds > 3600 THEN
    RAISE EXCEPTION 'Invalid rate limit parameters';
  END IF;

  v_window_start := to_timestamp(floor(extract(epoch FROM v_now) / p_window_seconds) * p_window_seconds);
  v_rate_key := p_endpoint || ':' || v_uid::text;

  INSERT INTO public.api_rate_limits (rate_key, window_start, request_count)
  VALUES (v_rate_key, v_window_start, 1)
  ON CONFLICT (rate_key, window_start)
  DO UPDATE SET request_count = public.api_rate_limits.request_count + 1
  RETURNING request_count INTO v_count;

  IF v_count = 1 AND (extract(epoch FROM v_now)::bigint % 20 = 0) THEN
    DELETE FROM public.api_rate_limits
    WHERE window_start < (v_now - interval '1 hour');
  END IF;

  v_retry_after := GREATEST(
    1,
    ceil(extract(epoch FROM (v_window_start + make_interval(secs => p_window_seconds) - v_now)))::integer
  );

  RETURN jsonb_build_object(
    'allowed', (v_count <= p_max_requests),
    'count', v_count,
    'retry_after_sec', v_retry_after
  );
END;
$$;

-- 7. One-Time Initial Admin Provisioning Function (ONLY executable by DB owner / service_role)
CREATE OR REPLACE FUNCTION public.provision_initial_admin()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid;
  v_email text := 'sushanthsapare@gmail.com';
  v_admin_id uuid;
BEGIN
  SELECT id
  INTO v_uid
  FROM auth.users
  WHERE lower(email) = v_email
  LIMIT 1;

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'provisioned', false,
      'reason', 'Auth user sushanthsapare@gmail.com not found in auth.users. Create the user in Supabase Auth Dashboard first.'
    );
  END IF;

  IF EXISTS (SELECT 1 FROM public.practitioners WHERE auth_user_id = v_uid)
     OR EXISTS (SELECT 1 FROM public.parents WHERE id = v_uid)
     OR EXISTS (SELECT 1 FROM public.progressors WHERE auth_user_id = v_uid) THEN
    RAISE EXCEPTION 'Target auth user already holds a non-admin role';
  END IF;

  INSERT INTO public.admins (auth_user_id, email, full_name, role, is_active)
  VALUES (v_uid, v_email, 'Sushanth Sapare', 'admin', true)
  ON CONFLICT (email) DO UPDATE
  SET auth_user_id = EXCLUDED.auth_user_id,
      full_name = EXCLUDED.full_name,
      role = 'admin',
      is_active = true,
      updated_at = now()
  RETURNING id INTO v_admin_id;

  INSERT INTO public.admin_audit_logs (
    action_type, admin_user_id, admin_email, target_type, target_id, status, metadata
  ) VALUES (
    'admin_provisioned', v_uid, v_email, 'admin', v_admin_id::text, 'success',
    jsonb_build_object('method', 'one_time_sql_provision')
  );

  RETURN jsonb_build_object('provisioned', true, 'admin_id', v_admin_id, 'auth_user_id', v_uid);
END;
$$;

REVOKE ALL ON FUNCTION public.provision_initial_admin() FROM PUBLIC, anon, authenticated;

-- 8. Public non-sensitive platform configuration reader (for maintenance/game enforcement)
CREATE OR REPLACE FUNCTION public.get_public_platform_config()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'maintenance_mode', ps.maintenance_mode,
    'maintenance_message', ps.maintenance_message,
    'push_notifications_enabled', ps.push_notifications_enabled,
    'enabled_games', ps.enabled_games
  )
  FROM public.platform_settings ps
  WHERE ps.id = 'global'
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_public_platform_config() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_platform_config() TO anon, authenticated;

-- Record push delivery metrics safely from serverless push endpoints
CREATE OR REPLACE FUNCTION public.record_push_delivery_log(
  p_event_type text,
  p_target_role text,
  p_total_targets integer,
  p_sent_count integer,
  p_failed_count integer,
  p_expired_removed_count integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.push_delivery_logs (
    event_type, target_role, total_targets, sent_count, failed_count, expired_removed_count, actor_user_id
  ) VALUES (
    left(coalesce(p_event_type, 'unknown'), 64),
    left(nullif(coalesce(p_target_role, ''), ''), 32),
    GREATEST(0, coalesce(p_total_targets, 0)),
    GREATEST(0, coalesce(p_sent_count, 0)),
    GREATEST(0, coalesce(p_failed_count, 0)),
    GREATEST(0, coalesce(p_expired_removed_count, 0)),
    auth.uid()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_push_delivery_log(text, text, integer, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_push_delivery_log(text, text, integer, integer, integer, integer) TO authenticated;

-- 9. Admin Verification & Audit RPCs (all require public.is_admin())

CREATE OR REPLACE FUNCTION public.verify_admin_session()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin RECORD;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;

  SELECT id, email, full_name, role, is_active, mfa_enforced, created_at
  INTO v_admin
  FROM public.admins
  WHERE auth_user_id = auth.uid()
    AND role = 'admin'
    AND is_active = true
  LIMIT 1;

  IF v_admin.id IS NULL THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;

  RETURN jsonb_build_object(
    'authorized', true,
    'id', v_admin.id,
    'email', v_admin.email,
    'full_name', v_admin.full_name,
    'role', v_admin.role,
    'mfa_enforced', v_admin.mfa_enforced,
    'created_at', v_admin.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_admin_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_admin_session() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_record_audit_event(
  p_action_type text,
  p_status text,
  p_target_type text DEFAULT NULL,
  p_target_id text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text;
  v_clean_meta jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN;
  END IF;

  IF p_status NOT IN ('success', 'failure', 'denied') THEN
    RAISE EXCEPTION 'Invalid audit status';
  END IF;

  SELECT email INTO v_email FROM public.admins WHERE auth_user_id = v_uid LIMIT 1;
  IF v_email IS NULL AND p_action_type NOT IN ('admin_login_failure', 'access_denied') THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  v_clean_meta := public.sanitize_audit_metadata(p_metadata);
  IF length(v_clean_meta::text) > 1024 THEN
    v_clean_meta := jsonb_build_object('truncated', true);
  END IF;

  INSERT INTO public.admin_audit_logs (
    action_type, admin_user_id, admin_email, target_type, target_id, status, metadata
  ) VALUES (
    left(coalesce(p_action_type, 'unknown'), 64),
    v_uid,
    COALESCE(v_email, left(coalesce(auth.jwt() ->> 'email', 'non-admin'), 120)),
    left(nullif(trim(coalesce(p_target_type, '')), ''), 64),
    left(nullif(trim(coalesce(p_target_id, '')), ''), 64),
    p_status,
    v_clean_meta
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_record_audit_event(text, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_record_audit_event(text, text, text, text, jsonb) TO authenticated;

-- 10. Admin Dashboard Overview RPC
CREATE OR REPLACE FUNCTION public.admin_get_overview_stats()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_progressors integer;
  v_total_practitioners integer;
  v_total_parents integer;
  v_active_accounts integer;
  v_inactive_accounts integer;
  v_total_sessions integer;
  v_completed_activities integer;
  v_daily_sessions integer;
  v_weekly_sessions integer;
  v_monthly_sessions integer;
  v_reg_trends jsonb;
  v_activity_trends jsonb;
  v_recent_registrations jsonb;
  v_recent_admin_events jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  SELECT count(*) INTO v_total_progressors FROM public.progressors;
  SELECT count(*) INTO v_total_practitioners FROM public.practitioners;
  SELECT count(*) INTO v_total_parents FROM public.parents;

  SELECT
    (SELECT count(*) FROM public.progressors WHERE is_active = true) +
    (SELECT count(*) FROM public.practitioners WHERE is_active = true) +
    (SELECT count(*) FROM public.parents WHERE is_active = true),
    (SELECT count(*) FROM public.progressors WHERE is_active = false) +
    (SELECT count(*) FROM public.practitioners WHERE is_active = false) +
    (SELECT count(*) FROM public.parents WHERE is_active = false)
  INTO v_active_accounts, v_inactive_accounts;

  SELECT
    count(*),
    count(*) FILTER (WHERE accuracy >= 60),
    count(*) FILTER (WHERE created_at >= now() - interval '1 day'),
    count(*) FILTER (WHERE created_at >= now() - interval '7 days'),
    count(*) FILTER (WHERE created_at >= now() - interval '30 days')
  INTO v_total_sessions, v_completed_activities, v_daily_sessions, v_weekly_sessions, v_monthly_sessions
  FROM public.game_sessions;

  -- Last 14 days registration trend across all roles
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_reg_trends
  FROM (
    SELECT
      to_char(d::date, 'Mon DD') AS date,
      (
        (SELECT count(*) FROM public.progressors p WHERE p.created_at::date = d::date) +
        (SELECT count(*) FROM public.practitioners pr WHERE pr.created_at::date = d::date) +
        (SELECT count(*) FROM public.parents pa WHERE pa.created_at::date = d::date)
      ) AS registrations
    FROM generate_series((now() - interval '13 days')::date, now()::date, interval '1 day') AS d
    ORDER BY d
  ) t;

  -- Last 14 days platform activity trend
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_activity_trends
  FROM (
    SELECT
      to_char(d::date, 'Mon DD') AS date,
      (SELECT count(*) FROM public.game_sessions gs WHERE gs.created_at::date = d::date) AS sessions,
      (SELECT count(*) FROM public.game_sessions gs WHERE gs.created_at::date = d::date AND gs.accuracy >= 60) AS completed
    FROM generate_series((now() - interval '13 days')::date, now()::date, interval '1 day') AS d
    ORDER BY d
  ) t;

  -- Recent registrations (non-sensitive summary)
  SELECT COALESCE(jsonb_agg(row_to_json(r)), '[]'::jsonb)
  INTO v_recent_registrations
  FROM (
    SELECT * FROM (
      SELECT id::text AS id, 'progressor'::text AS role, is_active, created_at FROM public.progressors
      UNION ALL
      SELECT id::text AS id, 'practitioner'::text AS role, is_active, created_at FROM public.practitioners
      UNION ALL
      SELECT id::text AS id, 'parent'::text AS role, is_active, created_at FROM public.parents
    ) combined
    ORDER BY created_at DESC
    LIMIT 8
  ) r;

  SELECT COALESCE(jsonb_agg(row_to_json(e)), '[]'::jsonb)
  INTO v_recent_admin_events
  FROM (
    SELECT id, action_type, admin_email, target_type, target_id, status, created_at
    FROM public.admin_audit_logs
    ORDER BY created_at DESC
    LIMIT 8
  ) e;

  RETURN jsonb_build_object(
    'totalProgressors', v_total_progressors,
    'totalPractitioners', v_total_practitioners,
    'totalParents', v_total_parents,
    'totalRegisteredUsers', v_total_progressors + v_total_practitioners + v_total_parents,
    'activeAccounts', v_active_accounts,
    'inactiveAccounts', v_inactive_accounts,
    'totalGameSessions', v_total_sessions,
    'completedActivities', v_completed_activities,
    'dailySessions', v_daily_sessions,
    'weeklySessions', v_weekly_sessions,
    'monthlySessions', v_monthly_sessions,
    'registrationTrends', v_reg_trends,
    'activityTrends', v_activity_trends,
    'recentRegistrations', v_recent_registrations,
    'recentAdminEvents', v_recent_admin_events
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_overview_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_overview_stats() TO authenticated;

-- 11. Admin User Management RPCs
CREATE OR REPLACE FUNCTION public.admin_list_users(
  p_role text DEFAULT 'all',
  p_status text DEFAULT 'all',
  p_search text DEFAULT '',
  p_limit integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_search text := lower(trim(coalesce(p_search, '')));
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 100), 1), 300);
  v_rows jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(u)), '[]'::jsonb)
  INTO v_rows
  FROM (
    SELECT * FROM (
      SELECT
        p.id::text AS id,
        'progressor'::text AS role,
        p.name AS name,
        COALESCE(p.assigned_email, p.parent_email) AS contact_email,
        p.is_active AS is_active,
        p.is_claimed AS is_claimed,
        p.deletion_status AS deletion_status,
        p.deactivated_reason AS deactivated_reason,
        p.practitioner_id::text AS practitioner_id,
        p.parent_id::text AS parent_id,
        pr.name AS practitioner_name,
        pa.name AS parent_name,
        (
          (p.is_claimed = false AND p.created_at < now() - interval '14 days')
          OR (NULLIF(trim(coalesce(p.assigned_email, p.parent_email, '')), '') IS NOT NULL AND p.parent_id IS NULL)
        ) AS has_linking_issue,
        p.created_at AS created_at
      FROM public.progressors p
      LEFT JOIN public.practitioners pr ON pr.id::text = p.practitioner_id::text
      LEFT JOIN public.parents pa ON pa.id = p.parent_id

      UNION ALL

      SELECT
        pr.id::text AS id,
        'practitioner'::text AS role,
        pr.name AS name,
        pr.email AS contact_email,
        pr.is_active AS is_active,
        true AS is_claimed,
        pr.deletion_status AS deletion_status,
        pr.deactivated_reason AS deactivated_reason,
        NULL::text AS practitioner_id,
        NULL::text AS parent_id,
        NULL::text AS practitioner_name,
        NULL::text AS parent_name,
        false AS has_linking_issue,
        pr.created_at AS created_at
      FROM public.practitioners pr

      UNION ALL

      SELECT
        pa.id::text AS id,
        'parent'::text AS role,
        pa.name AS name,
        pa.email AS contact_email,
        pa.is_active AS is_active,
        true AS is_claimed,
        pa.deletion_status AS deletion_status,
        pa.deactivated_reason AS deactivated_reason,
        NULL::text AS practitioner_id,
        NULL::text AS parent_id,
        NULL::text AS practitioner_name,
        NULL::text AS parent_name,
        NOT EXISTS (SELECT 1 FROM public.progressors p2 WHERE p2.parent_id = pa.id) AS has_linking_issue,
        pa.created_at AS created_at
      FROM public.parents pa
    ) all_users
    WHERE (p_role = 'all' OR role = p_role)
      AND (
        p_status = 'all'
        OR (p_status = 'active' AND is_active = true AND deletion_status = 'none')
        OR (p_status = 'inactive' AND is_active = false)
        OR (p_status = 'deletion_pending' AND deletion_status IN ('pending', 'approved'))
      )
      AND (
        v_search = ''
        OR lower(coalesce(name, '')) LIKE '%' || v_search || '%'
        OR lower(coalesce(contact_email, '')) LIKE '%' || v_search || '%'
        OR lower(id) LIKE '%' || v_search || '%'
      )
    ORDER BY created_at DESC
    LIMIT v_limit
  ) u;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_users(text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_list_users(text, text, text, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_account_status(
  p_role text,
  p_target_id text,
  p_is_active boolean,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated_id text;
  v_reason text := left(nullif(trim(coalesce(p_reason, '')), ''), 240);
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  IF p_role = 'progressor' THEN
    UPDATE public.progressors
    SET is_active = p_is_active,
        deactivated_at = CASE WHEN p_is_active THEN NULL ELSE now() END,
        deactivated_reason = CASE WHEN p_is_active THEN NULL ELSE v_reason END
    WHERE id = p_target_id
    RETURNING id INTO v_updated_id;
  ELSIF p_role = 'practitioner' THEN
    UPDATE public.practitioners
    SET is_active = p_is_active,
        deactivated_at = CASE WHEN p_is_active THEN NULL ELSE now() END,
        deactivated_reason = CASE WHEN p_is_active THEN NULL ELSE v_reason END
    WHERE id::text = p_target_id
    RETURNING id::text INTO v_updated_id;
  ELSIF p_role = 'parent' THEN
    UPDATE public.parents
    SET is_active = p_is_active,
        deactivated_at = CASE WHEN p_is_active THEN NULL ELSE now() END,
        deactivated_reason = CASE WHEN p_is_active THEN NULL ELSE v_reason END
    WHERE id::text = p_target_id
    RETURNING id::text INTO v_updated_id;
  ELSE
    RAISE EXCEPTION 'Unsupported user role';
  END IF;

  IF v_updated_id IS NULL THEN
    RAISE EXCEPTION 'Target account not found';
  END IF;

  PERFORM public.admin_record_audit_event(
    CASE WHEN p_is_active THEN 'user_activated' ELSE 'user_deactivated' END,
    'success',
    p_role,
    v_updated_id,
    jsonb_build_object('reason', coalesce(v_reason, 'admin_action'))
  );

  RETURN jsonb_build_object('success', true, 'id', v_updated_id, 'is_active', p_is_active);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_account_status(text, text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_account_status(text, text, boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_manage_account_deletion(
  p_action text,
  p_role text,
  p_target_id text,
  p_confirm_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_uid uuid;
  v_assigned_count integer := 0;
  v_found boolean := false;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  IF p_action NOT IN ('request', 'approve', 'execute') THEN
    RAISE EXCEPTION 'Invalid deletion workflow action';
  END IF;

  IF p_action IN ('request', 'approve') THEN
    IF p_role = 'progressor' THEN
      UPDATE public.progressors
      SET deletion_status = CASE WHEN p_action = 'request' THEN 'pending' ELSE 'approved' END,
          deletion_requested_at = COALESCE(deletion_requested_at, now())
      WHERE id = p_target_id
      RETURNING true INTO v_found;
    ELSIF p_role = 'practitioner' THEN
      UPDATE public.practitioners
      SET deletion_status = CASE WHEN p_action = 'request' THEN 'pending' ELSE 'approved' END,
          deletion_requested_at = COALESCE(deletion_requested_at, now())
      WHERE id::text = p_target_id
      RETURNING true INTO v_found;
    ELSIF p_role = 'parent' THEN
      UPDATE public.parents
      SET deletion_status = CASE WHEN p_action = 'request' THEN 'pending' ELSE 'approved' END,
          deletion_requested_at = COALESCE(deletion_requested_at, now())
      WHERE id::text = p_target_id
      RETURNING true INTO v_found;
    ELSE
      RAISE EXCEPTION 'Unsupported user role';
    END IF;

    IF NOT COALESCE(v_found, false) THEN
      RAISE EXCEPTION 'Target account not found';
    END IF;

    PERFORM public.admin_record_audit_event(
      CASE WHEN p_action = 'request' THEN 'user_deletion_requested' ELSE 'user_deletion_approved' END,
      'success', p_role, p_target_id, '{}'::jsonb
    );

    RETURN jsonb_build_object('success', true, 'status', CASE WHEN p_action = 'request' THEN 'pending' ELSE 'approved' END);
  END IF;

  -- Execute safe deletion (requires explicit ID confirmation and prevents unintended cascades)
  IF coalesce(trim(p_confirm_id), '') <> p_target_id THEN
    RAISE EXCEPTION 'Confirmation ID mismatch';
  END IF;

  IF p_role = 'practitioner' THEN
    SELECT count(*) INTO v_assigned_count
    FROM public.progressors
    WHERE practitioner_id::text = p_target_id;

    IF v_assigned_count > 0 THEN
      RAISE EXCEPTION 'Cannot delete practitioner with % assigned progressor(s). Deactivate or reassign them first.', v_assigned_count;
    END IF;

    SELECT auth_user_id INTO v_auth_uid FROM public.practitioners WHERE id::text = p_target_id LIMIT 1;
    IF v_auth_uid IS NULL AND NOT EXISTS (SELECT 1 FROM public.practitioners WHERE id::text = p_target_id) THEN
      RAISE EXCEPTION 'Practitioner not found';
    END IF;

    IF v_auth_uid IS NOT NULL THEN
      DELETE FROM public.push_subscriptions WHERE user_id = v_auth_uid;
    END IF;
    DELETE FROM public.practitioners WHERE id::text = p_target_id;

  ELSIF p_role = 'parent' THEN
    SELECT id INTO v_auth_uid FROM public.parents WHERE id::text = p_target_id LIMIT 1;
    IF v_auth_uid IS NULL THEN
      RAISE EXCEPTION 'Parent not found';
    END IF;

    -- Safely unlink children without cascading child deletion
    UPDATE public.progressors SET parent_id = NULL WHERE parent_id = v_auth_uid;
    DELETE FROM public.push_subscriptions WHERE user_id = v_auth_uid;
    DELETE FROM public.parents WHERE id = v_auth_uid;

  ELSIF p_role = 'progressor' THEN
    SELECT auth_user_id INTO v_auth_uid FROM public.progressors WHERE id = p_target_id LIMIT 1;
    IF NOT EXISTS (SELECT 1 FROM public.progressors WHERE id = p_target_id) THEN
      RAISE EXCEPTION 'Progressor not found';
    END IF;

    DELETE FROM public.game_sessions WHERE progressor_id = p_target_id;
    DELETE FROM public.progressor_ids WHERE id = p_target_id;
    IF v_auth_uid IS NOT NULL THEN
      DELETE FROM public.push_subscriptions WHERE user_id = v_auth_uid;
    END IF;
    DELETE FROM public.progressors WHERE id = p_target_id;
  ELSE
    RAISE EXCEPTION 'Unsupported user role';
  END IF;

  PERFORM public.admin_record_audit_event(
    'user_deleted_safely', 'success', p_role, p_target_id,
    jsonb_build_object('auth_uid_present', v_auth_uid IS NOT NULL)
  );

  RETURN jsonb_build_object('success', true, 'deleted', true, 'auth_user_id', v_auth_uid);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_manage_account_deletion(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_manage_account_deletion(text, text, text, text) TO authenticated;

-- 12. Admin Progress & Activity Monitoring RPC (Data Minimized — omits clinical score/accuracy breakdowns)
CREATE OR REPLACE FUNCTION public.admin_get_activity_monitoring(
  p_progressor_id text DEFAULT '',
  p_game_id text DEFAULT 'all',
  p_from timestamptz DEFAULT NULL,
  p_to timestamptz DEFAULT NULL,
  p_limit integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prog text := trim(coalesce(p_progressor_id, ''));
  v_game text := trim(coalesce(p_game_id, 'all'));
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 100), 1), 250);
  v_sessions jsonb;
  v_by_game jsonb;
  v_trends jsonb;
  v_total integer;
  v_completed integer;
  v_interrupted integer;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  SELECT
    count(*),
    count(*) FILTER (WHERE accuracy >= 60),
    count(*) FILTER (WHERE accuracy < 60)
  INTO v_total, v_completed, v_interrupted
  FROM public.game_sessions gs
  WHERE (v_prog = '' OR lower(gs.progressor_id) LIKE '%' || lower(v_prog) || '%')
    AND (v_game = 'all' OR gs.game_id = v_game)
    AND (p_from IS NULL OR gs.created_at >= p_from)
    AND (p_to IS NULL OR gs.created_at <= p_to);

  SELECT COALESCE(jsonb_agg(row_to_json(s)), '[]'::jsonb)
  INTO v_sessions
  FROM (
    SELECT
      gs.id,
      gs.progressor_id,
      gs.game_id,
      gs.level,
      CASE WHEN gs.accuracy >= 60 THEN 'completed' ELSE 'incomplete' END AS status,
      gs.time_taken,
      gs.created_at
    FROM public.game_sessions gs
    WHERE (v_prog = '' OR lower(gs.progressor_id) LIKE '%' || lower(v_prog) || '%')
      AND (v_game = 'all' OR gs.game_id = v_game)
      AND (p_from IS NULL OR gs.created_at >= p_from)
      AND (p_to IS NULL OR gs.created_at <= p_to)
    ORDER BY gs.created_at DESC
    LIMIT v_limit
  ) s;

  SELECT COALESCE(jsonb_agg(row_to_json(g)), '[]'::jsonb)
  INTO v_by_game
  FROM (
    SELECT
      gs.game_id,
      count(*) AS total_sessions,
      count(*) FILTER (WHERE gs.accuracy >= 60) AS completed_sessions,
      count(*) FILTER (WHERE gs.accuracy < 60) AS incomplete_sessions
    FROM public.game_sessions gs
    WHERE (v_prog = '' OR lower(gs.progressor_id) LIKE '%' || lower(v_prog) || '%')
      AND (p_from IS NULL OR gs.created_at >= p_from)
      AND (p_to IS NULL OR gs.created_at <= p_to)
    GROUP BY gs.game_id
    ORDER BY total_sessions DESC
  ) g;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_trends
  FROM (
    SELECT
      to_char(d::date, 'Mon DD') AS date,
      count(gs.id) AS total,
      count(gs.id) FILTER (WHERE gs.accuracy >= 60) AS completed
    FROM generate_series((now() - interval '13 days')::date, now()::date, interval '1 day') AS d
    LEFT JOIN public.game_sessions gs
      ON gs.created_at::date = d::date
      AND (v_prog = '' OR lower(gs.progressor_id) LIKE '%' || lower(v_prog) || '%')
      AND (v_game = 'all' OR gs.game_id = v_game)
    GROUP BY d
    ORDER BY d
  ) t;

  RETURN jsonb_build_object(
    'summary', jsonb_build_object(
      'totalSessions', v_total,
      'completedSessions', v_completed,
      'incompleteSessions', v_interrupted
    ),
    'sessions', v_sessions,
    'byGame', v_by_game,
    'trends', v_trends
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_activity_monitoring(text, text, timestamptz, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_activity_monitoring(text, text, timestamptz, timestamptz, integer) TO authenticated;

-- 13. Admin Notifications Monitoring & Announcements RPCs
CREATE OR REPLACE FUNCTION public.admin_get_notification_stats()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_totals jsonb;
  v_subs_by_role jsonb;
  v_history jsonb;
  v_announcements jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  SELECT jsonb_build_object(
    'totalEvents', count(*),
    'totalSent', COALESCE(sum(sent_count), 0),
    'totalFailed', COALESCE(sum(failed_count), 0),
    'totalExpiredRemoved', COALESCE(sum(expired_removed_count), 0)
  )
  INTO v_totals
  FROM public.push_delivery_logs;

  SELECT COALESCE(jsonb_agg(row_to_json(s)), '[]'::jsonb)
  INTO v_subs_by_role
  FROM (
    SELECT role, count(*) AS device_count, max(updated_at) AS last_updated
    FROM public.push_subscriptions
    GROUP BY role
    ORDER BY role
  ) s;

  SELECT COALESCE(jsonb_agg(row_to_json(h)), '[]'::jsonb)
  INTO v_history
  FROM (
    SELECT id, event_type, target_role, total_targets, sent_count, failed_count, expired_removed_count, created_at
    FROM public.push_delivery_logs
    ORDER BY created_at DESC
    LIMIT 30
  ) h;

  SELECT COALESCE(jsonb_agg(row_to_json(a)), '[]'::jsonb)
  INTO v_announcements
  FROM (
    SELECT id, title, body, target_role, is_active, created_at
    FROM public.platform_announcements
    ORDER BY created_at DESC
    LIMIT 20
  ) a;

  RETURN jsonb_build_object(
    'totals', v_totals,
    'subscriptionsByRole', v_subs_by_role,
    'deliveryHistory', v_history,
    'announcements', v_announcements
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_notification_stats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_notification_stats() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_create_announcement(
  p_title text,
  p_body text,
  p_target_role text DEFAULT 'all'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title text := left(trim(coalesce(p_title, '')), 120);
  v_body text := left(trim(coalesce(p_body, '')), 240);
  v_ann_id uuid;
  v_targets jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  IF v_title = '' OR v_body = '' THEN
    RAISE EXCEPTION 'Announcement title and body are required';
  END IF;

  IF p_target_role NOT IN ('all', 'practitioner', 'parent', 'progressor') THEN
    RAISE EXCEPTION 'Invalid target role';
  END IF;

  INSERT INTO public.platform_announcements (title, body, target_role, created_by)
  VALUES (v_title, v_body, p_target_role, auth.uid())
  RETURNING id INTO v_ann_id;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_targets
  FROM (
    SELECT ps.id AS subscription_id, ps.user_id AS recipient_user_id, ps.role AS recipient_role, ps.endpoint, ps.p256dh, ps.auth
    FROM public.push_subscriptions ps
    WHERE p_target_role = 'all' OR ps.role = p_target_role
  ) t;

  PERFORM public.admin_record_audit_event(
    'announcement_created', 'success', 'announcement', v_ann_id::text,
    jsonb_build_object('target_role', p_target_role)
  );

  RETURN jsonb_build_object('announcement_id', v_ann_id, 'targets', v_targets);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_announcement(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_create_announcement(text, text, text) TO authenticated;

-- 14. Admin System Health & Audit Logs & Settings RPCs
CREATE OR REPLACE FUNCTION public.admin_get_system_health_metrics()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth_failures_24h integer;
  v_access_denials_24h integer;
  v_runtime_errors_24h integer;
  v_push_failures_24h integer;
  v_push_expired_7d integer;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  SELECT
    count(*) FILTER (WHERE event_type = 'auth_login_failure' AND created_at >= now() - interval '24 hours'),
    count(*) FILTER (WHERE event_type = 'access_denied' AND created_at >= now() - interval '24 hours'),
    count(*) FILTER (WHERE event_type = 'client_runtime_error' AND created_at >= now() - interval '24 hours')
  INTO v_auth_failures_24h, v_access_denials_24h, v_runtime_errors_24h
  FROM public.security_audit_logs;

  SELECT
    COALESCE(sum(failed_count) FILTER (WHERE created_at >= now() - interval '24 hours'), 0),
    COALESCE(sum(expired_removed_count) FILTER (WHERE created_at >= now() - interval '7 days'), 0)
  INTO v_push_failures_24h, v_push_expired_7d
  FROM public.push_delivery_logs;

  RETURN jsonb_build_object(
    'authFailures24h', v_auth_failures_24h,
    'accessDenials24h', v_access_denials_24h,
    'clientErrors24h', v_runtime_errors_24h,
    'pushFailures24h', v_push_failures_24h,
    'pushExpired7d', v_push_expired_7d
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_system_health_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_system_health_metrics() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_get_audit_logs(
  p_source text DEFAULT 'admin',
  p_status text DEFAULT 'all',
  p_limit integer DEFAULT 100
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(coalesce(p_limit, 100), 1), 300);
  v_logs jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  IF p_source = 'security' THEN
    SELECT COALESCE(jsonb_agg(row_to_json(l)), '[]'::jsonb)
    INTO v_logs
    FROM (
      SELECT id, event_type AS action_type, actor_user_id::text AS actor, actor_role, target_type, target_id, status, metadata, created_at
      FROM public.security_audit_logs
      WHERE p_status = 'all' OR status = p_status
      ORDER BY created_at DESC
      LIMIT v_limit
    ) l;
  ELSE
    SELECT COALESCE(jsonb_agg(row_to_json(l)), '[]'::jsonb)
    INTO v_logs
    FROM (
      SELECT id, action_type, admin_email AS actor, 'admin'::text AS actor_role, target_type, target_id, status, metadata, created_at
      FROM public.admin_audit_logs
      WHERE p_status = 'all' OR status = p_status
      ORDER BY created_at DESC
      LIMIT v_limit
    ) l;
  END IF;

  RETURN v_logs;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_audit_logs(text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_audit_logs(text, text, integer) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_update_platform_settings(
  p_maintenance_mode boolean,
  p_maintenance_message text,
  p_push_notifications_enabled boolean,
  p_enabled_games text[],
  p_mfa_enforced boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allowed_games text[] := ARRAY['phoneme-pop', 'position-pilot', 'sound-trail', 'sound-synk', 'sound-sorter'];
  v_clean_games text[];
  v_msg text := left(trim(coalesce(p_maintenance_message, '')), 300);
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  SELECT COALESCE(array_agg(g), ARRAY[]::text[])
  INTO v_clean_games
  FROM unnest(COALESCE(p_enabled_games, ARRAY[]::text[])) AS g
  WHERE g = ANY(v_allowed_games);

  IF v_msg = '' THEN
    v_msg := 'Sound Voyage is currently undergoing scheduled maintenance. Please check back shortly.';
  END IF;

  UPDATE public.platform_settings
  SET maintenance_mode = p_maintenance_mode,
      maintenance_message = v_msg,
      push_notifications_enabled = p_push_notifications_enabled,
      enabled_games = v_clean_games,
      updated_by = auth.uid(),
      updated_at = now()
  WHERE id = 'global';

  IF p_mfa_enforced IS NOT NULL THEN
    UPDATE public.admins
    SET mfa_enforced = p_mfa_enforced,
        updated_at = now()
    WHERE auth_user_id = auth.uid();
  END IF;

  PERFORM public.admin_record_audit_event(
    'settings_updated', 'success', 'platform_settings', 'global',
    jsonb_build_object(
      'maintenance_mode', p_maintenance_mode,
      'push_notifications_enabled', p_push_notifications_enabled,
      'enabled_games_count', COALESCE(array_length(v_clean_games, 1), 0),
      'mfa_enforced', p_mfa_enforced
    )
  );

  RETURN public.get_public_platform_config();
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_platform_settings(boolean, text, boolean, text[], boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_platform_settings(boolean, text, boolean, text[], boolean) TO authenticated;

COMMIT;
