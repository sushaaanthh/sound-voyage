const PROXY_URL = import.meta.env.VITE_TTS_PROXY_URL;
const AZURE_VOICE_ID = 'en-IN-NeerjaNeural';
const AZURE_LOCALE = 'en-IN';
export const TTS_CACHE_VERSION = 'v2';
const CACHE_STORAGE_PREFIX = 'sound-voyage-tts-';
const CACHE_STORAGE_NAME = `${CACHE_STORAGE_PREFIX}${TTS_CACHE_VERSION}`;
const MAX_AUDIO_CACHE_ENTRIES = 150;
const MAX_LATENCY_RECORDS = 50;
const CLIENT_TTS_TIMEOUT_MS = 12000;
const TRANSIENT_RETRY_DELAY_MS = 250;

export type TTSCacheStatus = 'buffer-hit' | 'blob-hit' | 'cache-storage-hit' | 'network-miss';

export interface TTSLatencyRecord {
  cacheKey: string;
  cacheStatus: TTSCacheStatus;
  ttsGenerationMs: number;
  audioLoadMs: number;
  audioDecodeMs: number;
  clickToPlaybackMs: number;
  timestamp: number;
}

export interface TTSPreloadItem {
  text: string;
  isPhoneme?: boolean;
  contentType?: string;
}

export interface PreloadTTSOptions {
  concurrency?: number;
  decode?: boolean;
  signal?: AbortSignal;
}

export interface PlayTTSOptions {
  disableBrowserFallback?: boolean;
  allowOverlap?: boolean;
}

const activeAudioInstances = new Map<string, HTMLAudioElement>();
const audioBlobCache = new Map<string, Blob>();
const audioBufferCache = new Map<string, AudioBuffer>();
const inFlightAudioRequests = new Map<string, Promise<Blob>>();
const inFlightBufferDecodes = new Map<string, Promise<AudioBuffer | null>>();
const latencyMetrics: TTSLatencyRecord[] = [];

let sharedAudioContext: AudioContext | null = null;
let audioUnlockAttached = false;
let staleCachesPurged = false;
let playbackCounter = 0;
let activePlayback: { token: number; stop: () => void } | null = null;

class NonRetryableTTSError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function buildTTSCacheKey(text: string, isPhoneme: boolean = false, contentType?: string): string {
  return `${TTS_CACHE_VERSION}|${AZURE_VOICE_ID}|${AZURE_LOCALE}|${Boolean(isPhoneme)}|${contentType || ''}|${text.trim()}`;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function recordLatencyMetric(record: TTSLatencyRecord): void {
  if (latencyMetrics.length >= MAX_LATENCY_RECORDS) {
    latencyMetrics.shift();
  }
  latencyMetrics.push(record);
}

export function getTTSLatencyMetrics(): TTSLatencyRecord[] {
  return [...latencyMetrics];
}

export function clearTTSLatencyMetrics(): void {
  latencyMetrics.length = 0;
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const ctor = (window as any).AudioContext || (window as any).webkitAudioContext;
  return typeof ctor === 'function' ? ctor : null;
}

function ensureAudioUnlockListeners(): void {
  if (audioUnlockAttached || typeof window === 'undefined' || typeof document === 'undefined') return;
  audioUnlockAttached = true;
  const unlock = () => {
    const ctx = getSharedAudioContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  };
  document.addEventListener('pointerdown', unlock, { passive: true, capture: true });
  document.addEventListener('keydown', unlock, { passive: true, capture: true });
}

export function getSharedAudioContext(): AudioContext | null {
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    try {
      sharedAudioContext = new Ctor();
    } catch {
      return null;
    }
  }
  ensureAudioUnlockListeners();
  return sharedAudioContext;
}

function purgeStaleCacheStoragesOnce(): void {
  if (staleCachesPurged || typeof caches === 'undefined') return;
  staleCachesPurged = true;
  caches.keys().then((keys) => {
    for (const key of keys) {
      if (key.startsWith(CACHE_STORAGE_PREFIX) && key !== CACHE_STORAGE_NAME) {
        caches.delete(key).catch(() => {});
      }
    }
  }).catch(() => {});
}

async function readFromCacheStorage(cacheKey: string): Promise<Blob | null> {
  if (typeof caches === 'undefined') return null;
  purgeStaleCacheStoragesOnce();
  try {
    const cache = await caches.open(CACHE_STORAGE_NAME);
    const reqUrl = new URL(`/__tts_cache__/${encodeURIComponent(cacheKey)}`, 'https://sound-voyage.local').href;
    const match = await cache.match(reqUrl);
    if (!match) return null;
    const blob = await match.blob();
    if (!blob || blob.size === 0 || !blob.type.startsWith('audio/')) {
      await cache.delete(reqUrl).catch(() => {});
      return null;
    }
    return blob;
  } catch {
    return null;
  }
}

async function writeToCacheStorage(cacheKey: string, blob: Blob): Promise<void> {
  if (typeof caches === 'undefined' || blob.size === 0) return;
  purgeStaleCacheStoragesOnce();
  try {
    const cache = await caches.open(CACHE_STORAGE_NAME);
    const reqUrl = new URL(`/__tts_cache__/${encodeURIComponent(cacheKey)}`, 'https://sound-voyage.local').href;
    await cache.put(
      reqUrl,
      new Response(blob, {
        status: 200,
        headers: { 'Content-Type': blob.type || 'audio/mpeg' },
      })
    );
  } catch {
    // Non-fatal CacheStorage quota or restricted mode error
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

function setCachedBuffer(cacheKey: string, buffer: AudioBuffer) {
  if (audioBufferCache.has(cacheKey)) {
    audioBufferCache.delete(cacheKey);
  } else if (audioBufferCache.size >= MAX_AUDIO_CACHE_ENTRIES) {
    const oldestKey = audioBufferCache.keys().next().value;
    if (oldestKey !== undefined) {
      audioBufferCache.delete(oldestKey);
    }
  }
  audioBufferCache.set(cacheKey, buffer);
}

async function decodeBlobToBuffer(cacheKey: string, blob: Blob): Promise<AudioBuffer | null> {
  const cached = audioBufferCache.get(cacheKey);
  if (cached) {
    audioBufferCache.delete(cacheKey);
    audioBufferCache.set(cacheKey, cached);
    return cached;
  }

  const ctx = getSharedAudioContext();
  if (!ctx || typeof ctx.decodeAudioData !== 'function') {
    return null;
  }

  const existingDecode = inFlightBufferDecodes.get(cacheKey);
  if (existingDecode) {
    return existingDecode;
  }

  const decodePromise = (async (): Promise<AudioBuffer | null> => {
    try {
      const arrayBuf = await blob.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      setCachedBuffer(cacheKey, decoded);
      return decoded;
    } catch {
      return null;
    } finally {
      inFlightBufferDecodes.delete(cacheKey);
    }
  })();

  inFlightBufferDecodes.set(cacheKey, decodePromise);
  return decodePromise;
}

export function stopCurrentTTSPlayback(): void {
  if (activePlayback) {
    const current = activePlayback;
    activePlayback = null;
    try {
      current.stop();
    } catch {
      // Ignore already stopped source
    }
  }
  for (const [id, audio] of activeAudioInstances.entries()) {
    try {
      audio.pause();
    } catch {
      // Ignore pause errors in mock environments
    }
    activeAudioInstances.delete(id);
  }
}

export function clearTTSAudioCache(): void {
  stopCurrentTTSPlayback();
  audioBlobCache.clear();
  audioBufferCache.clear();
  inFlightAudioRequests.clear();
  inFlightBufferDecodes.clear();
  latencyMetrics.length = 0;
  if (typeof caches !== 'undefined') {
    caches.delete(CACHE_STORAGE_NAME).catch(() => {});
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

async function fetchTTSBlobWithStatus(
  text: string,
  isPhoneme: boolean = false,
  contentType?: string,
  signal?: AbortSignal
): Promise<{ blob: Blob; cacheStatus: Exclude<TTSCacheStatus, 'buffer-hit'>; ttsGenerationMs: number; audioLoadMs: number } | null> {
  if (!text?.trim()) return null;

  const cacheKey = buildTTSCacheKey(text, isPhoneme, contentType);
  const loadStart = nowMs();

  const cachedBlob = audioBlobCache.get(cacheKey);
  if (cachedBlob) {
    audioBlobCache.delete(cacheKey);
    audioBlobCache.set(cacheKey, cachedBlob);
    return {
      blob: cachedBlob,
      cacheStatus: 'blob-hit',
      ttsGenerationMs: 0,
      audioLoadMs: Math.max(0, nowMs() - loadStart),
    };
  }

  const persistedBlob = await readFromCacheStorage(cacheKey);
  if (persistedBlob) {
    setCachedBlob(cacheKey, persistedBlob);
    return {
      blob: persistedBlob,
      cacheStatus: 'cache-storage-hit',
      ttsGenerationMs: 0,
      audioLoadMs: Math.max(0, nowMs() - loadStart),
    };
  }

  const existingRequest = inFlightAudioRequests.get(cacheKey);
  if (existingRequest) {
    try {
      const sharedBlob = await existingRequest;
      return {
        blob: sharedBlob,
        cacheStatus: 'network-miss',
        ttsGenerationMs: Math.max(0, nowMs() - loadStart),
        audioLoadMs: Math.max(0, nowMs() - loadStart),
      };
    } catch {
      return null;
    }
  }

  const fetchStart = nowMs();
  const fetchPromise = (async (): Promise<Blob> => {
    const errors: string[] = [];

    try {
      const serverlessBlob = await fetchViaServerlessWithRetry(text, isPhoneme, contentType, signal);
      setCachedBlob(cacheKey, serverlessBlob);
      void writeToCacheStorage(cacheKey, serverlessBlob);
      return serverlessBlob;
    } catch (error) {
      if (error instanceof NonRetryableTTSError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw error;
      }
      const msg = error instanceof Error ? error.message : String(error);
      console.warn('[TTS] Serverless route failed:', msg);
      errors.push(`serverless: ${msg}`);
    }

    if (PROXY_URL) {
      try {
        const proxyBlob = await fetchViaProxy(text, isPhoneme, contentType, signal);
        setCachedBlob(cacheKey, proxyBlob);
        void writeToCacheStorage(cacheKey, proxyBlob);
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
    const elapsed = Math.max(0, nowMs() - fetchStart);
    return {
      blob,
      cacheStatus: 'network-miss',
      ttsGenerationMs: elapsed,
      audioLoadMs: Math.max(0, nowMs() - loadStart),
    };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return null;
    }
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

export async function fetchTTSAudio(text: string, isPhoneme: boolean = false, contentType?: string): Promise<string | null> {
  const res = await fetchTTSBlobWithStatus(text, isPhoneme, contentType);
  if (!res) return null;
  return URL.createObjectURL(res.blob);
}

function combineAbortSignals(externalSignal?: AbortSignal): AbortSignal | undefined {
  const timeoutSignal =
    typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
      ? AbortSignal.timeout(CLIENT_TTS_TIMEOUT_MS)
      : undefined;

  if (!externalSignal) return timeoutSignal;
  if (!timeoutSignal) return externalSignal;
  if ('any' in AbortSignal && typeof (AbortSignal as any).any === 'function') {
    return (AbortSignal as any).any([externalSignal, timeoutSignal]);
  }
  return externalSignal;
}

async function fetchViaServerlessWithRetry(
  text: string,
  isPhoneme: boolean,
  contentType?: string,
  signal?: AbortSignal
): Promise<Blob> {
  try {
    return await fetchViaServerless(text, isPhoneme, contentType, signal);
  } catch (error) {
    if (error instanceof NonRetryableTTSError || (error instanceof Error && error.name === 'AbortError')) {
      throw error;
    }
    if (signal?.aborted) {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    await new Promise((resolve) => setTimeout(resolve, TRANSIENT_RETRY_DELAY_MS));
    return fetchViaServerless(text, isPhoneme, contentType, signal);
  }
}

async function fetchViaServerless(
  text: string,
  isPhoneme: boolean,
  contentType?: string,
  signal?: AbortSignal
): Promise<Blob> {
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
    signal: combineAbortSignals(signal),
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

async function fetchViaProxy(
  text: string,
  isPhoneme: boolean,
  contentType?: string,
  signal?: AbortSignal
): Promise<Blob> {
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
    signal: combineAbortSignals(signal),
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

/**
 * Preloads TTS items into the blob and decoded AudioBuffer caches concurrently without leaking object URLs.
 */
export async function preloadTTSItems(
  items: TTSPreloadItem[],
  options: PreloadTTSOptions = {}
): Promise<void> {
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const decode = options.decode ?? true;
  const signal = options.signal;

  const dedupedMap = new Map<string, TTSPreloadItem>();
  for (const item of items) {
    const trimmed = item?.text?.trim();
    if (!trimmed) continue;
    const key = buildTTSCacheKey(trimmed, Boolean(item.isPhoneme), item.contentType);
    if (!dedupedMap.has(key)) {
      dedupedMap.set(key, {
        text: trimmed,
        isPhoneme: Boolean(item.isPhoneme),
        contentType: item.contentType,
      });
    }
  }

  const queue = Array.from(dedupedMap.entries());
  if (queue.length === 0) return;

  const workerCount = Math.min(concurrency, queue.length);
  let cursor = 0;

  const runWorker = async () => {
    while (cursor < queue.length) {
      if (signal?.aborted) return;
      const idx = cursor++;
      const [cacheKey, item] = queue[idx];

      if (audioBufferCache.has(cacheKey)) {
        continue;
      }

      const fetched = await fetchTTSBlobWithStatus(
        item.text,
        Boolean(item.isPhoneme),
        item.contentType,
        signal
      );
      if (fetched && decode && !signal?.aborted) {
        await decodeBlobToBuffer(cacheKey, fetched.blob);
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
}

/**
 * Preloads TTS audio into the in-memory blob cache without retaining leaked object URLs.
 */
export async function preloadTTSAudio(
  texts: string[],
  isPhoneme: boolean = false,
  contentType?: string
): Promise<void> {
  await preloadTTSItems(
    texts
      .map((t) => t?.trim())
      .filter((t): t is string => Boolean(t))
      .map((text) => ({ text, isPhoneme, contentType })),
    { concurrency: 4, decode: true }
  );
}

async function playAudioBuffer(_cacheKey: string, audioBuffer: AudioBuffer, allowOverlap: boolean): Promise<void> {
  const ctx = getSharedAudioContext();
  if (!ctx) {
    throw new Error('AudioContext unavailable');
  }

  if (!allowOverlap) {
    stopCurrentTTSPlayback();
  }

  if (ctx.state === 'suspended') {
    await ctx.resume();
  }

  const token = ++playbackCounter;
  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(ctx.destination);

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (activePlayback?.token === token) {
        activePlayback = null;
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      resolve();
    };

    if (!allowOverlap) {
      activePlayback = {
        token,
        stop: () => {
          try {
            source.stop();
          } catch {
            // Ignore stop errors if playback already ended
          }
          finish();
        },
      };
    }

    source.onended = finish;
    source.start(0);
  });
}

/**
 * Plays Azure TTS audio and awaits completion.
 * Uses pre-decoded AudioBuffer playback whenever available for sub-50ms click-to-sound,
 * falling back to HTMLAudioElement when Web Audio API is unavailable.
 * Never falls back silently to browser Web Speech synthesis.
 */
export async function playTTSAudio(
  text: string,
  isPhoneme: boolean = false,
  contentType?: string,
  options?: PlayTTSOptions
): Promise<void> {
  if (typeof window === 'undefined' || !text?.trim()) return;

  const clickStartedAt = nowMs();
  const cacheKey = buildTTSCacheKey(text, isPhoneme, contentType);
  const allowOverlap = Boolean(options?.allowOverlap);

  // Fast path: pre-decoded AudioBuffer in memory -> immediate playback without blob/element overhead
  const cachedBuffer = audioBufferCache.get(cacheKey);
  if (cachedBuffer) {
    audioBufferCache.delete(cacheKey);
    audioBufferCache.set(cacheKey, cachedBuffer);
    const playbackPromise = playAudioBuffer(cacheKey, cachedBuffer, allowOverlap);
    recordLatencyMetric({
      cacheKey,
      cacheStatus: 'buffer-hit',
      ttsGenerationMs: 0,
      audioLoadMs: 0,
      audioDecodeMs: 0,
      clickToPlaybackMs: Math.max(0, nowMs() - clickStartedAt),
      timestamp: Date.now(),
    });
    await playbackPromise;
    return;
  }

  const fetched = await fetchTTSBlobWithStatus(text, isPhoneme, contentType);
  if (!fetched) {
    throw new Error('Azure TTS audio generation failed');
  }

  // Try Web Audio API decode & playback when AudioContext is available
  const ctx = getSharedAudioContext();
  if (ctx) {
    const decodeStart = nowMs();
    const decoded = await decodeBlobToBuffer(cacheKey, fetched.blob);
    const audioDecodeMs = Math.max(0, nowMs() - decodeStart);
    if (decoded) {
      const playbackPromise = playAudioBuffer(cacheKey, decoded, allowOverlap);
      recordLatencyMetric({
        cacheKey,
        cacheStatus: fetched.cacheStatus,
        ttsGenerationMs: fetched.ttsGenerationMs,
        audioLoadMs: fetched.audioLoadMs,
        audioDecodeMs,
        clickToPlaybackMs: Math.max(0, nowMs() - clickStartedAt),
        timestamp: Date.now(),
      });
      await playbackPromise;
      return;
    }
  }

  // Fallback to HTMLAudioElement (also used in headless/test environments without AudioContext)
  if (!allowOverlap) {
    stopCurrentTTSPlayback();
  }

  const url = URL.createObjectURL(fetched.blob);
  const audio = new Audio(url);
  audio.volume = 1.0;
  audio.preload = 'auto';

  const instanceId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const token = ++playbackCounter;
  retainAudioInstance(instanceId, audio, url);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      if (settled) return false;
      settled = true;
      if (activePlayback?.token === token) {
        activePlayback = null;
      }
      URL.revokeObjectURL(url);
      activeAudioInstances.delete(instanceId);
      return true;
    };

    if (!allowOverlap) {
      activePlayback = {
        token,
        stop: () => {
          try {
            audio.pause();
          } catch {
            // Ignore pause errors
          }
          if (cleanup()) resolve();
        },
      };
    }

    audio.onended = () => {
      if (cleanup()) resolve();
    };
    audio.onerror = () => {
      console.error('[TTS] Audio element failed to decode or play');
      if (cleanup()) {
        reject(new Error('Azure audio playback failed'));
      }
    };

    const playPromise = Promise.resolve(audio.play());
    recordLatencyMetric({
      cacheKey,
      cacheStatus: fetched.cacheStatus,
      ttsGenerationMs: fetched.ttsGenerationMs,
      audioLoadMs: fetched.audioLoadMs,
      audioDecodeMs: 0,
      clickToPlaybackMs: Math.max(0, nowMs() - clickStartedAt),
      timestamp: Date.now(),
    });

    playPromise.catch((err) => {
      console.error('[TTS] Audio playback rejected:', err);
      if (!cleanup()) return;
      reject(err instanceof Error ? err : new Error('Azure audio playback rejected'));
    });
  });
}
