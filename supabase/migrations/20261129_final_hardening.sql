-- =============================================================================
-- Sound Voyage — Final Production Hardening Migration
-- Fixes and hardens:
--   1. Non-overwriting initial Admin provisioning + strict service_role execute
--   2. Database-level MFA aal2 enforcement in public.is_admin() & settings update
--   3. Safe account deletion state machine ('requested' -> 'approved' -> 'execute')
--      with preflight eligibility check, idempotency, dependency guards & zero PII/Auth leaks
--   4. Persistent cross-instance push deduplication (push_dispatch_dedups)
--   5. Real API usage, error & rate-limit telemetry (api_telemetry_events) + health RPC
-- =============================================================================

BEGIN;

-- 1. Normalize any legacy 'pending' deletion_status rows to 'requested'
UPDATE public.practitioners SET deletion_status = 'requested' WHERE deletion_status = 'pending';
UPDATE public.parents SET deletion_status = 'requested' WHERE deletion_status = 'pending';
UPDATE public.progressors SET deletion_status = 'requested' WHERE deletion_status = 'pending';

-- 2. Harden public.is_admin() so MFA is enforced at PostgreSQL RLS/RPC level whenever mfa_enforced = true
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
        AND (
          a.mfa_enforced = false
          OR COALESCE(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
        )
    );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- Update verify_admin_session() to return verified server JWT aal claim cleanly
CREATE OR REPLACE FUNCTION public.verify_admin_session()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin RECORD;
  v_aal text := COALESCE(auth.jwt() ->> 'aal', 'aal1');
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
    'aal', v_aal,
    'created_at', v_admin.created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_admin_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_admin_session() TO authenticated;

-- 3. Harden provision_initial_admin() so existing admins can NEVER be overwritten or duplicated
CREATE OR REPLACE FUNCTION public.provision_initial_admin()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid;
  v_email text := 'sushanthsapare@gmail.com';
  v_existing RECORD;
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
      'reason', 'Auth user sushanthsapare@gmail.com not found in auth.users. Create the user in Supabase Auth first.'
    );
  END IF;

  -- Never overwrite or duplicate an existing admin record
  SELECT id, auth_user_id, is_active
  INTO v_existing
  FROM public.admins
  WHERE lower(email) = v_email
     OR auth_user_id = v_uid
  LIMIT 1;

  IF v_existing.id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'provisioned', false,
      'already_exists', true,
      'admin_id', v_existing.id,
      'is_active', v_existing.is_active
    );
  END IF;

  IF EXISTS (SELECT 1 FROM public.practitioners WHERE auth_user_id = v_uid)
     OR EXISTS (SELECT 1 FROM public.parents WHERE id = v_uid)
     OR EXISTS (SELECT 1 FROM public.progressors WHERE auth_user_id = v_uid) THEN
    RAISE EXCEPTION 'Target auth user already holds a non-admin role';
  END IF;

  INSERT INTO public.admins (auth_user_id, email, full_name, role, is_active)
  VALUES (v_uid, v_email, 'Sushanth Sapare', 'admin', true)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_admin_id;

  IF v_admin_id IS NULL THEN
    SELECT id INTO v_admin_id FROM public.admins WHERE lower(email) = v_email LIMIT 1;
    RETURN jsonb_build_object('provisioned', false, 'already_exists', true, 'admin_id', v_admin_id);
  END IF;

  INSERT INTO public.admin_audit_logs (
    action_type, admin_user_id, admin_email, target_type, target_id, status, metadata
  ) VALUES (
    'admin_provisioned', v_uid, v_email, 'admin', v_admin_id::text, 'success',
    jsonb_build_object('method', 'one_time_sql_provision')
  );

  RETURN jsonb_build_object('provisioned', true, 'already_exists', false, 'admin_id', v_admin_id);
END;
$$;

REVOKE ALL ON FUNCTION public.provision_initial_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_initial_admin() TO service_role;

-- 4. Update admin_list_users status filter to support 'deletion_requested' cleanly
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
        OR (p_status IN ('deletion_requested', 'deletion_pending') AND deletion_status IN ('requested', 'pending', 'approved'))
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

-- 5. Safe Account Deletion Preflight + Strict State Machine ('none' -> 'requested' -> 'approved' -> executed)
CREATE OR REPLACE FUNCTION public.admin_preflight_account_deletion(
  p_role text,
  p_target_id text,
  p_confirm_id text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status text;
  v_auth_uid uuid;
  v_assigned_count integer := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  IF coalesce(trim(p_confirm_id), '') <> p_target_id THEN
    RAISE EXCEPTION 'Confirmation ID mismatch';
  END IF;

  IF p_role = 'practitioner' THEN
    SELECT deletion_status, auth_user_id INTO v_status, v_auth_uid
    FROM public.practitioners WHERE id::text = p_target_id LIMIT 1;
    IF v_status IS NULL THEN
      RETURN jsonb_build_object('exists', false, 'already_deleted', true);
    END IF;
    SELECT count(*) INTO v_assigned_count
    FROM public.progressors WHERE practitioner_id::text = p_target_id;
    IF v_assigned_count > 0 THEN
      RAISE EXCEPTION 'Cannot delete practitioner with % assigned progressor(s). Reassign or remove them first.', v_assigned_count;
    END IF;
  ELSIF p_role = 'parent' THEN
    SELECT deletion_status, id INTO v_status, v_auth_uid
    FROM public.parents WHERE id::text = p_target_id LIMIT 1;
    IF v_status IS NULL THEN
      RETURN jsonb_build_object('exists', false, 'already_deleted', true);
    END IF;
  ELSIF p_role = 'progressor' THEN
    SELECT deletion_status, auth_user_id INTO v_status, v_auth_uid
    FROM public.progressors WHERE id = p_target_id LIMIT 1;
    IF v_status IS NULL THEN
      RETURN jsonb_build_object('exists', false, 'already_deleted', true);
    END IF;
  ELSE
    RAISE EXCEPTION 'Unsupported user role';
  END IF;

  IF v_status <> 'approved' THEN
    RAISE EXCEPTION 'Deletion must be requested and approved before execution (current status: %)', v_status;
  END IF;

  RETURN jsonb_build_object(
    'exists', true,
    'already_deleted', false,
    'eligible', true,
    'auth_user_id', v_auth_uid
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_preflight_account_deletion(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_preflight_account_deletion(text, text, text) TO authenticated;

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
  v_current_status text;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  IF p_action NOT IN ('request', 'approve', 'execute') THEN
    RAISE EXCEPTION 'Invalid deletion workflow action';
  END IF;

  IF p_role = 'progressor' THEN
    SELECT deletion_status, auth_user_id INTO v_current_status, v_auth_uid
    FROM public.progressors WHERE id = p_target_id FOR UPDATE;
  ELSIF p_role = 'practitioner' THEN
    SELECT deletion_status, auth_user_id INTO v_current_status, v_auth_uid
    FROM public.practitioners WHERE id::text = p_target_id FOR UPDATE;
  ELSIF p_role = 'parent' THEN
    SELECT deletion_status, id INTO v_current_status, v_auth_uid
    FROM public.parents WHERE id::text = p_target_id FOR UPDATE;
  ELSE
    RAISE EXCEPTION 'Unsupported user role';
  END IF;

  IF p_action = 'execute' AND v_current_status IS NULL THEN
    -- Idempotent retry safety when DB row was already deleted
    RETURN jsonb_build_object('success', true, 'deleted', true, 'idempotent', true);
  END IF;

  IF v_current_status IS NULL THEN
    RAISE EXCEPTION 'Target account not found';
  END IF;

  IF p_action = 'request' THEN
    IF v_current_status IN ('requested', 'pending', 'approved') THEN
      RETURN jsonb_build_object(
        'success', true,
        'status', CASE WHEN v_current_status = 'pending' THEN 'requested' ELSE v_current_status END,
        'idempotent', true
      );
    END IF;

    IF p_role = 'progressor' THEN
      UPDATE public.progressors SET deletion_status = 'requested', deletion_requested_at = COALESCE(deletion_requested_at, now()) WHERE id = p_target_id;
    ELSIF p_role = 'practitioner' THEN
      UPDATE public.practitioners SET deletion_status = 'requested', deletion_requested_at = COALESCE(deletion_requested_at, now()) WHERE id::text = p_target_id;
    ELSE
      UPDATE public.parents SET deletion_status = 'requested', deletion_requested_at = COALESCE(deletion_requested_at, now()) WHERE id::text = p_target_id;
    END IF;

    PERFORM public.admin_record_audit_event(
      'user_deletion_requested', 'success', p_role, p_target_id, '{}'::jsonb
    );
    RETURN jsonb_build_object('success', true, 'status', 'requested');
  END IF;

  IF p_action = 'approve' THEN
    IF v_current_status = 'approved' THEN
      RETURN jsonb_build_object('success', true, 'status', 'approved', 'idempotent', true);
    END IF;
    IF v_current_status NOT IN ('requested', 'pending') THEN
      RAISE EXCEPTION 'Account deletion must be requested before approval';
    END IF;

    IF p_role = 'progressor' THEN
      UPDATE public.progressors SET deletion_status = 'approved' WHERE id = p_target_id;
    ELSIF p_role = 'practitioner' THEN
      UPDATE public.practitioners SET deletion_status = 'approved' WHERE id::text = p_target_id;
    ELSE
      UPDATE public.parents SET deletion_status = 'approved' WHERE id::text = p_target_id;
    END IF;

    PERFORM public.admin_record_audit_event(
      'user_deletion_approved', 'success', p_role, p_target_id, '{}'::jsonb
    );
    RETURN jsonb_build_object('success', true, 'status', 'approved');
  END IF;

  -- p_action = 'execute': enforce prior approval AND explicit ID confirmation
  IF v_current_status <> 'approved' THEN
    RAISE EXCEPTION 'Deletion requires prior approval (current status: %)', v_current_status;
  END IF;

  IF coalesce(trim(p_confirm_id), '') <> p_target_id THEN
    RAISE EXCEPTION 'Confirmation ID mismatch';
  END IF;

  IF p_role = 'practitioner' THEN
    SELECT count(*) INTO v_assigned_count
    FROM public.progressors WHERE practitioner_id::text = p_target_id;
    IF v_assigned_count > 0 THEN
      RAISE EXCEPTION 'Cannot delete practitioner with % assigned progressor(s). Deactivate or reassign them first.', v_assigned_count;
    END IF;

    IF v_auth_uid IS NOT NULL THEN
      DELETE FROM public.push_subscriptions WHERE user_id = v_auth_uid;
    END IF;
    DELETE FROM public.practitioners WHERE id::text = p_target_id;

  ELSIF p_role = 'parent' THEN
    UPDATE public.progressors SET parent_id = NULL WHERE parent_id = v_auth_uid;
    DELETE FROM public.push_subscriptions WHERE user_id = v_auth_uid;
    DELETE FROM public.parents WHERE id = v_auth_uid;

  ELSIF p_role = 'progressor' THEN
    DELETE FROM public.game_sessions WHERE progressor_id = p_target_id;
    DELETE FROM public.progressor_ids WHERE id = p_target_id;
    IF v_auth_uid IS NOT NULL THEN
      DELETE FROM public.push_subscriptions WHERE user_id = v_auth_uid;
    END IF;
    DELETE FROM public.progressors WHERE id = p_target_id;
  END IF;

  PERFORM public.admin_record_audit_event(
    'user_deleted_safely', 'success', p_role, p_target_id,
    jsonb_build_object('had_auth_account', v_auth_uid IS NOT NULL)
  );

  RETURN jsonb_build_object('success', true, 'deleted', true);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_manage_account_deletion(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_manage_account_deletion(text, text, text, text) TO authenticated;

-- Prevent enabling mfa_enforced unless current admin session is already aal2 (avoids lockout)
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

  IF p_mfa_enforced = true AND COALESCE(auth.jwt() ->> 'aal', 'aal1') <> 'aal2' THEN
    RAISE EXCEPTION 'Verify an authenticator TOTP code before enabling mandatory MFA';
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

-- 6. Cross-instance Push Deduplication Table & RPC
CREATE TABLE IF NOT EXISTS public.push_dispatch_dedups (
  dedup_key text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.push_dispatch_dedups ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'push_dispatch_dedups'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.push_dispatch_dedups', pol.policyname);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.check_push_dedup(
  p_dedup_key text,
  p_ttl_seconds integer DEFAULT 10
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_ttl integer := LEAST(GREATEST(coalesce(p_ttl_seconds, 10), 1), 300);
  v_clean_key text := left(trim(coalesce(p_dedup_key, '')), 160);
  v_inserted integer;
BEGIN
  IF auth.uid() IS NULL OR v_clean_key = '' THEN
    RETURN false;
  END IF;

  DELETE FROM public.push_dispatch_dedups
  WHERE dedup_key = v_clean_key
    AND expires_at <= v_now;

  INSERT INTO public.push_dispatch_dedups (dedup_key, expires_at)
  VALUES (v_clean_key, v_now + make_interval(secs => v_ttl))
  ON CONFLICT (dedup_key) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  -- Opportunistic stale cleanup
  IF (extract(epoch FROM v_now)::bigint % 25 = 0) THEN
    DELETE FROM public.push_dispatch_dedups WHERE expires_at < (v_now - interval '5 minutes');
  END IF;

  RETURN (v_inserted = 0);
END;
$$;

REVOKE ALL ON FUNCTION public.check_push_dedup(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_push_dedup(text, integer) TO authenticated;

-- 7. Server-side API Usage, Rate Limit & Error Telemetry
CREATE TABLE IF NOT EXISTS public.api_telemetry_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service text NOT NULL CHECK (service IN ('gemini', 'tts', 'push', 'admin', 'telemetry')),
  outcome text NOT NULL CHECK (outcome IN ('success', 'error', 'timeout', 'rate_limited')),
  status_code integer NOT NULL DEFAULT 200,
  duration_ms integer,
  error_code text,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_api_telemetry_events_created_at
  ON public.api_telemetry_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_api_telemetry_events_service_created
  ON public.api_telemetry_events (service, created_at DESC);

ALTER TABLE public.api_telemetry_events ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'api_telemetry_events'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.api_telemetry_events', pol.policyname);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.record_api_telemetry_event(
  p_service text,
  p_outcome text,
  p_status_code integer,
  p_duration_ms integer DEFAULT NULL,
  p_error_code text DEFAULT NULL,
  p_request_id text DEFAULT NULL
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

  IF p_service NOT IN ('gemini', 'tts', 'push', 'admin', 'telemetry') THEN
    RETURN;
  END IF;

  IF p_outcome NOT IN ('success', 'error', 'timeout', 'rate_limited') THEN
    RETURN;
  END IF;

  INSERT INTO public.api_telemetry_events (
    service, outcome, status_code, duration_ms, error_code, request_id
  ) VALUES (
    p_service,
    p_outcome,
    LEAST(GREATEST(coalesce(p_status_code, 200), 100), 599),
    CASE WHEN p_duration_ms IS NULL THEN NULL ELSE LEAST(GREATEST(p_duration_ms, 0), 120000) END,
    left(nullif(trim(coalesce(p_error_code, '')), ''), 64),
    left(nullif(trim(coalesce(p_request_id, '')), ''), 32)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_api_telemetry_event(text, text, integer, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_api_telemetry_event(text, text, integer, integer, text, text) TO authenticated;

-- Upgrade admin_get_system_health_metrics() with real DB-backed API usage, error & rate-limit counts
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
  v_push_sent_24h integer;
  v_push_failures_24h integer;
  v_push_expired_7d integer;
  v_gemini_calls_24h integer;
  v_gemini_errors_24h integer;
  v_tts_calls_24h integer;
  v_tts_errors_24h integer;
  v_rate_limited_24h integer;
  v_server_errors_24h integer;
  v_last_telemetry_at timestamptz;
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
    COALESCE(sum(sent_count) FILTER (WHERE created_at >= now() - interval '24 hours'), 0),
    COALESCE(sum(failed_count) FILTER (WHERE created_at >= now() - interval '24 hours'), 0),
    COALESCE(sum(expired_removed_count) FILTER (WHERE created_at >= now() - interval '7 days'), 0)
  INTO v_push_sent_24h, v_push_failures_24h, v_push_expired_7d
  FROM public.push_delivery_logs;

  SELECT
    count(*) FILTER (WHERE service = 'gemini' AND created_at >= now() - interval '24 hours'),
    count(*) FILTER (WHERE service = 'gemini' AND outcome IN ('error', 'timeout') AND created_at >= now() - interval '24 hours'),
    count(*) FILTER (WHERE service = 'tts' AND created_at >= now() - interval '24 hours'),
    count(*) FILTER (WHERE service = 'tts' AND outcome IN ('error', 'timeout') AND created_at >= now() - interval '24 hours'),
    count(*) FILTER (WHERE outcome = 'rate_limited' AND created_at >= now() - interval '24 hours'),
    count(*) FILTER (WHERE status_code >= 500 AND created_at >= now() - interval '24 hours'),
    max(created_at)
  INTO
    v_gemini_calls_24h,
    v_gemini_errors_24h,
    v_tts_calls_24h,
    v_tts_errors_24h,
    v_rate_limited_24h,
    v_server_errors_24h,
    v_last_telemetry_at
  FROM public.api_telemetry_events;

  RETURN jsonb_build_object(
    'authFailures24h', v_auth_failures_24h,
    'accessDenials24h', v_access_denials_24h,
    'clientErrors24h', v_runtime_errors_24h,
    'pushSent24h', v_push_sent_24h,
    'pushFailures24h', v_push_failures_24h,
    'pushExpired7d', v_push_expired_7d,
    'geminiCalls24h', v_gemini_calls_24h,
    'geminiErrors24h', v_gemini_errors_24h,
    'ttsCalls24h', v_tts_calls_24h,
    'ttsErrors24h', v_tts_errors_24h,
    'rateLimited24h', v_rate_limited_24h,
    'serverErrors24h', v_server_errors_24h,
    'lastTelemetryAt', v_last_telemetry_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_system_health_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_system_health_metrics() TO authenticated;

COMMIT;
