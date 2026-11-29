/**
 * One-time Admin provisioning script for Sound Voyage.
 * Requires server-side SUPABASE_URL (or VITE_DB_URL) and SUPABASE_SERVICE_ROLE_KEY in environment.
 * NEVER commit credentials or run this from browser code.
 *
 * Usage:
 *   SUPABASE_SERVICE_ROLE_KEY="..." VITE_DB_URL="..." node scripts/provision-admin.mjs
 */
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_DB_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const adminEmail = 'sushanthsapare@gmail.com';

if (!supabaseUrl || !serviceRoleKey) {
  console.error('Error: SUPABASE_URL (or VITE_DB_URL) and SUPABASE_SERVICE_ROLE_KEY are required.');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function main() {
  const { data, error } = await supabase.rpc('provision_initial_admin');
  if (error) {
    console.error('Provisioning failed:', error.message);
    process.exit(1);
  }
  console.log(`Provisioning result for ${adminEmail}:`, data);
}

main();
