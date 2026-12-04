const PROXY_URL = import.meta.env.VITE_TTS_PROXY_URL;
const AZURE_VOICE_ID = 'en-IN-NeerjaNeural';
const AZURE_LOCALE = 'en-IN';
const MAX_AUDIO_CACHE_ENTRIES = 150;
const CLIENT_TTS_TIMEOUT_MS = 12000;
const TRANSIENT_RETRY_DELAY_MS = 250;

const activeAudioInstances = new Map<string, HTMLAudioElement>();
const audioBlobCache = new Map<string, Blob>();
const inFlightAudioRequests = new Map<string, Promise<Blob>>();

class NonRetryableTTSError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function retainAudioInstance(id: string, audio: HTMLAudioElement, url: string) {
  activeAudioInstances.set(id, audio);
  audio.onended = () => {
    URL.revokeObjectURL(url);
    activeAudioInstances.delete(id);
  };
  audio.onerror = () => {
    URL.revokeObjectURL(url);
    activeAudioInstances.delete(id);
  };
}

function setCachedBlob(cacheKey: string, blob: Blob) {
  if (audioBlobCache.has(cacheKey)) {
    audioBlobCache.delete(cacheKey);
  } else if (audioBlobCache.size >= MAX_AUDIO_CACHE_ENTRIES) {
    const oldestKey = audioBlobCache.keys().next().value;
    if (oldestKey !== undefined) {
      audioBlobCache.delete(oldestKey);
    }
  }
  audioBlobCache.set(cacheKey, blob);
}

export function clearTTSAudioCache(): void {
  audioBlobCache.clear();
  inFlightAudioRequests.clear();
  for (const [id, audio] of activeAudioInstances.entries()) {
    audio.pause();
    activeAudioInstances.delete(id);
  }
}

export type TTSMode = 'serverless' | 'proxy' | 'unconfigured';

export function getTTSMode(): TTSMode {
  if (PROXY_URL) return 'proxy';
  return 'serverless';
}

export function validateTTSEnv(): { mode: TTSMode } {
  const mode = getTTSMode();
  if (mode === 'unconfigured') {
    console.error('CRITICAL: TTS is unconfigured. Set VITE_TTS_PROXY_URL or ensure serverless endpoint is available.');
  }
  return { mode };
}

export async function fetchTTSAudio(text: string, isPhoneme: boolean = false, contentType?: string): Promise<string | null> {
  if (!text?.trim()) return null;

  const cacheKey = `${AZURE_VOICE_ID}|${AZURE_LOCALE}|${Boolean(isPhoneme)}|${contentType || ''}|${text.trim()}`;
  const cachedBlob = audioBlobCache.get(cacheKey);
  if (cachedBlob) {
    // Refresh LRU order
    audioBlobCache.delete(cacheKey);
    audioBlobCache.set(cacheKey, cachedBlob);
    return URL.createObjectURL(cachedBlob);
  }

  const existingRequest = inFlightAudioRequests.get(cacheKey);
  if (existingRequest) {
    try {
      const sharedBlob = await existingRequest;
      return URL.createObjectURL(sharedBlob);
    } catch {
      return null;
    }
  }

  const fetchPromise = (async (): Promise<Blob> => {
    const errors: string[] = [];

    try {
      const serverlessBlob = await fetchViaServerlessWithRetry(text, isPhoneme, contentType);
      setCachedBlob(cacheKey, serverlessBlob);
      return serverlessBlob;
    } catch (error) {
      if (error instanceof NonRetryableTTSError) {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      console.warn('[TTS] Serverless route failed:', msg);
      errors.push(`serverless: ${msg}`);
    }

    if (PROXY_URL) {
      try {
        const proxyBlob = await fetchViaProxy(text, isPhoneme, contentType);
        setCachedBlob(cacheKey, proxyBlob);
        return proxyBlob;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.warn('[TTS] Proxy route failed:', msg);
        errors.push(`proxy: ${msg}`);
      }
    }

    throw new Error(errors.join('; ') || 'TTS request failed');
  })();

  inFlightAudioRequests.set(cacheKey, fetchPromise);

  try {
    const blob = await fetchPromise;
    return URL.createObjectURL(blob);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'TTS failed';
    console.error('[TTS] Audio retrieval failed:', msg);
    import('./monitoring').then(({ reportRuntimeError }) => {
      reportRuntimeError('ttsClient.fetchTTSAudio', error, 'api_error');
    }).catch(() => {});
    return null;
  } finally {
    inFlightAudioRequests.delete(cacheKey);
  }
}

async function fetchViaServerlessWithRetry(text: string, isPhoneme: boolean, contentType?: string): Promise<Blob> {
  try {
    return await fetchViaServerless(text, isPhoneme, contentType);
  } catch (error) {
    if (error instanceof NonRetryableTTSError) {
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, TRANSIENT_RETRY_DELAY_MS));
    return fetchViaServerless(text, isPhoneme, contentType);
  }
}

async function fetchViaServerless(text: string, isPhoneme: boolean, contentType?: string): Promise<Blob> {
  const { supabase } = await import('./supabase');
  const { data: { session } } = await supabase.auth.getSession();

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`;
  }

  const response = await fetch('/api/tts', {
    method: 'POST',
    headers,
    body: JSON.stringify({ text, isPhoneme, contentType }),
    signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
      ? AbortSignal.timeout(CLIENT_TTS_TIMEOUT_MS)
      : undefined,
  });

  if (!response.ok) {
    const requestId = response.headers.get('x-request-id');
    let responseError: { error?: string; code?: string } | undefined;
    try {
      const body: unknown = await response.clone().json();
      if (body && typeof body === 'object') {
        const record = body as Record<string, unknown>;
        responseError = {
          error: typeof record.error === 'string' ? record.error.slice(0, 200) : undefined,
          code: typeof record.code === 'string' ? record.code.slice(0, 80) : undefined,
        };
      }
    } catch {
      // The status and request ID remain available when an error body is not JSON.
    }

    const requestContext = requestId ? ` (request ${requestId})` : '';
    const codeContext = responseError?.code ? ` [${responseError.code}]` : '';
    const messageContext = responseError?.error ? `: ${responseError.error}` : '';
    const errMsg = `Serverless TTS failed with status ${response.status}${codeContext}${requestContext}${messageContext}`;
    if (
      (response.status >= 400 && response.status < 500) ||
      responseError?.code === 'PREAUTH_RATE_LIMITER_UNAVAILABLE'
    ) {
      throw new NonRetryableTTSError(response.status, errMsg, responseError?.code);
    }
    throw new Error(errMsg);
  }

  const blob = await response.blob();
  if (!blob.type.startsWith('audio/')) {
    throw new Error('Serverless TTS returned non-audio response');
  }
  if (blob.size === 0) {
    throw new Error('Serverless TTS returned empty audio response');
  }

  return blob;
}

async function fetchViaProxy(text: string, isPhoneme: boolean, contentType?: string): Promise<Blob> {
  const proxyUrl = import.meta.env.VITE_TTS_PROXY_URL!;
  const { supabase } = await import('./supabase');
  const { data: { session } } = await supabase.auth.getSession();

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`;
  }

  const response = await fetch(proxyUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text, isPhoneme, contentType }),
    signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
      ? AbortSignal.timeout(CLIENT_TTS_TIMEOUT_MS)
      : undefined,
  });

  if (!response.ok) {
    throw new Error(`TTS proxy failed: ${response.status}`);
  }

  const blob = await response.blob();
  if (!blob.type.startsWith('audio/')) {
    throw new Error('TTS proxy returned non-audio response');
  }
  if (blob.size === 0) {
    throw new Error('TTS proxy returned empty audio response');
  }
  return blob;
}

export interface PlayTTSOptions {
  disableBrowserFallback?: boolean;
}

/**
 * Preloads TTS audio into the in-memory blob cache without retaining leaked object URLs.
 */
export async function preloadTTSAudio(
  texts: string[],
  isPhoneme: boolean = false,
  contentType?: string
): Promise<void> {
  const unique = Array.from(new Set(texts.map((t) => t?.trim()).filter((t): t is string => Boolean(t))));
  await Promise.all(
    unique.map(async (item) => {
      const url = await fetchTTSAudio(item, isPhoneme, contentType);
      if (url) {
        URL.revokeObjectURL(url);
      }
    })
  );
}

/**
 * Plays Azure TTS audio and awaits completion.
 * Never falls back silently to browser Web Speech synthesis.
 */
export async function playTTSAudio(
  text: string,
  isPhoneme: boolean = false,
  contentType?: string,
  _options?: PlayTTSOptions
): Promise<void> {
  if (typeof window === 'undefined' || !text) return;

  const url = await fetchTTSAudio(text, isPhoneme, contentType);
  if (!url) {
    throw new Error('Azure TTS audio generation failed');
  }

  const audio = new Audio(url);
  audio.volume = 1.0;
  audio.preload = 'auto';

  const instanceId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  retainAudioInstance(instanceId, audio, url);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      if (settled) return false;
      settled = true;
      URL.revokeObjectURL(url);
      activeAudioInstances.delete(instanceId);
      return true;
    };

    audio.onended = () => {
      if (cleanup()) resolve();
    };
    audio.onerror = () => {
      console.error('[TTS] Audio element failed to decode or play');
      if (cleanup()) {
        reject(new Error('Azure audio playback failed'));
      }
    };

    Promise.resolve(audio.play()).catch((err) => {
      console.error('[TTS] Audio playback rejected:', err);
      if (!cleanup()) return;
      reject(err instanceof Error ? err : new Error('Azure audio playback rejected'));
    });
  });
}
