import crypto from 'node:crypto';
import {
  checkMaintenanceMode,
  extractBearerToken,
  verifySupabaseToken,
  type MaintenanceCache,
} from './_shared/auth.js';
import { getTrustedClientIp } from './_shared/clientIp.js';
import { getSupabaseConfig, getUpstashConfig, parsePositiveIntEnv } from './_shared/env.js';
import { applyCorsHeaders, parseJsonObjectBody, resolveCorsOrigin } from './_shared/http.js';
import {
  consumePreAuthRateLimit,
  consumeUserRateLimit,
  recordApiTelemetryEvent,
  type MemoryRateLimitEntry,
} from './_shared/rateLimit.js';

const MAX_TEXT_LENGTH = parsePositiveIntEnv('TTS_MAX_TEXT_LENGTH', 1000, 1);
const RATE_LIMIT_WINDOW_SEC = parsePositiveIntEnv('TTS_RATE_LIMIT_WINDOW_SEC', 60, 1);
const RATE_LIMIT_MAX_REQUESTS = parsePositiveIntEnv('TTS_RATE_LIMIT_MAX_REQUESTS', 120, 1);
const PREAUTH_IP_MAX_REQUESTS = parsePositiveIntEnv('TTS_PREAUTH_IP_MAX_REQUESTS', 180, 1);
const DAILY_LIMIT_MAX_REQUESTS = parsePositiveIntEnv('TTS_DAILY_LIMIT_MAX_REQUESTS', 2500, 1);
const DAILY_WINDOW_SEC = 86400;
const AUTH_TIMEOUT_MS = 5000;
const AZURE_TIMEOUT_MS = 10000;

const ALLOWED_KEYS = new Set(['text', 'isPhoneme', 'contentType']);
const ALLOWED_CONTENT_TYPES = new Set(['question', 'word', 'phoneme']);
const memoryRateLimitStore = new Map<string, MemoryRateLimitEntry>();
const maintenanceCache: { current: MaintenanceCache | null } = { current: null };

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeControlChars(input: string): string {
  return input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

function isValidPhoneme(text: string): boolean {
  return /^[\s\/a-zA-Z0-9ˌˈːáéíóúàèìòùâêîôûäëïöüãõñçÇ-]+$/.test(text);
}

const MULTI_OR_VOWEL_PHONEMES: Record<string, string> = {
  'b': 'buh',
  'c': 'ka',
  'k': 'ka',
  'd': 'duh',
  'f': 'fa',
  'g': 'gah',
  'h': 'huh',
  'j': 'juh',
  'l': 'la',
  'm': 'ma',
  'n': 'na',
  'p': 'pa',
  'r': 'rah',
  's': 'sa',
  't': 'tuh',
  'w': 'waa',
  'z': 'za',
  'sh': 'sha',
  'th': 'tha',
  'ch': 'chaa',
  'sp': 'spuh',
  'tr': 'truh',
  'cl': 'kluh',
  'pr': 'pruh',
  'fl': 'fluh',
  'bl': 'bluh',
  'sw': 'swuh',
  'pl': 'pluh',
  'cr': 'kruh',
  'fi': 'fih',
  'ae': 'ae',
  'a': 'aa',
  'i': 'ih',
  'o': 'aww',
  'u': 'uhh',
  'ee': 'eeh',
};

const PRONUNCIATION_CUE_IPA: Record<string, { ipa: string; cue: string }> = {
  kuh: { ipa: 'kɑː', cue: 'ka' },
  k: { ipa: 'kɑː', cue: 'ka' },
  c: { ipa: 'kɑː', cue: 'ka' },
  wuh: { ipa: 'wɑː', cue: 'waa' },
  w: { ipa: 'wɑː', cue: 'waa' },
  waa: { ipa: 'wɑː', cue: 'waa' },
  aah: { ipa: 'ɑː', cue: 'aa' },
  aa: { ipa: 'ɑː', cue: 'aa' },
  puh: { ipa: 'pɑː', cue: 'pa' },
  p: { ipa: 'pɑː', cue: 'pa' },
  pa: { ipa: 'pɑː', cue: 'pa' },
  ruh: { ipa: 'ɹɑː', cue: 'rah' },
  r: { ipa: 'ɹɑː', cue: 'rah' },
  rah: { ipa: 'ɹɑː', cue: 'rah' },
  guh: { ipa: 'ɡɑː', cue: 'gah' },
  g: { ipa: 'ɡɑː', cue: 'gah' },
  gah: { ipa: 'ɡɑː', cue: 'gah' },
  sh: { ipa: 'ʃɑː', cue: 'sha' },
  sha: { ipa: 'ʃɑː', cue: 'sha' },
  m: { ipa: 'mɑː', cue: 'ma' },
  ma: { ipa: 'mɑː', cue: 'ma' },
  ch: { ipa: 'tʃɑː', cue: 'chaa' },
  chaa: { ipa: 'tʃɑː', cue: 'chaa' },
  ee: { ipa: 'iː', cue: 'eeh' },
  eeh: { ipa: 'iː', cue: 'eeh' },
  a: { ipa: 'æ', cue: 'ae' },
  ae: { ipa: 'æ', cue: 'ae' },
};

export function formatSSMLBody(text: string, isPhoneme: boolean): string {
  const cleanText = sanitizeControlChars(text);

  if (isPhoneme) {
    const clean = cleanText.replace(/\//g, '').trim().toLowerCase().replace(/^(hard|short|soft|long)\s+/, '');
    const pronunciation = PRONUNCIATION_CUE_IPA[clean];
    if (pronunciation) {
      return `<phoneme alphabet="ipa" ph="${pronunciation.ipa}">${pronunciation.cue}</phoneme>`;
    }
    if (MULTI_OR_VOWEL_PHONEMES[clean]) {
      return `<sub alias="${MULTI_OR_VOWEL_PHONEMES[clean]}">${escapeXml(clean)}</sub>`;
    }
    return escapeXml(clean);
  }

  // Strictly allow only safe <break time="...ms"/>, <sub alias="...">...</sub>, and <phoneme alphabet="ipa" ph="...">...</phoneme> tags with XML-escaped content
  if (/<(break|sub|phoneme)\b/i.test(cleanText)) {
    const tagRegex = /(<break\s+time="\d{1,4}ms"\s*\/>|<sub\s+alias="[a-zA-Z0-9\s'-]{1,32}">[^<>]*<\/sub>|<phoneme\s+alphabet="ipa"\s+ph="[^"<>]{1,16}">[^<>]*<\/phoneme>)/gi;
    const parts = cleanText.split(tagRegex);
    return parts.map((part) => {
      const breakMatch = /^<break\s+time="(\d{1,4}ms)"\s*\/>$/i.exec(part);
      if (breakMatch) {
        return `<break time="${breakMatch[1]}"/>`;
      }
      const subMatch = /^<sub\s+alias="([a-zA-Z0-9\s'-]{1,32})">([^<>]*)<\/sub>$/i.exec(part);
      if (subMatch) {
        return `<sub alias="${escapeXml(subMatch[1])}">${escapeXml(subMatch[2])}</sub>`;
      }
      const phonemeMatch = /^<phoneme\s+alphabet="ipa"\s+ph="([^"<>]{1,16})">([^<>]*)<\/phoneme>$/i.exec(part);
      if (phonemeMatch) {
        return `<phoneme alphabet="ipa" ph="${escapeXml(phonemeMatch[1])}">${escapeXml(phonemeMatch[2])}</phoneme>`;
      }
      return escapeXml(part);
    }).join('');
  }

  return escapeXml(cleanText);
}

async function fetchAzureAudioWithTimeout(endpoint: string, key: string, ssml: string): Promise<Response> {
  const sendRequest = () =>
    fetch(endpoint, {
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': key,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': 'audio-16khz-128kbitrate-mono-mp3',
        'User-Agent': 'SoundVoyageApp',
      },
      body: ssml,
      signal: AbortSignal.timeout(AZURE_TIMEOUT_MS),
    });

  const first = await sendRequest();
  // Retry once with brief jittered backoff only on transient 502/503 server errors
  if (first.status === 502 || first.status === 503) {
    await new Promise((resolve) => setTimeout(resolve, 250 + Math.floor(Math.random() * 150)));
    return sendRequest();
  }
  return first;
}

export default async function handler(req: any, res: any) {
  const startedAt = Date.now();
  const requestId =
    typeof req.headers?.['x-request-id'] === 'string' && req.headers['x-request-id'].trim()
      ? req.headers['x-request-id'].trim().slice(0, 32)
      : crypto.randomUUID().slice(0, 8);
  res.setHeader('X-Request-Id', requestId);

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Origin');

  const cors = resolveCorsOrigin(req);
  if (cors.originHeader) {
    applyCorsHeaders(res, cors.originHeader, {
      methods: 'POST, OPTIONS',
      headers: 'Content-Type, Authorization',
    });
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  if (!cors.allowed) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), service: 'tts', event: 'cors_denied', requestId, status: 403 }));
    return res.status(403).json({ error: 'Origin not allowed' });
  }

  if (req.method === 'OPTIONS') {
    return res.status(204).send('');
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const clientIp = getTrustedClientIp(req);
  const preAuthLimit = await consumePreAuthRateLimit({
    endpoint: 'tts',
    clientIp,
    maxRequests: PREAUTH_IP_MAX_REQUESTS,
    windowSeconds: RATE_LIMIT_WINDOW_SEC,
    memoryStore: memoryRateLimitStore,
    timeoutMs: AUTH_TIMEOUT_MS,
  });
  if (preAuthLimit.unavailable) {
    const upstashCfg = getUpstashConfig();
    const supabaseCfg = getSupabaseConfig();
    console.error(JSON.stringify({
      ts: new Date().toISOString(),
      endpoint: '/api/tts',
      service: 'tts',
      event: 'preauth_rate_limiter_unavailable',
      requestId,
      status: 503,
      durationMs: Date.now() - startedAt,
      rateLimitDiagnosticsVersion: 2,
      rateLimitConfiguration: {
        upstashConfigured: Boolean(upstashCfg.url && upstashCfg.token),
        supabaseServiceRoleConfigured: Boolean(supabaseCfg.url && supabaseCfg.serviceRoleKey),
      },
      rateLimitProviders: preAuthLimit.diagnostics,
    }));
    res.setHeader('Retry-After', String(preAuthLimit.retryAfterSec));
    return res.status(503).json({
      error: 'TTS rate limiting is temporarily unavailable. Please retry shortly.',
      code: 'PREAUTH_RATE_LIMITER_UNAVAILABLE',
      requestId,
    });
  }
  if (!preAuthLimit.allowed) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'preauth_rate_limited', requestId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(preAuthLimit.retryAfterSec));
    return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
  }

  const authHeader = req.headers?.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), service: 'tts', event: 'auth_missing', requestId, status: 401 }));
    return res.status(401).json({ error: 'Authentication required' });
  }

  const token = extractBearerToken(req);
  const authResult = token ? await verifySupabaseToken(token, AUTH_TIMEOUT_MS) : { authenticated: false };
  if (!token || !authResult.authenticated || !authResult.userId) {
    console.warn(JSON.stringify({ ts: new Date().toISOString(), service: 'tts', event: 'auth_invalid', requestId, status: 401 }));
    return res.status(401).json({ error: 'Invalid or expired session' });
  }

  const limit = await consumeUserRateLimit({
    upstashKey: `rl:tts:user:${authResult.userId}`,
    endpointScope: 'tts',
    userId: authResult.userId,
    token,
    maxRequests: RATE_LIMIT_MAX_REQUESTS,
    windowSeconds: RATE_LIMIT_WINDOW_SEC,
    memoryStore: memoryRateLimitStore,
    timeoutMs: AUTH_TIMEOUT_MS,
    warnPrefix: '[TTS]',
  });
  res.setHeader('X-RateLimit-Limit', String(RATE_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT_MAX_REQUESTS - limit.count)));
  if (limit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable. Please retry shortly.' });
  }
  if (!limit.allowed) {
    await recordApiTelemetryEvent({
      service: 'tts',
      outcome: 'rate_limited',
      statusCode: 429,
      durationMs: Date.now() - startedAt,
      requestId,
    });
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'rate_limited', requestId, userId: authResult.userId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(limit.retryAfterSec));
    return res.status(429).json({ error: 'Rate limit exceeded. Please try again shortly.' });
  }

  const dailyLimit = await consumeUserRateLimit({
    upstashKey: `rl:tts:daily:user:${authResult.userId}`,
    endpointScope: 'tts_daily',
    userId: authResult.userId,
    token,
    maxRequests: DAILY_LIMIT_MAX_REQUESTS,
    windowSeconds: DAILY_WINDOW_SEC,
    memoryStore: memoryRateLimitStore,
    timeoutMs: AUTH_TIMEOUT_MS,
    warnPrefix: '[TTS]',
  });
  res.setHeader('X-RateLimit-Daily-Limit', String(DAILY_LIMIT_MAX_REQUESTS));
  res.setHeader('X-RateLimit-Daily-Remaining', String(Math.max(0, DAILY_LIMIT_MAX_REQUESTS - dailyLimit.count)));
  if (dailyLimit.unavailable) {
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'daily_rate_limiter_unavailable', requestId, status: 503, durationMs: Date.now() - startedAt }));
    return res.status(503).json({ error: 'Rate limiting service temporarily unavailable. Please retry shortly.' });
  }
  if (!dailyLimit.allowed) {
    await recordApiTelemetryEvent({
      service: 'tts',
      outcome: 'rate_limited',
      statusCode: 429,
      durationMs: Date.now() - startedAt,
      requestId,
      errorCode: 'daily_limit',
    });
    console.warn(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'daily_rate_limited', requestId, userId: authResult.userId, status: 429, durationMs: Date.now() - startedAt }));
    res.setHeader('Retry-After', String(dailyLimit.retryAfterSec));
    return res.status(429).json({ error: 'Daily audio usage limit reached. Please try again tomorrow.' });
  }

  const maintenance = await checkMaintenanceMode(token, maintenanceCache, AUTH_TIMEOUT_MS);
  if (maintenance.active) {
    return res.status(503).json({ error: maintenance.message });
  }

  const parsedBody = parseJsonObjectBody(req, { maxBytes: 16 * 1024 });
  if (!parsedBody.ok) {
    return res.status(parsedBody.status).json({ error: parsedBody.error });
  }
  const body = parsedBody.data;

  for (const key of Object.keys(body)) {
    if (!ALLOWED_KEYS.has(key)) {
      return res.status(400).json({ error: 'Unexpected parameter in request body' });
    }
  }

  const { text: rawText, isPhoneme, contentType } = body;
  const region = process.env.AZURE_SPEECH_REGION?.trim();
  const key = process.env.AZURE_SPEECH_KEY?.trim();

  if (typeof rawText !== 'string') {
    return res.status(400).json({ error: 'Missing or invalid text in request body' });
  }

  const text = sanitizeControlChars(rawText);
  if (text.length > MAX_TEXT_LENGTH || text.trim().length === 0) {
    return res.status(400).json({ error: 'Missing or invalid text in request body' });
  }

  if (isPhoneme !== undefined && typeof isPhoneme !== 'boolean') {
    return res.status(400).json({ error: 'Invalid isPhoneme flag in request body' });
  }

  if (contentType !== undefined && (typeof contentType !== 'string' || !ALLOWED_CONTENT_TYPES.has(contentType))) {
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

  let azureStartedAt = 0;
  try {
    azureStartedAt = Date.now();
    const response = await fetchAzureAudioWithTimeout(endpoint, key, ssml);

    if (!response.ok) {
      const durationMs = Date.now() - startedAt;
      const azureDurationMs = Date.now() - azureStartedAt;
      await recordApiTelemetryEvent({
        service: 'tts',
        outcome: 'error',
        statusCode: 502,
        durationMs,
        requestId,
        errorCode: `http_${response.status}`,
      });
      console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'upstream_error', requestId, userId: authResult.userId, status: 502, upstreamStatus: response.status, azureDurationMs, durationMs }));
      return res.status(502).json({ error: 'Audio generation failed' });
    }

    const upstreamType = response.headers?.get('content-type') || '';
    if (upstreamType && !upstreamType.toLowerCase().includes('audio/') && !upstreamType.toLowerCase().includes('application/octet-stream')) {
      const durationMs = Date.now() - startedAt;
      const azureDurationMs = Date.now() - azureStartedAt;
      await recordApiTelemetryEvent({
        service: 'tts',
        outcome: 'error',
        statusCode: 502,
        durationMs,
        requestId,
        errorCode: 'invalid_upstream_content_type',
      });
      console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'upstream_invalid_type', requestId, userId: authResult.userId, status: 502, upstreamType, azureDurationMs, durationMs }));
      return res.status(502).json({ error: 'Audio generation failed: invalid upstream audio format' });
    }

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    const azureDurationMs = Date.now() - azureStartedAt;
    if (buffer.length === 0) {
      const durationMs = Date.now() - startedAt;
      await recordApiTelemetryEvent({
        service: 'tts',
        outcome: 'error',
        statusCode: 502,
        durationMs,
        requestId,
        errorCode: 'empty_upstream_audio',
      });
      console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'upstream_empty_audio', requestId, userId: authResult.userId, status: 502, azureDurationMs, durationMs }));
      return res.status(502).json({ error: 'Audio generation failed: empty audio response' });
    }

    const durationMs = Date.now() - startedAt;

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Azure-TTS-Duration-Ms', String(azureDurationMs));
    res.setHeader('X-TTS-Request-Duration-Ms', String(durationMs));
    await recordApiTelemetryEvent({
      service: 'tts',
      outcome: 'success',
      statusCode: 200,
      durationMs,
      requestId,
    });
    console.info(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'success', requestId, userId: authResult.userId, status: 200, azureDurationMs, requestOverheadMs: Math.max(0, durationMs - azureDurationMs), durationMs }));
    return res.send(buffer);
  } catch (error) {
    const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    const status = isTimeout ? 504 : 502;
    const errName = error instanceof Error ? error.name : 'UnknownError';
    const durationMs = Date.now() - startedAt;
    await recordApiTelemetryEvent({
      service: 'tts',
      outcome: isTimeout ? 'timeout' : 'error',
      statusCode: status,
      durationMs,
      requestId,
      errorCode: errName,
    });
    console.error(JSON.stringify({ ts: new Date().toISOString(), endpoint: '/api/tts', service: 'tts', event: 'upstream_failure', requestId, userId: authResult.userId, status, azureDurationMs: azureStartedAt ? Date.now() - azureStartedAt : null, durationMs, err: errName }));
    return res.status(status).json({
      error: isTimeout ? 'Audio service timed out' : 'Audio generation failed',
    });
  }
}
