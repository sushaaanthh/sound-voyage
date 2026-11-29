import { GoogleGenerativeAI } from '@google/generative-ai';
import { createClient } from '@supabase/supabase-js';

const apiKey = process.env.GEMINI_API_KEY;
const genAI = new GoogleGenerativeAI(apiKey || '');

const supabaseUrl = process.env.VITE_DB_URL || process.env.DB_URL || '';
const supabaseAnonKey = process.env.VITE_DB_ANON_KEY || process.env.DB_ANON_KEY || '';
const APP_ORIGIN = process.env.APP_ORIGIN || '';
const MAX_PROMPT_LENGTH = 2000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 30;

const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

function checkRateLimit(key: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (rateLimitStore.size > 500) {
    for (const [entryKey, entry] of rateLimitStore.entries()) {
      if (entry.resetAt <= now) rateLimitStore.delete(entryKey);
    }
  }

  const existing = rateLimitStore.get(key);
  if (!existing || existing.resetAt <= now) {
    rateLimitStore.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { allowed: true, retryAfterSec: 0 };
  }

  if (existing.count >= RATE_LIMIT_MAX_REQUESTS) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)) };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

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

async function verifyToken(token: string): Promise<{ authenticated: boolean; userId?: string }> {
  try {
    if (!supabaseUrl || !supabaseAnonKey) return { authenticated: false };
    if (!token || token.length > 4096 || token.split('.').length !== 3) {
      return { authenticated: false };
    }
    const client = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error } = await client.auth.getUser(token);
    if (error || !user) return { authenticated: false };
    return { authenticated: true, userId: user.id };
  } catch {
    return { authenticated: false };
  }
}

export default async function handler(req: any, res: any) {
  const cors = resolveCorsOrigin(req);
  res.setHeader('Vary', 'Origin');
  if (cors.originHeader) {
    res.setHeader('Access-Control-Allow-Origin', cors.originHeader);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }

  if (!cors.allowed) {
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  if (req.method === 'OPTIONS') {
    return res.status(204).send('');
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const authHeader = req.headers?.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = authHeader.slice(7).trim();
  const authResult = await verifyToken(token);
  if (!authResult.authenticated || !authResult.userId) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const limit = checkRateLimit(`gemini:${authResult.userId}`);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    return res.status(429).json({ error: 'Rate limit exceeded. Please try again shortly.' });
  }

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Invalid request body' });
  }

  const { prompt } = req.body;

  if (!prompt || typeof prompt !== 'string' || prompt.trim().length === 0) {
    return res.status(400).json({ error: 'Missing or invalid prompt in request body' });
  }

  if (prompt.length > MAX_PROMPT_LENGTH) {
    return res.status(400).json({ error: 'Prompt exceeds maximum allowed length' });
  }

  if (!apiKey) {
    return res.status(500).json({ error: 'Gemini API key is not configured on the server' });
  }

  try {
    const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
    const result = await model.generateContent(prompt);
    const text = result.response.text();
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ text });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[Gemini] API execution failed:', message);
    return res.status(500).json({ error: 'Failed to generate content from AI' });
  }
}
