import { PHONEME_AUDIO_MAP } from '@/data/phonemeAudioMap';
import { playTTSAudio, type PlayTTSOptions } from '@/lib/ttsClient';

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
  vi: 'vee',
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

export async function playAzureAudio(
  text: string,
  isPhoneme: boolean = false,
  contentType?: AudioContentType,
  options?: PlayTTSOptions
): Promise<void> {
  if (typeof window === 'undefined' || !text) return;

  let resolvedText = text;

  if (text.startsWith('/') && text.endsWith('/')) {
    resolvedText = getSpokenPhonemeSSML(text) || PHONEME_AUDIO_MAP[text] || text;
  }

  await playTTSAudio(resolvedText, isPhoneme, contentType, options);
}

/**
 * Position Pilot pronunciation-cue mappings for target phonetic sounds.
 * Maps visible notation keys to readable, child-friendly Azure TTS cues
 * (never alphabet letter names, no extra vowels on continuous consonants).
 */
export const POSITION_PILOT_CUE_MAP: Record<string, string> = {
  b: 'Buh',
  d: 'Duh',
  f: 'Fff',
  l: 'Lll',
  m: 'Mmm',
  n: 'Nnn',
  p: 'Puh',
  r: 'Ruh',
  s: 'Sss',
  sh: 'Shh',
  th: 'Thh',
  ch: 'Chuh',
  a: 'Aah',
  ae: 'Ay',
  ai: 'Ay',
  'aɪ': 'Eye',
  e: 'Eh',
  ee: 'Eee',
  'iː': 'Eee',
  i: 'Ih',
  'ɪ': 'Ih',
  o: 'Aww',
  'oʊ': 'Oh',
  'eɪ': 'Ay',
  u: 'Uhh',
  ue: 'Oo',
};

/**
 * Word-specific pronunciation cue overrides for Position Pilot where a single
 * visible notation (e.g. /o/, /u/, /e/) corresponds to a distinct vowel sound in that word.
 */
export const POSITION_PILOT_WORD_CUE_OVERRIDES: Record<string, Record<string, string>> = {
  // /o/ long-o (/oʊ/) words -> "Oh" (while short-o words remain "Aww")
  over: { o: 'Oh' },
  open: { o: 'Oh' },
  cold: { o: 'Oh' },
  boat: { o: 'Oh' },
  soap: { o: 'Oh' },
  go: { o: 'Oh' },
  no: { o: 'Oh' },
  potato: { o: 'Oh' },
  hippo: { o: 'Oh' },
  hero: { o: 'Oh' },
  // /u/ long-oo (/uː/) words -> "Oo" (while short-u words remain "Uhh")
  tofu: { u: 'Oo' },
  kungfu: { u: 'Oo' },
  flu: { u: 'Oo' },
  crew: { u: 'Oo' },
  // /e/ words with final accented /eɪ/ -> "Ay" (while short-e words remain "Eh")
  cafe: { e: 'Ay' },
  resume: { e: 'Ay' },
  cliche: { e: 'Ay' },
};

/**
 * Resolves the child-friendly spoken pronunciation cue for a Position Pilot target sound and word.
 */
export function getPositionPilotPronunciationCue(targetSound: string, word?: string): string {
  const key = normalizeSoundKey(targetSound);
  if (word) {
    const wordKey = word.trim().toLowerCase();
    const override = POSITION_PILOT_WORD_CUE_OVERRIDES[wordKey]?.[key];
    if (override) {
      return override;
    }
  }
  if (POSITION_PILOT_CUE_MAP[key]) {
    return POSITION_PILOT_CUE_MAP[key];
  }
  return getPronunciationCue(targetSound);
}

/**
 * Formats the visible Position Pilot question text using phonetic notation.
 */
export function formatPositionPilotVisibleQuestion(visiblePhoneticNotation: string, _word?: string): string {
  const trimmed = visiblePhoneticNotation.trim();
  const notation = trimmed.startsWith('/') && trimmed.endsWith('/') ? trimmed : `/${trimmed}/`;
  return `Where do you hear the ${notation} sound?`;
}

/**
 * Formats the spoken Azure TTS text for Position Pilot using the readable pronunciation cue
 * so Azure speaks naturally without IPA symbols, letter names, or redundant word repetition.
 */
export function formatPositionPilotSpokenQuestion(spokenPronunciationCue: string, _word?: string): string {
  const cue = spokenPronunciationCue.trim().toLowerCase();
  return `Where do you hear the ${cue} sound?`;
}

/**
 * Exact IPA phoneme mappings for Azure Neural TTS (<phoneme alphabet="ipa" ph="...">)
 * for fricatives, affricates, continuants, and vowels in Position Pilot so en-IN-NeerjaNeural
 * never mispronounces respelled cues like "shh" or "chuh".
 * Stops (/d/, /b/, /p/, /r/) retain their established readable cues ("duh", "buh", "puh", "ruh").
 */
export const POSITION_PILOT_IPA_CUE_MAP: Record<string, string> = {
  shh: 'ʃ',
  chuh: 'tʃ',
  thh: 'θ',
  fff: 'f',
  lll: 'l',
  mmm: 'm',
  nnn: 'n',
  sss: 's',
  aah: 'æ',
  ay: 'eɪ',
  eh: 'ɛ',
  eee: 'iː',
  ih: 'ɪ',
  aww: 'ɒ',
  oh: 'oʊ',
  uhh: 'ʌ',
  oo: 'uː',
  eye: 'aɪ',
};

/**
 * Formats Position Pilot question audio as Azure SSML with <phoneme alphabet="ipa" ph="...">
 * for ambiguous digraphs/fricatives/affricates/vowels, and readable cues for stops.
 */
export function formatPositionPilotTTSSSML(spokenPronunciationCue: string): string {
  const cue = spokenPronunciationCue.trim().toLowerCase();
  const ipa = POSITION_PILOT_IPA_CUE_MAP[cue];
  if (ipa) {
    return `Where do you hear the <phoneme alphabet="ipa" ph="${ipa}">${cue}</phoneme> sound?`;
  }
  return `Where do you hear the ${cue} sound?`;
}
