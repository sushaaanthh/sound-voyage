export interface SorterWord {
  word: string;
  parts: string[];
  type: 'phonemes' | 'syllables';
  soundsCount: number;
}

export interface SorterLevel {
  level: number;
  instruction: string;
  description: string;
  words: SorterWord[];
}

/**
 * Maps IPA phoneme tiles (Levels 1-6) to their exact IPA value for Azure SSML
 * <phoneme alphabet="ipa" ph="..."> without adding artificial vowels to consonants.
 */
export const SOUND_SORTER_IPA_MAP: Record<string, string> = {
  '/p/': 'pɑː',
  '/b/': 'b',
  '/t/': 't',
  '/d/': 'd',
  '/k/': 'kɑː',
  '/g/': 'ɡɑː',
  '/ɡ/': 'ɡɑː',
  '/f/': 'f',
  '/v/': 'v',
  '/s/': 's',
  '/z/': 'z',
  '/h/': 'h',
  '/m/': 'mɑː',
  '/n/': 'n',
  '/ŋ/': 'ŋ',
  '/l/': 'l',
  '/r/': 'ɹɑː',
  '/w/': 'wɑː',
  '/j/': 'j',
  '/y/': 'j',
  '/dʒ/': 'dʒ',
  '/ʃ/': 'ʃɑː',
  '/tʃ/': 'tʃɑː',
  '/θ/': 'θ',
  '/ð/': 'ð',
  '/ɪ/': 'ɪ',
  '/ɛ/': 'ɛ',
  '/æ/': 'æ',
  '/ɒ/': 'ɒ',
  '/ʌ/': 'ʌ',
  '/ʊ/': 'ʊ',
  '/ə/': 'ə',
  '/iː/': 'iː',
  '/uː/': 'uː',
  '/ɑː/': 'ɑː',
  '/ɔː/': 'ɔː',
  '/aɪ/': 'aɪ',
  '/eɪ/': 'eɪ',
  '/aʊ/': 'aʊ',
  '/oʊ/': 'oʊ',
  '/ɔɪ/': 'ɔɪ',
};

const SOUND_SORTER_IPA_FALLBACK_CUE_MAP: Record<string, string> = {
  '/p/': 'pa',
  '/k/': 'ka',
  '/g/': 'gah',
  '/ɡ/': 'gah',
  '/m/': 'ma',
  '/r/': 'rah',
  '/w/': 'waa',
  '/ʃ/': 'sha',
  '/tʃ/': 'chaa',
  '/iː/': 'eeh',
  '/æ/': 'ae',
  '/ɑː/': 'aa',
};

/**
 * Simple, readable learner-facing cues for Sound Sorter tiles (no complicated IPA notation in UI).
 */
export const SOUND_SORTER_DISPLAY_CUE_MAP: Record<string, string> = {
  '/p/': 'Pa',
  '/b/': 'Buh',
  '/t/': 'Tuh',
  '/d/': 'Duh',
  '/k/': 'Ka',
  '/g/': 'Gah',
  '/ɡ/': 'Gah',
  '/f/': 'Fa',
  '/v/': 'Va',
  '/s/': 'Sa',
  '/z/': 'Za',
  '/h/': 'Huh',
  '/m/': 'Ma',
  '/n/': 'Na',
  '/ŋ/': 'Ng',
  '/l/': 'La',
  '/r/': 'Rah',
  '/w/': 'Waa',
  '/j/': 'Ya',
  '/y/': 'Ya',
  '/dʒ/': 'Juh',
  '/ʃ/': 'Sha',
  '/tʃ/': 'Chaa',
  '/θ/': 'Tha',
  '/ð/': 'Dha',
  '/ɪ/': 'Ih',
  '/ɛ/': 'Eh',
  '/æ/': 'Ae',
  '/ɒ/': 'Aww',
  '/ʌ/': 'Uhh',
  '/ʊ/': 'Uu',
  '/ə/': 'Uh',
  '/iː/': 'Eeh',
  '/uː/': 'Oo',
  '/ɑː/': 'Aa',
  '/ɔː/': 'Aww',
  '/aɪ/': 'Eye',
  '/eɪ/': 'Ay',
  '/aʊ/': 'Ow',
  '/oʊ/': 'Oh',
  '/ɔɪ/': 'Oy',
};

/**
 * Returns the simple, readable cue displayed to learners on a Sound Sorter tile.
 */
export function getSoundSorterDisplayCue(part: string, type: 'phonemes' | 'syllables' = 'phonemes'): string {
  const trimmed = part.trim().toLowerCase();
  if (type === 'phonemes' || trimmed.startsWith('/')) {
    return SOUND_SORTER_DISPLAY_CUE_MAP[trimmed] || trimmed.replace(/\//g, '');
  }
  return trimmed;
}

/**
 * Maps single-vowel or potentially ambiguous syllables (Levels 7-10)
 * to Azure IPA SSML so they are spoken naturally rather than as letter names.
 */
export const SOUND_SORTER_SYLLABLE_IPA_MAP: Record<string, string> = {
  a: 'ə',
  e: 'ɪ',
  i: 'ɪ',
  o: 'oʊ',
  u: 'juː',
  y: 'i',
  tion: 'ʃən',
  sion: 'ʒən',
  cian: 'ʃən',
  ble: 'bəl',
  ty: 'ti',
  ry: 'ɹi',
  ly: 'li',
  ny: 'ni',
  al: 'æl',
  an: 'æn',
  ba: 'bə',
  bet: 'bɛt',
  bi: 'baɪ',
  ca: 'kə',
  ce: 'sɛ',
  ci: 'sɪ',
  cle: 'kəl',
  com: 'kəm',
  cu: 'kjʊ',
  cy: 'sɪ',
  der: 'dər',
  dow: 'doʊ',
  er: 'ər',
  fe: 'fɪ',
  fi: 'fɪ',
  for: 'fɔːr',
  ful: 'fʊl',
  ga: 'ɡeɪ',
  gar: 'ɡɑːr',
  gi: 'dʒɪ',
  hap: 'hæp',
  in: 'ɪn',
  ker: 'kər',
  kin: 'kɪn',
  kit: 'kɪt',
  la: 'leɪ',
  lar: 'lɑːr',
  le: 'lɛ',
  li: 'lɪ',
  lo: 'lɒ',
  ma: 'mɑː',
  mal: 'məl',
  mar: 'mɑːr',
  mel: 'mɛl',
  mi: 'mɪ',
  mo: 'mə',
  mor: 'mɒr',
  mu: 'mjʊ',
  na: 'nɑː',
  ni: 'nɪ',
  o_long: 'oʊ',
  on: 'ɒn',
  pa: 'peɪ',
  per: 'pər',
  pha: 'fə',
  pho: 'foʊ',
  pi: 'pɪ',
  pil: 'pɪl',
  po: 'poʊ',
  pro: 'pɹə',
  pu: 'pjuː',
  ra: 'ɹeɪ',
  re: 'ɹɪ',
  ro: 'ɹoʊ',
  row: 'ɹoʊ',
  si: 'zɪ',
  su: 'suː',
  ta: 'teɪ',
  te: 'tɛ',
  ten: 'tən',
  ter: 'tər',
  ti: 'tɪ',
  to: 'tə',
  tor: 'tər',
  tri: 'tɹɪ',
  ture: 'tʃər',
  ven: 'vɛn',
  vo: 'voʊ',
  wa: 'wɔː',
  won: 'wʌn',
};

/**
 * Formats a Sound Sorter tile (phoneme or syllable) into the exact text/SSML
 * sent to Azure Neural TTS (en-IN-NeerjaNeural).
 */
export function formatSoundSorterPartForTTS(
  part: string,
  type: 'phonemes' | 'syllables'
): string {
  const trimmed = part.trim().toLowerCase();
  if (type === 'phonemes') {
    const ipa = SOUND_SORTER_IPA_MAP[trimmed];
    if (ipa) {
      const fallback = SOUND_SORTER_IPA_FALLBACK_CUE_MAP[trimmed] ||
        ipa.replace(/[^a-zA-Z]/g, '') || 'sound';
      return `<phoneme alphabet="ipa" ph="${ipa}">${fallback}</phoneme>`;
    }
    return trimmed.replace(/\//g, '');
  }

  const syllableIpa = SOUND_SORTER_SYLLABLE_IPA_MAP[trimmed];
  if (syllableIpa) {
    return `<phoneme alphabet="ipa" ph="${syllableIpa}">${trimmed}</phoneme>`;
  }
  return trimmed;
}

const CONFUSABLE_PHONEME_GROUPS: string[][] = [
  ['/p/', '/b/'],
  ['/t/', '/d/'],
  ['/k/', '/g/', '/ɡ/'],
  ['/f/', '/v/', '/θ/'],
  ['/s/', '/z/', '/ʃ/'],
  ['/ʃ/', '/tʃ/', '/dʒ/'],
  ['/m/', '/n/', '/ŋ/'],
  ['/l/', '/r/'],
  ['/w/', '/v/'],
  ['/æ/', '/ɛ/', '/ʌ/', '/ɑː/'],
  ['/ɪ/', '/iː/', '/ɛ/'],
  ['/ɒ/', '/ɔː/', '/ʌ/', '/ɑː/'],
  ['/ʊ/', '/uː/'],
];

const CONFUSABLE_SYLLABLE_GROUPS: string[][] = [
  ['tion', 'sion', 'cian'],
  ['ty', 'ti', 'te'],
  ['si', 'ci'],
  ['a', 'e', 'i'],
  ['ma', 'na'],
  ['la', 'ra'],
  ['pa', 'ba'],
  ['ta', 'da'],
  ['ter', 'der', 'per', 'ker'],
  ['in', 'im'],
  ['on', 'an'],
  ['to', 'do'],
];

function isConfusable(candidate: string, existing: string[], groups: string[][]): boolean {
  const c = candidate.trim().toLowerCase();
  for (const item of existing) {
    const e = item.trim().toLowerCase();
    if (c === e) return true;
    for (const group of groups) {
      if (group.includes(c) && group.includes(e)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Selects a clearly distinguishable distractor tile for a Sound Sorter question,
 * avoiding options that sound nearly identical or share confusable phonetic traits.
 */
export function pickDistinctSoundSorterDistractor(
  question: SorterWord,
  allPartsPool: string[]
): string | null {
  const existing = question.parts.map((p) => p.trim().toLowerCase());
  const isSyllable = question.type === 'syllables';

  const candidates = allPartsPool.filter((part) => {
    const p = part.trim().toLowerCase();
    if (isSyllable) {
      if (p.startsWith('/')) return false;
      // Avoid single-letter syllable distractors that can sound ambiguous in isolation
      if (p.length < 2) return false;
      return !isConfusable(p, existing, CONFUSABLE_SYLLABLE_GROUPS);
    }
    if (!p.startsWith('/')) return false;
    return !isConfusable(p, existing, CONFUSABLE_PHONEME_GROUPS);
  });

  if (candidates.length > 0) {
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  const fallbackPool = allPartsPool.filter((part) => {
    const p = part.trim().toLowerCase();
    return (isSyllable ? !p.startsWith('/') : p.startsWith('/')) && !existing.includes(p);
  });
  if (fallbackPool.length === 0) return null;
  return fallbackPool[Math.floor(Math.random() * fallbackPool.length)];
}

export const soundSorterLevelData: SorterLevel[] = [
  {
    level: 1,
    instruction: "Build the word with sounds.",
    description: "Listen to each sound, then put them in order.",
    words: [
      { word: "ON", parts: ["/ɒ/", "/n/"], type: "phonemes", soundsCount: 2 },
      { word: "IT", parts: ["/ɪ/", "/t/"], type: "phonemes", soundsCount: 2 },
      { word: "IS", parts: ["/ɪ/", "/z/"], type: "phonemes", soundsCount: 2 },
      { word: "AT", parts: ["/æ/", "/t/"], type: "phonemes", soundsCount: 2 },
      { word: "BE", parts: ["/b/", "/iː/"], type: "phonemes", soundsCount: 2 },
      { word: "SO", parts: ["/s/", "/oʊ/"], type: "phonemes", soundsCount: 2 },
      { word: "US", parts: ["/ʌ/", "/s/"], type: "phonemes", soundsCount: 2 },
      { word: "OR", parts: ["/ɔː/", "/r/"], type: "phonemes", soundsCount: 2 },
      { word: "IF", parts: ["/ɪ/", "/f/"], type: "phonemes", soundsCount: 2 },
      { word: "IN", parts: ["/ɪ/", "/n/"], type: "phonemes", soundsCount: 2 },
      { word: "WE", parts: ["/w/", "/iː/"], type: "phonemes", soundsCount: 2 },
      { word: "TO", parts: ["/t/", "/uː/"], type: "phonemes", soundsCount: 2 },
      { word: "SHOE", parts: ["/ʃ/", "/uː/"], type: "phonemes", soundsCount: 2 },
      { word: "ME", parts: ["/m/", "/iː/"], type: "phonemes", soundsCount: 2 },
      { word: "GO", parts: ["/ɡ/", "/oʊ/"], type: "phonemes", soundsCount: 2 }
    ]
  },
  {
    level: 2,
    instruction: "Build the word with sounds.",
    description: "Listen to each sound, then put them in order.",
    words: [
      { word: "TAP", parts: ["/t/", "/æ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "CAP", parts: ["/k/", "/æ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "BIN", parts: ["/b/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "FUN", parts: ["/f/", "/ʌ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "SIP", parts: ["/s/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "DIM", parts: ["/d/", "/ɪ/", "/m/"], type: "phonemes", soundsCount: 3 },
      { word: "PIN", parts: ["/p/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "DOT", parts: ["/d/", "/ɒ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "FIN", parts: ["/f/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "RIB", parts: ["/r/", "/ɪ/", "/b/"], type: "phonemes", soundsCount: 3 },
      { word: "CUB", parts: ["/k/", "/ʌ/", "/b/"], type: "phonemes", soundsCount: 3 },
      { word: "POT", parts: ["/p/", "/ɒ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "CAB", parts: ["/k/", "/æ/", "/b/"], type: "phonemes", soundsCount: 3 },
      { word: "BAR", parts: ["/b/", "/ɑː/", "/r/"], type: "phonemes", soundsCount: 3 },
      { word: "MAP", parts: ["/m/", "/æ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "NAP", parts: ["/n/", "/æ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "SIT", parts: ["/s/", "/ɪ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "CAN", parts: ["/k/", "/æ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "GAP", parts: ["/ɡ/", "/æ/", "/p/"], type: "phonemes", soundsCount: 3 }
    ]
  },
  {
    level: 3,
    instruction: "Build the word with sounds.",
    description: "Listen to each sound, then put them in order.",
    words: [
      { word: "SHOE", parts: ["/ʃ/", "/uː/"], type: "phonemes", soundsCount: 2 },
      { word: "BITE", parts: ["/b/", "/aɪ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "SAFE", parts: ["/s/", "/eɪ/", "/f/"], type: "phonemes", soundsCount: 3 },
      { word: "CUT", parts: ["/k/", "/ʌ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "MOP", parts: ["/m/", "/ɒ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "RUB", parts: ["/r/", "/ʌ/", "/b/"], type: "phonemes", soundsCount: 3 },
      { word: "MOON", parts: ["/m/", "/uː/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "CALL", parts: ["/k/", "/ɔː/", "/l/"], type: "phonemes", soundsCount: 3 },
      { word: "FILL", parts: ["/f/", "/ɪ/", "/l/"], type: "phonemes", soundsCount: 3 },
      { word: "THIN", parts: ["/θ/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "SHIP", parts: ["/ʃ/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "DIP", parts: ["/d/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "RID", parts: ["/r/", "/ɪ/", "/d/"], type: "phonemes", soundsCount: 3 },
      { word: "INCH", parts: ["/ɪ/", "/n/", "/tʃ/"], type: "phonemes", soundsCount: 3 },
      { word: "FISH", parts: ["/f/", "/ɪ/", "/ʃ/"], type: "phonemes", soundsCount: 3 },
      { word: "OWL", parts: ["/aʊ/", "/l/"], type: "phonemes", soundsCount: 2 },
      { word: "FAR", parts: ["/f/", "/ɑː/", "/r/"], type: "phonemes", soundsCount: 3 },
      { word: "VAN", parts: ["/v/", "/æ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "CHIN", parts: ["/tʃ/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "GONE", parts: ["/ɡ/", "/ɒ/", "/n/"], type: "phonemes", soundsCount: 3 }
    ]
  },
  {
    level: 4,
    instruction: "Build the word with sounds.",
    description: "Listen to each sound, then put them in order.",
    words: [
      { word: "SLIP", parts: ["/s/", "/l/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "CRIB", parts: ["/k/", "/r/", "/ɪ/", "/b/"], type: "phonemes", soundsCount: 4 },
      { word: "SHOP", parts: ["/ʃ/", "/ɒ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "SAND", parts: ["/s/", "/æ/", "/n/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "FLOP", parts: ["/f/", "/l/", "/ɒ/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "TASK", parts: ["/t/", "/æ/", "/s/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "DUST", parts: ["/d/", "/ʌ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "MARK", parts: ["/m/", "/ɑː/", "/r/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "KITE", parts: ["/k/", "/aɪ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "CAMP", parts: ["/k/", "/æ/", "/m/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "FLAP", parts: ["/f/", "/l/", "/æ/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "TRIP", parts: ["/t/", "/r/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "SPOON", parts: ["/s/", "/p/", "/uː/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "CRAB", parts: ["/k/", "/r/", "/æ/", "/b/"], type: "phonemes", soundsCount: 4 },
      { word: "FLAG", parts: ["/f/", "/l/", "/æ/", "/ɡ/"], type: "phonemes", soundsCount: 4 },
      { word: "WHEN", parts: ["/w/", "/ɛ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "GANG", parts: ["/ɡ/", "/æ/", "/ŋ/"], type: "phonemes", soundsCount: 3 },
      { word: "BLUE", parts: ["/b/", "/l/", "/uː/"], type: "phonemes", soundsCount: 3 },
      { word: "CHAT", parts: ["/tʃ/", "/æ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "SPEED", parts: ["/s/", "/p/", "/iː/", "/d/"], type: "phonemes", soundsCount: 4 }
    ]
  },
  {
    level: 5,
    instruction: "Build the word with sounds.",
    description: "Listen to each sound, then put them in order.",
    words: [
      { word: "DESK", parts: ["/d/", "/ɛ/", "/s/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "PLAIN", parts: ["/p/", "/l/", "/eɪ/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "SWIM", parts: ["/s/", "/w/", "/ɪ/", "/m/"], type: "phonemes", soundsCount: 4 },
      { word: "PLUS", parts: ["/p/", "/l/", "/ʌ/", "/s/"], type: "phonemes", soundsCount: 4 },
      { word: "KING", parts: ["/k/", "/ɪ/", "/ŋ/"], type: "phonemes", soundsCount: 3 },
      { word: "WASTE", parts: ["/w/", "/eɪ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "CHEST", parts: ["/tʃ/", "/ɛ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "MILD", parts: ["/m/", "/aɪ/", "/l/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "BLANK", parts: ["/b/", "/l/", "/æ/", "/ŋ/", "/k/"], type: "phonemes", soundsCount: 5 },
      { word: "BELT", parts: ["/b/", "/ɛ/", "/l/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "NEST", parts: ["/n/", "/ɛ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "RANG", parts: ["/r/", "/æ/", "/ŋ/"], type: "phonemes", soundsCount: 3 },
      { word: "BOLD", parts: ["/b/", "/oʊ/", "/l/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "TRUCK", parts: ["/t/", "/r/", "/ʌ/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "MUST", parts: ["/m/", "/ʌ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "DRIVE", parts: ["/d/", "/r/", "/aɪ/", "/v/"], type: "phonemes", soundsCount: 4 },
      { word: "CHILD", parts: ["/tʃ/", "/aɪ/", "/l/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "LAMP", parts: ["/l/", "/æ/", "/m/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "JUMP", parts: ["/dʒ/", "/ʌ/", "/m/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "HAND", parts: ["/h/", "/æ/", "/n/", "/d/"], type: "phonemes", soundsCount: 4 }
    ]
  },
  {
    level: 6,
    instruction: "Build the word with sounds.",
    description: "Listen to each sound, then put them in order.",
    words: [
      { word: "DRINK", parts: ["/d/", "/r/", "/ɪ/", "/ŋ/", "/k/"], type: "phonemes", soundsCount: 5 },
      { word: "MARCH", parts: ["/m/", "/ɑː/", "/r/", "/tʃ/"], type: "phonemes", soundsCount: 4 },
      { word: "SCARF", parts: ["/s/", "/k/", "/ɑː/", "/r/", "/f/"], type: "phonemes", soundsCount: 5 },
      { word: "TWIST", parts: ["/t/", "/w/", "/ɪ/", "/s/", "/t/"], type: "phonemes", soundsCount: 5 },
      { word: "PLANT", parts: ["/p/", "/l/", "/æ/", "/n/", "/t/"], type: "phonemes", soundsCount: 5 },
      { word: "STAMP", parts: ["/s/", "/t/", "/æ/", "/m/", "/p/"], type: "phonemes", soundsCount: 5 },
      { word: "FLING", parts: ["/f/", "/l/", "/ɪ/", "/ŋ/"], type: "phonemes", soundsCount: 4 },
      { word: "TOSS", parts: ["/t/", "/ɒ/", "/s/"], type: "phonemes", soundsCount: 3 },
      { word: "GREEN", parts: ["/ɡ/", "/r/", "/iː/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "SLING", parts: ["/s/", "/l/", "/ɪ/", "/ŋ/"], type: "phonemes", soundsCount: 4 },
      { word: "CRISP", parts: ["/k/", "/r/", "/ɪ/", "/s/", "/p/"], type: "phonemes", soundsCount: 5 },
      { word: "TRAIN", parts: ["/t/", "/r/", "/eɪ/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "SWITCH", parts: ["/s/", "/w/", "/ɪ/", "/tʃ/"], type: "phonemes", soundsCount: 4 },
      { word: "BATCH", parts: ["/b/", "/æ/", "/tʃ/"], type: "phonemes", soundsCount: 3 },
      { word: "SMOKE", parts: ["/s/", "/m/", "/oʊ/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "DROWN", parts: ["/d/", "/r/", "/aʊ/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "COFFEE", parts: ["/k/", "/ɒ/", "/f/", "/iː/"], type: "phonemes", soundsCount: 4 },
      { word: "BRING", parts: ["/b/", "/r/", "/ɪ/", "/ŋ/"], type: "phonemes", soundsCount: 4 },
      { word: "FROST", parts: ["/f/", "/r/", "/ɒ/", "/s/", "/t/"], type: "phonemes", soundsCount: 5 },
      { word: "SPACE", parts: ["/s/", "/p/", "/eɪ/", "/s/"], type: "phonemes", soundsCount: 4 }
    ]
  },
  {
    level: 7,
    instruction: "Build the word with its parts.",
    description: "Listen to each part, then put them in order.",
    words: [
      { word: "butter", parts: ["but", "ter"], type: "syllables", soundsCount: 2 },
      { word: "plastic", parts: ["plas", "tic"], type: "syllables", soundsCount: 2 },
      { word: "table", parts: ["ta", "ble"], type: "syllables", soundsCount: 2 },
      { word: "dancing", parts: ["dan", "cing"], type: "syllables", soundsCount: 2 },
      { word: "dusty", parts: ["dus", "ty"], type: "syllables", soundsCount: 2 },
      { word: "dirty", parts: ["dir", "ty"], type: "syllables", soundsCount: 2 },
      { word: "filter", parts: ["fil", "ter"], type: "syllables", soundsCount: 2 },
      { word: "magnet", parts: ["mag", "net"], type: "syllables", soundsCount: 2 },
      { word: "pumpkin", parts: ["pump", "kin"], type: "syllables", soundsCount: 2 },
      { word: "basket", parts: ["bas", "ket"], type: "syllables", soundsCount: 2 },
      { word: "garden", parts: ["gar", "den"], type: "syllables", soundsCount: 2 },
      { word: "hippo", parts: ["hip", "po"], type: "syllables", soundsCount: 2 },
      { word: "monkey", parts: ["mon", "key"], type: "syllables", soundsCount: 2 },
      { word: "kitten", parts: ["kit", "ten"], type: "syllables", soundsCount: 2 },
      { word: "zipper", parts: ["zip", "per"], type: "syllables", soundsCount: 2 },
      { word: "packet", parts: ["pack", "et"], type: "syllables", soundsCount: 2 },
      { word: "fellow", parts: ["fel", "low"], type: "syllables", soundsCount: 2 },
      { word: "pencil", parts: ["pen", "cil"], type: "syllables", soundsCount: 2 },
      { word: "winter", parts: ["win", "ter"], type: "syllables", soundsCount: 2 }
    ]
  },
  {
    level: 8,
    instruction: "Build the word with its parts.",
    description: "Listen to each part, then put them in order.",
    words: [
      { word: "sitting", parts: ["sit", "ting"], type: "syllables", soundsCount: 2 },
      { word: "person", parts: ["per", "son"], type: "syllables", soundsCount: 2 },
      { word: "calendar", parts: ["cal", "en", "dar"], type: "syllables", soundsCount: 3 },
      { word: "impress", parts: ["im", "press"], type: "syllables", soundsCount: 2 },
      { word: "funny", parts: ["fun", "ny"], type: "syllables", soundsCount: 2 },
      { word: "lollipop", parts: ["lol", "li", "pop"], type: "syllables", soundsCount: 3 },
      { word: "family", parts: ["fam", "i", "ly"], type: "syllables", soundsCount: 3 },
      { word: "rabbit", parts: ["rab", "bit"], type: "syllables", soundsCount: 2 },
      { word: "tomato", parts: ["to", "ma", "to"], type: "syllables", soundsCount: 3 },
      { word: "animal", parts: ["an", "i", "mal"], type: "syllables", soundsCount: 3 },
      { word: "bakery", parts: ["ba", "ker", "y"], type: "syllables", soundsCount: 3 },
      { word: "buses", parts: ["bus", "es"], type: "syllables", soundsCount: 2 },
      { word: "flamingo", parts: ["fla", "min", "go"], type: "syllables", soundsCount: 3 },
      { word: "butterfly", parts: ["but", "ter", "fly"], type: "syllables", soundsCount: 3 },
      { word: "music", parts: ["mu", "sic"], type: "syllables", soundsCount: 2 },
      { word: "paper", parts: ["pa", "per"], type: "syllables", soundsCount: 2 },
      { word: "telephone", parts: ["tel", "e", "phone"], type: "syllables", soundsCount: 3 },
      { word: "window", parts: ["win", "dow"], type: "syllables", soundsCount: 2 },
      { word: "lemonade", parts: ["lem", "on", "ade"], type: "syllables", soundsCount: 3 }
    ]
  },
  {
    level: 9,
    instruction: "Build the word with its parts.",
    description: "Listen to each part, then put them in order.",
    words: [
      { word: "wonderful", parts: ["won", "der", "ful"], type: "syllables", soundsCount: 3 },
      { word: "photograph", parts: ["pho", "to", "graph"], type: "syllables", soundsCount: 3 },
      { word: "alphabet", parts: ["al", "pha", "bet"], type: "syllables", soundsCount: 3 },
      { word: "tomorrow", parts: ["to", "mor", "row"], type: "syllables", soundsCount: 3 },
      { word: "uniform", parts: ["u", "ni", "form"], type: "syllables", soundsCount: 3 },
      { word: "protection", parts: ["pro", "tec", "tion"], type: "syllables", soundsCount: 3 },
      { word: "remember", parts: ["re", "mem", "ber"], type: "syllables", soundsCount: 3 },
      { word: "confusion", parts: ["con", "fu", "sion"], type: "syllables", soundsCount: 3 },
      { word: "bicycle", parts: ["bi", "cy", "cle"], type: "syllables", soundsCount: 3 },
      { word: "happily", parts: ["hap", "pi", "ly"], type: "syllables", soundsCount: 3 },
      { word: "adventure", parts: ["ad", "ven", "ture"], type: "syllables", soundsCount: 3 },
      { word: "appointment", parts: ["ap", "point", "ment"], type: "syllables", soundsCount: 3 },
      { word: "radio", parts: ["ra", "di", "o"], type: "syllables", soundsCount: 3 },
      { word: "invisible", parts: ["in", "vi", "si", "ble"], type: "syllables", soundsCount: 4 },
      { word: "computer", parts: ["com", "pu", "ter"], type: "syllables", soundsCount: 3 },
      { word: "attention", parts: ["at", "ten", "tion"], type: "syllables", soundsCount: 3 },
      { word: "elephant", parts: ["el", "e", "phant"], type: "syllables", soundsCount: 3 },
      { word: "helicopter", parts: ["he", "li", "cop", "ter"], type: "syllables", soundsCount: 4 },
      { word: "elevator", parts: ["el", "e", "va", "tor"], type: "syllables", soundsCount: 4 },
      { word: "umbrella", parts: ["um", "brel", "la"], type: "syllables", soundsCount: 3 },
      { word: "banana", parts: ["ba", "na", "na"], type: "syllables", soundsCount: 3 }
    ]
  },
  {
    level: 10,
    instruction: "Build the word with its parts.",
    description: "Listen to each part, then put them in order.",
    words: [
      { word: "watermelon", parts: ["wa", "ter", "mel", "on"], type: "syllables", soundsCount: 4 },
      { word: "cafeteria", parts: ["ca", "fe", "te", "ria"], type: "syllables", soundsCount: 4 },
      { word: "calculator", parts: ["cal", "cu", "la", "tor"], type: "syllables", soundsCount: 4 },
      { word: "intelligent", parts: ["in", "tel", "li", "gent"], type: "syllables", soundsCount: 4 },
      { word: "caterpillar", parts: ["cat", "er", "pil", "lar"], type: "syllables", soundsCount: 4 },
      { word: "impossible", parts: ["im", "pos", "si", "ble"], type: "syllables", soundsCount: 4 },
      { word: "celebration", parts: ["ce", "le", "bra", "tion"], type: "syllables", soundsCount: 4 },
      { word: "vocabulary", parts: ["vo", "cab", "u", "lar", "y"], type: "syllables", soundsCount: 5 },
      { word: "simplicity", parts: ["sim", "pli", "ci", "ty"], type: "syllables", soundsCount: 4 },
      { word: "cauliflower", parts: ["cau", "li", "flow", "er"], type: "syllables", soundsCount: 4 },
      { word: "energetic", parts: ["en", "er", "ge", "tic"], type: "syllables", soundsCount: 4 },
      { word: "university", parts: ["u", "ni", "ver", "si", "ty"], type: "syllables", soundsCount: 5 },
      { word: "certificate", parts: ["cer", "ti", "fi", "cate"], type: "syllables", soundsCount: 4 },
      { word: "calculation", parts: ["cal", "cu", "la", "tion"], type: "syllables", soundsCount: 4 },
      { word: "electrician", parts: ["e", "lec", "tri", "cian"], type: "syllables", soundsCount: 4 },
      { word: "kindergarten", parts: ["kin", "der", "gar", "ten"], type: "syllables", soundsCount: 4 },
      { word: "macaroni", parts: ["ma", "ca", "ro", "ni"], type: "syllables", soundsCount: 4 },
      { word: "information", parts: ["in", "for", "ma", "tion"], type: "syllables", soundsCount: 4 },
      { word: "imagination", parts: ["i", "mag", "i", "na", "tion"], type: "syllables", soundsCount: 5 },
      { word: "alligator", parts: ["al", "li", "ga", "tor"], type: "syllables", soundsCount: 4 },
      { word: "supermarket", parts: ["su", "per", "mar", "ket"], type: "syllables", soundsCount: 4 }
    ]
  }
];
