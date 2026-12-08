import { useState, useEffect, useRef } from 'react';
import {
  buildTTSCacheKey,
  fetchTTSAudio,
  preloadTTSItems,
  type TTSPreloadItem,
} from '@/lib/ttsClient';

type CacheInput = string | TTSPreloadItem | undefined;

function normalizeItems(inputs: CacheInput[]): TTSPreloadItem[] {
  const result: TTSPreloadItem[] = [];
  for (const item of inputs || []) {
    if (!item) continue;
    if (typeof item === 'string') {
      const trimmed = item.trim();
      if (trimmed) result.push({ text: trimmed, isPhoneme: false });
    } else if (item.text?.trim()) {
      result.push({
        text: item.text.trim(),
        isPhoneme: Boolean(item.isPhoneme),
        contentType: item.contentType,
      });
    }
  }
  return result;
}

export const useAudioCache = (
  soundsToCache: CacheInput[],
  backgroundSoundsToCache: CacheInput[] = []
) => {
  const [audioCache, setAudioCache] = useState<Record<string, HTMLAudioElement>>({});
  const [isReady, setIsReady] = useState(false);
  const cachedKeysRef = useRef<Set<string>>(new Set());
  const createdUrlsRef = useRef<string[]>([]);
  const audioInstancesRef = useRef<HTMLAudioElement[]>([]);

  const primaryItems = normalizeItems(soundsToCache);
  const backgroundItems = normalizeItems(backgroundSoundsToCache);
  const primaryKey = JSON.stringify(primaryItems);
  const backgroundKey = JSON.stringify(backgroundItems);

  useEffect(() => {
    const controller = new AbortController();
    let isMounted = true;

    const loadAudio = async () => {
      if (primaryItems.length > 0) {
        setIsReady(false);
        await preloadTTSItems(primaryItems, {
          concurrency: 4,
          decode: true,
          signal: controller.signal,
        });

        // Keep legacy audioCache map populated for string-only callers
        const newEntries: Record<string, HTMLAudioElement> = {};
        let hasChanges = false;
        for (const item of primaryItems) {
          if (controller.signal.aborted || !isMounted) break;
          const mapKey = item.text;
          const fullKey = buildTTSCacheKey(item.text, Boolean(item.isPhoneme), item.contentType);
          if (!cachedKeysRef.current.has(fullKey) && !newEntries[mapKey]) {
            const url = await fetchTTSAudio(item.text, Boolean(item.isPhoneme), item.contentType);
            if (url) {
              if (!isMounted || controller.signal.aborted) {
                URL.revokeObjectURL(url);
                continue;
              }
              const audio = new Audio(url);
              cachedKeysRef.current.add(fullKey);
              createdUrlsRef.current.push(url);
              audioInstancesRef.current.push(audio);
              newEntries[mapKey] = audio;
              hasChanges = true;
            }
          }
        }
        if (hasChanges && isMounted && !controller.signal.aborted) {
          setAudioCache((prev) => ({ ...prev, ...newEntries }));
        }
        if (isMounted && !controller.signal.aborted) {
          setIsReady(true);
        }
      }

      if (backgroundItems.length > 0 && !controller.signal.aborted && isMounted) {
        await preloadTTSItems(backgroundItems, {
          concurrency: 2,
          decode: true,
          signal: controller.signal,
        });
      }
    };

    if (primaryItems.length > 0 || backgroundItems.length > 0) {
      void loadAudio();
    } else {
      setIsReady(true);
    }

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [primaryKey, backgroundKey]);

  // Revoke object URLs and pause audio elements on unmount to prevent memory leaks
  useEffect(() => {
    return () => {
      for (const audio of audioInstancesRef.current) {
        audio.pause();
        audio.src = '';
      }
      for (const url of createdUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      audioInstancesRef.current = [];
      createdUrlsRef.current = [];
      cachedKeysRef.current.clear();
    };
  }, []);

  const playSound = (sound?: string) => {
    if (!sound) return;
    if (audioCache[sound]) {
      audioCache[sound].currentTime = 0;
      audioCache[sound].play();
    } else {
      console.warn('Audio still loading or failed:', sound);
    }
  };

  return { audioCache, playSound, isReady };
};
