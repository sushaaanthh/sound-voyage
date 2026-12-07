import { getSupabaseConfig } from './_shared/env.js';
import { getRequestId } from './_shared/http.js';

const HEALTH_TIMEOUT_MS = 3000;

export default async function handler(req: any, res: any) {
  const requestId = getRequestId(req).slice(0, 8);
  const startedAt = Date.now();

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabaseConfig();
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const ttsConfigured = Boolean(process.env.AZURE_SPEECH_KEY?.trim() && process.env.AZURE_SPEECH_REGION?.trim());

  let supabaseStatus: 'ok' | 'unconfigured' | 'error' = 'unconfigured';

  if (supabaseUrl && supabaseAnonKey) {
    try {
      const resp = await fetch(`${supabaseUrl}/auth/v1/health`, {
        method: 'GET',
        headers: { apikey: supabaseAnonKey },
        signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      });
      supabaseStatus = resp.ok ? 'ok' : 'error';
    } catch {
      supabaseStatus = 'error';
    }
  }

  const healthy = supabaseStatus === 'ok';
  const statusCode = healthy ? 200 : 503;

  console.info(
    JSON.stringify({
      ts: new Date().toISOString(),
      service: 'health',
      requestId,
      status: statusCode,
      supabase: supabaseStatus,
      durationMs: Date.now() - startedAt,
    })
  );

  if (req.method === 'HEAD') {
    return res.status(statusCode).end();
  }

  return res.status(statusCode).json({
    status: healthy ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    checks: {
      supabase: supabaseStatus,
      geminiConfigured,
      ttsConfigured,
    },
  });
}
