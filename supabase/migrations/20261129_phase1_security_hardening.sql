-- =============================================================================
-- Sound Voyage — Phase 1: Security & Access Control Hardening Migration
-- Backward-compatible, non-destructive RLS, column guards, and atomic RPCs.
-- =============================================================================

BEGIN;

-- 1. Backward-compatible schema additions (non-destructive)
ALTER TABLE IF EXISTS public.progressors
  ADD COLUMN IF NOT EXISTS is_claimed boolean DEFAULT false NOT NULL;

ALTER TABLE IF EXISTS public.progressors
  ADD COLUMN IF NOT EXISTS parent_email text;

-- Backfill is_claimed for existing claimed progressors
UPDATE public.progressors
SET is_claimed = true
WHERE auth_user_id IS NOT NULL
  AND is_claimed = false;

-- 2. Non-recursive SECURITY DEFINER helper functions
-- All helpers set search_path = public to prevent search_path hijacking.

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
    OR EXISTS (SELECT 1 FROM public.progressors WHERE auth_user_id = p_uid);
$$;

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
      WHERE p.id = p_progressor_id
        AND p.parent_id = auth.uid()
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
    );
$$;

CREATE OR REPLACE FUNCTION public.current_user_avatar_owner_id()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT id::text FROM public.practitioners WHERE auth_user_id = auth.uid() LIMIT 1),
    (SELECT id::text FROM public.progressors WHERE auth_user_id = auth.uid() LIMIT 1)
  );
$$;

REVOKE ALL ON FUNCTION public.has_any_profile(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_practitioner() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_parent() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.owns_progressor_as_practitioner(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.owns_progressor_as_parent(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.owns_progressor_as_student(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.current_user_avatar_owner_id() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.has_any_profile(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_practitioner() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_parent() TO authenticated;
GRANT EXECUTE ON FUNCTION public.owns_progressor_as_practitioner(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.owns_progressor_as_parent(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.owns_progressor_as_student(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_avatar_owner_id() TO authenticated;

-- 3. Enable RLS and replace all existing policies cleanly

ALTER TABLE public.practitioners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.progressors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.progressor_ids ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('practitioners', 'parents', 'progressors', 'game_sessions', 'progressor_ids')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

-- 3a. practitioners policies
CREATE POLICY "Practitioners can view own profile"
  ON public.practitioners FOR SELECT
  USING (auth.uid() IS NOT NULL AND auth_user_id = auth.uid());

CREATE POLICY "Users can create own practitioner profile once"
  ON public.practitioners FOR INSERT
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND auth_user_id = auth.uid()
    AND NOT public.has_any_profile(auth.uid())
  );

CREATE POLICY "Practitioners can update own profile"
  ON public.practitioners FOR UPDATE
  USING (auth.uid() IS NOT NULL AND auth_user_id = auth.uid())
  WITH CHECK (auth.uid() IS NOT NULL AND auth_user_id = auth.uid());

-- 3b. parents policies
CREATE POLICY "Parents can view own profile"
  ON public.parents FOR SELECT
  USING (auth.uid() IS NOT NULL AND id = auth.uid());

CREATE POLICY "Users can create own parent profile once"
  ON public.parents FOR INSERT
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND id = auth.uid()
    AND NOT public.has_any_profile(auth.uid())
  );

CREATE POLICY "Parents can update own profile"
  ON public.parents FOR UPDATE
  USING (auth.uid() IS NOT NULL AND id = auth.uid())
  WITH CHECK (auth.uid() IS NOT NULL AND id = auth.uid());

-- 3c. progressors policies
CREATE POLICY "Authorized roles can view permitted progressors"
  ON public.progressors FOR SELECT
  USING (
    auth.uid() IS NOT NULL
    AND (
      auth_user_id = auth.uid()
      OR parent_id = auth.uid()
      OR public.owns_progressor_as_practitioner(id)
    )
  );

CREATE POLICY "Practitioners can create assigned progressors"
  ON public.progressors FOR INSERT
  WITH CHECK (
    public.is_practitioner()
    AND auth_user_id IS NULL
    AND parent_id IS NULL
    AND COALESCE(is_claimed, false) = false
    AND EXISTS (
      SELECT 1
      FROM public.practitioners pr
      WHERE pr.auth_user_id = auth.uid()
        AND pr.id::text = progressors.practitioner_id::text
    )
  );

CREATE POLICY "Owning practitioner or student can update permitted fields"
  ON public.progressors FOR UPDATE
  USING (
    auth.uid() IS NOT NULL
    AND (
      auth_user_id = auth.uid()
      OR public.owns_progressor_as_practitioner(id)
    )
  )
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND (
      auth_user_id = auth.uid()
      OR public.owns_progressor_as_practitioner(id)
    )
  );

CREATE POLICY "Owning practitioner can delete own progressors"
  ON public.progressors FOR DELETE
  USING (public.owns_progressor_as_practitioner(id));

-- 3d. progressor_ids policies
CREATE POLICY "Practitioners and claiming progressors can view own progressor_ids"
  ON public.progressor_ids FOR SELECT
  USING (
    auth.uid() IS NOT NULL
    AND (
      auth_user_id = auth.uid()
      OR practitioner_id = auth.uid()
      OR EXISTS (
        SELECT 1
        FROM public.practitioners pr
        WHERE pr.auth_user_id = auth.uid()
          AND pr.id::text = progressor_ids.practitioner_id::text
      )
    )
  );

CREATE POLICY "Practitioners can insert own progressor_ids"
  ON public.progressor_ids FOR INSERT
  WITH CHECK (
    public.is_practitioner()
    AND is_claimed = false
    AND auth_user_id IS NULL
    AND (
      practitioner_id = auth.uid()
      OR EXISTS (
        SELECT 1
        FROM public.practitioners pr
        WHERE pr.auth_user_id = auth.uid()
          AND pr.id::text = progressor_ids.practitioner_id::text
      )
    )
  );

CREATE POLICY "Practitioners can update own unclaimed progressor_ids"
  ON public.progressor_ids FOR UPDATE
  USING (
    public.is_practitioner()
    AND is_claimed = false
    AND (
      practitioner_id = auth.uid()
      OR EXISTS (
        SELECT 1
        FROM public.practitioners pr
        WHERE pr.auth_user_id = auth.uid()
          AND pr.id::text = progressor_ids.practitioner_id::text
      )
    )
  )
  WITH CHECK (
    public.is_practitioner()
    AND is_claimed = false
    AND auth_user_id IS NULL
    AND (
      practitioner_id = auth.uid()
      OR EXISTS (
        SELECT 1
        FROM public.practitioners pr
        WHERE pr.auth_user_id = auth.uid()
          AND pr.id::text = progressor_ids.practitioner_id::text
      )
    )
  );

CREATE POLICY "Practitioners can delete own unclaimed progressor_ids"
  ON public.progressor_ids FOR DELETE
  USING (
    public.is_practitioner()
    AND is_claimed = false
    AND (
      practitioner_id = auth.uid()
      OR EXISTS (
        SELECT 1
        FROM public.practitioners pr
        WHERE pr.auth_user_id = auth.uid()
          AND pr.id::text = progressor_ids.practitioner_id::text
      )
    )
  );

-- 3e. game_sessions policies
CREATE POLICY "Authorized roles can view permitted game sessions"
  ON public.game_sessions FOR SELECT
  USING (
    public.owns_progressor_as_student(progressor_id)
    OR public.owns_progressor_as_parent(progressor_id)
    OR public.owns_progressor_as_practitioner(progressor_id)
  );

CREATE POLICY "Owning progressor can insert own game sessions"
  ON public.game_sessions FOR INSERT
  WITH CHECK (
    public.owns_progressor_as_student(progressor_id)
    AND game_id IN ('phoneme-pop', 'position-pilot', 'sound-trail', 'sound-synk', 'sound-sync', 'sound-sorter')
    AND level >= 1
    AND level <= 20
    AND accuracy >= 0
    AND accuracy <= 100
    AND score >= 0
    AND total_questions >= 1
  );

-- 4. Mass Assignment & Protected Ownership Field Triggers

CREATE OR REPLACE FUNCTION public.protect_practitioners_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Cannot modify practitioner id';
    END IF;
    IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
      RAISE EXCEPTION 'Cannot modify auth_user_id';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_practitioners_columns ON public.practitioners;
CREATE TRIGGER trg_protect_practitioners_columns
  BEFORE UPDATE ON public.practitioners
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_practitioners_columns();

CREATE OR REPLACE FUNCTION public.protect_parents_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Cannot modify parent id';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_parents_columns ON public.parents;
CREATE TRIGGER trg_protect_parents_columns
  BEFORE UPDATE ON public.parents
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_parents_columns();

CREATE OR REPLACE FUNCTION public.protect_progressors_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_practitioner boolean := false;
  v_is_student boolean := false;
  v_lvl text;
  v_lvl_num integer;
  v_badge text;
  v_assigned text[];
BEGIN
  -- SECURITY DEFINER RPCs and service_role run as privileged DB roles, not authenticated/anon
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  v_is_practitioner := EXISTS (
    SELECT 1 FROM public.practitioners pr
    WHERE pr.id::text = OLD.practitioner_id::text
      AND pr.auth_user_id = v_uid
  );

  v_is_student := (OLD.auth_user_id IS NOT NULL AND OLD.auth_user_id = v_uid);

  IF NOT v_is_practitioner AND NOT v_is_student THEN
    RAISE EXCEPTION 'Unauthorized update on progressors';
  END IF;

  -- Immutable identity & ownership fields for ALL client roles
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Cannot modify progressor id';
  END IF;
  IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    RAISE EXCEPTION 'Cannot modify auth_user_id';
  END IF;
  IF NEW.practitioner_id IS DISTINCT FROM OLD.practitioner_id THEN
    RAISE EXCEPTION 'Cannot modify practitioner_id';
  END IF;
  IF NEW.is_claimed IS DISTINCT FROM OLD.is_claimed THEN
    RAISE EXCEPTION 'Cannot modify is_claimed';
  END IF;

  IF v_is_student AND NOT v_is_practitioner THEN
    -- Students may ONLY update completed_levels, earned_badges, and avatar_url
    IF NEW.parent_id IS DISTINCT FROM OLD.parent_id THEN
      RAISE EXCEPTION 'Students cannot modify parent_id';
    END IF;
    IF NEW.assigned_levels IS DISTINCT FROM OLD.assigned_levels THEN
      RAISE EXCEPTION 'Students cannot modify assigned_levels';
    END IF;
    IF NEW.name IS DISTINCT FROM OLD.name THEN
      RAISE EXCEPTION 'Students cannot modify profile name';
    END IF;
    IF NEW.age IS DISTINCT FROM OLD.age THEN
      RAISE EXCEPTION 'Students cannot modify age';
    END IF;
    IF NEW.assigned_email IS DISTINCT FROM OLD.assigned_email THEN
      RAISE EXCEPTION 'Students cannot modify assigned_email';
    END IF;
    IF NEW.parent_email IS DISTINCT FROM OLD.parent_email THEN
      RAISE EXCEPTION 'Students cannot modify parent_email';
    END IF;

    -- Validate completed_levels against valid format and practitioner assignment gate for level >= 3
    IF NEW.completed_levels IS DISTINCT FROM OLD.completed_levels THEN
      v_assigned := COALESCE(OLD.assigned_levels, ARRAY[]::text[]);
      FOREACH v_lvl IN ARRAY COALESCE(NEW.completed_levels, ARRAY[]::text[])
      LOOP
        IF v_lvl !~ '^[a-z0-9-]+-[0-9]{1,2}$' THEN
          RAISE EXCEPTION 'Invalid completed level key format';
        END IF;
        v_lvl_num := substring(v_lvl FROM '-([0-9]+)$')::integer;
        IF v_lvl_num < 1 OR v_lvl_num > 20 THEN
          RAISE EXCEPTION 'Completed level number out of range';
        END IF;
        IF v_lvl_num >= 3 THEN
          IF NOT (
            v_lvl = ANY(v_assigned)
            OR replace(v_lvl, 'sound-sync-', 'sound-synk-') = ANY(v_assigned)
            OR replace(v_lvl, 'sound-synk-', 'sound-sync-') = ANY(v_assigned)
          ) THEN
            RAISE EXCEPTION 'Cannot complete unassigned level >= 3';
          END IF;
        END IF;
      END LOOP;
    END IF;

    -- Validate earned_badges format
    IF NEW.earned_badges IS DISTINCT FROM OLD.earned_badges THEN
      FOREACH v_badge IN ARRAY COALESCE(NEW.earned_badges, ARRAY[]::text[])
      LOOP
        IF v_badge !~ '^[a-z0-9-]+-master$' THEN
          RAISE EXCEPTION 'Invalid badge identifier';
        END IF;
      END LOOP;
    END IF;

    RETURN NEW;
  END IF;

  -- Practitioner branch
  IF NEW.parent_id IS DISTINCT FROM OLD.parent_id AND NEW.parent_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.parents pa WHERE pa.id = NEW.parent_id) THEN
      RAISE EXCEPTION 'Referenced parent_id does not exist';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_progressors_columns ON public.progressors;
CREATE TRIGGER trg_protect_progressors_columns
  BEFORE UPDATE ON public.progressors
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_progressors_columns();

CREATE OR REPLACE FUNCTION public.protect_progressor_ids_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Cannot modify progressor_ids.id';
    END IF;
    IF NEW.practitioner_id IS DISTINCT FROM OLD.practitioner_id THEN
      RAISE EXCEPTION 'Cannot modify practitioner_id';
    END IF;
    IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
      RAISE EXCEPTION 'Cannot modify auth_user_id directly';
    END IF;
    IF NEW.is_claimed IS DISTINCT FROM OLD.is_claimed THEN
      RAISE EXCEPTION 'Cannot modify is_claimed directly';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_progressor_ids_columns ON public.progressor_ids;
CREATE TRIGGER trg_protect_progressor_ids_columns
  BEFORE UPDATE ON public.progressor_ids
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_progressor_ids_columns();

-- 5. Narrowly Scoped, Atomic SECURITY DEFINER RPCs

-- 5a. Registration ID availability check (returns boolean status only, zero PII)
CREATE OR REPLACE FUNCTION public.check_progressor_id_availability(p_id text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_id text := trim(coalesce(p_id, ''));
  v_auth_user_id uuid;
  v_is_claimed boolean;
  v_found boolean := false;
BEGIN
  IF v_clean_id = '' OR length(v_clean_id) > 64 THEN
    RETURN jsonb_build_object('exists', false, 'is_claimed', false);
  END IF;

  SELECT true, p.auth_user_id, COALESCE(p.is_claimed, false)
  INTO v_found, v_auth_user_id, v_is_claimed
  FROM public.progressors p
  WHERE p.id = v_clean_id
  LIMIT 1;

  IF NOT COALESCE(v_found, false) THEN
    RETURN jsonb_build_object('exists', false, 'is_claimed', false);
  END IF;

  RETURN jsonb_build_object(
    'exists', true,
    'is_claimed', (v_auth_user_id IS NOT NULL OR COALESCE(v_is_claimed, false))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_progressor_id_availability(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_progressor_id_availability(text) TO anon, authenticated;

-- 5b. Atomic Progressor ID claiming (prevents race conditions & IDOR/hijacking)
CREATE OR REPLACE FUNCTION public.claim_progressor_id(
  p_id text,
  p_name text,
  p_assigned_email text,
  p_age integer,
  p_parent_email text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_jwt_email text := lower(coalesce(auth.jwt() ->> 'email', ''));
  v_clean_id text := trim(coalesce(p_id, ''));
  v_expected_proxy_email text;
  v_claimed_id text;
  v_clean_name text := trim(coalesce(p_name, ''));
  v_clean_assigned_email text := nullif(trim(coalesce(p_assigned_email, '')), '');
  v_clean_parent_email text := nullif(trim(coalesce(p_parent_email, '')), '');
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to claim Progressor ID';
  END IF;

  IF v_clean_id = '' OR length(v_clean_id) > 64 THEN
    RAISE EXCEPTION 'Invalid Progressor ID';
  END IF;

  IF v_clean_name = '' OR length(v_clean_name) > 150 THEN
    RAISE EXCEPTION 'Valid name is required';
  END IF;

  IF p_age IS NULL OR p_age < 1 OR p_age > 120 THEN
    RAISE EXCEPTION 'Valid child age is required';
  END IF;

  IF p_age < 13 AND v_clean_parent_email IS NULL THEN
    RAISE EXCEPTION 'Parent or guardian email is required for children under 13';
  END IF;

  IF public.has_any_profile(v_uid) THEN
    RAISE EXCEPTION 'User account already has an assigned profile';
  END IF;

  -- Bind authenticated proxy email strictly to the Progressor ID being claimed
  v_expected_proxy_email := lower(regexp_replace(v_clean_id, '\s+', '', 'g')) || '@student.soundvoyage.local';
  IF v_jwt_email <> v_expected_proxy_email THEN
    RAISE EXCEPTION 'Authenticated identity does not match Progressor ID';
  END IF;

  -- Atomic row lock and claim on progressors
  UPDATE public.progressors
  SET
    auth_user_id = v_uid,
    is_claimed = true,
    name = v_clean_name,
    assigned_email = COALESCE(v_clean_assigned_email, assigned_email),
    age = p_age,
    parent_email = COALESCE(v_clean_parent_email, parent_email)
  WHERE id = v_clean_id
    AND auth_user_id IS NULL
    AND COALESCE(is_claimed, false) = false
  RETURNING id INTO v_claimed_id;

  IF v_claimed_id IS NULL THEN
    RAISE EXCEPTION 'Invalid or already claimed Progressor ID';
  END IF;

  -- Keep progressor_ids table synchronized atomically if a matching row exists
  UPDATE public.progressor_ids
  SET
    is_claimed = true,
    auth_user_id = v_uid,
    assigned_email = COALESCE(v_clean_assigned_email, assigned_email),
    parent_email = COALESCE(v_clean_parent_email, parent_email)
  WHERE id = v_clean_id
    AND is_claimed = false
    AND auth_user_id IS NULL;

  RETURN jsonb_build_object('success', true, 'id', v_claimed_id);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_progressor_id(text, text, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_progressor_id(text, text, text, integer, text) TO authenticated;

-- 5c. Verified Parent-Child linking (prevents IDOR child hijacking)
CREATE OR REPLACE FUNCTION public.link_child_to_parent(p_progressor_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean_id text := trim(coalesce(p_progressor_id, ''));
  v_parent_email text;
  v_linked_id text;
BEGIN
  IF v_uid IS NULL OR NOT public.is_parent() THEN
    RAISE EXCEPTION 'Parent authentication required';
  END IF;

  IF v_clean_id = '' OR length(v_clean_id) > 64 THEN
    RAISE EXCEPTION 'Invalid Progressor ID';
  END IF;

  SELECT lower(trim(coalesce(email, '')))
  INTO v_parent_email
  FROM public.parents
  WHERE id = v_uid
  LIMIT 1;

  IF v_parent_email = '' THEN
    v_parent_email := lower(trim(coalesce(auth.jwt() ->> 'email', '')));
  END IF;

  IF v_parent_email = '' THEN
    RAISE EXCEPTION 'Parent email unavailable for verification';
  END IF;

  UPDATE public.progressors
  SET parent_id = v_uid
  WHERE id = v_clean_id
    AND parent_id IS NULL
    AND (
      lower(trim(coalesce(parent_email, ''))) = v_parent_email
      OR lower(trim(coalesce(assigned_email, ''))) = v_parent_email
    )
  RETURNING id INTO v_linked_id;

  IF v_linked_id IS NULL THEN
    RAISE EXCEPTION 'Could not link child ID: ID not found, already linked, or email does not match';
  END IF;

  RETURN jsonb_build_object('success', true, 'id', v_linked_id);
END;
$$;

REVOKE ALL ON FUNCTION public.link_child_to_parent(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.link_child_to_parent(text) TO authenticated;

-- 5d. Practitioner-only exact-email parent lookup (avoids exposing parents table SELECT)
CREATE OR REPLACE FUNCTION public.lookup_parent_id_by_email(p_email text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clean_email text := lower(trim(coalesce(p_email, '')));
  v_parent_id uuid;
BEGIN
  IF NOT public.is_practitioner() THEN
    RAISE EXCEPTION 'Only practitioners may look up parent accounts';
  END IF;

  IF v_clean_email = '' OR length(v_clean_email) > 320 THEN
    RETURN NULL;
  END IF;

  SELECT id
  INTO v_parent_id
  FROM public.parents
  WHERE lower(trim(email)) = v_clean_email
  LIMIT 1;

  RETURN v_parent_id;
END;
$$;

REVOKE ALL ON FUNCTION public.lookup_parent_id_by_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lookup_parent_id_by_email(text) TO authenticated;

-- 6. Storage Bucket RLS for avatars (best-effort if role owns storage.objects)
DO $$
BEGIN
  DROP POLICY IF EXISTS "Public read avatars" ON storage.objects;
  DROP POLICY IF EXISTS "Authenticated users upload own avatar" ON storage.objects;
  DROP POLICY IF EXISTS "Authenticated users update own avatar" ON storage.objects;
  DROP POLICY IF EXISTS "Authenticated users delete own avatar" ON storage.objects;

  CREATE POLICY "Public read avatars"
    ON storage.objects FOR SELECT
    USING (bucket_id = 'avatars');

  CREATE POLICY "Authenticated users upload own avatar"
    ON storage.objects FOR INSERT
    WITH CHECK (
      auth.uid() IS NOT NULL
      AND bucket_id = 'avatars'
      AND public.current_user_avatar_owner_id() IS NOT NULL
      AND name LIKE (public.current_user_avatar_owner_id() || '-%')
      AND name NOT LIKE '%/%'
      AND name NOT LIKE '%..%'
    );

  CREATE POLICY "Authenticated users update own avatar"
    ON storage.objects FOR UPDATE
    USING (
      auth.uid() IS NOT NULL
      AND bucket_id = 'avatars'
      AND owner = auth.uid()
      AND public.current_user_avatar_owner_id() IS NOT NULL
      AND name LIKE (public.current_user_avatar_owner_id() || '-%')
    );

  CREATE POLICY "Authenticated users delete own avatar"
    ON storage.objects FOR DELETE
    USING (
      auth.uid() IS NOT NULL
      AND bucket_id = 'avatars'
      AND (
        owner = auth.uid()
        OR (
          public.current_user_avatar_owner_id() IS NOT NULL
          AND name LIKE (public.current_user_avatar_owner_id() || '-%')
        )
      )
    );
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE 'Insufficient privilege to modify storage.objects policies in this role; configure avatars storage RLS in Supabase Dashboard.';
END $$;

COMMIT;
