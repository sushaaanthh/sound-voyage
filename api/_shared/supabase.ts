import type { AuthClient, SupabaseClient } from '@supabase/supabase-js';

export type ServerSupabaseClient = SupabaseClient & {
  auth: InstanceType<typeof AuthClient>;
};
