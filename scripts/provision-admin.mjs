/**
 * One-time Admin provisioning script for Sound Voyage.
 * Requires server-side SUPABASE_URL (or VITE_DB_URL) and SUPABASE_SERVICE_ROLE_KEY in environment.
 * NEVER commit credentials or run this from browser code.
 *
 * Usage:
 *   SUPABASE_SERVICE_ROLE_KEY="..." VITE_DB_URL="..." node scripts/provision-admin.mjs
 */
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_DB_URL || process.env.DB_URL;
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

  if (data?.already_exists) {
    console.log(
      `Provisioning skipped: administrator record for ${adminEmail} already exists (admin_id=${data.admin_id}, active=${data.is_active}). Existing records are never overwritten.`
    );
    return;
  }

  if (!data?.provisioned) {
    console.error(`Provisioning incomplete for ${adminEmail}: ${data?.reason || 'unknown reason'}`);
    process.exit(1);
  }

  console.log(`Initial administrator provisioned successfully for ${adminEmail} (admin_id=${data.admin_id}).`);
}

main().catch((err) => {
  console.error('Unexpected provisioning error:', err instanceof Error ? err.message : 'unknown error');
  process.exit(1);
});
