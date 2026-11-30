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
  '/p/': 'p',
  '/b/': 'b',
  '/t/': 't',
  '/d/': 'd',
  '/k/': 'k',
  '/g/': 'ɡ',
  '/ɡ/': 'ɡ',
  '/f/': 'f',
  '/v/': 'v',
  '/s/': 's',
  '/z/': 'z',
  '/h/': 'h',
  '/m/': 'm',
  '/n/': 'n',
  '/ŋ/': 'ŋ',
  '/l/': 'l',
  '/r/': 'ɹ',
  '/w/': 'w',
  '/j/': 'j',
  '/y/': 'j',
  '/dʒ/': 'dʒ',
  '/ʃ/': 'ʃ',
  '/tʃ/': 'tʃ',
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
  ca: 'kə',
  ce: 'sɛ',
  ci: 'sɪ',
  cu: 'kjʊ',
  fe: 'fɪ',
  fi: 'fɪ',
  gi: 'dʒɪ',
  la: 'leɪ',
  le: 'lɛ',
  li: 'lɪ',
  lo: 'lɒ',
  ma: 'mɑː',
  mi: 'mɪ',
  mo: 'mə',
  mu: 'mjʊ',
  na: 'nɑː',
  ni: 'nɪ',
  o_long: 'oʊ',
  pa: 'peɪ',
  pho: 'foʊ',
  po: 'poʊ',
  pro: 'pɹə',
  pu: 'pʌ',
  ra: 'ɹeɪ',
  re: 'ɹɪ',
  ro: 'ɹoʊ',
  si: 'zɪ',
  ta: 'teɪ',
  te: 'tɛ',
  ti: 'tɪ',
  to: 'tə',
  tri: 'tɹɪ',
  vo: 'voʊ',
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
      const fallback = ipa.replace(/[^a-zA-Z]/g, '') || 'sound';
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

export const soundSorterLevelData: SorterLevel[] = [
  {
    level: 1,
    instruction: "Rearrange the sounds to spell the word you hear",
    description: "Simple 2 and 3 phonemes blending",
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
      { word: "CUE", parts: ["/k/", "/j/", "/uː/"], type: "phonemes", soundsCount: 3 },
      { word: "OF", parts: ["/ɒ/", "/v/"], type: "phonemes", soundsCount: 2 }
    ]
  },
  {
    level: 2,
    instruction: "Rearrange the sounds to spell the word you hear",
    description: "Words with 3 phonemes",
    words: [
      { word: "TAP", parts: ["/t/", "/æ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "CAP", parts: ["/k/", "/æ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "BIN", parts: ["/b/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "FUN", parts: ["/f/", "/ʌ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "SIP", parts: ["/s/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "DIM", parts: ["/d/", "/ɪ/", "/m/"], type: "phonemes", soundsCount: 3 },
      { word: "PIN", parts: ["/p/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "BOX", parts: ["/b/", "/ɒ/", "/k/", "/s/"], type: "phonemes", soundsCount: 4 },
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
    instruction: "Rearrange the sounds to spell the word you hear",
    description: "More 2 and 3 sound words with complex phonemes",
    words: [
      { word: "SHOE", parts: ["/ʃ/", "/uː/"], type: "phonemes", soundsCount: 2 },
      { word: "BITE", parts: ["/b/", "/aɪ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "SAFE", parts: ["/s/", "/eɪ/", "/f/"], type: "phonemes", soundsCount: 3 },
      { word: "CUT", parts: ["/k/", "/ʌ/", "/t/"], type: "phonemes", soundsCount: 3 },
      { word: "MOP", parts: ["/m/", "/ɒ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "RUB", parts: ["/r/", "/ʌ/", "/b/"], type: "phonemes", soundsCount: 3 },
      { word: "TUBE", parts: ["/t/", "/uː/", "/b/"], type: "phonemes", soundsCount: 3 },
      { word: "CALL", parts: ["/k/", "/ɔː/", "/l/"], type: "phonemes", soundsCount: 3 },
      { word: "FILL", parts: ["/f/", "/ɪ/", "/l/"], type: "phonemes", soundsCount: 3 },
      { word: "THIN", parts: ["/θ/", "/ɪ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "SHIP", parts: ["/ʃ/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "DIP", parts: ["/d/", "/ɪ/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "RID", parts: ["/r/", "/ɪ/", "/d/"], type: "phonemes", soundsCount: 3 },
      { word: "INCH", parts: ["/ɪ/", "/n/", "/tʃ/"], type: "phonemes", soundsCount: 3 },
      { word: "ASP", parts: ["/æ/", "/s/", "/p/"], type: "phonemes", soundsCount: 3 },
      { word: "OWL", parts: ["/aʊ/", "/l/"], type: "phonemes", soundsCount: 2 },
      { word: "FAR", parts: ["/f/", "/ɑː/", "/r/"], type: "phonemes", soundsCount: 3 },
      { word: "VAN", parts: ["/v/", "/æ/", "/n/"], type: "phonemes", soundsCount: 3 },
      { word: "SPA", parts: ["/s/", "/p/", "/ɑː/"], type: "phonemes", soundsCount: 3 },
      { word: "GONE", parts: ["/ɡ/", "/ɒ/", "/n/"], type: "phonemes", soundsCount: 3 }
    ]
  },
  {
    level: 4,
    instruction: "Rearrange the sounds to spell the word you hear",
    description: "Simple 3 and 4 sound words with consonant blends",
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
    instruction: "Rearrange the sounds to spell the word you hear",
    description: "3 and 4 sound words with consonant blends",
    words: [
      { word: "DISC", parts: ["/d/", "/ɪ/", "/s/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "PLAIN", parts: ["/p/", "/l/", "/eɪ/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "SKID", parts: ["/s/", "/k/", "/ɪ/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "PLUS", parts: ["/p/", "/l/", "/ʌ/", "/s/"], type: "phonemes", soundsCount: 4 },
      { word: "KING", parts: ["/k/", "/ɪ/", "/ŋ/"], type: "phonemes", soundsCount: 3 },
      { word: "WASTE", parts: ["/w/", "/eɪ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "CHANCE", parts: ["/tʃ/", "/æ/", "/n/", "/s/"], type: "phonemes", soundsCount: 4 },
      { word: "MILD", parts: ["/m/", "/aɪ/", "/l/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "BLANK", parts: ["/b/", "/l/", "/æ/", "/ŋ/", "/k/"], type: "phonemes", soundsCount: 5 },
      { word: "BELT", parts: ["/b/", "/ɛ/", "/l/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "FEST", parts: ["/f/", "/ɛ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "RANG", parts: ["/r/", "/æ/", "/ŋ/"], type: "phonemes", soundsCount: 3 },
      { word: "BOLD", parts: ["/b/", "/oʊ/", "/l/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "TRUCK", parts: ["/t/", "/r/", "/ʌ/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "MUST", parts: ["/m/", "/ʌ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "DRIVE", parts: ["/d/", "/r/", "/aɪ/", "/v/"], type: "phonemes", soundsCount: 4 },
      { word: "CHILD", parts: ["/tʃ/", "/aɪ/", "/l/", "/d/"], type: "phonemes", soundsCount: 4 },
      { word: "PAST", parts: ["/p/", "/æ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "JUMP", parts: ["/dʒ/", "/ʌ/", "/m/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "HAND", parts: ["/h/", "/æ/", "/n/", "/d/"], type: "phonemes", soundsCount: 4 }
    ]
  },
  {
    level: 6,
    instruction: "Rearrange the sounds to spell the word you hear",
    description: "Complex 3, 4 and 5 sound words with double blends",
    words: [
      { word: "DRINK", parts: ["/d/", "/r/", "/ɪ/", "/ŋ/", "/k/"], type: "phonemes", soundsCount: 5 },
      { word: "MARCH", parts: ["/m/", "/ɑː/", "/r/", "/tʃ/"], type: "phonemes", soundsCount: 4 },
      { word: "SCARF", parts: ["/s/", "/k/", "/ɑː/", "/r/", "/f/"], type: "phonemes", soundsCount: 5 },
      { word: "TWIST", parts: ["/t/", "/w/", "/ɪ/", "/s/", "/t/"], type: "phonemes", soundsCount: 5 },
      { word: "HEFTY", parts: ["/h/", "/ɛ/", "/f/", "/t/", "/iː/"], type: "phonemes", soundsCount: 5 },
      { word: "CAST", parts: ["/k/", "/æ/", "/s/", "/t/"], type: "phonemes", soundsCount: 4 },
      { word: "FLING", parts: ["/f/", "/l/", "/ɪ/", "/ŋ/"], type: "phonemes", soundsCount: 4 },
      { word: "TOSS", parts: ["/t/", "/ɒ/", "/s/"], type: "phonemes", soundsCount: 3 },
      { word: "RIVER", parts: ["/r/", "/ɪ/", "/v/", "/ə/", "/r/"], type: "phonemes", soundsCount: 5 },
      { word: "SLING", parts: ["/s/", "/l/", "/ɪ/", "/ŋ/"], type: "phonemes", soundsCount: 4 },
      { word: "CLANG", parts: ["/k/", "/l/", "/æ/", "/ŋ/"], type: "phonemes", soundsCount: 4 },
      { word: "TROOP", parts: ["/t/", "/r/", "/uː/", "/p/"], type: "phonemes", soundsCount: 4 },
      { word: "SWITCH", parts: ["/s/", "/w/", "/ɪ/", "/tʃ/"], type: "phonemes", soundsCount: 4 },
      { word: "BATCH", parts: ["/b/", "/æ/", "/tʃ/"], type: "phonemes", soundsCount: 3 },
      { word: "SMOKE", parts: ["/s/", "/m/", "/oʊ/", "/k/"], type: "phonemes", soundsCount: 4 },
      { word: "DROWN", parts: ["/d/", "/r/", "/aʊ/", "/n/"], type: "phonemes", soundsCount: 4 },
      { word: "COFFEE", parts: ["/k/", "/ɒ/", "/f/", "/iː/"], type: "phonemes", soundsCount: 4 },
      { word: "BRING", parts: ["/b/", "/r/", "/ɪ/", "/ŋ/"], type: "phonemes", soundsCount: 4 },
      { word: "MARKET", parts: ["/m/", "/ɑː/", "/k/", "/ɪ/", "/t/"], type: "phonemes", soundsCount: 5 },
      { word: "SPACE", parts: ["/s/", "/p/", "/eɪ/", "/s/"], type: "phonemes", soundsCount: 4 }
    ]
  },
  {
    level: 7,
    instruction: "Rearrange the syllables to spell the word you hear",
    description: "Two syllable word blending",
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
      { word: "distress", parts: ["dis", "tress"], type: "syllables", soundsCount: 2 },
      { word: "argue", parts: ["ar", "gue"], type: "syllables", soundsCount: 2 },
      { word: "hippo", parts: ["hip", "po"], type: "syllables", soundsCount: 2 },
      { word: "monkey", parts: ["mon", "key"], type: "syllables", soundsCount: 2 },
      { word: "purchase", parts: ["pur", "chase"], type: "syllables", soundsCount: 2 },
      { word: "zipper", parts: ["zip", "per"], type: "syllables", soundsCount: 2 },
      { word: "packet", parts: ["pack", "et"], type: "syllables", soundsCount: 2 },
      { word: "fellow", parts: ["fel", "low"], type: "syllables", soundsCount: 2 },
      { word: "pencil", parts: ["pen", "cil"], type: "syllables", soundsCount: 2 },
      { word: "winter", parts: ["win", "ter"], type: "syllables", soundsCount: 2 }
    ]
  },
  {
    level: 8,
    instruction: "Rearrange the syllables to spell the word you hear",
    description: "Two and three syllable blends",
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
      { word: "place", parts: ["place"], type: "syllables", soundsCount: 1 },
      { word: "battery", parts: ["bat", "te", "ry"], type: "syllables", soundsCount: 3 },
      { word: "buses", parts: ["bus", "es"], type: "syllables", soundsCount: 2 },
      { word: "flamingo", parts: ["fla", "min", "go"], type: "syllables", soundsCount: 3 },
      { word: "butterfly", parts: ["but", "ter", "fly"], type: "syllables", soundsCount: 3 },
      { word: "music", parts: ["mu", "sic"], type: "syllables", soundsCount: 2 },
      { word: "paper", parts: ["pa", "per"], type: "syllables", soundsCount: 2 },
      { word: "telephone", parts: ["tel", "e", "phone"], type: "syllables", soundsCount: 3 },
      { word: "sponsor", parts: ["spon", "sor"], type: "syllables", soundsCount: 2 },
      { word: "lemonade", parts: ["lem", "on", "ade"], type: "syllables", soundsCount: 3 }
    ]
  },
  {
    level: 9,
    instruction: "Rearrange the syllables to spell the word you hear",
    description: "Advanced three and four syllable words",
    words: [
      { word: "transform", parts: ["trans", "form"], type: "syllables", soundsCount: 2 },
      { word: "photograph", parts: ["pho", "to", "graph"], type: "syllables", soundsCount: 3 },
      { word: "punishment", parts: ["pun", "ish", "ment"], type: "syllables", soundsCount: 3 },
      { word: "advancement", parts: ["ad", "vance", "ment"], type: "syllables", soundsCount: 3 },
      { word: "uniform", parts: ["u", "ni", "form"], type: "syllables", soundsCount: 3 },
      { word: "protection", parts: ["pro", "tec", "tion"], type: "syllables", soundsCount: 3 },
      { word: "remember", parts: ["re", "mem", "ber"], type: "syllables", soundsCount: 3 },
      { word: "confusion", parts: ["con", "fu", "sion"], type: "syllables", soundsCount: 3 },
      { word: "distribute", parts: ["dis", "tri", "bute"], type: "syllables", soundsCount: 3 },
      { word: "purposely", parts: ["pur", "pose", "ly"], type: "syllables", soundsCount: 3 },
      { word: "incentive", parts: ["in", "cen", "tive"], type: "syllables", soundsCount: 3 },
      { word: "appointment", parts: ["ap", "point", "ment"], type: "syllables", soundsCount: 3 },
      { word: "radio", parts: ["ra", "di", "o"], type: "syllables", soundsCount: 3 },
      { word: "invisible", parts: ["in", "vi", "si", "ble"], type: "syllables", soundsCount: 4 },
      { word: "temptation", parts: ["temp", "ta", "tion"], type: "syllables", soundsCount: 3 },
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
    instruction: "Rearrange the syllables to spell the word you hear",
    description: "Complex multi-syllable word construction",
    words: [
      { word: "nocturnally", parts: ["noc", "tur", "nal", "ly"], type: "syllables", soundsCount: 4 },
      { word: "cafeteria", parts: ["ca", "fe", "te", "ria"], type: "syllables", soundsCount: 4 },
      { word: "calculator", parts: ["cal", "cu", "la", "tor"], type: "syllables", soundsCount: 4 },
      { word: "intelligent", parts: ["in", "tel", "li", "gent"], type: "syllables", soundsCount: 4 },
      { word: "cemetery", parts: ["ce", "me", "te", "ry"], type: "syllables", soundsCount: 4 },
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
      { word: "elimination", parts: ["e", "li", "mi", "na", "tion"], type: "syllables", soundsCount: 5 },
      { word: "macaroni", parts: ["ma", "ca", "ro", "ni"], type: "syllables", soundsCount: 4 },
      { word: "association", parts: ["as", "so", "ci", "a", "tion"], type: "syllables", soundsCount: 5 },
      { word: "imagination", parts: ["i", "mag", "i", "na", "tion"], type: "syllables", soundsCount: 5 },
      { word: "formulation", parts: ["for", "mu", "la", "tion"], type: "syllables", soundsCount: 4 },
      { word: "disobedient", parts: ["dis", "o", "be", "di", "ent"], type: "syllables", soundsCount: 5 }
    ]
  }
];
