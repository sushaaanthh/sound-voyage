export interface StagingEnvConfig {
  stagingUrl: string;
  stagingAnonKey: string;
  stagingServiceKey: string;
  productionUrl: string;
  stagingProjectRef: string | null;
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parseSupabaseUrl(raw: string, label: string): { origin: string; hostname: string; projectRef: string | null } {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`SAFETY ABORT: ${label} is malformed.`);
  }

  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new Error(`SAFETY ABORT: ${label} must be a valid https:// URL.`);
  }

  const host = parsed.hostname.toLowerCase();
  const match = host.match(/^([a-z0-9-]+)\.supabase\.co$/);
  return {
    origin: parsed.origin.toLowerCase(),
    hostname: host,
    projectRef: match ? match[1] : null,
  };
}

/**
 * Fail-closed staging environment validation.
 * Requires STAGING_SUPABASE_URL, STAGING_SUPABASE_ANON_KEY, STAGING_SUPABASE_SERVICE_ROLE_KEY,
 * and PRODUCTION_SUPABASE_URL; validates URL shape, non-collision, and JWT project identity.
 */
export function validateStagingEnvironment(env: Record<string, string | undefined>): StagingEnvConfig {
  const stagingUrlRaw = (env.STAGING_SUPABASE_URL || '').trim();
  const stagingAnonKey = (env.STAGING_SUPABASE_ANON_KEY || '').trim();
  const stagingServiceKey = (env.STAGING_SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const productionUrlRaw = (env.PRODUCTION_SUPABASE_URL || '').trim();

  if (!stagingUrlRaw || !stagingAnonKey || !stagingServiceKey || !productionUrlRaw) {
    throw new Error(
      'SAFETY ABORT: STAGING_SUPABASE_URL, STAGING_SUPABASE_ANON_KEY, STAGING_SUPABASE_SERVICE_ROLE_KEY, and PRODUCTION_SUPABASE_URL are all required.'
    );
  }

  const staging = parseSupabaseUrl(stagingUrlRaw, 'STAGING_SUPABASE_URL');
  const production = parseSupabaseUrl(productionUrlRaw, 'PRODUCTION_SUPABASE_URL');

  if (staging.origin === production.origin || staging.hostname === production.hostname) {
    throw new Error('SAFETY ABORT: STAGING_SUPABASE_URL must never match PRODUCTION_SUPABASE_URL.');
  }

  if (staging.projectRef && production.projectRef && staging.projectRef === production.projectRef) {
    throw new Error('SAFETY ABORT: Staging and production Supabase project references collide.');
  }

  const anonClaims = decodeJwtPayload(stagingAnonKey);
  const serviceClaims = decodeJwtPayload(stagingServiceKey);
  if (!anonClaims || !serviceClaims) {
    throw new Error('SAFETY ABORT: Staging Supabase keys must be valid JWTs.');
  }

  if (anonClaims.role !== 'anon') {
    throw new Error('SAFETY ABORT: STAGING_SUPABASE_ANON_KEY does not carry anon role.');
  }
  if (serviceClaims.role !== 'service_role') {
    throw new Error('SAFETY ABORT: STAGING_SUPABASE_SERVICE_ROLE_KEY does not carry service_role.');
  }

  if (staging.projectRef) {
    if (anonClaims.ref !== staging.projectRef) {
      throw new Error('SAFETY ABORT: STAGING_SUPABASE_ANON_KEY project ref does not match STAGING_SUPABASE_URL.');
    }
    if (serviceClaims.ref !== staging.projectRef) {
      throw new Error('SAFETY ABORT: STAGING_SUPABASE_SERVICE_ROLE_KEY project ref does not match STAGING_SUPABASE_URL.');
    }
  }

  return {
    stagingUrl: staging.origin,
    stagingAnonKey,
    stagingServiceKey,
    productionUrl: production.origin,
    stagingProjectRef: staging.projectRef,
  };
}
