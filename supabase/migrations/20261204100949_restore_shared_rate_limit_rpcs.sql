BEGIN;

CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  rate_key text NOT NULL,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 1,
  PRIMARY KEY (rate_key, window_start)
);

ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.api_rate_limits FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  v_primary_key_columns text[];
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'api_rate_limits'
      AND column_name = 'rate_key'
      AND data_type = 'text'
      AND is_nullable = 'NO'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'api_rate_limits'
      AND column_name = 'window_start'
      AND data_type = 'timestamp with time zone'
      AND is_nullable = 'NO'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'api_rate_limits'
      AND column_name = 'request_count'
      AND data_type = 'integer'
      AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'public.api_rate_limits has an incompatible column definition';
  END IF;

  SELECT array_agg(kcu.column_name ORDER BY kcu.ordinal_position)
  INTO v_primary_key_columns
  FROM information_schema.table_constraints AS tc
  JOIN information_schema.key_column_usage AS kcu
    ON kcu.constraint_schema = tc.constraint_schema
    AND kcu.constraint_name = tc.constraint_name
    AND kcu.table_schema = tc.table_schema
    AND kcu.table_name = tc.table_name
  WHERE tc.constraint_schema = 'public'
    AND tc.table_name = 'api_rate_limits'
    AND tc.constraint_type = 'PRIMARY KEY';

  IF v_primary_key_columns IS DISTINCT FROM ARRAY['rate_key', 'window_start']::text[] THEN
    RAISE EXCEPTION 'public.api_rate_limits must have PRIMARY KEY (rate_key, window_start)';
  END IF;
END;
$$;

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

  IF p_endpoint IS NULL OR p_endpoint NOT IN (
    'tts',
    'gemini',
    'push',
    'admin',
    'tts_daily',
    'gemini_daily'
  ) THEN
    RAISE EXCEPTION 'Invalid rate limit endpoint';
  END IF;

  IF p_endpoint = 'tts_daily' THEN
    IF p_max_requests IS NULL OR p_max_requests < 1 OR p_max_requests > 2500
      OR p_window_seconds IS DISTINCT FROM 86400 THEN
      RAISE EXCEPTION 'Invalid TTS daily rate limit parameters';
    END IF;
  ELSIF p_endpoint = 'gemini_daily' THEN
    IF p_max_requests IS NULL OR p_max_requests < 1 OR p_max_requests > 300
      OR p_window_seconds IS DISTINCT FROM 86400 THEN
      RAISE EXCEPTION 'Invalid Gemini daily rate limit parameters';
    END IF;
  ELSIF p_max_requests IS NULL OR p_max_requests < 1 OR p_max_requests > 1000
    OR p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 3600 THEN
    RAISE EXCEPTION 'Invalid rate limit parameters';
  END IF;

  v_window_start := to_timestamp(
    floor(extract(epoch FROM v_now) / p_window_seconds) * p_window_seconds
  );
  v_rate_key := p_endpoint || ':' || v_uid::text;

  INSERT INTO public.api_rate_limits (rate_key, window_start, request_count)
  VALUES (v_rate_key, v_window_start, 1)
  ON CONFLICT (rate_key, window_start)
  DO UPDATE SET request_count = public.api_rate_limits.request_count + 1
  RETURNING request_count INTO v_count;

  IF v_count = 1 AND (extract(epoch FROM v_now)::bigint % 20 = 0) THEN
    DELETE FROM public.api_rate_limits
    WHERE window_start < (v_now - interval '25 hours');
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

REVOKE ALL ON FUNCTION public.consume_api_rate_limit(text, integer, integer)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.consume_api_rate_limit(text, integer, integer)
  TO authenticated;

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
  v_clean_client text := left(
    nullif(regexp_replace(trim(coalesce(p_client_key, '')), '[^A-Za-z0-9_.:-]', '', 'g'), ''),
    96
  );
  v_rate_key text;
  v_count integer;
  v_retry_after integer;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres')
    AND COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted server authorization required';
  END IF;

  IF p_endpoint IS NULL OR p_endpoint NOT IN ('gemini', 'tts', 'telemetry') THEN
    RAISE EXCEPTION 'Invalid pre-auth rate limit endpoint';
  END IF;

  IF v_clean_client IS NULL THEN
    RAISE EXCEPTION 'Client rate-limit key required';
  END IF;

  IF p_max_requests IS NULL OR p_max_requests < 1 OR p_max_requests > 2000
    OR p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 3600 THEN
    RAISE EXCEPTION 'Invalid rate limit parameters';
  END IF;

  v_window_start := to_timestamp(
    floor(extract(epoch FROM v_now) / p_window_seconds) * p_window_seconds
  );
  v_rate_key := 'preauth:' || p_endpoint || ':' || v_clean_client;

  INSERT INTO public.api_rate_limits (rate_key, window_start, request_count)
  VALUES (v_rate_key, v_window_start, 1)
  ON CONFLICT (rate_key, window_start)
  DO UPDATE SET request_count = public.api_rate_limits.request_count + 1
  RETURNING request_count INTO v_count;

  IF v_count = 1 AND (extract(epoch FROM v_now)::bigint % 20 = 0) THEN
    DELETE FROM public.api_rate_limits
    WHERE window_start < (v_now - interval '25 hours');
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

REVOKE ALL ON FUNCTION public.consume_preauth_rate_limit(text, text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_preauth_rate_limit(text, text, integer, integer)
  TO service_role;

COMMIT;
