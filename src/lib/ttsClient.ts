const PROXY_URL = import.meta.env.VITE_TTS_PROXY_URL;
const MAX_AUDIO_CACHE_ENTRIES = 150;
const CLIENT_TTS_TIMEOUT_MS = 12000;

const activeAudioInstances = new Map<string, HTMLAudioElement>();
const audioBlobCache = new Map<string, Blob>();
const inFlightAudioRequests = new Map<string, Promise<Blob>>();

class NonRetryableTTSError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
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

  const cacheKey = `${Boolean(isPhoneme)}|${contentType || ''}|${text.trim()}`;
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
      const serverlessBlob = await fetchViaServerless(text, isPhoneme, contentType);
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
    const errMsg = `Serverless TTS failed with status ${response.status}`;
    if (response.status >= 400 && response.status < 500) {
      throw new NonRetryableTTSError(response.status, errMsg);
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

function stripSSMLForFallback(text: string): string {
  return text
    .replace(/<sub\s+alias="([^"]+)"[^>]*>[^<]*<\/sub>/gi, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function speakWithBrowserFallback(text: string): Promise<boolean> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return false;
  }
  const cleanText = stripSSMLForFallback(text);
  if (!cleanText) return false;

  return new Promise<boolean>((resolve) => {
    try {
      const utterance = new SpeechSynthesisUtterance(cleanText);
      utterance.lang = 'en-IN';
      utterance.rate = 0.85;
      let settled = false;
      const finish = (ok: boolean) => {
        if (!settled) {
          settled = true;
          resolve(ok);
        }
      };
      utterance.onend = () => finish(true);
      utterance.onerror = () => finish(false);
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
      // Safety timeout so callers never hang if speechSynthesis events fail to fire
      setTimeout(() => finish(true), 6000);
    } catch (err) {
      console.warn('[TTS] Browser speechSynthesis fallback failed:', err);
      resolve(false);
    }
  });
}

export interface PlayTTSOptions {
  disableBrowserFallback?: boolean;
}

export async function playTTSAudio(
  text: string,
  isPhoneme: boolean = false,
  contentType?: string,
  options?: PlayTTSOptions
): Promise<void> {
  if (typeof window === 'undefined' || !text) return;

  const url = await fetchTTSAudio(text, isPhoneme, contentType);
  if (!url) {
    if (options?.disableBrowserFallback) {
      throw new Error('Azure TTS audio generation failed');
    }
    console.warn('[TTS] Falling back to browser speech synthesis after TTS fetch failure');
    await speakWithBrowserFallback(text);
    return;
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
        if (options?.disableBrowserFallback) {
          reject(new Error('Azure audio playback failed'));
        } else {
          resolve();
        }
      }
    };

    Promise.resolve(audio.play()).catch(async (err) => {
      console.error('[TTS] Audio playback rejected:', err);
      if (!cleanup()) return;
      if (options?.disableBrowserFallback) {
        reject(err instanceof Error ? err : new Error('Azure audio playback rejected'));
        return;
      }
      await speakWithBrowserFallback(text);
      resolve();
    });
  });
}
