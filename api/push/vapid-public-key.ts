import { getVapidConfig } from '../_shared/env.js';
import { applyCorsHeaders, resolveCorsOrigin } from '../_shared/http.js';

export default async function handler(req: any, res: any) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Origin');

  const cors = resolveCorsOrigin(req);
  if (cors.originHeader) {
    applyCorsHeaders(res, cors.originHeader, {
      methods: 'GET, OPTIONS',
      headers: 'Content-Type',
    });
  }

  if (!cors.allowed) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  if (req.method === 'OPTIONS') {
    return res.status(204).send('');
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { publicKey } = getVapidConfig();
  if (!publicKey) {
    return res.status(503).json({ error: 'Push notifications are not configured on the server' });
  }

  return res.status(200).json({ publicKey });
}
