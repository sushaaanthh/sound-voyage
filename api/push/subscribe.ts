import crypto from 'node:crypto';
import { createUserSupabaseClient, extractBearerToken } from '../_shared/auth.js';
import { getSupabaseConfig } from '../_shared/env.js';
import { applyCorsHeaders, parseJsonObjectBody, resolveCorsOrigin } from '../_shared/http.js';
import { isValidBase64UrlKey, isValidPushEndpoint } from '../_shared/push.js';

const AUTH_TIMEOUT_MS = 5000;

export { isValidPushEndpoint };

export default async function handler(req: any, res: any) {
  const requestId = crypto.randomUUID().slice(0, 8);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');

  const cors = resolveCorsOrigin(req);
  if (cors.originHeader) {
    applyCorsHeaders(res, cors.originHeader, {
      methods: 'POST, DELETE, OPTIONS',
      headers: 'Content-Type, Authorization',
    });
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
  const token = extractBearerToken(req);
  const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabaseConfig();
  if (!token || !supabaseUrl || !supabaseAnonKey) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const client = createUserSupabaseClient(token, AUTH_TIMEOUT_MS);
  if (!client) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const { data: { user }, error: userError } = await client.auth.getUser(token);
  if (userError || !user) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const parsedBody = parseJsonObjectBody(req, { maxBytes: 16 * 1024 });
  if (!parsedBody.ok) {
    return res.status(parsedBody.status).json({ error: parsedBody.error });
  }
  const body = parsedBody.data;

  if (req.method === 'DELETE') {
    const { endpoint } = body;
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

  const { endpoint, keys } = body;
  if (!isValidPushEndpoint(endpoint)) {
    return res.status(400).json({ error: 'Invalid push subscription endpoint' });
  }

  if (!keys || typeof keys !== 'object' || Array.isArray(keys)) {
    return res.status(400).json({ error: 'Missing push subscription keys' });
  }

  if (!isValidBase64UrlKey(keys.p256dh, 65, 65) || !isValidBase64UrlKey(keys.auth, 16, 16)) {
    return res.status(400).json({ error: 'Invalid push subscription cryptographic keys' });
  }
  const decodedPub = Buffer.from(keys.p256dh, 'base64url');
  if (decodedPub[0] !== 0x04) {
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
