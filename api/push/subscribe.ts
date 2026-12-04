import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type { ServerSupabaseClient } from '../_shared/supabase.js';

const supabaseUrl = process.env.VITE_DB_URL || process.env.DB_URL || '';
const supabaseAnonKey = process.env.VITE_DB_ANON_KEY || process.env.DB_ANON_KEY || '';
const APP_ORIGIN = process.env.APP_ORIGIN || '';
const AUTH_TIMEOUT_MS = 5000;

function resolveCorsOrigin(req: any): { allowed: boolean; originHeader: string | null } {
  const rawOrigin = req.headers?.origin;
  if (!rawOrigin || typeof rawOrigin !== 'string') {
    return { allowed: true, originHeader: null };
  }
  const requestOrigin = rawOrigin.replace(/\/+$/, '');
  const configured = APP_ORIGIN.split(',')
    .map((o: string) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (configured.length > 0) {
    if (configured.includes(requestOrigin)) {
      return { allowed: true, originHeader: requestOrigin };
    }
    const isProd = process.env.VERCEL_ENV === 'production' || process.env.NODE_ENV === 'production';
    if (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(requestOrigin)) {
      return { allowed: true, originHeader: requestOrigin };
    }
    return { allowed: false, originHeader: null };
  }

  const host = req.headers?.host;
  if (host && (requestOrigin === `https://${host}` || requestOrigin === `http://${host}`)) {
    return { allowed: true, originHeader: requestOrigin };
  }
  return { allowed: false, originHeader: null };
}

export function isValidPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length < 12 || endpoint.length > 2048) {
    return false;
  }
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    // Block localhost, link-local metadata IPs, and RFC1918 private networks (SSRF protection)
    if (
      host === 'localhost' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function isValidBase64UrlKey(val: unknown, expectedMinBytes: number, expectedMaxBytes: number): val is string {
  if (typeof val !== 'string' || !/^[A-Za-z0-9\-_]+={0,2}$/.test(val)) return false;
  try {
    const buf = Buffer.from(val, 'base64url');
    return buf.length >= expectedMinBytes && buf.length <= expectedMaxBytes;
  } catch {
    return false;
  }
}

export default async function handler(req: any, res: any) {
  const requestId = crypto.randomUUID().slice(0, 8);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');

  const cors = resolveCorsOrigin(req);
  if (cors.originHeader) {
    res.setHeader('Access-Control-Allow-Origin', cors.originHeader);
    res.setHeader('Access-Control-Allow-Methods', 'POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }

  if (!cors.allowed) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  if (req.method === 'OPTIONS') {
    return res.status(204).send('');
  }

  if (req.method !== 'POST' && req.method !== 'DELETE') {
    res.setHeader('Allow', 'POST, DELETE');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const authHeader = req.headers?.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const token = authHeader.slice(7).trim();
  if (!supabaseUrl || !supabaseAnonKey || token.split('.').length !== 3 || token.length > 4096) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const client: ServerSupabaseClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: `Bearer ${token}` },
      fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) }),
    },
  });

  const { data: { user }, error: userError } = await client.auth.getUser(token);
  if (userError || !user) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const contentType = req.headers?.['content-type'];
  if (typeof contentType === 'string' && !contentType.toLowerCase().includes('application/json')) {
    return res.status(415).json({ error: 'Content-Type must be application/json' });
  }

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Invalid request body' });
  }

  if (req.method === 'DELETE') {
    const { endpoint } = req.body;
    if (!isValidPushEndpoint(endpoint)) {
      return res.status(400).json({ error: 'Invalid push endpoint' });
    }
    const { error } = await client
      .from('push_subscriptions')
      .delete()
      .eq('user_id', user.id)
      .eq('endpoint', endpoint);

    if (error) {
      console.error(JSON.stringify({ ts: new Date().toISOString(), service: 'push-subscribe', event: 'delete_failed', requestId, code: error.code }));
      return res.status(500).json({ error: 'Failed to remove push subscription' });
    }
    return res.status(200).json({ subscribed: false });
  }

  const { endpoint, keys } = req.body;
  if (!isValidPushEndpoint(endpoint)) {
    return res.status(400).json({ error: 'Invalid push subscription endpoint' });
  }

  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
    return res.status(400).json({ error: 'Missing push subscription keys' });
  }

  if (!isValidBase64UrlKey(keys.p256dh, 65, 65) || !isValidBase64UrlKey(keys.auth, 16, 16)) {
    return res.status(400).json({ error: 'Invalid push subscription cryptographic keys' });
  }

  const { data: role, error: roleError } = await client.rpc('current_user_role');
  if (roleError || !role) {
    return res.status(403).json({ error: 'User profile role not found' });
  }

  const rawUa = typeof req.headers?.['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 200) : null;

  const { error: upsertError } = await client
    .from('push_subscriptions')
    .upsert(
      {
        user_id: user.id,
        role,
        endpoint,
        p256dh: keys.p256dh,
        auth: keys.auth,
        user_agent: rawUa,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,endpoint' }
    );

  if (upsertError) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), service: 'push-subscribe', event: 'upsert_failed', requestId, code: upsertError.code }));
    return res.status(500).json({ error: 'Failed to save push subscription' });
  }

  console.info(JSON.stringify({ ts: new Date().toISOString(), service: 'push-subscribe', event: 'subscribed', requestId, userId: user.id, role }));
  return res.status(200).json({ subscribed: true });
}
