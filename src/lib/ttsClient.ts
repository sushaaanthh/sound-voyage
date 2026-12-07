const PROXY_URL = import.meta.env.VITE_TTS_PROXY_URL;
const AZURE_VOICE_ID = 'en-IN-NeerjaNeural';
const AZURE_LOCALE = 'en-IN';
const MAX_AUDIO_CACHE_ENTRIES = 150;
const CLIENT_TTS_TIMEOUT_MS = 12000;
const TRANSIENT_RETRY_DELAY_MS = 250;
const TTS_PRONUNCIATION_VERSION = 'sound-pilot-pronunciation-v2';
const AZURE_OUTPUT_FORMAT = 'audio-16khz-128kbitrate-mono-mp3';

const audioBlobCache = new Map<string, Blob>();
const inFlightAudioRequests = new Map<string, Promise<Blob>>();
const inFlightAudioPreparation = new Map<string, Promise<HTMLAudioElement | null>>();
const preparedAudioCache = new Map<string, { audio: HTMLAudioElement; url: string }>();
let activePlaybackAudio: HTMLAudioElement | null = null;
let activePlaybackCancel: (() => void) | null = null;
let playbackRequestId = 0;
let cacheGeneration = 0;

function getProsodyRate(contentType?: string): string {
  return contentType === 'question' ? '-20%' : '-25%';
}

export function getTTSAudioCacheKey(text: string, isPhoneme = false, contentType?: string): string {
  return JSON.stringify({
    version: TTS_PRONUNCIATION_VERSION,
    text: text.trim(),
    isPhoneme: Boolean(isPhoneme),
    voice: AZURE_VOICE_ID,
    locale: AZURE_LOCALE,
    prosodyRate: getProsodyRate(contentType),
    outputFormat: AZURE_OUTPUT_FORMAT,
  });
}

class NonRetryableTTSError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function setCachedBlob(cacheKey: string, blob: Blob) {
  if (audioBlobCache.has(cacheKey)) {
    audioBlobCache.delete(cacheKey);
  } else if (audioBlobCache.size >= MAX_AUDIO_CACHE_ENTRIES) {
    const oldestKey = audioBlobCache.keys().next().value;
    if (oldestKey !== undefined) {
      audioBlobCache.delete(oldestKey);
      discardPreparedAudio(oldestKey);
    }
  }
  audioBlobCache.set(cacheKey, blob);
}

function discardPreparedAudio(cacheKey: string) {
  const prepared = preparedAudioCache.get(cacheKey);
  if (!prepared) return;
  prepared.audio.pause();
  prepared.audio.src = '';
  URL.revokeObjectURL(prepared.url);
  preparedAudioCache.delete(cacheKey);
  if (activePlaybackAudio === prepared.audio) {
    activePlaybackCancel?.();
    activePlaybackAudio = null;
  }
}

function refreshCachedAudio(cacheKey: string) {
  const blob = audioBlobCache.get(cacheKey);
  if (blob) {
    audioBlobCache.delete(cacheKey);
    audioBlobCache.set(cacheKey, blob);
  }
  const prepared = preparedAudioCache.get(cacheKey);
  if (prepared) {
    preparedAudioCache.delete(cacheKey);
    preparedAudioCache.set(cacheKey, prepared);
  }
}

export function clearTTSAudioCache(): void {
  cacheGeneration += 1;
  audioBlobCache.clear();
  inFlightAudioRequests.clear();
  inFlightAudioPreparation.clear();
  playbackRequestId += 1;
  activePlaybackCancel?.();
  activePlaybackAudio = null;
  for (const key of preparedAudioCache.keys()) {
    discardPreparedAudio(key);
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

  const speechText = text.trim();
  const cacheKey = getTTSAudioCacheKey(speechText, isPhoneme, contentType);
  const generation = cacheGeneration;
  const cachedBlob = audioBlobCache.get(cacheKey);
  if (cachedBlob) {
    // Refresh LRU order
    audioBlobCache.delete(cacheKey);
    audioBlobCache.set(cacheKey, cachedBlob);
    console.info('[TTS] audio cache hit');
    return URL.createObjectURL(cachedBlob);
  }

  console.info('[TTS] audio cache miss');
  const existingRequest = inFlightAudioRequests.get(cacheKey);
  if (existingRequest) {
    try {
      const sharedBlob = await existingRequest;
      if (generation !== cacheGeneration) return null;
      return URL.createObjectURL(sharedBlob);
    } catch {
      return null;
    }
  }

  const fetchPromise = (async (): Promise<Blob> => {
    const requestStartedAt = performance.now();
    const errors: string[] = [];

    try {
      const serverlessBlob = await fetchViaServerlessWithRetry(speechText, isPhoneme, contentType);
      if (generation === cacheGeneration) setCachedBlob(cacheKey, serverlessBlob);
      console.info('[TTS] audio request complete', { requestDurationMs: Math.round(performance.now() - requestStartedAt) });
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
        const proxyBlob = await fetchViaProxy(speechText, isPhoneme, contentType);
        if (generation === cacheGeneration) setCachedBlob(cacheKey, proxyBlob);
        console.info('[TTS] audio request complete', { requestDurationMs: Math.round(performance.now() - requestStartedAt) });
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
    if (generation !== cacheGeneration) return null;
    return URL.createObjectURL(blob);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'TTS failed';
    console.error('[TTS] Audio retrieval failed:', msg);
    import('./monitoring').then(({ reportRuntimeError }) => {
      reportRuntimeError('ttsClient.fetchTTSAudio', error, 'api_error');
    }).catch(() => {});
    return null;
  } finally {
    if (inFlightAudioRequests.get(cacheKey) === fetchPromise) {
      inFlightAudioRequests.delete(cacheKey);
    }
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
  const requestStartedAt = performance.now();
  const { supabase } = await import('./supabase');
  const { data: { session } } = await supabase.auth.getSession();

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (session?.access_token) {
    headers['Authorization'] = `Bearer ${session.access_token}`;
  }

  const fetchStartedAt = performance.now();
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

  const responseReceivedAt = performance.now();
  const blob = await response.blob();
  console.info('[TTS] serverless response received', {
    apiDurationMs: response.headers.get('x-tts-request-duration-ms'),
    azureDurationMs: response.headers.get('x-azure-tts-duration-ms'),
    sessionPreparationMs: Math.round(fetchStartedAt - requestStartedAt),
    networkResponseMs: Math.round(responseReceivedAt - fetchStartedAt),
    audioBodyReadMs: Math.round(performance.now() - responseReceivedAt),
    clientRequestDurationMs: Math.round(performance.now() - requestStartedAt),
  });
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
      await prepareTTSAudio(item, isPhoneme, contentType);
    })
  );
}

function prepareTTSAudio(text: string, isPhoneme: boolean, contentType?: string): Promise<HTMLAudioElement | null> {
  const cacheKey = getTTSAudioCacheKey(text, isPhoneme, contentType);
  const existing = preparedAudioCache.get(cacheKey);
  if (existing) {
    refreshCachedAudio(cacheKey);
    console.info('[TTS] prepared audio cache hit');
    return Promise.resolve(existing.audio);
  }
  const existingPreparation = inFlightAudioPreparation.get(cacheKey);
  if (existingPreparation) {
    console.info('[TTS] audio preparation deduplicated');
    return existingPreparation;
  }

  const generation = cacheGeneration;
  const preparation = (async () => {
    const url = await fetchTTSAudio(text, isPhoneme, contentType);
    if (!url) return null;
    if (generation !== cacheGeneration) {
      URL.revokeObjectURL(url);
      return null;
    }

    const cachedPreparation = preparedAudioCache.get(cacheKey);
    if (cachedPreparation) {
      URL.revokeObjectURL(url);
      return cachedPreparation.audio;
    }

    const audio = new Audio(url);
    audio.volume = 1;
    audio.preload = 'auto';
    const loadingStartedAt = performance.now();
    audio.onloadeddata = () => {
      console.info('[TTS] audio loaded and ready', {
        loadAndDecodeMs: Math.round(performance.now() - loadingStartedAt),
      });
    };
    audio.onerror = () => {
      console.warn('[TTS] prepared audio failed to load');
    };
    if (typeof audio.load === 'function') audio.load();
    preparedAudioCache.set(cacheKey, { audio, url });
    return audio;
  })();
  inFlightAudioPreparation.set(cacheKey, preparation);
  const clearPreparation = () => {
    if (inFlightAudioPreparation.get(cacheKey) === preparation) {
      inFlightAudioPreparation.delete(cacheKey);
    }
  };
  void preparation.then(clearPreparation, clearPreparation);
  return preparation;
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

  const requestId = ++playbackRequestId;
  const clickStartedAt = performance.now();
  activePlaybackCancel?.();
  if (activePlaybackAudio) {
    activePlaybackAudio.pause();
    activePlaybackAudio.currentTime = 0;
  }

  const audio = await prepareTTSAudio(text, isPhoneme, contentType);
  if (!audio) {
    throw new Error('Azure TTS audio generation failed');
  }
  if (requestId !== playbackRequestId) return;
  activePlaybackAudio = audio;
  audio.currentTime = 0;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let playbackLogged = false;
    const cleanup = () => {
      if (settled) return false;
      settled = true;
      activePlaybackCancel = null;
      if (activePlaybackAudio === audio) activePlaybackAudio = null;
      return true;
    };
    activePlaybackCancel = () => {
      if (cleanup()) resolve();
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

    audio.onplaying = () => {
      playbackLogged = true;
      console.info('[TTS] click-to-playback', {
        clickToPlaybackMs: Math.round(performance.now() - clickStartedAt),
        preloaded: audio.readyState >= 3,
      });
    };

    Promise.resolve(audio.play()).then(() => {
      if (!playbackLogged && audio.readyState >= 2) {
        playbackLogged = true;
        console.info('[TTS] click-to-playback', {
          clickToPlaybackMs: Math.round(performance.now() - clickStartedAt),
          preloaded: audio.readyState >= 3,
        });
      }
    }).catch((err) => {
      console.error('[TTS] Audio playback rejected:', err);
      if (!cleanup()) return;
      reject(err instanceof Error ? err : new Error('Azure audio playback rejected'));
    });
  });
}
