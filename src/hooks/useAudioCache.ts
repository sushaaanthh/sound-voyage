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
      const missingSounds = Array.from(new Set(validSounds)).filter(
        (sound) => !cachedKeysRef.current.has(sound)
      );
      const loaded = await Promise.all(missingSounds.map(async (sound) => {
        const url = await fetchTTSAudio(sound);
        if (!url) return null;
        if (!isMounted) {
          URL.revokeObjectURL(url);
          return null;
        }
        const audio = new Audio(url);
        audio.preload = 'auto';
        audio.load();
        return { sound, audio, url };
      }));

      for (const entry of loaded) {
        if (!entry || newEntries[entry.sound]) continue;
        cachedKeysRef.current.add(entry.sound);
        createdUrlsRef.current.push(entry.url);
        audioInstancesRef.current.push(entry.audio);
        newEntries[entry.sound] = entry.audio;
      }

      if (Object.keys(newEntries).length > 0 && isMounted) {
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
