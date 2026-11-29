-- =============================================================================
-- Sound Voyage — Phase 3: Protected Security Audit Trails & Monitoring
-- Immutable audit table + DB triggers + sanitized event-logging RPC.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.security_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL,
  actor_user_id uuid,
  actor_role text,
  target_type text,
  target_id text,
  status text NOT NULL CHECK (status IN ('success', 'failure', 'denied')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_created_at
  ON public.security_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_event_type
  ON public.security_audit_logs (event_type, created_at DESC);

ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;

-- Restrict all direct client reads/writes; only service_role / DB admins may query audit logs.
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'security_audit_logs'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.security_audit_logs', pol.policyname);
  END LOOP;
END $$;

-- Protect audit records against modification or deletion
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'Audit logs are immutable';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_audit_log_mutation ON public.security_audit_logs;
CREATE TRIGGER trg_prevent_audit_log_mutation
  BEFORE UPDATE OR DELETE ON public.security_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- Sanitize metadata jsonb by stripping potentially sensitive keys
CREATE OR REPLACE FUNCTION public.sanitize_audit_metadata(p_metadata jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_object_agg(k, v)
      FROM jsonb_each(COALESCE(p_metadata, '{}'::jsonb)) AS kv(k, v)
      WHERE lower(k) NOT IN (
        'password', 'token', 'access_token', 'refresh_token', 'apikey', 'api_key',
        'secret', 'authorization', 'email', 'assigned_email', 'parent_email',
        'name', 'age', 'parent_name'
      )
    ),
    '{}'::jsonb
  );
$$;

-- Controlled RPC for client-observable auth & security events (no PII/secrets)
CREATE OR REPLACE FUNCTION public.log_security_event(
  p_event_type text,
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
  v_role text := COALESCE(auth.role(), 'anon');
  v_clean_meta jsonb;
BEGIN
  IF p_event_type NOT IN (
    'auth_login_success',
    'auth_login_failure',
    'auth_signup_success',
    'auth_signup_failure',
    'auth_logout',
    'password_recovery_requested',
    'password_updated',
    'access_denied',
    'client_runtime_error'
  ) THEN
    RAISE EXCEPTION 'Invalid security event type';
  END IF;

  IF p_status NOT IN ('success', 'failure', 'denied') THEN
    RAISE EXCEPTION 'Invalid security event status';
  END IF;

  v_clean_meta := public.sanitize_audit_metadata(p_metadata);
  IF length(v_clean_meta::text) > 1024 THEN
    v_clean_meta := jsonb_build_object('truncated', true);
  END IF;

  INSERT INTO public.security_audit_logs (
    event_type,
    actor_user_id,
    actor_role,
    target_type,
    target_id,
    status,
    metadata
  )
  VALUES (
    p_event_type,
    v_uid,
    v_role,
    left(nullif(trim(coalesce(p_target_type, '')), ''), 64),
    left(nullif(trim(coalesce(p_target_id, '')), ''), 64),
    p_status,
    v_clean_meta
  );
END;
$$;

REVOKE ALL ON FUNCTION public.log_security_event(text, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.log_security_event(text, text, text, text, jsonb) TO anon, authenticated;

-- Automatic DB-level audit triggers (records field names only, never child PII values)
CREATE OR REPLACE FUNCTION public.audit_progressors_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_changed_fields text[] := ARRAY[]::text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.security_audit_logs (
      event_type, actor_user_id, actor_role, target_type, target_id, status, metadata
    ) VALUES (
      'progressor_created', v_uid, COALESCE(auth.role(), 'service'), 'progressor', NEW.id, 'success',
      jsonb_build_object('practitioner_id', NEW.practitioner_id)
    );
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.security_audit_logs (
      event_type, actor_user_id, actor_role, target_type, target_id, status, metadata
    ) VALUES (
      'progressor_deleted', v_uid, COALESCE(auth.role(), 'service'), 'progressor', OLD.id, 'success',
      jsonb_build_object('practitioner_id', OLD.practitioner_id)
    );
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.auth_user_id IS NULL AND NEW.auth_user_id IS NOT NULL THEN
      INSERT INTO public.security_audit_logs (
        event_type, actor_user_id, actor_role, target_type, target_id, status, metadata
      ) VALUES (
        'progressor_claimed', COALESCE(v_uid, NEW.auth_user_id), COALESCE(auth.role(), 'service'),
        'progressor', NEW.id, 'success', '{}'::jsonb
      );
    END IF;

    IF NEW.parent_id IS DISTINCT FROM OLD.parent_id THEN
      INSERT INTO public.security_audit_logs (
        event_type, actor_user_id, actor_role, target_type, target_id, status, metadata
      ) VALUES (
        'parent_child_linked', v_uid, COALESCE(auth.role(), 'service'),
        'progressor', NEW.id, 'success',
        jsonb_build_object('linked', NEW.parent_id IS NOT NULL)
      );
    END IF;

    IF NEW.assigned_levels IS DISTINCT FROM OLD.assigned_levels THEN
      INSERT INTO public.security_audit_logs (
        event_type, actor_user_id, actor_role, target_type, target_id, status, metadata
      ) VALUES (
        'practitioner_assignment_changed', v_uid, COALESCE(auth.role(), 'service'),
        'progressor', NEW.id, 'success',
        jsonb_build_object('assigned_count', COALESCE(array_length(NEW.assigned_levels, 1), 0))
      );
    END IF;

    IF NEW.name IS DISTINCT FROM OLD.name THEN v_changed_fields := array_append(v_changed_fields, 'name'); END IF;
    IF NEW.age IS DISTINCT FROM OLD.age THEN v_changed_fields := array_append(v_changed_fields, 'age'); END IF;
    IF NEW.assigned_email IS DISTINCT FROM OLD.assigned_email THEN v_changed_fields := array_append(v_changed_fields, 'assigned_email'); END IF;
    IF NEW.parent_email IS DISTINCT FROM OLD.parent_email THEN v_changed_fields := array_append(v_changed_fields, 'parent_email'); END IF;
    IF NEW.avatar_url IS DISTINCT FROM OLD.avatar_url THEN v_changed_fields := array_append(v_changed_fields, 'avatar_url'); END IF;

    IF COALESCE(array_length(v_changed_fields, 1), 0) > 0
       AND NOT (OLD.auth_user_id IS NULL AND NEW.auth_user_id IS NOT NULL) THEN
      INSERT INTO public.security_audit_logs (
        event_type, actor_user_id, actor_role, target_type, target_id, status, metadata
      ) VALUES (
        'progressor_profile_modified', v_uid, COALESCE(auth.role(), 'service'),
        'progressor', NEW.id, 'success',
        jsonb_build_object('fields', v_changed_fields)
      );
    END IF;
    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_progressors_changes ON public.progressors;
CREATE TRIGGER trg_audit_progressors_changes
  AFTER INSERT OR UPDATE OR DELETE ON public.progressors
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_progressors_changes();

CREATE OR REPLACE FUNCTION public.audit_practitioners_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.security_audit_logs (
      event_type, actor_user_id, actor_role, target_type, target_id, status, metadata
    ) VALUES (
      'practitioner_created', COALESCE(auth.uid(), NEW.auth_user_id), COALESCE(auth.role(), 'service'),
      'practitioner', NEW.id::text, 'success', '{}'::jsonb
    );
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND (NEW.name IS DISTINCT FROM OLD.name OR NEW.avatar_url IS DISTINCT FROM OLD.avatar_url) THEN
    INSERT INTO public.security_audit_logs (
      event_type, actor_user_id, actor_role, target_type, target_id, status, metadata
    ) VALUES (
      'practitioner_profile_modified', auth.uid(), COALESCE(auth.role(), 'service'),
      'practitioner', NEW.id::text, 'success', '{}'::jsonb
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_practitioners_changes ON public.practitioners;
CREATE TRIGGER trg_audit_practitioners_changes
  AFTER INSERT OR UPDATE ON public.practitioners
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_practitioners_changes();

CREATE OR REPLACE FUNCTION public.audit_parents_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.security_audit_logs (
      event_type, actor_user_id, actor_role, target_type, target_id, status, metadata
    ) VALUES (
      'parent_created', COALESCE(auth.uid(), NEW.id), COALESCE(auth.role(), 'service'),
      'parent', NEW.id::text, 'success', '{}'::jsonb
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_parents_changes ON public.parents;
CREATE TRIGGER trg_audit_parents_changes
  AFTER INSERT ON public.parents
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_parents_changes();

COMMIT;
