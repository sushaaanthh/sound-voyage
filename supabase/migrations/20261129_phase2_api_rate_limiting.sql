-- =============================================================================
-- Sound Voyage — Phase 2: Shared Serverless API Rate Limiting
-- Cross-instance PostgreSQL rate-limit buckets for Vercel serverless APIs.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  rate_key text NOT NULL,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 1,
  PRIMARY KEY (rate_key, window_start)
);

ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;

-- Ensure no direct client access to rate-limit buckets
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'api_rate_limits'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.api_rate_limits', pol.policyname);
  END LOOP;
END $$;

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

  IF p_endpoint NOT IN ('tts', 'gemini') THEN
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

  -- Opportunistically prune stale windows older than 1 hour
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

REVOKE ALL ON FUNCTION public.consume_api_rate_limit(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.consume_api_rate_limit(text, integer, integer) TO authenticated;

COMMIT;
