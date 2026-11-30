import { PHONEME_AUDIO_MAP } from '@/data/phonemeAudioMap';
import { playTTSAudio } from '@/lib/ttsClient';

export type AudioContentType = 'question' | 'word' | 'phoneme';

export const SOUND_POP_CUE_MAP: Record<string, string> = {
  b: 'Buh',
  c: 'Kuh',
  k: 'Kuh',
  d: 'Duh',
  f: 'Fff',
  g: 'Guh',
  'hard g': 'Guh',
  h: 'Huh',
  j: 'Juh',
  l: 'Lll',
  m: 'Mmm',
  n: 'Nnn',
  p: 'Puh',
  r: 'Ruh',
  s: 'Sss',
  t: 'Tuh',
  w: 'Wuh',
  z: 'Zzz',
  sh: 'Shh',
  th: 'Thh',
  ch: 'Chuh',
  sp: 'Spuh',
  tr: 'Truh',
  cl: 'Kluh',
  pr: 'Pruh',
  fl: 'Fluh',
  bl: 'Bluh',
  sw: 'Swuh',
  pl: 'Pluh',
  cr: 'Kruh',
  fi: 'Fih',
  a: 'Aah',
  ae: 'Aah',
  'short ae': 'Aah',
  i: 'Ih',
  o: 'Aww',
  u: 'Uhh',
  ee: 'Eee',
};

export const MULTI_OR_VOWEL_PHONEMES: Record<string, string> = {
  b: 'buh',
  c: 'kuh',
  k: 'kuh',
  d: 'duh',
  f: 'fff',
  g: 'guh',
  h: 'huh',
  j: 'juh',
  l: 'lll',
  m: 'mmm',
  n: 'nnn',
  p: 'puh',
  r: 'ruh',
  s: 'sss',
  t: 'tuh',
  w: 'wuh',
  z: 'zzz',
  sh: 'shh',
  th: 'thh',
  ch: 'chuh',
  sp: 'spuh',
  tr: 'truh',
  cl: 'kluh',
  pr: 'pruh',
  fl: 'fluh',
  bl: 'bluh',
  sw: 'swuh',
  pl: 'pluh',
  cr: 'kruh',
  fi: 'fih',
  ae: 'aah',
  a: 'aah',
  i: 'ih',
  o: 'aww',
  u: 'uhh',
  ee: 'eee',
};

function normalizeSoundKey(phoneme: string): string {
  return phoneme
    .replace(/\//g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Returns the user-facing pronunciation cue (e.g. "Buh", "Mmm", "Shh") for a target sound.
 */
export function getPronunciationCue(targetSound: string): string {
  const key = normalizeSoundKey(targetSound);
  if (SOUND_POP_CUE_MAP[key]) {
    return SOUND_POP_CUE_MAP[key];
  }
  const stripped = key.replace(/^(hard|short|soft|long)\s+/, '');
  if (SOUND_POP_CUE_MAP[stripped]) {
    return SOUND_POP_CUE_MAP[stripped];
  }
  return key ? key.charAt(0).toUpperCase() + key.slice(1) : '';
}

/**
 * Formats a Sound Pop question into concise, kid-friendly text using a pronunciation cue.
 */
export function formatSoundPopQuestionText(
  levelNum: number,
  currentQuestion: { pronunciationCue?: string; targetSound?: string } | null | undefined,
  targetSound: string,
): string {
  const cue = (
    currentQuestion?.pronunciationCue ||
    getPronunciationCue(currentQuestion?.targetSound || targetSound || '')
  ).toLowerCase();

  if (levelNum === 1) return `Does the word contain the '${cue}' sound?`;
  if (levelNum === 2) return `Do both words contain the '${cue}' sound?`;
  if (levelNum === 3) return `Select the picture with the '${cue}' sound.`;
  if (levelNum === 4) return `Select all pictures with the '${cue}' sound.`;
  if (levelNum === 5) return `Select the word with the '${cue}' sound.`;
  if (levelNum === 6) return `Select all words with the '${cue}' sound.`;
  if (levelNum === 7) return `Select the picture that ends with the '${cue}' sound.`;
  return `Does this word contain the '${cue}' sound?`;
}

/**
 * Returns SSML pronunciation representation for a phoneme or pronunciation cue.
 * Maps single-letter, multi-letter, cluster, and vowel sounds to <sub alias="...">
 * so Azure TTS speaks the sound rather than the alphabet letter name.
 */
export function getSpokenPhonemeSSML(phoneme: string): string {
  const clean = normalizeSoundKey(phoneme).replace(/^(hard|short|soft|long)\s+/, '');
  if (MULTI_OR_VOWEL_PHONEMES[clean]) {
    return `<sub alias="${MULTI_OR_VOWEL_PHONEMES[clean]}">${clean}</sub>`;
  }
  return clean;
}

/**
 * Formats a Sound Pop question (Levels 1–10) into SSML for Azure TTS (en-IN-NeerjaNeural).
 * Adds brief 200ms pauses around the target sound for clarity.
 */
export function formatQuestionForTTS(levelNum: number, currentQuestion: any, targetSound: string): string {
  if (!currentQuestion) return '';

  const rawSound = currentQuestion.targetSound || targetSound || '';
  const soundSsml = getSpokenPhonemeSSML(rawSound);
  const soundPart = `<break time="200ms"/>${soundSsml}<break time="200ms"/>`;

  if (levelNum === 1) {
    return `Does the word contain the ${soundPart} sound?`;
  }
  if (levelNum === 2) {
    return `Do both words contain the ${soundPart} sound?`;
  }
  if (levelNum === 3) {
    return `Select the picture with the ${soundPart} sound.`;
  }
  if (levelNum === 4) {
    return `Select all pictures with the ${soundPart} sound.`;
  }
  if (levelNum === 5) {
    return `Select the word with the ${soundPart} sound.`;
  }
  if (levelNum === 6) {
    return `Select all words with the ${soundPart} sound.`;
  }
  if (levelNum === 7) {
    return `Select the picture that ends with the ${soundPart} sound.`;
  }

  return `Does this word contain the ${soundPart} sound?`;
}

export async function playAzureAudio(text: string, isPhoneme: boolean = false, contentType?: AudioContentType): Promise<void> {
  if (typeof window === 'undefined' || !text) return;

  let resolvedText = text;

  if (text.startsWith('/') && text.endsWith('/')) {
    resolvedText = getSpokenPhonemeSSML(text) || PHONEME_AUDIO_MAP[text] || text;
  }

  await playTTSAudio(resolvedText, isPhoneme, contentType);
}
