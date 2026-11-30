/**
 * Phonemic validation engine for Sound Trail.
 * Compares speech sounds (phonemes) rather than letters/spellings.
 */

export interface PhonemeComparisonResult {
  valid: boolean;
  phonemeCount1: number;
  phonemeCount2: number;
  changedPositions: number[];
  changedPosition: number | null;
  reason?: string;
}

/**
 * Canonical phoneme sequences for all Sound Trail vocabulary words.
 * Uses consistent English phoneme inventory so phoneme counts and
 * single-phoneme transitions are validated phonemically.
 */
export const SOUND_TRAIL_PHONEME_LEXICON: Record<string, string[]> = {
  // Level 1 (2 phonemes)
  ON: ['ɒ', 'n'],
  IN: ['ɪ', 'n'],
  IT: ['ɪ', 't'],
  AT: ['æ', 't'],
  AM: ['æ', 'm'],
  AN: ['æ', 'n'],
  ME: ['m', 'iː'],
  MY: ['m', 'aɪ'],
  BY: ['b', 'aɪ'],

  // Levels 2-4 (3 phonemes)
  CAT: ['k', 'æ', 't'],
  CAP: ['k', 'æ', 'p'],
  BAT: ['b', 'æ', 't'],
  BAG: ['b', 'æ', 'ɡ'],
  BUG: ['b', 'ʌ', 'ɡ'],
  POT: ['p', 'ɒ', 't'],
  HOT: ['h', 'ɒ', 't'],
  HAT: ['h', 'æ', 't'],
  MAT: ['m', 'æ', 't'],
  PEN: ['p', 'ɛ', 'n'],
  PAN: ['p', 'æ', 'n'],
  MAN: ['m', 'æ', 'n'],
  SIT: ['s', 'ɪ', 't'],
  SAT: ['s', 'æ', 't'],
  SAD: ['s', 'æ', 'd'],
  MAD: ['m', 'æ', 'd'],
  MAP: ['m', 'æ', 'p'],
  MOP: ['m', 'ɒ', 'p'],
  TOP: ['t', 'ɒ', 'p'],
  TAP: ['t', 'æ', 'p'],
  TAG: ['t', 'æ', 'ɡ'],
  RAG: ['r', 'æ', 'ɡ'],
  RIG: ['r', 'ɪ', 'ɡ'],
  WIG: ['w', 'ɪ', 'ɡ'],
  WIN: ['w', 'ɪ', 'n'],
  FIN: ['f', 'ɪ', 'n'],
  FIT: ['f', 'ɪ', 't'],
  FAT: ['f', 'æ', 't'],
  BUS: ['b', 'ʌ', 's'],
  RUG: ['r', 'ʌ', 'ɡ'],
  RUN: ['r', 'ʌ', 'n'],
  SUN: ['s', 'ʌ', 'n'],
  FIG: ['f', 'ɪ', 'ɡ'],
  PIG: ['p', 'ɪ', 'ɡ'],
  PIN: ['p', 'ɪ', 'n'],
  TEN: ['t', 'ɛ', 'n'],
  TAN: ['t', 'æ', 'n'],
  DOT: ['d', 'ɒ', 't'],
  DOG: ['d', 'ɒ', 'ɡ'],
  DIG: ['d', 'ɪ', 'ɡ'],
  FAN: ['f', 'æ', 'n'],

  // Levels 5-9 (4 phonemes)
  SLIP: ['s', 'l', 'ɪ', 'p'],
  CLIP: ['k', 'l', 'ɪ', 'p'],
  FLIP: ['f', 'l', 'ɪ', 'p'],
  FLAP: ['f', 'l', 'æ', 'p'],
  FLAT: ['f', 'l', 'æ', 't'],
  FLOAT: ['f', 'l', 'oʊ', 't'],
  FLEET: ['f', 'l', 'iː', 't'],
  SLIT: ['s', 'l', 'ɪ', 't'],
  SLOT: ['s', 'l', 'ɒ', 't'],
  SPOT: ['s', 'p', 'ɒ', 't'],
  SPIT: ['s', 'p', 'ɪ', 't'],
  SPIN: ['s', 'p', 'ɪ', 'n'],
  SPAN: ['s', 'p', 'æ', 'n'],
  TRIP: ['t', 'r', 'ɪ', 'p'],
  TRAP: ['t', 'r', 'æ', 'p'],
  TRAM: ['t', 'r', 'æ', 'm'],
  CRAM: ['k', 'r', 'æ', 'm'],
  CRAB: ['k', 'r', 'æ', 'b'],
  GRAB: ['ɡ', 'r', 'æ', 'b'],
  GRAD: ['ɡ', 'r', 'æ', 'd'],
  CLAP: ['k', 'l', 'æ', 'p'],
  PLOT: ['p', 'l', 'ɒ', 't'],
  PLOD: ['p', 'l', 'ɒ', 'd'],
  BAND: ['b', 'æ', 'n', 'd'],
  BEND: ['b', 'ɛ', 'n', 'd'],
  BENT: ['b', 'ɛ', 'n', 't'],
  RENT: ['r', 'ɛ', 'n', 't'],
  TENT: ['t', 'ɛ', 'n', 't'],
  TINT: ['t', 'ɪ', 'n', 't'],
  TINS: ['t', 'ɪ', 'n', 'z'],
  PINS: ['p', 'ɪ', 'n', 'z'],
  PANS: ['p', 'æ', 'n', 'z'],
  PANT: ['p', 'æ', 'n', 't'],
  PAST: ['p', 'æ', 's', 't'],
  POST: ['p', 'oʊ', 's', 't'],
  HOST: ['h', 'oʊ', 's', 't'],
  MOST: ['m', 'oʊ', 's', 't'],
  LOST: ['l', 'ɒ', 's', 't'],
  CLAD: ['k', 'l', 'æ', 'd'],
  CLAN: ['k', 'l', 'æ', 'n'],
  PLAN: ['p', 'l', 'æ', 'n'],
  PLOP: ['p', 'l', 'ɒ', 'p'],
  PROP: ['p', 'r', 'ɒ', 'p'],
  DROP: ['d', 'r', 'ɒ', 'p'],
  DRIP: ['d', 'r', 'ɪ', 'p'],
  FIST: ['f', 'ɪ', 's', 't'],
  FAST: ['f', 'æ', 's', 't'],
  LAST: ['l', 'æ', 's', 't'],
  LUST: ['l', 'ʌ', 's', 't'],
  DUST: ['d', 'ʌ', 's', 't'],
  DUSK: ['d', 'ʌ', 's', 'k'],
  DESK: ['d', 'ɛ', 's', 'k'],
  DISK: ['d', 'ɪ', 's', 'k'],
  RISK: ['r', 'ɪ', 's', 'k'],
  RINK: ['r', 'ɪ', 'ŋ', 'k'],
  SINK: ['s', 'ɪ', 'ŋ', 'k'],
  SUNK: ['s', 'ʌ', 'ŋ', 'k'],
  BUNK: ['b', 'ʌ', 'ŋ', 'k'],
  CAMP: ['k', 'æ', 'm', 'p'],
  RAMP: ['r', 'æ', 'm', 'p'],
  RUMP: ['r', 'ʌ', 'm', 'p'],
  BUMP: ['b', 'ʌ', 'm', 'p'],
  LUMP: ['l', 'ʌ', 'm', 'p'],
  LIMP: ['l', 'ɪ', 'm', 'p'],
  FLIT: ['f', 'l', 'ɪ', 't'],
  SLAT: ['s', 'l', 'æ', 't'],

  // Level 10 (5 phonemes)
  CLINK: ['k', 'l', 'ɪ', 'ŋ', 'k'],
  CLANK: ['k', 'l', 'æ', 'ŋ', 'k'],
  BLANK: ['b', 'l', 'æ', 'ŋ', 'k'],
  BLINK: ['b', 'l', 'ɪ', 'ŋ', 'k'],
  SLINK: ['s', 'l', 'ɪ', 'ŋ', 'k'],
  SLUNK: ['s', 'l', 'ʌ', 'ŋ', 'k'],
  FLUNK: ['f', 'l', 'ʌ', 'ŋ', 'k'],
  FLANK: ['f', 'l', 'æ', 'ŋ', 'k'],
  PLANK: ['p', 'l', 'æ', 'ŋ', 'k'],
  PRANK: ['p', 'r', 'æ', 'ŋ', 'k'],
  FRANK: ['f', 'r', 'æ', 'ŋ', 'k'],
  PLUNK: ['p', 'l', 'ʌ', 'ŋ', 'k'],
  PLINK: ['p', 'l', 'ɪ', 'ŋ', 'k'],
  BLEND: ['b', 'l', 'ɛ', 'n', 'd'],
  BLIND: ['b', 'l', 'aɪ', 'n', 'd'],
  BLOND: ['b', 'l', 'ɒ', 'n', 'd'],
  BLAND: ['b', 'l', 'æ', 'n', 'd'],
  BRAND: ['b', 'r', 'æ', 'n', 'd'],
  GRAND: ['ɡ', 'r', 'æ', 'n', 'd'],
  GRANT: ['ɡ', 'r', 'æ', 'n', 't'],
  GRUNT: ['ɡ', 'r', 'ʌ', 'n', 't'],
};

export function getWordPhonemes(word: string): string[] | null {
  const key = word.trim().toUpperCase();
  return SOUND_TRAIL_PHONEME_LEXICON[key] ?? null;
}

/**
 * Compares two words by their phoneme arrays (never by spelling/characters).
 * Returns whether they differ by exactly one phoneme and its 1-indexed position.
 */
export function compareWordPhonemes(word1: string, word2: string): PhonemeComparisonResult {
  const p1 = getWordPhonemes(word1);
  const p2 = getWordPhonemes(word2);

  if (!p1 || !p2) {
    return {
      valid: false,
      phonemeCount1: p1?.length ?? 0,
      phonemeCount2: p2?.length ?? 0,
      changedPositions: [],
      changedPosition: null,
      reason: `Missing phoneme transcription for ${!p1 ? word1 : word2}`,
    };
  }

  if (p1.length !== p2.length) {
    return {
      valid: false,
      phonemeCount1: p1.length,
      phonemeCount2: p2.length,
      changedPositions: [],
      changedPosition: null,
      reason: `Phoneme count mismatch: ${word1} (${p1.length}) vs ${word2} (${p2.length})`,
    };
  }

  const changedPositions: number[] = [];
  for (let i = 0; i < p1.length; i++) {
    if (p1[i] !== p2[i]) {
      changedPositions.push(i + 1);
    }
  }

  if (changedPositions.length !== 1) {
    return {
      valid: false,
      phonemeCount1: p1.length,
      phonemeCount2: p2.length,
      changedPositions,
      changedPosition: null,
      reason: `Expected 1 phoneme change between ${word1} and ${word2}, found ${changedPositions.length}`,
    };
  }

  return {
    valid: true,
    phonemeCount1: p1.length,
    phonemeCount2: p2.length,
    changedPositions,
    changedPosition: changedPositions[0],
  };
}
