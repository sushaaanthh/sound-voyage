import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.VITE_DB_URL || process.env.DB_URL || '';
const supabaseAnonKey = process.env.VITE_DB_ANON_KEY || process.env.DB_ANON_KEY || '';
const APP_ORIGIN = process.env.APP_ORIGIN || '';
const MAX_TEXT_LENGTH = 1000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 120;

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

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function isValidPhoneme(text: string): boolean {
  return /^[\s\/a-zA-Z0-9ˌˈːáéíóúàèìòùâêîôûäëïöüãõñçÇ-]+$/.test(text);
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

const MULTI_OR_VOWEL_PHONEMES: Record<string, string> = {
  'sh': 'shh',
  'th': 'th',
  'ch': 'ch',
  'sp': 'sp',
  'ae': 'aa',
  'a': 'aa',
  'i': 'ih',
  'o': 'aw',
  'u': 'uh',
};

function formatSSMLBody(text: string, isPhoneme: boolean): string {
  if (isPhoneme) {
    const clean = text.replace(/^\/+|\/+$/g, '').toLowerCase();
    if (MULTI_OR_VOWEL_PHONEMES[clean]) {
      return `<sub alias="${MULTI_OR_VOWEL_PHONEMES[clean]}">${escapeXml(clean)}</sub>`;
    }
    // Single-letter phonemes (/b/, /c/, /d/, etc.): Speak directly without IPA tags
    return escapeXml(clean);
  }

  // Strictly allow only safe <break time="...ms"/> and <sub alias="...">...</sub> tags with XML-escaped content
  if (/<(break|sub)\b/i.test(text)) {
    const tagRegex = /(<break\s+time="\d{1,4}ms"\s*\/>|<sub\s+alias="[a-zA-Z0-9\s'-]{1,32}">[^<>]*<\/sub>)/gi;
    const parts = text.split(tagRegex);
    return parts.map((part) => {
      const breakMatch = /^<break\s+time="(\d{1,4}ms)"\s*\/>$/i.exec(part);
      if (breakMatch) {
        return `<break time="${breakMatch[1]}"/>`;
      }
      const subMatch = /^<sub\s+alias="([a-zA-Z0-9\s'-]{1,32})">([^<>]*)<\/sub>$/i.exec(part);
      if (subMatch) {
        return `<sub alias="${escapeXml(subMatch[1])}">${escapeXml(subMatch[2])}</sub>`;
      }
      return escapeXml(part);
    }).join('');
  }

  return escapeXml(text);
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

  const limit = checkRateLimit(`tts:${authResult.userId}`);
  if (!limit.allowed) {
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    return res.status(429).json({ error: 'Rate limit exceeded. Please try again shortly.' });
  }

  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    return res.status(400).json({ error: 'Invalid request body' });
  }

  const { text, isPhoneme, contentType } = req.body;
  const region = process.env.AZURE_SPEECH_REGION;
  const key = process.env.AZURE_SPEECH_KEY;

  if (!text || typeof text !== 'string' || text.length > MAX_TEXT_LENGTH || text.trim().length === 0) {
    return res.status(400).json({ error: 'Missing or invalid text in request body' });
  }

  if (contentType !== undefined && contentType !== 'question' && contentType !== 'word' && contentType !== 'phoneme') {
    return res.status(400).json({ error: 'Invalid contentType in request body' });
  }

  if (isPhoneme && !isValidPhoneme(text)) {
    return res.status(400).json({ error: 'Invalid phoneme format' });
  }

  if (!region || !key || !/^[a-z0-9-]+$/i.test(region)) {
    return res.status(500).json({ error: 'Azure Speech credentials are not configured on the server' });
  }

  const endpoint = `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;

  // Lock voice to en-IN-NeerjaNeural with <prosody rate="-20%"> for full questions and <prosody rate="-25%"> for isolated words
  let prosodyRate = '-25%';
  if (contentType === 'question') {
    prosodyRate = '-20%';
  } else if (contentType === 'word' || contentType === 'phoneme') {
    prosodyRate = '-25%';
  }

  const ssmlContent = formatSSMLBody(text, Boolean(isPhoneme));

  const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-IN">
    <voice name="en-IN-NeerjaNeural">
      <prosody rate="${prosodyRate}">
        ${ssmlContent}
      </prosody>
    </voice>
  </speak>`;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-16khz-128kbitrate-mono-mp3',
        'User-Agent': 'SoundVoyageApp'
      },
      body: ssml
    });

    if (!response.ok) {
      console.error('[TTS] Azure TTS error status:', response.status);
      return res.status(502).json({ error: 'Audio generation failed' });
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(buffer);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[TTS] Azure TTS execution failed:', message);
    res.status(500).json({ error: 'Audio generation failed' });
  }
}
