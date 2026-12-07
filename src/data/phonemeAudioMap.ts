/**
 * phonemeAudioMap.ts
 * Dictionary mapping visual phoneme notations (IPA and ASCII representations)
 * to child-friendly descriptive sounds for Text-to-Speech (TTS) and screen readers.
 */

export const PHONEME_AUDIO_MAP: Record<string, string> = {
  // Single Consonants & Alphabet Sounds (spoken directly without IPA tags)
  '/p/': 'pa',
  '/b/': 'buh',
  '/t/': 'tuh',
  '/d/': 'duh',
  '/k/': 'ka',
  '/c/': 'ka',
  '/f/': 'fa',
  '/g/': 'gah',
  '/h/': 'huh',
  '/l/': 'la',
  '/m/': 'ma',
  '/n/': 'na',
  '/r/': 'rah',
  '/s/': 'sa',
  '/w/': 'waa',
  '/z/': 'za',
  '/v/': 'va',
  '/θ/': 'tha',
  '/ð/': 'dh',
  '/ʃ/': 'sha',
  '/ʒ/': 'zha',
  '/tʃ/': 'chaa',
  '/dʒ/': 'juh',
  '/ŋ/': 'ng',

  // Variant Keys for Conditional Sounds
  '/c_hard/': 'ka',
  '/c_soft/': 'sa',
  '/g_hard/': 'gah',
  '/g_soft/': 'juh',
  '/i_ai/': 'ai',
  '/i_ee/': 'eeh',
  '/j_juh/': 'juh',
  '/j_yuh/': 'yuh',
  '/o_aww/': 'aww',
  '/o_oo/': 'oo',
  '/o_oh/': 'oh',
  '/q_kuh/': 'ka',
  '/q_ka/': 'ka',
  '/q_kyuh/': 'kyuh',
  '/u_yuu/': 'yuu',
  '/u_uh/': 'uhh',
  '/u_oo/': 'oo',
  '/w_wuh/': 'waa',
  '/w_waa/': 'waa',
  '/w_vuh/': 'vuh',
  '/x_ksuh/': 'ksuh',
  '/x_zuh/': 'zuh',
  '/x_kzuh/': 'kzuh',
  '/y_yuh/': 'yuh',
  '/y_ya/': 'ya',

  // Single Vowels & Monophthongs
  '/a/': 'aa',
  '/a_short/': 'aa',
  '/e/': 'eh',
  '/i/': 'ih',
  '/i_short/': 'ih',
  '/iː/': 'eeh',
  '/ɪ/': 'ih',
  '/æ/': 'ae',
  '/ɑː/': 'aa',
  '/ɒ/': 'aww',
  '/o/': 'aww',
  '/ɔː/': 'aww',
  '/ʊ/': 'uu',
  '/uː/': 'oo',
  '/ʌ/': 'uhh',
  '/u/': 'uhh',
  '/ɜː/': 'er',
  '/ə/': 'uhh',

  // Diphthongs
  '/eɪ/': 'ay',
  '/aɪ/': 'eye',
  '/ɔɪ/': 'oy',
  '/aʊ/': 'ow',
  '/əʊ/': 'oh',
  '/oʊ/': 'oh',
  '/ɪə/': 'eer',
  '/eə/': 'air',
  '/ʊə/': 'oor',

  // Two-consonant clusters (blends)
  '/bl/': 'bluh',
  '/br/': 'bruh',
  '/cl/': 'cluh',
  '/cr/': 'cruh',
  '/dr/': 'druh',
  '/fl/': 'fluh',
  '/fr/': 'fruh',
  '/gl/': 'gluh',
  '/gr/': 'gruh',
  '/pl/': 'pluh',
  '/pr/': 'pruh',
  '/sl/': 'sluh',
  '/sm/': 'smuh',
  '/sn/': 'snuh',
  '/sp/': 'sp',
  '/st/': 'stuh',
  '/sk/': 'skuh',
  '/sw/': 'swuh',
  '/tr/': 'truh',
  '/tw/': 'twuh',
  '/dw/': 'dwuh',
  '/kw/': 'kwuh',
  '/gw/': 'gwuh',
  '/ʃr/': 'shruh',
  '/θr/': 'thruh',
  '/sf/': 'sfuh',
  '/sv/': 'svuh',

  // Three-consonant clusters
  '/spl/': 'spluh',
  '/spr/': 'spruh',
  '/str/': 'struh',
  '/skr/': 'skruh',
  '/skw/': 'skwuh',
  '/skl/': 'skluh',

  // Common ending clusters
  '/mp/': 'mp',
  '/nd/': 'nd',
  '/nt/': 'nt',
  '/ŋk/': 'nk',
  '/ŋg/': 'ngg',
  '/ld/': 'ld',
  '/lf/': 'lf',
  '/lk/': 'lk',
  '/lp/': 'lp',
  '/lt/': 'lt',
  '/rd/': 'rd',
  '/rk/': 'rk',
  '/rm/': 'rm',
  '/rn/': 'rn',
  '/rp/': 'rp',
  '/rt/': 'rt',
  '/ft/': 'ft',
  '/kt/': 'kt',
  '/ks/': 'x',
  '/ps/': 'ps',
  '/ts/': 'ts',

  // Additional ASCII / app-specific phoneme representations used in games
  '/sh/': 'sha',
  '/ch/': 'chaa',
  '/th/': 'tha',
  '/ee/': 'eeh',
  '/oo/': 'oo',
  '/ue/': 'oo',
  '/ae/': 'ae',
  '/ie/': 'eye',
  '/ah/': 'aa',
  '/ai/': 'ay',
  '/oe/': 'oh',
  '/uh/': 'uhh'
};

export const WORD_PHONEME_OVERRIDES: Record<string, Record<string, string>> = {
  'aspect': {
    '/a/': 'ae',
    '/ae/': 'ae'
  },
  'ant': {
    '/a/': 'aa',
    '/ae/': 'aa'
  },
  'dog': {
    '/o/': 'aww'
  },
  'open': {
    '/o/': 'oh'
  },
  'orange': {
    '/o/': 'o_short'
  }
};

export const getPhonemeAudioStr = (phoneme: string, word?: string): string => {
  // 1. Check if this specific word has an override for this phoneme
  if (word && WORD_PHONEME_OVERRIDES[word.toLowerCase()]?.[phoneme]) {
    return WORD_PHONEME_OVERRIDES[word.toLowerCase()][phoneme];
  }
  // 2. Fallback to the standard map
  return PHONEME_AUDIO_MAP[phoneme] || phoneme;
};

export default PHONEME_AUDIO_MAP;
