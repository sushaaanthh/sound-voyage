-- =============================================================================
-- Sound Voyage — Final Security Remediation Migration
--   1. Enforce Admin MFA by default (mfa_enforced = true) without overwriting existing admins
--   2. Restrict record_api_telemetry_event() strictly to service_role
--   3. Bind check_push_dedup() to auth.uid() & verified progressor ownership
--   4. Add service_role-only consume_preauth_rate_limit() for distributed IP rate limiting
--   5. Add durable account_deletion_jobs outbox for retryable DB + Auth cleanup
-- =============================================================================

BEGIN;

-- 1. Enforce Admin MFA by default and update intended admin safely without overwriting identity
ALTER TABLE public.admins
  ALTER COLUMN mfa_enforced SET DEFAULT true;

UPDATE public.admins
SET mfa_enforced = true,
    updated_at = timezone('utc'::text, now())
WHERE lower(email) = 'sushanthsapare@gmail.com'
  AND mfa_enforced = false;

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

  -- Preserve existing admin records without overwriting credentials, identity, or permissions
  SELECT id, auth_user_id, is_active, mfa_enforced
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
      'is_active', v_existing.is_active,
      'mfa_enforced', v_existing.mfa_enforced
    );
  END IF;

  IF EXISTS (SELECT 1 FROM public.practitioners WHERE auth_user_id = v_uid)
     OR EXISTS (SELECT 1 FROM public.parents WHERE id = v_uid)
     OR EXISTS (SELECT 1 FROM public.progressors WHERE auth_user_id = v_uid) THEN
    RAISE EXCEPTION 'Target auth user already holds a non-admin role';
  END IF;

  INSERT INTO public.admins (auth_user_id, email, full_name, role, is_active, mfa_enforced)
  VALUES (v_uid, v_email, 'Sushanth Sapare', 'admin', true, true)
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
    jsonb_build_object('method', 'one_time_sql_provision', 'mfa_enforced', true)
  );

  RETURN jsonb_build_object(
    'provisioned', true,
    'already_exists', false,
    'admin_id', v_admin_id,
    'mfa_enforced', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.provision_initial_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_initial_admin() TO service_role;

-- 2. Restrict server telemetry writes strictly to service_role (ordinary users cannot forge telemetry)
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
DECLARE
  v_err text := left(nullif(regexp_replace(trim(coalesce(p_error_code, '')), '[^A-Za-z0-9_.:-]', '', 'g'), ''), 64);
  v_req text := left(nullif(regexp_replace(trim(coalesce(p_request_id, '')), '[^A-Za-z0-9_-]', '', 'g'), ''), 32);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres') AND COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted server authorization required';
  END IF;

  IF p_service NOT IN ('gemini', 'tts', 'push', 'admin', 'telemetry') THEN
    RAISE EXCEPTION 'Invalid telemetry service';
  END IF;

  IF p_outcome NOT IN ('success', 'error', 'timeout', 'rate_limited') THEN
    RAISE EXCEPTION 'Invalid telemetry outcome';
  END IF;

  IF p_status_code IS NULL OR p_status_code < 100 OR p_status_code > 599 THEN
    RAISE EXCEPTION 'Invalid telemetry status code';
  END IF;

  INSERT INTO public.api_telemetry_events (
    service, outcome, status_code, duration_ms, error_code, request_id
  ) VALUES (
    p_service,
    p_outcome,
    p_status_code,
    CASE WHEN p_duration_ms IS NULL THEN NULL ELSE LEAST(GREATEST(p_duration_ms, 0), 120000) END,
    v_err,
    v_req
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_api_telemetry_event(text, text, integer, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_api_telemetry_event(text, text, integer, integer, text, text) TO service_role;

-- 3. Bind push deduplication strictly to auth.uid() and authorized progressor context
REVOKE ALL ON FUNCTION public.check_push_dedup(text, integer) FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.check_push_dedup(text, integer);

CREATE OR REPLACE FUNCTION public.check_push_dedup(
  p_event_type text,
  p_progressor_id text DEFAULT NULL,
  p_badge_earned boolean DEFAULT false,
  p_ttl_seconds integer DEFAULT 10
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := clock_timestamp();
  v_ttl integer := LEAST(GREATEST(coalesce(p_ttl_seconds, 10), 1), 300);
  v_prog text := nullif(trim(coalesce(p_progressor_id, '')), '');
  v_dedup_key text;
  v_inserted integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_event_type NOT IN ('assignment_updated', 'progress_update', 'security_alert') THEN
    RAISE EXCEPTION 'Invalid push event type';
  END IF;

  IF v_prog IS NOT NULL AND (length(v_prog) > 64 OR v_prog !~ '^[A-Za-z0-9_-]+$') THEN
    RAISE EXCEPTION 'Invalid progressor identifier';
  END IF;

  IF p_event_type = 'assignment_updated' THEN
    IF v_prog IS NULL OR NOT public.owns_progressor_as_practitioner(v_prog) THEN
      RAISE EXCEPTION 'Unauthorized assignment notification target';
    END IF;
  ELSIF p_event_type = 'progress_update' THEN
    IF v_prog IS NULL OR NOT public.owns_progressor_as_student(v_prog) THEN
      RAISE EXCEPTION 'Unauthorized progress notification source';
    END IF;
  END IF;

  v_dedup_key := p_event_type || ':' || v_uid::text || ':' || coalesce(v_prog, 'self') || ':' || coalesce(p_badge_earned, false)::text;

  DELETE FROM public.push_dispatch_dedups
  WHERE dedup_key = v_dedup_key
    AND expires_at <= v_now;

  INSERT INTO public.push_dispatch_dedups (dedup_key, expires_at)
  VALUES (v_dedup_key, v_now + make_interval(secs => v_ttl))
  ON CONFLICT (dedup_key) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF (extract(epoch FROM v_now)::bigint % 25 = 0) THEN
    DELETE FROM public.push_dispatch_dedups WHERE expires_at < (v_now - interval '5 minutes');
  END IF;

  RETURN (v_inserted = 0);
END;
$$;

REVOKE ALL ON FUNCTION public.check_push_dedup(text, text, boolean, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_push_dedup(text, text, boolean, integer) TO authenticated, service_role;

-- 4. Distributed pre-authentication IP rate-limiting RPC (service_role only)
CREATE OR REPLACE FUNCTION public.consume_preauth_rate_limit(
  p_endpoint text,
  p_client_key text,
  p_max_requests integer,
  p_window_seconds integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_window_start timestamptz;
  v_clean_client text := left(nullif(regexp_replace(trim(coalesce(p_client_key, '')), '[^A-Za-z0-9_.:-]', '', 'g'), ''), 96);
  v_rate_key text;
  v_count integer;
  v_retry_after integer;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres') AND COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted server authorization required';
  END IF;

  IF p_endpoint NOT IN ('gemini', 'tts', 'telemetry') THEN
    RAISE EXCEPTION 'Invalid pre-auth rate limit endpoint';
  END IF;

  IF v_clean_client IS NULL THEN
    RAISE EXCEPTION 'Client rate-limit key required';
  END IF;

  IF p_max_requests < 1 OR p_max_requests > 2000 OR p_window_seconds < 1 OR p_window_seconds > 3600 THEN
    RAISE EXCEPTION 'Invalid rate limit parameters';
  END IF;

  v_window_start := to_timestamp(floor(extract(epoch FROM v_now) / p_window_seconds) * p_window_seconds);
  v_rate_key := 'preauth:' || p_endpoint || ':' || v_clean_client;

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

REVOKE ALL ON FUNCTION public.consume_preauth_rate_limit(text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_preauth_rate_limit(text, text, integer, integer) TO service_role;

-- 5. Durable Account Deletion Outbox & Recovery State Machine
CREATE TABLE IF NOT EXISTS public.account_deletion_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('practitioner', 'parent', 'progressor')),
  target_id text NOT NULL,
  auth_user_id uuid,
  db_deleted boolean NOT NULL DEFAULT false,
  auth_deleted boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending_auth' CHECK (status IN ('pending_auth', 'completed', 'failed')),
  last_error text,
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_account_deletion_jobs_role_target UNIQUE (role, target_id)
);

ALTER TABLE public.account_deletion_jobs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'account_deletion_jobs'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.account_deletion_jobs', pol.policyname);
  END LOOP;
END $$;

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
  v_job RECORD;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  IF p_role NOT IN ('practitioner', 'parent', 'progressor') THEN
    RAISE EXCEPTION 'Unsupported user role';
  END IF;

  IF coalesce(trim(p_confirm_id), '') <> p_target_id THEN
    RAISE EXCEPTION 'Confirmation ID mismatch';
  END IF;

  SELECT id, auth_user_id, db_deleted, auth_deleted, status
  INTO v_job
  FROM public.account_deletion_jobs
  WHERE role = p_role
    AND target_id = p_target_id
  LIMIT 1;

  IF v_job.id IS NOT NULL THEN
    IF v_job.status = 'completed' THEN
      RETURN jsonb_build_object('exists', false, 'already_deleted', true);
    END IF;
    IF v_job.db_deleted THEN
      RETURN jsonb_build_object(
        'exists', true,
        'already_deleted', false,
        'db_already_deleted', true,
        'eligible', true,
        'auth_user_id', v_job.auth_user_id,
        'job_id', v_job.id
      );
    END IF;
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
  END IF;

  IF v_status <> 'approved' THEN
    RAISE EXCEPTION 'Deletion must be requested and approved before execution (current status: %)', v_status;
  END IF;

  RETURN jsonb_build_object(
    'exists', true,
    'already_deleted', false,
    'db_already_deleted', false,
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
  v_job RECORD;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  IF p_action NOT IN ('request', 'approve', 'execute') THEN
    RAISE EXCEPTION 'Invalid deletion workflow action';
  END IF;

  IF p_role NOT IN ('progressor', 'practitioner', 'parent') THEN
    RAISE EXCEPTION 'Unsupported user role';
  END IF;

  IF p_action = 'execute' THEN
    SELECT id, auth_user_id, db_deleted, auth_deleted, status
    INTO v_job
    FROM public.account_deletion_jobs
    WHERE role = p_role
      AND target_id = p_target_id
    FOR UPDATE;

    IF v_job.id IS NOT NULL AND v_job.db_deleted THEN
      RETURN jsonb_build_object(
        'success', true,
        'deleted', true,
        'idempotent', true,
        'db_already_deleted', true,
        'pending_auth_cleanup', (NOT v_job.auth_deleted AND v_job.auth_user_id IS NOT NULL)
      );
    END IF;
  END IF;

  IF p_role = 'progressor' THEN
    SELECT deletion_status, auth_user_id INTO v_current_status, v_auth_uid
    FROM public.progressors WHERE id = p_target_id FOR UPDATE;
  ELSIF p_role = 'practitioner' THEN
    SELECT deletion_status, auth_user_id INTO v_current_status, v_auth_uid
    FROM public.practitioners WHERE id::text = p_target_id FOR UPDATE;
  ELSE
    SELECT deletion_status, id INTO v_current_status, v_auth_uid
    FROM public.parents WHERE id::text = p_target_id FOR UPDATE;
  END IF;

  IF p_action = 'execute' AND v_current_status IS NULL THEN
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

  INSERT INTO public.account_deletion_jobs (
    role, target_id, auth_user_id, db_deleted, auth_deleted, status, requested_by
  ) VALUES (
    p_role,
    p_target_id,
    v_auth_uid,
    true,
    (v_auth_uid IS NULL),
    CASE WHEN v_auth_uid IS NULL THEN 'completed' ELSE 'pending_auth' END,
    auth.uid()
  )
  ON CONFLICT (role, target_id) DO UPDATE
  SET auth_user_id = COALESCE(EXCLUDED.auth_user_id, public.account_deletion_jobs.auth_user_id),
      db_deleted = true,
      auth_deleted = CASE WHEN public.account_deletion_jobs.auth_deleted THEN true ELSE EXCLUDED.auth_deleted END,
      status = CASE WHEN public.account_deletion_jobs.auth_deleted OR EXCLUDED.auth_user_id IS NULL THEN 'completed' ELSE 'pending_auth' END,
      updated_at = timezone('utc'::text, now());

  PERFORM public.admin_record_audit_event(
    'user_db_deleted', 'success', p_role, p_target_id,
    jsonb_build_object('had_auth_account', v_auth_uid IS NOT NULL)
  );

  RETURN jsonb_build_object(
    'success', true,
    'deleted', true,
    'pending_auth_cleanup', (v_auth_uid IS NOT NULL)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_manage_account_deletion(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_manage_account_deletion(text, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_finalize_account_deletion_job(
  p_role text,
  p_target_id text,
  p_auth_deleted boolean,
  p_error text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_err text := left(nullif(trim(coalesce(p_error, '')), ''), 120);
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Administrator privileges required';
  END IF;

  UPDATE public.account_deletion_jobs
  SET auth_deleted = p_auth_deleted,
      status = CASE WHEN p_auth_deleted THEN 'completed' ELSE 'failed' END,
      last_error = CASE WHEN p_auth_deleted THEN NULL ELSE v_clean_err END,
      updated_at = timezone('utc'::text, now())
  WHERE role = p_role
    AND target_id = p_target_id;

  PERFORM public.admin_record_audit_event(
    CASE WHEN p_auth_deleted THEN 'user_deleted_safely' ELSE 'user_auth_deletion_pending' END,
    CASE WHEN p_auth_deleted THEN 'success' ELSE 'failure' END,
    p_role,
    p_target_id,
    CASE WHEN p_auth_deleted THEN jsonb_build_object('auth_deleted', true) ELSE jsonb_build_object('retryable', true) END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_finalize_account_deletion_job(text, text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_finalize_account_deletion_job(text, text, boolean, text) TO authenticated;

COMMIT;
