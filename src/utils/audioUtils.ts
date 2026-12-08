import { PHONEME_AUDIO_MAP } from '@/data/phonemeAudioMap';
import { playTTSAudio, type PlayTTSOptions } from '@/lib/ttsClient';

export type AudioContentType = 'question' | 'word' | 'phoneme';

export const SOUND_POP_CUE_MAP: Record<string, string> = {
  b: 'Buh',
  c: 'Ka',
  k: 'Ka',
  d: 'Duh',
  f: 'Fa',
  g: 'Gah',
  'hard g': 'Gah',
  h: 'Huh',
  j: 'Juh',
  l: 'La',
  m: 'Ma',
  n: 'Na',
  p: 'Pa',
  r: 'Rah',
  s: 'Sa',
  t: 'Tah',
  w: 'Waa',
  z: 'Za',
  sh: 'Sha',
  th: 'Tha',
  ch: 'Chaa',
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
  a: 'Aa',
  ae: 'Ae',
  'short ae': 'Ae',
  i: 'Ih',
  o: 'Aww',
  u: 'Uhh',
  ee: 'Eeh',
};

export const MULTI_OR_VOWEL_PHONEMES: Record<string, string> = {
  b: 'buh',
  c: 'ka',
  k: 'ka',
  d: 'duh',
  f: 'fa',
  g: 'gah',
  h: 'huh',
  j: 'juh',
  l: 'la',
  m: 'ma',
  n: 'na',
  p: 'pa',
  r: 'rah',
  s: 'sa',
  t: 'tah',
  w: 'waa',
  z: 'za',
  sh: 'sha',
  th: 'tha',
  ch: 'chaa',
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
  ae: 'ae',
  a: 'aa',
  i: 'ih',
  o: 'aww',
  u: 'uhh',
  ee: 'eeh',
};

/**
 * Context-dependent cue overrides for words whose /a/ or /ae/ vowel depends on the target word
 * (e.g., "aspect" -> "Ae" /æ/, "ant" -> "Aa" /ɑː/).
 */
export const SOUND_POP_WORD_CUE_OVERRIDES: Record<string, Record<string, string>> = {
  aspect: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
  ant: { a: 'Aa', ae: 'Aa', 'short ae': 'Aa' },
  map: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
  cap: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
  rat: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
  hat: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
  rag: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
  rack: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
  pack: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
  damp: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
  mat: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
  bat: { a: 'Ae', ae: 'Ae', 'short ae': 'Ae' },
};

function normalizeSoundKey(phoneme: string): string {
  return phoneme
    .replace(/\//g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Returns the user-facing pronunciation cue (e.g. "Buh", "Ma", "Sha", "Ae", "Aa") for a target sound.
 */
export function getPronunciationCue(targetSound: string, word?: string): string {
  const key = normalizeSoundKey(targetSound);
  if (word) {
    const wordKey = word.trim().toLowerCase();
    const override = SOUND_POP_WORD_CUE_OVERRIDES[wordKey]?.[key];
    if (override) {
      return override;
    }
  }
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
  currentQuestion: { pronunciationCue?: string; targetSound?: string; word?: string; correctAnswer?: string } | null | undefined,
  targetSound: string,
): string {
  const wordContext =
    currentQuestion?.word ||
    (typeof currentQuestion?.correctAnswer === 'string' &&
    !['yes', 'no'].includes(currentQuestion.correctAnswer.trim().toLowerCase())
      ? currentQuestion.correctAnswer
      : undefined);

  const cue = (
    currentQuestion?.pronunciationCue ||
    getPronunciationCue(currentQuestion?.targetSound || targetSound || '', wordContext)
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
 * or <phoneme alphabet="ipa" ...> so Azure TTS speaks the sound rather than the alphabet letter name.
 */
/**
 * Exact IPA phoneme mappings for Azure Neural TTS (<phoneme alphabet="ipa" ph="...">)
 * for standardized pronunciation cues so en-IN-NeerjaNeural speaks each cue accurately
 * (e.g. "ka", "waa", "aa", "pa", "rah", "gah", "sha", "ma", "chaa", "eeh", "ae")
 * rather than misreading respelled text (like "rah" -> "reh" or "gah" -> "guh")
 * or speaking bare unvoiced consonants.
 */
export const SOUND_PILOT_IPA_CUE_MAP: Record<string, string> = {
  ka: 'kɑː',
  waa: 'wɑː',
  aa: 'ɑː',
  pa: 'pɑː',
  rah: 'ɹɑː',
  gah: 'ɡɑː',
  sha: 'ʃɑː',
  ma: 'mɑː',
  chaa: 'tʃɑː',
  eeh: 'iː',
  ae: 'æ',
  tah: 'tɑː',
  tha: 'θɑː',
  fa: 'fɑː',
  la: 'lɑː',
  na: 'nɑː',
  sa: 'sɑː',
  za: 'zɑː',
  va: 'vɑː',
  ay: 'eɪ',
  eh: 'ɛ',
  ih: 'ɪ',
  aww: 'ɒ',
  oh: 'oʊ',
  uhh: 'ʌ',
  oo: 'uː',
  eye: 'aɪ',
};

/**
 * Returns SSML pronunciation representation for a phoneme or pronunciation cue.
 * Uses <phoneme alphabet="ipa" ph="..."> wherever Azure en-IN-NeerjaNeural needs explicit
 * phonetic guidance so spoken audio matches the displayed cue accurately.
 */
export function getSpokenPhonemeSSML(phoneme: string, word?: string): string {
  const key = normalizeSoundKey(phoneme);
  const clean = key.replace(/^(hard|short|soft|long)\s+/, '');

  if (word) {
    const wordOverride = SOUND_POP_WORD_CUE_OVERRIDES[word.trim().toLowerCase()]?.[key];
    if (wordOverride) {
      const lowerOverride = wordOverride.toLowerCase();
      const overrideIpa = SOUND_PILOT_IPA_CUE_MAP[lowerOverride];
      if (overrideIpa) {
        return `<phoneme alphabet="ipa" ph="${overrideIpa}">${lowerOverride}</phoneme>`;
      }
      return `<sub alias="${lowerOverride}">${clean}</sub>`;
    }
  }

  const cue = (MULTI_OR_VOWEL_PHONEMES[clean] || clean).toLowerCase();
  const ipa = SOUND_PILOT_IPA_CUE_MAP[cue];
  if (ipa) {
    return `<phoneme alphabet="ipa" ph="${ipa}">${cue}</phoneme>`;
  }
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
  const wordContext =
    currentQuestion.word ||
    (typeof currentQuestion.correctAnswer === 'string' &&
    !['yes', 'no'].includes(currentQuestion.correctAnswer.trim().toLowerCase())
      ? currentQuestion.correctAnswer
      : undefined);
  const soundSsml = getSpokenPhonemeSSML(rawSound, wordContext);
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
 * Sound Pilot pronunciation-cue mappings for target phonetic sounds.
 * Maps visible notation keys to readable, child-friendly Azure TTS cues
 * (never alphabet letter names, no extra vowels on continuous consonants).
 */
export const SOUND_PILOT_CUE_MAP: Record<string, string> = {
  b: 'Buh',
  c: 'Ka',
  k: 'Ka',
  d: 'Duh',
  f: 'Fa',
  g: 'Gah',
  'hard g': 'Gah',
  h: 'Huh',
  j: 'Juh',
  l: 'La',
  m: 'Ma',
  n: 'Na',
  p: 'Pa',
  r: 'Rah',
  s: 'Sa',
  t: 'Tah',
  w: 'Waa',
  z: 'Za',
  sh: 'Sha',
  th: 'Tha',
  ch: 'Chaa',
  a: 'Aa',
  ae: 'Ae',
  ai: 'Ay',
  'aɪ': 'Eye',
  e: 'Eh',
  ee: 'Eeh',
  'iː': 'Eeh',
  i: 'Ih',
  'ɪ': 'Ih',
  o: 'Aww',
  'oʊ': 'Oh',
  'eɪ': 'Ay',
  u: 'Uhh',
  ue: 'Oo',
};

/**
 * Word-specific pronunciation cue overrides for Sound Pilot where a single
 * target sound (e.g. /a/, /o/, /u/, /e/) corresponds to a distinct vowel sound in that word.
 */
export const SOUND_PILOT_WORD_CUE_OVERRIDES: Record<string, Record<string, string>> = {
  // /a/ context-dependent vowel cues: "aspect" and /æ/ words -> "Ae"; "ant" and open-a words -> "Aa"
  aspect: { a: 'Ae', ae: 'Ae' },
  splash: { a: 'Ae' },
  brash: { a: 'Ae' },
  ambit: { a: 'Ae' },
  clamp: { a: 'Ae' },
  shampoo: { a: 'Ae' },
  arrow: { a: 'Ae' },
  smack: { a: 'Ae' },
  ran: { a: 'Ae' },
  actor: { a: 'Ae' },
  dragon: { a: 'Ae' },
  ample: { a: 'Ae' },
  spanner: { a: 'Ae' },
  antler: { a: 'Ae' },
  stand: { a: 'Ae' },
  plan: { a: 'Ae' },
  brand: { a: 'Ae' },
  tackle: { a: 'Ae' },
  ant: { a: 'Aa' },
  yoga: { a: 'Aa' },
  pizza: { a: 'Aa' },
  // /ae/ silent-e word -> "Ay"
  plane: { ae: 'Ay' },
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
 * Word-specific spoken text overrides for Sound Pilot so Azure Neural TTS pronounces
 * loanwords with their intended /eɪ/ ending while preserving displayed uppercase spelling.
 */
export const SOUND_PILOT_WORD_SPOKEN_OVERRIDES: Record<string, string> = {
  cafe: 'café',
  resume: 'résumé',
  cliche: 'cliché',
};

export function getSoundPilotSpokenWord(word: string): string {
  const key = word.trim().toLowerCase();
  return SOUND_PILOT_WORD_SPOKEN_OVERRIDES[key] || key;
}

/**
 * Resolves the child-friendly spoken pronunciation cue for a Sound Pilot target sound and word.
 */
export function getSoundPilotPronunciationCue(targetSound: string, word?: string): string {
  const key = normalizeSoundKey(targetSound);
  if (word) {
    const wordKey = word.trim().toLowerCase();
    const override = SOUND_PILOT_WORD_CUE_OVERRIDES[wordKey]?.[key];
    if (override) {
      return override;
    }
  }
  if (SOUND_PILOT_CUE_MAP[key]) {
    return SOUND_PILOT_CUE_MAP[key];
  }
  return getPronunciationCue(targetSound, word);
}

/**
 * Formats the visible Sound Pilot question text using the simple readable pronunciation cue.
 */
export function formatSoundPilotVisibleQuestion(cueOrNotation: string, word?: string): string {
  const trimmed = cueOrNotation.trim();
  const cue = trimmed.startsWith('/') && trimmed.endsWith('/')
    ? getSoundPilotPronunciationCue(trimmed, word)
    : trimmed;
  return `Where do you hear the '${cue.toLowerCase()}' sound?`;
}

/**
 * Formats the spoken Azure TTS text for Sound Pilot using the readable pronunciation cue
 * so Azure speaks naturally without IPA symbols, letter names, or redundant word repetition.
 */
export function formatSoundPilotSpokenQuestion(spokenPronunciationCue: string, _word?: string): string {
  const cue = spokenPronunciationCue.trim().toLowerCase();
  return `Where do you hear the ${cue} sound?`;
}

/**
 * Formats Sound Pilot question audio as Azure SSML with <phoneme alphabet="ipa" ph="...">
 * and brief 120ms pauses around the cue so en-IN-NeerjaNeural articulates each sound cleanly.
 */
export function formatSoundPilotTTSSSML(spokenPronunciationCue: string): string {
  const cue = spokenPronunciationCue.trim().toLowerCase();
  const ipa = SOUND_PILOT_IPA_CUE_MAP[cue];
  if (ipa) {
    return `Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="${ipa}">${cue}</phoneme><break time="120ms"/> sound?`;
  }
  return `Where do you hear the ${cue} sound?`;
}
