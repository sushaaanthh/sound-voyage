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
 * Maps Sound Sorter phoneme tiles (Levels 1-6) to clear, audible IPA pronunciations
 * for Azure SSML <phoneme alphabet="ipa" ph="..."> so every spoken tile matches its
 * displayed cue (e.g. "Ka", "Waa", "Pa", "Rah", "Gah", "Sha", "Ma", "Chaa", "Eeh", "Ae").
 */
export const SOUND_SORTER_IPA_MAP: Record<string, string> = {
  '/p/': 'pɑː',
  '/b/': 'bʌ',
  '/t/': 'tɑː',
  '/d/': 'dʌ',
  '/k/': 'kɑː',
  '/g/': 'ɡɑː',
  '/ɡ/': 'ɡɑː',
  '/f/': 'fɑː',
  '/v/': 'vɑː',
  '/s/': 'sɑː',
  '/z/': 'zɑː',
  '/h/': 'hʌ',
  '/m/': 'mɑː',
  '/n/': 'nɑː',
  '/ŋ/': 'ŋ',
  '/l/': 'lɑː',
  '/r/': 'ɹɑː',
  '/w/': 'wɑː',
  '/j/': 'jɑː',
  '/y/': 'jɑː',
  '/dʒ/': 'dʒʌ',
  '/ʃ/': 'ʃɑː',
  '/tʃ/': 'tʃɑː',
  '/θ/': 'θɑː',
  '/ð/': 'ðɑː',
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
  '/ɔː/' : 'ɔː',
  '/aɪ/': 'aɪ',
  '/eɪ/': 'eɪ',
  '/aʊ/': 'aʊ',
  '/oʊ/': 'oʊ',
  '/ɔɪ/': 'ɔɪ',
};

/**
 * Simple, readable learner-facing cues for Sound Sorter tiles (no complicated IPA notation in UI).
 */
export const SOUND_SORTER_DISPLAY_CUE_MAP: Record<string, string> = {
  '/p/': 'Pa',
  '/b/': 'Buh',
  '/t/': 'Tah',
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
 * Maps word-part tiles (Levels 7-10) to clear Azure IPA SSML so isolated syllables
 * sound natural and unmistakable (never letter-spelled).
 */
export const SOUND_SORTER_SYLLABLE_IPA_MAP: Record<string, string> = {
  af: 'æf',
  al: 'æl',
  ap: 'æp',
  back: 'bæk',
  ball: 'bɔːl',
  bas: 'bæs',
  bed: 'bɛd',
  ber: 'bɛr',
  birth: 'bɜːθ',
  black: 'blæk',
  ble: 'bəl',
  blue: 'bluː',
  bow: 'boʊ',
  brel: 'brɛl',
  brush: 'brʌʃ',
  bug: 'bʌɡ',
  bur: 'bɜːr',
  but: 'bʌt',
  cake: 'keɪk',
  car: 'kær',
  cas: 'kæs',
  cat: 'kæt',
  cil: 'səl',
  com: 'kəm',
  corn: 'kɔːrn',
  cup: 'kʌp',
  day: 'deɪ',
  den: 'dɛn',
  der: 'dər',
  drag: 'dræɡ',
  er: 'ər',
  et: 'ɪt',
  ev: 'ɛv',
  figh: 'faɪ',
  fin: 'fɪn',
  fire: 'faɪər',
  fish: 'fɪʃ',
  flow: 'floʊ',
  fly: 'flaɪ',
  foot: 'fʊt',
  ful: 'fʊl',
  ga: 'ɡə',
  gar: 'ɡɑːr',
  ger: 'ɡər',
  grass: 'ɡrɑːs',
  green: 'ɡriːn',
  ground: 'ɡraʊnd',
  ham: 'hæm',
  hap: 'hæp',
  hop: 'hɒp',
  jel: 'dʒɛl',
  kan: 'kæŋ',
  ket: 'kɪt',
  key: 'kiː',
  kit: 'kɪt',
  la: 'lə',
  lar: 'lər',
  lem: 'lɛm',
  li: 'lɪ',
  low: 'loʊ',
  ly: 'li',
  mal: 'mæl',
  man: 'mæn',
  mar: 'mɑːr',
  marsh: 'mɑːrʃ',
  mel: 'mɛl',
  mem: 'mɛm',
  mer: 'mər',
  mint: 'mɪnt',
  mon: 'mʌŋ',
  nail: 'neɪl',
  noon: 'nuːn',
  ny: 'ni',
  on: 'ən',
  pa: 'peɪ',
  pack: 'pæk',
  pan: 'pæn',
  pen: 'pɛn',
  pep: 'pɛp',
  per: 'pər',
  pil: 'pɪl',
  pine: 'paɪn',
  play: 'pleɪ',
  ple: 'pəl',
  pock: 'pɒk',
  pop: 'pɒp',
  pu: 'pjuː',
  py: 'pi',
  rab: 'ræb',
  rain: 'reɪn',
  rat: 'ræt',
  re: 'rɪ',
  rock: 'rɒk',
  roo: 'ruː',
  room: 'ruːm',
  rot: 'rət',
  ry: 'ri',
  sand: 'sænd',
  sauce: 'sɔːs',
  sit: 'sɪt',
  snake: 'sneɪk',
  snow: 'snoʊ',
  star: 'stɑːr',
  storm: 'stɔːrm',
  straw: 'strɔː',
  sum: 'sʌm',
  sun: 'sʌn',
  su: 'suː',
  ta: 'teɪ',
  ten: 'tən',
  ter: 'tər',
  thun: 'θʌn',
  ti: 'taɪ',
  ting: 'tɪŋ',
  tle: 'təl',
  tooth: 'tuːθ',
  tor: 'tər',
  um: 'ʌm',
  wa: 'wɔː',
  win: 'wɪn',
  won: 'wʌn',
  yes: 'jɛs',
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
      const display = (SOUND_SORTER_DISPLAY_CUE_MAP[trimmed] || trimmed.replace(/\//g, '')).toLowerCase();
      const inner = ['pa', 'ka', 'waa', 'aa', 'rah', 'gah', 'sha', 'ma', 'chaa', 'eeh', 'ae', 'tah'].includes(display)
        ? display
        : (ipa.replace(/[^a-zA-Z]/g, '') || 'sound');
      return `<phoneme alphabet="ipa" ph="${ipa}">${inner}</phoneme>`;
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
  ['ber', 'per', 'ter', 'der', 'ger', 'mer'],
  ['pa', 'ba', 'ta', 'ga'],
  ['ma', 'na'],
  ['la', 'ra'],
  ['sun', 'sum'],
  ['pan', 'man', 'kan'],
  ['pop', 'pock', 'rock'],
  ['ket', 'kit', 'sit'],
  ['but', 'bug'],
  ['fin', 'win'],
  ['fly', 'flow'],
  ['snow', 'flow'],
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
    instruction: "Put the sounds in order",
    description: "Easy 2-sound words",
    words: [
      { word: "ON", parts: ["/ɒ/", "/n/"], type: "phonemes", soundsCount: 2 },
      { word: "IT", parts: ["/ɪ/", "/t/"], type: "phonemes", soundsCount: 2 },
      { word: "AT", parts: ["/æ/", "/t/"], type: "phonemes", soundsCount: 2 },
      { word: "BE", parts: ["/b/", "/iː/"], type: "phonemes", soundsCount: 2 },
      { word: "SO", parts: ["/s/", "/oʊ/"], type: "phonemes", soundsCount: 2 },
      { word: "UP", parts: ["/ʌ/", "/p/"], type: "phonemes", soundsCount: 2 },
      { word: "IF", parts: ["/ɪ/", "/f/"], type: "phonemes", soundsCount: 2 },
      { word: "IN", parts: ["/ɪ/", "/n/"], type: "phonemes", soundsCount: 2 },
      { word: "WE", parts: ["/w/", "/iː/"], type: "phonemes", soundsCount: 2 },
      { word: "TO", parts: ["/t/", "/uː/"], type: "phonemes", soundsCount: 2 },
      { word: "ME", parts: ["/m/", "/iː/"], type: "phonemes", soundsCount: 2 },
      { word: "GO", parts: ["/ɡ/", "/oʊ/"], type: "phonemes", soundsCount: 2 },
      { word: "NO", parts: ["/n/", "/oʊ/"], type: "phonemes", soundsCount: 2 },
      { word: "MY", parts: ["/m/", "/aɪ/"], type: "phonemes", soundsCount: 2 },
      { word: "AM", parts: ["/æ/", "/m/"], type: "phonemes", soundsCount: 2 }
    ]
  },
  {
    level: 2,
    instruction: "Put the sounds in order",
    description: "Easy 3-sound words",
    words: [
      { word: "CAT", parts: ["/k/", "/æ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "BAT", parts: ["/b/", "/æ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "HAT", parts: ["/h/", "/æ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "MAP", parts: ["/m/", "/æ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "TAP", parts: ["/t/", "/æ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "CAP", parts: ["/k/", "/æ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "DOG", parts: ["/d/", "/ɒ/", "/ɡ/"], type: "phonemes", soundsCount: 3 },
      { word: "LOG", parts: ["/l/", "/ɒ/", "/ɡ/"], type: "phonemes", soundsCount: 3 },
      { word: "MOP", parts: ["/m/", "/ɒ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "TOP", parts: ["/t/", "/ɒ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "DOT", parts: ["/d/", "/ɒ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "POT", parts: ["/p/", "/ɒ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "SUN", parts: ["/s/", "/ʌ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "FUN", parts: ["/f/", "/ʌ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "RUN", parts: ["/r/", "/ʌ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "CUP", parts: ["/k/", "/ʌ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "BUS", parts: ["/b/", "/ʌ/", "/s/"], type: "phonemes", soundsCount: 3 },
      { word: "PEN", parts: ["/p/", "/ɛ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "RED", parts: ["/r/", "/ɛ/", "/d/"], type: "phonemes", soundsCount: 3 },
      { word: "PIN", parts: ["/p/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 }
    ]
  },
  {
    level: 3,
    instruction: "Put the sounds in order",
    description: "Everyday 3-sound words",
    words: [
      { word: "SHOE", parts: ["/ʃ/", "/uː/"], type: "phonemes", soundsCount: 2 },
      { word: "SHIP", parts: ["/ʃ/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "SHOP", parts: ["/ʃ/", "/ɒ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "FISH", parts: ["/f/", "/ɪ/", "/ʃ/"], type: "phonemes", soundsCount: 3 },
      { word: "DISH", parts: ["/d/", "/ɪ/", "/ʃ/"], type: "phonemes", soundsCount: 3 },
      { word: "CHIN", parts: ["/tʃ/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "CHAT", parts: ["/tʃ/", "/æ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "THIN", parts: ["/θ/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "BATH", parts: ["/b/", "/ɑː/", "/θ/"], type: "phonemes", soundsCount: 3 },
      { word: "MOON", parts: ["/m/", "/uː/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "CAKE", parts: ["/k/", "/eɪ/", "/k/"], type: "phonemes", soundsCount: 3 },
      { word: "BIKE", parts: ["/b/", "/aɪ/", "/k/"], type: "phonemes", soundsCount: 3 },
      { word: "KITE", parts: ["/k/", "/aɪ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "BOAT", parts: ["/b/", "/oʊ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "RAIN", parts: ["/r/", "/eɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "SAFE", parts: ["/s/", "/eɪ/", "/f/"], type: "phonemes", soundsCount: 3 },
      { word: "CALL", parts: ["/k/", "/ɔː/", "/l/"], type: "phonemes", soundsCount: 3 },
      { word: "FILL", parts: ["/f/", "/ɪ/", "/l/"], type: "phonemes", soundsCount: 3 },
      { word: "OWL", parts: ["/aʊ/", "/l/"], type: "phonemes", soundsCount: 2 },
      { word: "CAR", parts: ["/k/", "/ɑː/", "/r/"], type: "phonemes", soundsCount: 3 }
    ]
  },
  {
    level: 4,
    instruction: "Put the sounds in order",
    description: "3 and 4-sound words",
    words: [
      { word: "SLIP", parts: ["/s/", "/l/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "FROG", parts: ["/f/", "/r/", "/ɒ/", "/ɡ/"], type: "phonemes", soundsCount: 4 },
      { word: "STAR", parts: ["/s/", "/t/", "/ɑː/", "/r/"], type: "phonemes", soundsCount: 4 },
      { word: "SAND", parts: ["/s/", "/æ/", "/n/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "FLOP", parts: ["/f/", "/l/", "/ɒ/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "TASK", parts: ["/t/", "/æ/", "/s/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "DUST", parts: ["/d/", "/ʌ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "MARK", parts: ["/m/", "/ɑː/", "/r/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "CAMP", parts: ["/k/", "/æ/", "/m/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "FLAP", parts: ["/f/", "/l/", "/æ/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "TRIP", parts: ["/t/", "/r/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "SPOON", parts: ["/s/", "/p/", "/uː/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "CRAB", parts: ["/k/", "/r/", "/æ/", "/b/"], type: "phonemes", soundsCount: 4 },
      { word: "FLAG", parts: ["/f/", "/l/", "/æ/", "/ɡ/"], type: "phonemes", soundsCount: 4 },
      { word: "WHEN", parts: ["/w/", "/ɛ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "BLUE", parts: ["/b/", "/l/", "/uː/"], type: "phonemes", soundsCount: 3 },
      { word: "SPEED", parts: ["/s/", "/p/", "/iː/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "STOP", parts: ["/s/", "/t/", "/ɒ/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "CLAP", parts: ["/k/", "/l/", "/æ/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "DRUM", parts: ["/d/", "/r/", "/ʌ/", "/m/"], type: "phonemes", soundsCount: 4 }
    ]
  },
  {
    level: 5,
    instruction: "Put the sounds in order",
    description: "4-sound everyday words",
    words: [
      { word: "DESK", parts: ["/d/", "/ɛ/", "/s/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "PLAIN", parts: ["/p/", "/l/", "/eɪ/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "SWIM", parts: ["/s/", "/w/", "/ɪ/", "/m/"], type: "phonemes", soundsCount: 4 },
      { word: "PLUS", parts: ["/p/", "/l/", "/ʌ/", "/s/"], type: "phonemes", soundsCount: 4 },
      { word: "CHEST", parts: ["/tʃ/", "/ɛ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "MILD", parts: ["/m/", "/aɪ/", "/l/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "BELT", parts: ["/b/", "/ɛ/", "/l/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "NEST", parts: ["/n/", "/ɛ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "BOLD", parts: ["/b/", "/oʊ/", "/l/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "TRUCK", parts: ["/t/", "/r/", "/ʌ/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "MUST", parts: ["/m/", "/ʌ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "DRIVE", parts: ["/d/", "/r/", "/aɪ/", "/v/"], type: "phonemes", soundsCount: 4 },
      { word: "CHILD", parts: ["/tʃ/", "/aɪ/", "/l/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "LAMP", parts: ["/l/", "/æ/", "/m/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "JUMP", parts: ["/dʒ/", "/ʌ/", "/m/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "HAND", parts: ["/h/", "/æ/", "/n/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "MILK", parts: ["/m/", "/ɪ/", "/l/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "FAST", parts: ["/f/", "/ɑː/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "SOFT", parts: ["/s/", "/ɒ/", "/f/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "GIFT", parts: ["/ɡ/", "/ɪ/", "/f/", "/t/"], type: "phonemes", soundsCount: 4 }
    ]
  },
  {
    level: 6,
    instruction: "Listen and order the sounds",
    description: "Tap to hear the word, then order its sounds",
    words: [
      { word: "MARCH", parts: ["/m/", "/ɑː/", "/r/", "/tʃ/"], type: "phonemes", soundsCount: 4 },
      { word: "TOSS", parts: ["/t/", "/ɒ/", "/s/"], type: "phonemes", soundsCount: 3 },
      { word: "GREEN", parts: ["/ɡ/", "/r/", "/iː/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "TRAIN", parts: ["/t/", "/r/", "/eɪ/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "SWITCH", parts: ["/s/", "/w/", "/ɪ/", "/tʃ/"], type: "phonemes", soundsCount: 4 },
      { word: "BATCH", parts: ["/b/", "/æ/", "/tʃ/"], type: "phonemes", soundsCount: 3 },
      { word: "SMOKE", parts: ["/s/", "/m/", "/oʊ/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "DROWN", parts: ["/d/", "/r/", "/aʊ/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "COFFEE", parts: ["/k/", "/ɒ/", "/f/", "/iː/"], type: "phonemes", soundsCount: 4 },
      { word: "SPACE", parts: ["/s/", "/p/", "/eɪ/", "/s/"], type: "phonemes", soundsCount: 4 },
      { word: "BRUSH", parts: ["/b/", "/r/", "/ʌ/", "/ʃ/"], type: "phonemes", soundsCount: 4 },
      { word: "FLASH", parts: ["/f/", "/l/", "/æ/", "/ʃ/"], type: "phonemes", soundsCount: 4 },
      { word: "CLOCK", parts: ["/k/", "/l/", "/ɒ/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "BREAD", parts: ["/b/", "/r/", "/ɛ/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "SWEET", parts: ["/s/", "/w/", "/iː/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "FRUIT", parts: ["/f/", "/r/", "/uː/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "SHIRT", parts: ["/ʃ/", "/ɑː/", "/r/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "CLOUD", parts: ["/k/", "/l/", "/aʊ/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "SNAKE", parts: ["/s/", "/n/", "/eɪ/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "GRASS", parts: ["/ɡ/", "/r/", "/ɑː/", "/s/"], type: "phonemes", soundsCount: 4 }
    ]
  },
  {
    level: 7,
    instruction: "Put the word parts in order",
    description: "2-part easy words",
    words: [
      { word: "butter", parts: ["but", "ter"], type: "syllables", soundsCount: 2 },
      { word: "table", parts: ["ta", "ble"], type: "syllables", soundsCount: 2 },
      { word: "apple", parts: ["ap", "ple"], type: "syllables", soundsCount: 2 },
      { word: "happy", parts: ["hap", "py"], type: "syllables", soundsCount: 2 },
      { word: "sunny", parts: ["sun", "ny"], type: "syllables", soundsCount: 2 },
      { word: "rabbit", parts: ["rab", "bit"], type: "syllables", soundsCount: 2 },
      { word: "monkey", parts: ["mon", "key"], type: "syllables", soundsCount: 2 },
      { word: "kitten", parts: ["kit", "ten"], type: "syllables", soundsCount: 2 },
      { word: "basket", parts: ["bas", "ket"], type: "syllables", soundsCount: 2 },
      { word: "garden", parts: ["gar", "den"], type: "syllables", soundsCount: 2 },
      { word: "pencil", parts: ["pen", "cil"], type: "syllables", soundsCount: 2 },
      { word: "winter", parts: ["win", "ter"], type: "syllables", soundsCount: 2 },
      { word: "summer", parts: ["sum", "mer"], type: "syllables", soundsCount: 2 },
      { word: "water", parts: ["wa", "ter"], type: "syllables", soundsCount: 2 },
      { word: "paper", parts: ["pa", "per"], type: "syllables", soundsCount: 2 },
      { word: "tiger", parts: ["ti", "ger"], type: "syllables", soundsCount: 2 },
      { word: "rocket", parts: ["rock", "et"], type: "syllables", soundsCount: 2 },
      { word: "pocket", parts: ["pock", "et"], type: "syllables", soundsCount: 2 },
      { word: "carrot", parts: ["car", "rot"], type: "syllables", soundsCount: 2 },
      { word: "lemon", parts: ["lem", "on"], type: "syllables", soundsCount: 2 }
    ]
  },
  {
    level: 8,
    instruction: "Put the word parts in order",
    description: "2 and 3-part easy words",
    words: [
      { word: "rainbow", parts: ["rain", "bow"], type: "syllables", soundsCount: 2 },
      { word: "snowman", parts: ["snow", "man"], type: "syllables", soundsCount: 2 },
      { word: "cupcake", parts: ["cup", "cake"], type: "syllables", soundsCount: 2 },
      { word: "popcorn", parts: ["pop", "corn"], type: "syllables", soundsCount: 2 },
      { word: "pancake", parts: ["pan", "cake"], type: "syllables", soundsCount: 2 },
      { word: "bedroom", parts: ["bed", "room"], type: "syllables", soundsCount: 2 },
      { word: "backpack", parts: ["back", "pack"], type: "syllables", soundsCount: 2 },
      { word: "starfish", parts: ["star", "fish"], type: "syllables", soundsCount: 2 },
      { word: "football", parts: ["foot", "ball"], type: "syllables", soundsCount: 2 },
      { word: "birthday", parts: ["birth", "day"], type: "syllables", soundsCount: 2 },
      { word: "toothbrush", parts: ["tooth", "brush"], type: "syllables", soundsCount: 2 },
      { word: "sitting", parts: ["sit", "ting"], type: "syllables", soundsCount: 2 },
      { word: "butterfly", parts: ["but", "ter", "fly"], type: "syllables", soundsCount: 3 },
      { word: "sunflower", parts: ["sun", "flow", "er"], type: "syllables", soundsCount: 3 },
      { word: "umbrella", parts: ["um", "brel", "la"], type: "syllables", soundsCount: 3 },
      { word: "wonderful", parts: ["won", "der", "ful"], type: "syllables", soundsCount: 3 },
      { word: "remember", parts: ["re", "mem", "ber"], type: "syllables", soundsCount: 3 },
      { word: "kangaroo", parts: ["kan", "ga", "roo"], type: "syllables", soundsCount: 3 },
      { word: "jellyfish", parts: ["jel", "ly", "fish"], type: "syllables", soundsCount: 3 },
      { word: "dragonfly", parts: ["drag", "on", "fly"], type: "syllables", soundsCount: 3 }
    ]
  },
  {
    level: 9,
    instruction: "Put the word parts in order",
    description: "3-part familiar words",
    words: [
      { word: "butterfly", parts: ["but", "ter", "fly"], type: "syllables", soundsCount: 3 },
      { word: "sunflower", parts: ["sun", "flow", "er"], type: "syllables", soundsCount: 3 },
      { word: "basketball", parts: ["bas", "ket", "ball"], type: "syllables", soundsCount: 3 },
      { word: "jellyfish", parts: ["jel", "ly", "fish"], type: "syllables", soundsCount: 3 },
      { word: "dragonfly", parts: ["drag", "on", "fly"], type: "syllables", soundsCount: 3 },
      { word: "strawberry", parts: ["straw", "ber", "ry"], type: "syllables", soundsCount: 3 },
      { word: "blueberry", parts: ["blue", "ber", "ry"], type: "syllables", soundsCount: 3 },
      { word: "pineapple", parts: ["pine", "ap", "ple"], type: "syllables", soundsCount: 3 },
      { word: "wonderful", parts: ["won", "der", "ful"], type: "syllables", soundsCount: 3 },
      { word: "thunderstorm", parts: ["thun", "der", "storm"], type: "syllables", soundsCount: 3 },
      { word: "afternoon", parts: ["af", "ter", "noon"], type: "syllables", soundsCount: 3 },
      { word: "hamburger", parts: ["ham", "bur", "ger"], type: "syllables", soundsCount: 3 },
      { word: "kangaroo", parts: ["kan", "ga", "roo"], type: "syllables", soundsCount: 3 },
      { word: "computer", parts: ["com", "pu", "ter"], type: "syllables", soundsCount: 3 },
      { word: "umbrella", parts: ["um", "brel", "la"], type: "syllables", soundsCount: 3 },
      { word: "remember", parts: ["re", "mem", "ber"], type: "syllables", soundsCount: 3 },
      { word: "yesterday", parts: ["yes", "ter", "day"], type: "syllables", soundsCount: 3 },
      { word: "peppermint", parts: ["pep", "per", "mint"], type: "syllables", soundsCount: 3 },
      { word: "evergreen", parts: ["ev", "er", "green"], type: "syllables", soundsCount: 3 },
      { word: "waterfall", parts: ["wa", "ter", "fall"], type: "syllables", soundsCount: 3 }
    ]
  },
  {
    level: 10,
    instruction: "Put the word parts in order",
    description: "Longer familiar words",
    words: [
      { word: "watermelon", parts: ["wa", "ter", "mel", "on"], type: "syllables", soundsCount: 4 },
      { word: "caterpillar", parts: ["cat", "er", "pil", "lar"], type: "syllables", soundsCount: 4 },
      { word: "grasshopper", parts: ["grass", "hop", "per"], type: "syllables", soundsCount: 3 },
      { word: "supermarket", parts: ["su", "per", "mar", "ket"], type: "syllables", soundsCount: 4 },
      { word: "firefighter", parts: ["fire", "figh", "ter"], type: "syllables", soundsCount: 3 },
      { word: "sandcastle", parts: ["sand", "cas", "tle"], type: "syllables", soundsCount: 3 },
      { word: "strawberry", parts: ["straw", "ber", "ry"], type: "syllables", soundsCount: 3 },
      { word: "basketball", parts: ["bas", "ket", "ball"], type: "syllables", soundsCount: 3 },
      { word: "thunderstorm", parts: ["thun", "der", "storm"], type: "syllables", soundsCount: 3 },
      { word: "afternoon", parts: ["af", "ter", "noon"], type: "syllables", soundsCount: 3 },
      { word: "playground", parts: ["play", "ground"], type: "syllables", soundsCount: 2 },
      { word: "toothbrush", parts: ["tooth", "brush"], type: "syllables", soundsCount: 2 },
      { word: "sunflower", parts: ["sun", "flow", "er"], type: "syllables", soundsCount: 3 },
      { word: "jellyfish", parts: ["jel", "ly", "fish"], type: "syllables", soundsCount: 3 },
      { word: "butterfly", parts: ["but", "ter", "fly"], type: "syllables", soundsCount: 3 },
      { word: "blackberry", parts: ["black", "ber", "ry"], type: "syllables", soundsCount: 3 },
      { word: "marshmallow", parts: ["marsh", "mal", "low"], type: "syllables", soundsCount: 3 },
      { word: "peppermint", parts: ["pep", "per", "mint"], type: "syllables", soundsCount: 3 },
      { word: "fingernail", parts: ["fin", "ger", "nail"], type: "syllables", soundsCount: 3 },
      { word: "rattlesnake", parts: ["rat", "tle", "snake"], type: "syllables", soundsCount: 3 },
      { word: "waterfall", parts: ["wa", "ter", "fall"], type: "syllables", soundsCount: 3 }
    ]
  }
];
