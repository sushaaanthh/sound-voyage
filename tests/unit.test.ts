import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validatePasswordStrength,
  isValidEmail,
  isValidGameId,
  getMaxLevelForGame,
  isLevelUnlockedForProgressor,
  generateSecureProgressorId,
  isSafeAvatarUrl,
} from '@/lib/security';
import {
  getSpokenPhonemeSSML,
  formatQuestionForTTS,
  getPronunciationCue,
  formatSoundPopQuestionText,
  getPositionPilotPronunciationCue,
  formatPositionPilotVisibleQuestion,
  formatPositionPilotSpokenQuestion,
  formatPositionPilotTTSSSML,
} from '@/utils/audioUtils';
import { getPhonemeAudioStr } from '@/data/phonemeAudioMap';
import { scrubTelemetryText } from '@/lib/monitoring';
import { soundPopData } from '@/data/soundPopData';
import { positionPilotData } from '@/data/positionPilotData';
import { soundTrailData } from '@/data/soundTrailData';
import {
  compareWordPhonemes,
  getWordPhonemes,
  SOUND_TRAIL_PHONEME_LEXICON,
} from '@/utils/soundTrailPhonemes';
import { soundSyncData } from '@/data/soundSyncData';
import {
  soundSorterLevelData,
  SOUND_SORTER_IPA_MAP,
  formatSoundSorterPartForTTS,
} from '@/data/soundSorterData';
import gameData from '@/data/gameData.json' with { type: 'json' };

test('validatePasswordStrength enforces complexity without breaking valid strong passwords', () => {
  assert.notEqual(validatePasswordStrength(''), null);
  assert.notEqual(validatePasswordStrength('Short1A'), null);
  assert.notEqual(validatePasswordStrength('alllowercase12'), null);
  assert.notEqual(validatePasswordStrength('ALLUPPERCASE12'), null);
  assert.notEqual(validatePasswordStrength('NoDigitsHere'), null);
  assert.notEqual(validatePasswordStrength('A1a' + 'x'.repeat(130)), null);
  assert.equal(validatePasswordStrength('SoundVoyage1'), null);
});

test('isValidEmail validates format and length bounds', () => {
  assert.equal(isValidEmail('practitioner@clinic.org'), true);
  assert.equal(isValidEmail('  parent+1@example.co.in '), true);
  assert.equal(isValidEmail('not-an-email'), false);
  assert.equal(isValidEmail(''), false);
  assert.equal(isValidEmail(`${'a'.repeat(315)}@b.com`), false);
});

test('isLevelUnlockedForProgressor enforces Level 1/2 progression and Level 3+ practitioner gate with aliases', () => {
  assert.equal(isLevelUnlockedForProgressor('sound-pop', 1, [], []), true);
  assert.equal(isLevelUnlockedForProgressor('sound-pop', 2, [], []), false);
  assert.equal(isLevelUnlockedForProgressor('sound-pop', 2, ['sound-pop-1'], []), true);
  assert.equal(isLevelUnlockedForProgressor('sound-pop', 2, ['phoneme-pop-1'], []), true);
  assert.equal(isLevelUnlockedForProgressor('sound-pop', 3, ['sound-pop-1', 'sound-pop-2'], []), false);
  assert.equal(isLevelUnlockedForProgressor('sound-pop', 3, [], ['sound-pop-3']), true);
  assert.equal(isLevelUnlockedForProgressor('sound-pop', 3, [], ['phoneme-pop-3']), true);
  assert.equal(isLevelUnlockedForProgressor('sound-sync', 3, [], ['sound-synk-3']), true);
  assert.equal(isLevelUnlockedForProgressor('sound-synk', 2, ['sound-sync-1'], []), true);
  assert.equal(isLevelUnlockedForProgressor('sound-pop', 0, [], []), false);
  assert.equal(isLevelUnlockedForProgressor('sound-pop', 11, [], ['sound-pop-11']), false);
  assert.equal(isLevelUnlockedForProgressor('sound-pop', 21, [], ['sound-pop-21']), false);

  // Completed Level 3+ remains replayable, while unrelated games stay locked independently
  assert.equal(isLevelUnlockedForProgressor('position-pilot', 4, ['position-pilot-4'], []), true);
  assert.equal(isLevelUnlockedForProgressor('sound-trail', 2, ['sound-pop-1'], []), false);
  assert.equal(isLevelUnlockedForProgressor('sound-sorter', 3, [], ['position-pilot-3']), false);
  assert.equal(isLevelUnlockedForProgressor('unknown-game', 1, [], []), false);
  for (const g of ['sound-pop', 'position-pilot', 'sound-trail', 'sound-synk', 'sound-sorter']) {
    assert.equal(getMaxLevelForGame(g), 10);
    assert.equal(isLevelUnlockedForProgressor(g, 1, [], []), true);
    assert.equal(isLevelUnlockedForProgressor(g, 2, [], []), false);
    assert.equal(isLevelUnlockedForProgressor(g, 10, [], []), false);
  }
});

test('isValidGameId accepts known games and rejects unknown IDs', () => {
  for (const id of ['sound-pop', 'phoneme-pop', 'position-pilot', 'sound-trail', 'sound-synk', 'sound-sync', 'sound-sorter']) {
    assert.equal(isValidGameId(id), true);
  }
  assert.equal(isValidGameId('unknown-game'), false);
  assert.equal(isValidGameId('../admin'), false);
});

test('generateSecureProgressorId produces PRG-XXXXXX format with randomness', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 20; i++) {
    const id = generateSecureProgressorId();
    assert.match(id, /^PRG-[A-Z0-9]{6}$/);
    seen.add(id);
  }
  assert.equal(seen.size, 20);
});

test('isSafeAvatarUrl blocks XSS and insecure schemes while allowing HTTPS and local paths', () => {
  assert.equal(isSafeAvatarUrl('javascript:alert(1)'), false);
  assert.equal(isSafeAvatarUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeAvatarUrl('//evil.example/img.png'), false);
  assert.equal(isSafeAvatarUrl('http://example.com/a.png'), false);
  assert.equal(isSafeAvatarUrl(null), false);
  assert.equal(isSafeAvatarUrl('https://abc.supabase.co/storage/v1/object/public/avatars/u-1.png'), true);
  assert.equal(isSafeAvatarUrl('/sv_vector.png'), true);
});

test('audioUtils maps Sound Pop phonemes to spoken SSML cues without letter names', () => {
  assert.equal(getSpokenPhonemeSSML('/b/'), '<sub alias="buh">b</sub>');
  assert.equal(getSpokenPhonemeSSML('/k/'), '<sub alias="kuh">k</sub>');
  assert.equal(getSpokenPhonemeSSML('/m/'), '<sub alias="mmm">m</sub>');
  assert.equal(getSpokenPhonemeSSML('/s/'), '<sub alias="sss">s</sub>');
  assert.equal(getSpokenPhonemeSSML('/f/'), '<sub alias="fff">f</sub>');
  assert.equal(getSpokenPhonemeSSML('/sh/'), '<sub alias="shh">sh</sub>');
  assert.equal(getSpokenPhonemeSSML('/a/'), '<sub alias="aah">a</sub>');
  assert.equal(
    formatQuestionForTTS(1, { targetSound: '/sh/' }, '/sh/'),
    'Does the word contain the <break time="200ms"/><sub alias="shh">sh</sub><break time="200ms"/> sound?'
  );
  assert.equal(
    formatQuestionForTTS(3, { targetSound: '/k/' }, '/k/'),
    'Select the picture with the <break time="200ms"/><sub alias="kuh">k</sub><break time="200ms"/> sound.'
  );
  assert.equal(getPronunciationCue('/b/'), 'Buh');
  assert.equal(getPronunciationCue('/c/'), 'Kuh');
  assert.equal(getPronunciationCue('hard /g/'), 'Guh');
  assert.equal(getPronunciationCue('short /ae/'), 'Aah');
  assert.equal(
    formatSoundPopQuestionText(1, { pronunciationCue: 'Buh' }, '/b/'),
    "Does the word contain the 'buh' sound?"
  );
  assert.equal(
    formatSoundPopQuestionText(7, { pronunciationCue: 'Kuh' }, '/k/'),
    "Select the picture that ends with the 'kuh' sound."
  );
  assert.ok(getPhonemeAudioStr('/o/', 'dog'));
});

test('Sound Pop dataset preserves all 197 questions and enriches pronunciation metadata', () => {
  assert.equal(soundPopData.length, 10);
  const counts = soundPopData.map((lvl) => lvl.questions.length);
  assert.deepEqual(counts, [19, 20, 20, 20, 20, 13, 20, 20, 30, 15]);
  assert.equal(
    counts.reduce((sum, n) => sum + n, 0),
    197
  );

  for (const lvl of soundPopData) {
    for (const q of lvl.questions) {
      assert.ok(q.pronunciationCue && q.pronunciationCue.length > 0);
      assert.ok(q.grapheme && q.grapheme.length > 0);
      assert.ok(Array.isArray(q.exampleWords) && q.exampleWords.length > 0);
      assert.ok(q.questionText && !q.questionText.includes('/'));
      assert.ok(Array.isArray(q.answerOptions) && q.answerOptions.length >= 2);
      assert.ok(q.audioText && q.audioText.length > 0);
    }
  }

  // Grapheme-vs-sound distinctions preserved with original answer keys
  const level3 = soundPopData[2];
  assert.equal(level3.questions[0].targetSound, '/k/');
  assert.equal(level3.questions[0].pronunciationCue, 'Kuh');
  assert.equal(level3.questions[0].grapheme, 'c');
  assert.equal(level3.questions[0].correctAnswer, 'cat');

  const level5 = soundPopData[4];
  assert.equal(level5.questions[9].targetSound, '/k/');
  assert.equal(level5.questions[9].pronunciationCue, 'Kuh');
  assert.equal(level5.questions[9].grapheme, 'k');
  assert.equal(level5.questions[9].correctAnswer, 'ask');

  const level6 = soundPopData[5];
  assert.equal(level6.questions[0].targetSound, '/k/');
  assert.equal(level6.questions[0].grapheme, 'c / k / ck');
  assert.deepEqual(level6.questions[0].correctAnswers, ['brick', 'back', 'cake']);

  const level7 = soundPopData[6];
  assert.equal(level7.questions[11].targetSound, '/g/');
  assert.equal(level7.questions[11].pronunciationCue, 'Guh');
  assert.equal(level7.questions[11].correctAnswer, 'fig');

  const level8 = soundPopData[7];
  assert.equal(level8.questions[0].targetSound, '/ae/');
  assert.equal(level8.questions[0].pronunciationCue, 'Aah');
  assert.equal(level8.questions[0].word, 'Cap');
  assert.equal(level8.questions[0].correctAnswer, 'YES');
});

test('scrubTelemetryText redacts credentials, tokens, and emails', () => {
  const scrubbed = scrubTelemetryText(
    'Failed Bearer eyJhbGciOiJIUzI1NiJ9.abc.def for parent@example.com\nnewline'
  );
  assert.equal(scrubbed.includes('eyJhbGci'), false);
  assert.equal(scrubbed.includes('parent@example.com'), false);
  assert.ok(scrubbed.includes('[REDACTED]') || scrubbed.includes('[JWT_REDACTED]'));
  assert.ok(scrubbed.includes('[EMAIL_REDACTED]'));
});

test('game datasets maintain valid non-empty level configurations', () => {
  assert.ok(soundPopData.length >= 5);
  assert.ok(positionPilotData.length >= 5);
  assert.ok(soundTrailData.length >= 5);
  assert.ok(soundSyncData.length >= 5);
  assert.ok(gameData && typeof gameData === 'object');
  for (const lvl of soundPopData) {
    assert.ok(Array.isArray(lvl.questions) && lvl.questions.length > 0);
  }
  for (const lvl of soundTrailData) {
    assert.ok(Array.isArray(lvl.chains) && lvl.chains.length > 0);
  }
});

test('Position Pilot maps target sounds to readable pronunciation cues without letter names', () => {
  assert.equal(getPositionPilotPronunciationCue('d', 'DOLL'), 'Duh');
  assert.equal(getPositionPilotPronunciationCue('p', 'PINE'), 'Puh');
  assert.equal(getPositionPilotPronunciationCue('m', 'MASK'), 'Mmm');
  assert.equal(getPositionPilotPronunciationCue('s', 'SNAKE'), 'Sss');
  assert.equal(getPositionPilotPronunciationCue('f', 'FAST'), 'Fff');
  assert.equal(getPositionPilotPronunciationCue('l', 'FILL'), 'Lll');
  assert.equal(getPositionPilotPronunciationCue('n', 'NET'), 'Nnn');
  assert.equal(getPositionPilotPronunciationCue('sh', 'SHY'), 'Shh');
  assert.equal(getPositionPilotPronunciationCue('ch', 'CHIME'), 'Chuh');
  assert.equal(getPositionPilotPronunciationCue('r', 'RED'), 'Ruh');
  assert.equal(getPositionPilotPronunciationCue('ai', 'AIM'), 'Ay');
  assert.equal(getPositionPilotPronunciationCue('/aɪ/', 'TIME'), 'Eye');
  assert.equal(getPositionPilotPronunciationCue('i', 'SPINS'), 'Ih');
  assert.equal(getPositionPilotPronunciationCue('ee', 'DEEP'), 'Eee');
  assert.equal(getPositionPilotPronunciationCue('ae', 'PLANE'), 'Ay');
  assert.equal(getPositionPilotPronunciationCue('ue', 'CRUDE'), 'Oo');
  assert.equal(getPositionPilotPronunciationCue('o', 'SHOP'), 'Aww');
  assert.equal(getPositionPilotPronunciationCue('o', 'OPEN'), 'Oh');
  assert.equal(getPositionPilotPronunciationCue('u', 'SUN'), 'Uhh');
  assert.equal(getPositionPilotPronunciationCue('u', 'TOFU'), 'Oo');
  assert.equal(getPositionPilotPronunciationCue('e', 'EGG'), 'Eh');
  assert.equal(getPositionPilotPronunciationCue('e', 'CAFE'), 'Ay');

  assert.equal(
    formatPositionPilotVisibleQuestion('/d/', 'DOLL'),
    'Where do you hear the /d/ sound?'
  );
  assert.equal(
    formatPositionPilotSpokenQuestion('Duh', 'DOLL'),
    'Where do you hear the duh sound?'
  );
  assert.equal(
    formatPositionPilotSpokenQuestion('Eye', 'AIM'),
    'Where do you hear the eye sound?'
  );
  assert.equal(
    formatPositionPilotTTSSSML('Shh'),
    'Where do you hear the <phoneme alphabet="ipa" ph="ʃ">shh</phoneme> sound?'
  );
  assert.equal(
    formatPositionPilotTTSSSML('Chuh'),
    'Where do you hear the <phoneme alphabet="ipa" ph="tʃ">chuh</phoneme> sound?'
  );
  assert.equal(
    formatPositionPilotTTSSSML('Duh'),
    'Where do you hear the duh sound?'
  );
});

test('Position Pilot dataset preserves all 10 levels, 266 questions, word lists, and answer keys', () => {
  assert.equal(positionPilotData.length, 10);
  assert.deepEqual(
    positionPilotData.map((l) => l.level),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );

  const counts = positionPilotData.map((l) => l.questions.length);
  assert.deepEqual(counts, [9, 10, 20, 40, 40, 40, 36, 25, 23, 23]);
  assert.equal(counts.reduce((sum, n) => sum + n, 0), 266);

  for (const lvl of positionPilotData) {
    for (const q of lvl.questions) {
      assert.ok(q.targetSound.length > 0);
      assert.match(q.visiblePhoneticNotation, /^\/.+\/$/);
      assert.ok(q.spokenPronunciationCue.length >= 2);
      assert.equal(q.exampleWord, q.word);
      assert.ok(['START', 'MIDDLE', 'END'].includes(String(q.position)));
      assert.ok(['BEGINNING', 'MIDDLE', 'END'].includes(String(q.correctPosition)));
      assert.equal(q.visibleQuestionText, `Where do you hear the ${q.visiblePhoneticNotation} sound?`);
      assert.equal(q.spokenQuestionText.includes('/'), false);
      assert.equal(q.spokenQuestionText, `Where do you hear the ${q.spokenPronunciationCue.toLowerCase()} sound?`);
      assert.ok(q.spokenTTSSSML && q.spokenTTSSSML.length > 0);
      if (q.targetSound === 'sh') {
        assert.ok(q.spokenTTSSSML.includes('<phoneme alphabet="ipa" ph="ʃ">shh</phoneme>'));
      }
      if (q.targetSound === 'ch') {
        assert.ok(q.spokenTTSSSML.includes('<phoneme alphabet="ipa" ph="tʃ">chuh</phoneme>'));
      }
      // Cache compatibility: ensure new spoken text differs from legacy raw-phoneme prompt
      assert.notEqual(
        q.spokenQuestionText,
        `Where do you hear the ${q.targetSound} sound, in the word '${q.word.toUpperCase()}'?`
      );
    }
  }

  // Spot-check representative questions across levels
  assert.equal(positionPilotData[0].questions[0].word, 'DOLL');
  assert.equal(positionPilotData[0].questions[0].correctPosition, 'BEGINNING');
  assert.equal(positionPilotData[0].questions[0].visibleQuestionText, 'Where do you hear the /d/ sound?');
  assert.equal(positionPilotData[0].questions[0].spokenQuestionText, 'Where do you hear the duh sound?');

  assert.equal(positionPilotData[1].questions[0].word, 'RIDDLE');
  assert.equal(positionPilotData[1].questions[0].correctPosition, 'MIDDLE');
  assert.equal(positionPilotData[1].questions[3].word, 'PLANE');
  assert.equal(positionPilotData[1].questions[3].spokenPronunciationCue, 'Ay');

  assert.equal(positionPilotData[2].questions.every((q) => q.targetSound === 'sh' && q.spokenPronunciationCue === 'Shh'), true);

  assert.equal(positionPilotData[7].questions[0].word, 'AIM');
  assert.equal(positionPilotData[7].questions[0].visiblePhoneticNotation, '/ai/');
  assert.equal(positionPilotData[7].questions[0].spokenPronunciationCue, 'Ay');
  assert.equal(positionPilotData[7].questions[0].correctPosition, 'BEGINNING');
});

test('Sound Trail phonemic engine validates phoneme sequences and single-phoneme transitions', () => {
  assert.deepEqual(compareWordPhonemes('CAT', 'CAP'), {
    valid: true,
    phonemeCount1: 3,
    phonemeCount2: 3,
    changedPositions: [3],
    changedPosition: 3,
  });
  assert.deepEqual(compareWordPhonemes('FLOAT', 'FLEET'), {
    valid: true,
    phonemeCount1: 4,
    phonemeCount2: 4,
    changedPositions: [3],
    changedPosition: 3,
  });
  assert.deepEqual(compareWordPhonemes('CLINK', 'CLANK'), {
    valid: true,
    phonemeCount1: 5,
    phonemeCount2: 5,
    changedPositions: [3],
    changedPosition: 3,
  });
  // Detects 2-phoneme change (e.g. US /ʌ s/ vs AS /æ z/)
  const multiChange = compareWordPhonemes('CAT', 'BUG');
  assert.equal(multiChange.valid, false);
  assert.equal(multiChange.changedPositions.length, 3);
});

test('Sound Trail dataset uses real English words, valid phoneme counts, and continuous 1-phoneme chains across all 10 levels', () => {
  assert.equal(soundTrailData.length, 10);
  assert.deepEqual(
    soundTrailData.map((l) => l.level),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );
  assert.deepEqual(
    soundTrailData.map((l) => l.phonemeCount),
    [2, 3, 3, 3, 4, 4, 4, 4, 4, 5]
  );

  const disallowedNonWords = new Set(['PLAT', 'BLENT', 'DRAM', 'CAS', 'MAS', 'MIS', 'FID', 'RONCH', 'TONCH', 'DREEP', 'FREEP']);

  for (const level of soundTrailData) {
    assert.equal(level.chains.length, 4);
    for (const chain of level.chains) {
      assert.equal(chain.words.length, level.nodeCount);
      assert.equal(chain.positions.length, chain.words.length - 1);

      for (const word of chain.words) {
        assert.equal(disallowedNonWords.has(word.toUpperCase()), false, `Unexpected non-word: ${word}`);
        const phonemes = getWordPhonemes(word);
        assert.ok(phonemes, `Missing phoneme entry for ${word} in Level ${level.level}`);
        assert.equal(
          phonemes.length,
          level.phonemeCount,
          `Word ${word} in Level ${level.level} has ${phonemes.length} phonemes, expected ${level.phonemeCount}`
        );
        assert.ok(SOUND_TRAIL_PHONEME_LEXICON[word.toUpperCase()]);
      }

      for (let i = 0; i < chain.words.length - 1; i++) {
        const w1 = chain.words[i];
        const w2 = chain.words[i + 1];
        const expectedPos = chain.positions[i];
        const cmp = compareWordPhonemes(w1, w2);
        assert.equal(cmp.valid, true, `Invalid transition ${w1} -> ${w2} in Level ${level.level}: ${cmp.reason}`);
        assert.equal(
          cmp.changedPosition,
          expectedPos,
          `Position mismatch for ${w1} -> ${w2} in Level ${level.level}: got ${cmp.changedPosition}, expected ${expectedPos}`
        );
      }
    }
  }
});

test('Sound Sorter dataset preserves all 10 levels, 194 words, accurate IPA phonemes, and syllable breakdowns', () => {
  assert.equal(soundSorterLevelData.length, 10);
  assert.deepEqual(
    soundSorterLevelData.map((l) => l.level),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );

  const totalWords = soundSorterLevelData.reduce((sum, l) => sum + l.words.length, 0);
  assert.equal(totalWords, 194);

  // Levels 1-6: IPA phonemes without artificial consonant vowels
  for (const lvl of soundSorterLevelData.slice(0, 6)) {
    for (const item of lvl.words) {
      assert.equal(item.type, 'phonemes');
      assert.equal(item.parts.length, item.soundsCount, `Mismatch for ${item.word} in Level ${lvl.level}`);
      for (const p of item.parts) {
        assert.ok(SOUND_SORTER_IPA_MAP[p], `Missing IPA map for ${p} in ${item.word} (L${lvl.level})`);
        const ssml = formatSoundSorterPartForTTS(p, 'phonemes');
        assert.match(ssml, /^<phoneme alphabet="ipa" ph="[^"]+">[^<]+<\/phoneme>$/);
        assert.equal(ssml.includes('tuh'), false);
        assert.equal(ssml.includes('puh'), false);
        assert.equal(ssml.includes('kuh'), false);
      }
    }
  }

  // Levels 7-10: Syllable breakdowns
  for (const lvl of soundSorterLevelData.slice(6)) {
    for (const item of lvl.words) {
      assert.equal(item.type, 'syllables');
      assert.equal(item.parts.length, item.soundsCount, `Mismatch for ${item.word} in Level ${lvl.level}`);
      for (const syl of item.parts) {
        const tts = formatSoundSorterPartForTTS(syl, 'syllables');
        assert.ok(tts.length > 0);
      }
    }
  }

  // Spot-check audited phoneme and syllable corrections
  const box = soundSorterLevelData[1].words.find((w) => w.word === 'BOX');
  assert.deepEqual(box?.parts, ['/b/', '/ɒ/', '/k/', '/s/']);
  assert.equal(box?.soundsCount, 4);

  const gang = soundSorterLevelData[3].words.find((w) => w.word === 'GANG');
  assert.deepEqual(gang?.parts, ['/ɡ/', '/æ/', '/ŋ/']);
  assert.equal(gang?.soundsCount, 3);

  const toss = soundSorterLevelData[5].words.find((w) => w.word === 'TOSS');
  assert.deepEqual(toss?.parts, ['/t/', '/ɒ/', '/s/']);
  assert.equal(toss?.soundsCount, 3);

  const plastic = soundSorterLevelData[6].words.find((w) => w.word === 'plastic');
  assert.deepEqual(plastic?.parts, ['plas', 'tic']);

  const elevator = soundSorterLevelData[8].words.find((w) => w.word === 'elevator');
  assert.deepEqual(elevator?.parts, ['el', 'e', 'va', 'tor']);

  const vocab = soundSorterLevelData[9].words.find((w) => w.word === 'vocabulary');
  assert.deepEqual(vocab?.parts, ['vo', 'cab', 'u', 'lar', 'y']);
});

test('Sound Sync dataset preserves all 10 levels, identical/vowel/homophone progression, and pair pools', () => {
  assert.equal(soundSyncData.length, 10);
  assert.deepEqual(
    soundSyncData.map((l) => l.mode),
    ['identical', 'identical', 'identical', 'vowel', 'vowel', 'vowel', 'homophone', 'homophone', 'homophone', 'homophone']
  );
  for (const lvl of soundSyncData) {
    assert.ok(lvl.wordPool.length >= lvl.pairCount, `Level ${lvl.level} pool smaller than pairCount`);
    for (const pair of lvl.wordPool) {
      assert.ok(pair.word1.trim().length > 0 && pair.word2.trim().length > 0);
    }
  }
});
