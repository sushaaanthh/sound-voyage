import { useState, useEffect, useRef } from 'react';
import { fetchTTSAudio } from '@/lib/ttsClient';

export const useAudioCache = (soundsToCache: (string | undefined)[]) => {
  const [audioCache, setAudioCache] = useState<Record<string, HTMLAudioElement>>({});
  const cachedKeysRef = useRef<Set<string>>(new Set());
  const createdUrlsRef = useRef<string[]>([]);
  const audioInstancesRef = useRef<HTMLAudioElement[]>([]);

  const validSounds = (soundsToCache || []).filter((s): s is string => Boolean(s));
  const soundsKey = JSON.stringify(validSounds);

  useEffect(() => {
    let isMounted = true;

    const loadAudio = async () => {
      const newEntries: Record<string, HTMLAudioElement> = {};
      let hasChanges = false;

      for (const sound of validSounds) {
        if (!cachedKeysRef.current.has(sound) && !newEntries[sound]) {
          const url = await fetchTTSAudio(sound);
          if (url) {
            if (!isMounted) {
              URL.revokeObjectURL(url);
              continue;
            }
            const audio = new Audio(url);
            cachedKeysRef.current.add(sound);
            createdUrlsRef.current.push(url);
            audioInstancesRef.current.push(audio);
            newEntries[sound] = audio;
            hasChanges = true;
          }
        }
      }

      if (hasChanges && isMounted) {
        setAudioCache(prev => ({ ...prev, ...newEntries }));
      }
    };

    if (validSounds.length > 0) {
      loadAudio();
    }

    return () => {
      isMounted = false;
    };
  }, [soundsKey]);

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
      console.warn("Audio still loading or failed:", sound);
    }
  };

  return { audioCache, playSound, isReady: Object.keys(audioCache).length > 0 };
};
