-- =============================================================================
-- Sound Voyage — Real-Time Web Push Notifications Migration
-- Stores per-device push subscriptions with strict user RLS, authorized
-- recipient lookup RPCs, and expired-subscription pruning.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('practitioner', 'parent', 'progressor')),
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT uq_push_subscriptions_user_endpoint UNIQUE (user_id, endpoint)
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id
  ON public.push_subscriptions (user_id);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

-- Drop any pre-existing policies if re-applied
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'push_subscriptions'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.push_subscriptions', pol.policyname);
  END LOOP;
END $$;

-- Determine verified role of current authenticated user
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN NULL
    WHEN EXISTS (SELECT 1 FROM public.practitioners WHERE auth_user_id = auth.uid()) THEN 'practitioner'
    WHEN EXISTS (SELECT 1 FROM public.parents WHERE id = auth.uid()) THEN 'parent'
    WHEN EXISTS (SELECT 1 FROM public.progressors WHERE auth_user_id = auth.uid()) THEN 'progressor'
    ELSE NULL
  END;
$$;

REVOKE ALL ON FUNCTION public.current_user_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated;

-- Strict RLS policies: users may only view/manage their own device subscriptions
CREATE POLICY "Users can view own push subscriptions"
  ON public.push_subscriptions FOR SELECT
  USING (auth.uid() IS NOT NULL AND user_id = auth.uid());

CREATE POLICY "Users can insert own push subscriptions"
  ON public.push_subscriptions FOR INSERT
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND user_id = auth.uid()
    AND role = public.current_user_role()
  );

CREATE POLICY "Users can update own push subscriptions"
  ON public.push_subscriptions FOR UPDATE
  USING (auth.uid() IS NOT NULL AND user_id = auth.uid())
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND user_id = auth.uid()
    AND role = public.current_user_role()
  );

CREATE POLICY "Users can delete own push subscriptions"
  ON public.push_subscriptions FOR DELETE
  USING (auth.uid() IS NOT NULL AND user_id = auth.uid());

-- Extend Phase 2 rate-limit RPC allowlist to include 'push'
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

  IF p_endpoint NOT IN ('tts', 'gemini', 'push') THEN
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

-- Server-verified push recipient lookup (prevents sending to arbitrary accounts)
CREATE OR REPLACE FUNCTION public.get_authorized_push_targets(
  p_event_type text,
  p_progressor_id text DEFAULT NULL
)
RETURNS TABLE (
  subscription_id uuid,
  recipient_user_id uuid,
  recipient_role text,
  endpoint text,
  p256dh text,
  auth text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_student_uid uuid;
  v_parent_uid uuid;
  v_practitioner_uid uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF p_event_type = 'assignment_updated' THEN
    IF p_progressor_id IS NULL OR NOT public.owns_progressor_as_practitioner(p_progressor_id) THEN
      RAISE EXCEPTION 'Unauthorized assignment notification target';
    END IF;

    SELECT p.auth_user_id, p.parent_id
    INTO v_student_uid, v_parent_uid
    FROM public.progressors p
    WHERE p.id = p_progressor_id
    LIMIT 1;

    RETURN QUERY
    SELECT ps.id, ps.user_id, ps.role, ps.endpoint, ps.p256dh, ps.auth
    FROM public.push_subscriptions ps
    WHERE ps.user_id IN (v_student_uid, v_parent_uid)
      AND ps.user_id IS NOT NULL;
    RETURN;
  END IF;

  IF p_event_type = 'progress_update' THEN
    IF p_progressor_id IS NULL OR NOT public.owns_progressor_as_student(p_progressor_id) THEN
      RAISE EXCEPTION 'Unauthorized progress notification source';
    END IF;

    SELECT p.parent_id, pr.auth_user_id
    INTO v_parent_uid, v_practitioner_uid
    FROM public.progressors p
    LEFT JOIN public.practitioners pr ON pr.id::text = p.practitioner_id::text
    WHERE p.id = p_progressor_id
    LIMIT 1;

    RETURN QUERY
    SELECT ps.id, ps.user_id, ps.role, ps.endpoint, ps.p256dh, ps.auth
    FROM public.push_subscriptions ps
    WHERE ps.user_id IN (v_parent_uid, v_practitioner_uid)
      AND ps.user_id IS NOT NULL;
    RETURN;
  END IF;

  IF p_event_type = 'security_alert' THEN
    RETURN QUERY
    SELECT ps.id, ps.user_id, ps.role, ps.endpoint, ps.p256dh, ps.auth
    FROM public.push_subscriptions ps
    WHERE ps.user_id = v_uid;
    RETURN;
  END IF;

  RAISE EXCEPTION 'Unsupported push event type';
END;
$$;

REVOKE ALL ON FUNCTION public.get_authorized_push_targets(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_authorized_push_targets(text, text) TO authenticated;

-- Safely remove an expired push subscription (404/410) only if caller is authorized for that user
CREATE OR REPLACE FUNCTION public.prune_expired_push_subscription(
  p_subscription_id uuid,
  p_endpoint text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_target_uid uuid;
  v_authorized boolean := false;
BEGIN
  IF v_uid IS NULL OR p_subscription_id IS NULL OR coalesce(trim(p_endpoint), '') = '' THEN
    RETURN false;
  END IF;

  SELECT user_id
  INTO v_target_uid
  FROM public.push_subscriptions
  WHERE id = p_subscription_id
    AND endpoint = p_endpoint
  LIMIT 1;

  IF v_target_uid IS NULL THEN
    RETURN false;
  END IF;

  IF v_target_uid = v_uid THEN
    v_authorized := true;
  ELSIF EXISTS (
    SELECT 1
    FROM public.progressors p
    JOIN public.practitioners pr ON pr.id::text = p.practitioner_id::text
    WHERE pr.auth_user_id = v_uid
      AND (p.auth_user_id = v_target_uid OR p.parent_id = v_target_uid)
  ) THEN
    v_authorized := true;
  ELSIF EXISTS (
    SELECT 1
    FROM public.progressors p
    JOIN public.practitioners pr ON pr.id::text = p.practitioner_id::text
    WHERE p.auth_user_id = v_uid
      AND (p.parent_id = v_target_uid OR pr.auth_user_id = v_target_uid)
  ) THEN
    v_authorized := true;
  END IF;

  IF NOT v_authorized THEN
    RETURN false;
  END IF;

  DELETE FROM public.push_subscriptions
  WHERE id = p_subscription_id
    AND endpoint = p_endpoint;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.prune_expired_push_subscription(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.prune_expired_push_subscription(uuid, text) TO authenticated;

COMMIT;
