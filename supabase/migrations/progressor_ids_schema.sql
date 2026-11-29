CREATE TABLE IF NOT EXISTS public.progressor_ids (
  id text PRIMARY KEY,
  practitioner_id uuid REFERENCES auth.users(id),
  is_claimed boolean DEFAULT false NOT NULL,
  assigned_email text,
  parent_email text,
  auth_user_id uuid REFERENCES auth.users(id),
  created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- Enable Row Level Security (RLS)
ALTER TABLE public.progressor_ids ENABLE ROW LEVEL SECURITY;

-- Drop legacy overly-permissive policies if present
DROP POLICY IF EXISTS "Allow public read access to progressor_ids" ON public.progressor_ids;
DROP POLICY IF EXISTS "Allow practitioners to insert progressor_ids" ON public.progressor_ids;
DROP POLICY IF EXISTS "Allow update for registration claim" ON public.progressor_ids;
DROP POLICY IF EXISTS "Practitioners and claiming progressors can view own progressor_ids" ON public.progressor_ids;
DROP POLICY IF EXISTS "Practitioners can insert own progressor_ids" ON public.progressor_ids;
DROP POLICY IF EXISTS "Practitioners can update own unclaimed progressor_ids" ON public.progressor_ids;
DROP POLICY IF EXISTS "Practitioners can delete own unclaimed progressor_ids" ON public.progressor_ids;

-- Narrowly scoped SELECT: only the owning practitioner or the claiming user may read rows.
-- Unauthenticated availability checks must go through the check_progressor_id_availability() RPC.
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

-- Narrowly scoped INSERT: only verified practitioners may create unclaimed IDs under their own ID.
CREATE POLICY "Practitioners can insert own progressor_ids"
  ON public.progressor_ids FOR INSERT
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND is_claimed = false
    AND auth_user_id IS NULL
    AND (
      (
        practitioner_id = auth.uid()
        AND EXISTS (
          SELECT 1
          FROM public.practitioners pr
          WHERE pr.auth_user_id = auth.uid()
        )
      )
      OR EXISTS (
        SELECT 1
        FROM public.practitioners pr
        WHERE pr.auth_user_id = auth.uid()
          AND pr.id::text = progressor_ids.practitioner_id::text
      )
    )
  );

-- Narrowly scoped UPDATE: practitioners may only update metadata on their own unclaimed IDs.
-- Claiming is performed atomically via the claim_progressor_id() SECURITY DEFINER RPC.
CREATE POLICY "Practitioners can update own unclaimed progressor_ids"
  ON public.progressor_ids FOR UPDATE
  USING (
    auth.uid() IS NOT NULL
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
    auth.uid() IS NOT NULL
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

-- Narrowly scoped DELETE: practitioners may only delete their own unclaimed IDs.
CREATE POLICY "Practitioners can delete own unclaimed progressor_ids"
  ON public.progressor_ids FOR DELETE
  USING (
    auth.uid() IS NOT NULL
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
