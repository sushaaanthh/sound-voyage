import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validatePasswordStrength,
  isValidEmail,
  isValidGameId,
  normalizeGameId,
  getCanonicalRouteGameId,
  hasLevelKey,
  hasBadgeKey,
  hasCompletedAllLevelsForGame,
  getMaxLevelForGame,
  isLevelUnlockedForProgressor,
  generateSecureProgressorId,
  isSafeAvatarUrl,
} from '@/lib/security';
import {
  buildProgressorNotifications,
  getGameDisplayName,
  getUnreadNotificationCount,
  getUnseenBadgeIds,
  markAllBadgesViewed,
  markNotificationRead,
  mergeNotificationStates,
} from '@/lib/notifications';
import {
  getSpokenPhonemeSSML,
  formatQuestionForTTS,
  getPronunciationCue,
  formatSoundPopQuestionText,
  getSoundPilotPronunciationCue,
  formatSoundPilotVisibleQuestion,
  formatSoundPilotSpokenQuestion,
  formatSoundPilotTTSSSML,
  getSoundPilotSpokenWord,
} from '@/utils/audioUtils';
import { getPhonemeAudioStr } from '@/data/phonemeAudioMap';
import { scrubTelemetryText } from '@/lib/monitoring';
import { soundPopData } from '@/data/soundPopData';
import { soundPilotData } from '@/data/soundPilotData';
import { soundTrailData } from '@/data/soundTrailData';
import {
  compareWordPhonemes,
  getWordPhonemes,
  SOUND_TRAIL_PHONEME_LEXICON,
} from '@/utils/soundTrailPhonemes';
import { soundSyncData, getSoundSyncSpokenText } from '@/data/soundSyncData';
import {
  soundSorterLevelData,
  SOUND_SORTER_IPA_MAP,
  SOUND_SORTER_DISPLAY_CUE_MAP,
  getSoundSorterDisplayCue,
  pickDistinctSoundSorterDistractor,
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
  assert.equal(isLevelUnlockedForProgressor('sound-pilot', 4, ['sound-pilot-4'], []), true);
  assert.equal(isLevelUnlockedForProgressor('sound-pilot', 4, ['position-pilot-4'], []), true);
  assert.equal(isLevelUnlockedForProgressor('sound-pilot', 2, ['position-pilot-1'], []), true);
  assert.equal(isLevelUnlockedForProgressor('sound-pilot', 3, [], ['position-pilot-3']), true);
  assert.equal(normalizeGameId('position-pilot'), 'sound-pilot');
  assert.equal(hasLevelKey(['position-pilot-2'], 'sound-pilot', 2), true);
  assert.equal(hasBadgeKey(['position-pilot-master'], 'sound-pilot'), true);
  assert.equal(isLevelUnlockedForProgressor('sound-trail', 2, ['sound-pop-1'], []), false);
  assert.equal(isLevelUnlockedForProgressor('sound-sorter', 3, [], ['sound-pilot-3']), false);
  assert.equal(isLevelUnlockedForProgressor('unknown-game', 1, [], []), false);
  for (const g of ['sound-pop', 'sound-pilot', 'position-pilot', 'sound-trail', 'sound-synk', 'sound-sorter']) {
    assert.equal(getMaxLevelForGame(g), 10);
    assert.equal(isLevelUnlockedForProgressor(g, 1, [], []), true);
    assert.equal(isLevelUnlockedForProgressor(g, 2, [], []), false);
    assert.equal(isLevelUnlockedForProgressor(g, 10, [], []), false);
  }
});

test('isValidGameId accepts known games and rejects unknown IDs', () => {
  for (const id of ['sound-pop', 'phoneme-pop', 'sound-pilot', 'position-pilot', 'sound-trail', 'sound-synk', 'sound-sync', 'sound-sorter']) {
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

test('audioUtils maps Sound Pop phonemes to standardized spoken SSML cues without letter names', () => {
  assert.equal(getSpokenPhonemeSSML('/b/'), '<sub alias="buh">b</sub>');
  assert.equal(getSpokenPhonemeSSML('/k/'), '<phoneme alphabet="ipa" ph="kɑː">ka</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/m/'), '<phoneme alphabet="ipa" ph="mɑː">ma</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/p/'), '<phoneme alphabet="ipa" ph="pɑː">pa</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/r/'), '<phoneme alphabet="ipa" ph="ɹɑː">rah</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/w/'), '<phoneme alphabet="ipa" ph="wɑː">waa</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/g/'), '<phoneme alphabet="ipa" ph="ɡɑː">gah</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/s/'), '<phoneme alphabet="ipa" ph="sɑː">sa</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/f/'), '<phoneme alphabet="ipa" ph="fɑː">fa</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/sh/'), '<phoneme alphabet="ipa" ph="ʃɑː">sha</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/ch/'), '<phoneme alphabet="ipa" ph="tʃɑː">chaa</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/ee/'), '<phoneme alphabet="ipa" ph="iː">eeh</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/t/'), '<phoneme alphabet="ipa" ph="tɑː">tah</phoneme>');
  assert.equal(getPronunciationCue('/t/'), 'Tah');
  assert.equal(getPhonemeAudioStr('/t/'), 'tah');
  assert.equal(getSpokenPhonemeSSML('/a/', 'ant'), '<phoneme alphabet="ipa" ph="ɑː">aa</phoneme>');
  assert.equal(getSpokenPhonemeSSML('/a/', 'aspect'), '<phoneme alphabet="ipa" ph="æ">ae</phoneme>');
  assert.equal(
    formatQuestionForTTS(1, { targetSound: '/sh/' }, '/sh/'),
    'Does the word contain the <break time="200ms"/><phoneme alphabet="ipa" ph="ʃɑː">sha</phoneme><break time="200ms"/> sound?'
  );
  assert.equal(
    formatQuestionForTTS(3, { targetSound: '/k/' }, '/k/'),
    'Select the picture with the <break time="200ms"/><phoneme alphabet="ipa" ph="kɑː">ka</phoneme><break time="200ms"/> sound.'
  );
  assert.equal(getPronunciationCue('/b/'), 'Buh');
  assert.equal(getPronunciationCue('/c/'), 'Ka');
  assert.equal(getPronunciationCue('/w/'), 'Waa');
  assert.equal(getPronunciationCue('/p/'), 'Pa');
  assert.equal(getPronunciationCue('/r/'), 'Rah');
  assert.equal(getPronunciationCue('hard /g/'), 'Gah');
  assert.equal(getPronunciationCue('/sh/'), 'Sha');
  assert.equal(getPronunciationCue('/m/'), 'Ma');
  assert.equal(getPronunciationCue('/ch/'), 'Chaa');
  assert.equal(getPronunciationCue('/ee/'), 'Eeh');
  assert.equal(getPronunciationCue('/a/', 'ant'), 'Aa');
  assert.equal(getPronunciationCue('/a/', 'aspect'), 'Ae');
  assert.equal(getPronunciationCue('short /ae/'), 'Ae');
  assert.equal(
    formatSoundPopQuestionText(1, { pronunciationCue: 'Buh' }, '/b/'),
    "Does the word contain the 'buh' sound?"
  );
  assert.equal(
    formatSoundPopQuestionText(7, { pronunciationCue: 'Ka' }, '/k/'),
    "Select the picture that ends with the 'ka' sound."
  );
  assert.equal(getPhonemeAudioStr('/a/', 'aspect'), 'ae');
  assert.equal(getPhonemeAudioStr('/a/', 'ant'), 'aa');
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

  // Grapheme-vs-sound distinctions preserved with standardized cues and audited answer keys
  const level3 = soundPopData[2];
  assert.equal(level3.questions[0].targetSound, '/k/');
  assert.equal(level3.questions[0].pronunciationCue, 'Ka');
  assert.equal(level3.questions[0].grapheme, 'c');
  assert.equal(level3.questions[0].correctAnswer, 'cat');
  assert.equal(level3.questions[13].correctAnswer, 'ant');
  assert.equal(level3.questions[13].pronunciationCue, 'Aa');

  const level5 = soundPopData[4];
  assert.equal(level5.questions[7].targetSound, '/ae/');
  assert.equal(level5.questions[7].pronunciationCue, 'Ae');
  assert.equal(level5.questions[7].correctAnswer, 'Map');
  assert.equal(level5.questions[9].targetSound, '/k/');
  assert.equal(level5.questions[9].pronunciationCue, 'Ka');
  assert.equal(level5.questions[9].grapheme, 'k');
  assert.equal(level5.questions[9].correctAnswer, 'ask');
  assert.equal(level5.questions[19].correctAnswer, 'ant');
  assert.equal(level5.questions[19].pronunciationCue, 'Aa');

  const level6 = soundPopData[5];
  assert.equal(level6.questions[0].targetSound, '/k/');
  assert.equal(level6.questions[0].pronunciationCue, 'Ka');
  assert.equal(level6.questions[0].grapheme, 'c / k / ck');
  assert.deepEqual(level6.questions[0].correctAnswers, ['brick', 'back', 'cake']);

  const level7 = soundPopData[6];
  assert.equal(level7.questions[11].targetSound, '/g/');
  assert.equal(level7.questions[11].pronunciationCue, 'Gah');
  assert.equal(level7.questions[11].correctAnswer, 'fig');
  assert.equal(level7.questions[13].correctAnswer, 'cab');

  const level8 = soundPopData[7];
  assert.equal(level8.questions[0].targetSound, '/ae/');
  assert.equal(level8.questions[0].pronunciationCue, 'Ae');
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
  assert.ok(soundPilotData.length >= 5);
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

test('Sound Pilot maps target sounds to standardized, context-dependent pronunciation cues without letter names', () => {
  assert.equal(getSoundPilotPronunciationCue('d', 'DOLL'), 'Duh');
  assert.equal(getSoundPilotPronunciationCue('p', 'PINE'), 'Pa');
  assert.equal(getSoundPilotPronunciationCue('t', 'TOP'), 'Tah');
  assert.equal(getSoundPilotPronunciationCue('m', 'MASK'), 'Ma');
  assert.equal(getSoundPilotPronunciationCue('s', 'SNAKE'), 'Sa');
  assert.equal(getSoundPilotPronunciationCue('f', 'FAST'), 'Fa');
  assert.equal(getSoundPilotPronunciationCue('l', 'FILL'), 'La');
  assert.equal(getSoundPilotPronunciationCue('n', 'NET'), 'Na');
  assert.equal(getSoundPilotPronunciationCue('sh', 'SHY'), 'Sha');
  assert.equal(getSoundPilotPronunciationCue('ch', 'CHIME'), 'Chaa');
  assert.equal(getSoundPilotPronunciationCue('r', 'RED'), 'Rah');
  assert.equal(getSoundPilotPronunciationCue('a', 'ASPECT'), 'Ae');
  assert.equal(getSoundPilotPronunciationCue('a', 'ANT'), 'Aa');
  assert.equal(getSoundPilotPronunciationCue('a', 'YOGA'), 'Aa');
  assert.equal(getSoundPilotPronunciationCue('a', 'SPLASH'), 'Ae');
  assert.equal(getSoundPilotPronunciationCue('ai', 'AIM'), 'Ay');
  assert.equal(getSoundPilotPronunciationCue('/aɪ/', 'TIME'), 'Eye');
  assert.equal(getSoundPilotPronunciationCue('i', 'SPINS'), 'Ih');
  assert.equal(getSoundPilotPronunciationCue('ee', 'DEEP'), 'Eeh');
  assert.equal(getSoundPilotPronunciationCue('ae', 'PLANE'), 'Ay');
  assert.equal(getSoundPilotPronunciationCue('ue', 'CRUDE'), 'Oo');
  assert.equal(getSoundPilotPronunciationCue('o', 'SHOP'), 'Aww');
  assert.equal(getSoundPilotPronunciationCue('o', 'OPEN'), 'Oh');
  assert.equal(getSoundPilotPronunciationCue('u', 'SUN'), 'Uhh');
  assert.equal(getSoundPilotPronunciationCue('u', 'TOFU'), 'Oo');
  assert.equal(getSoundPilotPronunciationCue('e', 'EGG'), 'Eh');
  assert.equal(getSoundPilotPronunciationCue('e', 'CAFE'), 'Ay');
  assert.equal(getSoundPilotSpokenWord('RESUME'), 'résumé');
  assert.equal(getSoundPilotSpokenWord('CAFE'), 'café');

  assert.equal(
    formatSoundPilotVisibleQuestion('Duh', 'DOLL'),
    "Where do you hear the 'duh' sound?"
  );
  assert.equal(
    formatSoundPilotVisibleQuestion('/a/', 'ASPECT'),
    "Where do you hear the 'ae' sound?"
  );
  assert.equal(
    formatSoundPilotSpokenQuestion('Duh', 'DOLL'),
    'Where do you hear the duh sound?'
  );
  assert.equal(
    formatSoundPilotSpokenQuestion('Eye', 'AIM'),
    'Where do you hear the eye sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Sha'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="ʃɑː">sha</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Chaa'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="tʃɑː">chaa</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Ma'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="mɑː">ma</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Rah'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="ɹɑː">rah</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Gah'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="ɡɑː">gah</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Waa'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="wɑː">waa</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Ka'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="kɑː">ka</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Pa'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="pɑː">pa</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Tah'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="tɑː">tah</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Eeh'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="iː">eeh</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Ae'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="æ">ae</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Aa'),
    'Where do you hear the <break time="120ms"/><phoneme alphabet="ipa" ph="ɑː">aa</phoneme><break time="120ms"/> sound?'
  );
  assert.equal(
    formatSoundPilotTTSSSML('Duh'),
    'Where do you hear the duh sound?'
  );
});

test('Sound Pilot dataset preserves all 10 levels, 266 questions, word lists, and answer keys', () => {
  assert.equal(soundPilotData.length, 10);
  assert.deepEqual(
    soundPilotData.map((l) => l.level),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );

  const counts = soundPilotData.map((l) => l.questions.length);
  assert.deepEqual(counts, [9, 10, 20, 40, 40, 40, 36, 25, 23, 23]);
  assert.equal(counts.reduce((sum, n) => sum + n, 0), 266);

  for (const lvl of soundPilotData) {
    for (const q of lvl.questions) {
      assert.ok(q.targetSound.length > 0);
      assert.match(q.visiblePhoneticNotation, /^\/.+\/$/);
      assert.ok(q.spokenPronunciationCue.length >= 2);
      assert.equal(q.exampleWord, q.word);
      assert.ok(['START', 'MIDDLE', 'END'].includes(String(q.position)));
      assert.ok(['BEGINNING', 'MIDDLE', 'END'].includes(String(q.correctPosition)));
      assert.equal(q.visibleQuestionText.includes('/'), false);
      assert.equal(q.visibleQuestionText, `Where do you hear the '${q.spokenPronunciationCue.toLowerCase()}' sound?`);
      assert.equal(q.spokenQuestionText.includes('/'), false);
      assert.equal(q.spokenQuestionText, `Where do you hear the ${q.spokenPronunciationCue.toLowerCase()} sound?`);
      assert.ok(q.spokenTTSSSML && q.spokenTTSSSML.length > 0);
      if (q.targetSound === 'sh') {
        assert.ok(q.spokenTTSSSML.includes('<phoneme alphabet="ipa" ph="ʃɑː">sha</phoneme>'));
      }
      if (q.targetSound === 'ch') {
        assert.ok(q.spokenTTSSSML.includes('<phoneme alphabet="ipa" ph="tʃɑː">chaa</phoneme>'));
      }
      // Cache compatibility: ensure new spoken text differs from legacy raw-phoneme prompt
      assert.notEqual(
        q.spokenQuestionText,
        `Where do you hear the ${q.targetSound} sound, in the word '${q.word.toUpperCase()}'?`
      );
    }
  }

  // Spot-check representative questions across levels
  assert.equal(soundPilotData[0].questions[0].word, 'DOLL');
  assert.equal(soundPilotData[0].questions[0].correctPosition, 'BEGINNING');
  assert.equal(soundPilotData[0].questions[0].visibleQuestionText, "Where do you hear the 'duh' sound?");
  assert.equal(soundPilotData[0].questions[0].spokenQuestionText, 'Where do you hear the duh sound?');

  assert.equal(soundPilotData[1].questions[0].word, 'RIDDLE');
  assert.equal(soundPilotData[1].questions[0].correctPosition, 'MIDDLE');
  assert.equal(soundPilotData[1].questions[3].word, 'PLANE');
  assert.equal(soundPilotData[1].questions[3].spokenPronunciationCue, 'Ay');

  assert.equal(soundPilotData[2].questions.every((q) => q.targetSound === 'sh' && q.spokenPronunciationCue === 'Sha'), true);

  const aspectQ = soundPilotData[6].questions.find((q) => q.word === 'ASPECT');
  assert.equal(aspectQ?.spokenPronunciationCue, 'Ae');
  assert.equal(aspectQ?.visibleQuestionText, "Where do you hear the 'ae' sound?");

  assert.equal(soundPilotData[7].questions[0].word, 'AIM');
  assert.equal(soundPilotData[7].questions[0].visiblePhoneticNotation, '/ai/');
  assert.equal(soundPilotData[7].questions[0].spokenPronunciationCue, 'Ay');
  assert.equal(soundPilotData[7].questions[0].correctPosition, 'BEGINNING');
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

test('Sound Sorter dataset preserves all 10 levels, readable cues, distinct distractors, and clear basic words', () => {
  assert.equal(soundSorterLevelData.length, 10);
  assert.deepEqual(
    soundSorterLevelData.map((l) => l.level),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );

  const totalWords = soundSorterLevelData.reduce((sum, l) => sum + l.words.length, 0);
  assert.equal(totalWords, 196);

  const allParts = Array.from(new Set(soundSorterLevelData.flatMap((l) => l.words.flatMap((w) => w.parts))));

  // Levels 1-6: IPA phonemes internally for TTS, readable cues without slashes in UI
  for (const lvl of soundSorterLevelData.slice(0, 6)) {
    assert.equal(lvl.description.toLowerCase().includes('digraph'), false);
    for (const item of lvl.words) {
      assert.equal(item.type, 'phonemes');
      assert.equal(item.parts.length, item.soundsCount, `Mismatch for ${item.word} in Level ${lvl.level}`);
      for (const p of item.parts) {
        assert.ok(SOUND_SORTER_IPA_MAP[p], `Missing IPA map for ${p} in ${item.word} (L${lvl.level})`);
        assert.ok(SOUND_SORTER_DISPLAY_CUE_MAP[p], `Missing readable cue for ${p} in ${item.word} (L${lvl.level})`);
        const displayCue = getSoundSorterDisplayCue(p, 'phonemes');
        assert.equal(displayCue.includes('/'), false);
        const ssml = formatSoundSorterPartForTTS(p, 'phonemes');
        assert.match(ssml, /^<phoneme alphabet="ipa" ph="[^"]+">[^<]+<\/phoneme>$/);
        assert.equal(ssml.includes('tuh'), false);
        assert.equal(ssml.includes('puh'), false);
        assert.equal(ssml.includes('kuh'), false);
        assert.equal(ssml.includes('wuh'), false);
        assert.equal(ssml.includes('ruh'), false);
        assert.equal(ssml.includes('guh'), false);
      }
      const distractor = pickDistinctSoundSorterDistractor(item, allParts);
      assert.ok(distractor && !item.parts.includes(distractor));
    }
  }

  // Levels 7-10: Clear multi-letter word-part breakdowns (no ambiguous single-letter vowel tiles)
  for (const lvl of soundSorterLevelData.slice(6)) {
    for (const item of lvl.words) {
      assert.equal(item.type, 'syllables');
      assert.equal(item.parts.length, item.soundsCount, `Mismatch for ${item.word} in Level ${lvl.level}`);
      for (const syl of item.parts) {
        assert.ok(syl.length >= 2, `Expected unambiguous multi-letter part in ${item.word}, got "${syl}"`);
        const tts = formatSoundSorterPartForTTS(syl, 'syllables');
        assert.ok(tts.length > 0);
      }
      const distractor = pickDistinctSoundSorterDistractor(item, allParts);
      assert.ok(distractor && !item.parts.includes(distractor));
    }
  }

  // Spot-check audited cues, phoneme, and syllable corrections
  assert.equal(getSoundSorterDisplayCue('/k/', 'phonemes'), 'Ka');
  assert.equal(getSoundSorterDisplayCue('/w/', 'phonemes'), 'Waa');
  assert.equal(getSoundSorterDisplayCue('/p/', 'phonemes'), 'Pa');
  assert.equal(getSoundSorterDisplayCue('/t/', 'phonemes'), 'Tah');
  assert.equal(getSoundSorterDisplayCue('/r/', 'phonemes'), 'Rah');
  assert.equal(getSoundSorterDisplayCue('/ɡ/', 'phonemes'), 'Gah');
  assert.equal(getSoundSorterDisplayCue('/ʃ/', 'phonemes'), 'Sha');
  assert.equal(getSoundSorterDisplayCue('/m/', 'phonemes'), 'Ma');
  assert.equal(getSoundSorterDisplayCue('/tʃ/', 'phonemes'), 'Chaa');
  assert.equal(getSoundSorterDisplayCue('/iː/', 'phonemes'), 'Eeh');
  assert.equal(getSoundSorterDisplayCue('/æ/', 'phonemes'), 'Ae');
  assert.equal(getSoundSorterDisplayCue('/ɑː/', 'phonemes'), 'Aa');

  assert.equal(formatSoundSorterPartForTTS('/k/', 'phonemes'), '<phoneme alphabet="ipa" ph="kɑː">ka</phoneme>');
  assert.equal(formatSoundSorterPartForTTS('/m/', 'phonemes'), '<phoneme alphabet="ipa" ph="mɑː">ma</phoneme>');
  assert.equal(formatSoundSorterPartForTTS('/ʃ/', 'phonemes'), '<phoneme alphabet="ipa" ph="ʃɑː">sha</phoneme>');
  assert.equal(formatSoundSorterPartForTTS('/tʃ/', 'phonemes'), '<phoneme alphabet="ipa" ph="tʃɑː">chaa</phoneme>');
  assert.equal(formatSoundSorterPartForTTS('/t/', 'phonemes'), '<phoneme alphabet="ipa" ph="tɑː">tah</phoneme>');

  const dot = soundSorterLevelData[1].words.find((w) => w.word === 'DOT');
  assert.deepEqual(dot?.parts, ['/d/', '/ɒ/', '/t/']);
  assert.equal(dot?.soundsCount, 3);

  const frog = soundSorterLevelData[3].words.find((w) => w.word === 'FROG');
  assert.deepEqual(frog?.parts, ['/f/', '/r/', '/ɒ/', '/ɡ/']);
  assert.equal(frog?.soundsCount, 4);

  const toss = soundSorterLevelData[5].words.find((w) => w.word === 'TOSS');
  assert.deepEqual(toss?.parts, ['/t/', '/ɒ/', '/s/']);
  assert.equal(toss?.soundsCount, 3);

  const butter = soundSorterLevelData[6].words.find((w) => w.word === 'butter');
  assert.deepEqual(butter?.parts, ['but', 'ter']);

  const butterfly = soundSorterLevelData[8].words.find((w) => w.word === 'butterfly');
  assert.deepEqual(butterfly?.parts, ['but', 'ter', 'fly']);

  const watermelon = soundSorterLevelData[9].words.find((w) => w.word === 'watermelon');
  assert.deepEqual(watermelon?.parts, ['wa', 'ter', 'mel', 'on']);
});

test('Sound Sync dataset preserves all 10 levels, complete-word spoken text, and familiar pairs', () => {
  assert.equal(soundSyncData.length, 10);
  assert.deepEqual(
    soundSyncData.map((l) => l.mode),
    ['identical', 'identical', 'identical', 'vowel', 'vowel', 'vowel', 'homophone', 'homophone', 'homophone', 'homophone']
  );
  const avoidedWords = new Set(['SINE', 'SMOCK', 'PIKE', 'ROTE', 'VAIN', 'COARSE', 'BALE', 'WOK', 'IMMEDIATE']);
  for (const lvl of soundSyncData) {
    assert.ok(lvl.wordPool.length >= lvl.pairCount, `Level ${lvl.level} pool smaller than pairCount`);
    for (const pair of lvl.wordPool) {
      assert.ok(pair.word1.trim().length > 0 && pair.word2.trim().length > 0);
      assert.equal(avoidedWords.has(pair.word1.toUpperCase()), false);
      assert.equal(avoidedWords.has(pair.word2.toUpperCase()), false);
      const spoken1 = getSoundSyncSpokenText(pair.word1, lvl.level);
      const spoken2 = getSoundSyncSpokenText(pair.word2, lvl.level);
      assert.ok(spoken1.length > 0 && spoken2.length > 0);
    }
  }
  assert.equal(getSoundSyncSpokenText('MAT', 1), '<phoneme alphabet="ipa" ph="mæt">mat</phoneme>');
  assert.equal(getSoundSyncSpokenText('MAN', 1), '<phoneme alphabet="ipa" ph="mæn">man</phoneme>');
  assert.equal(getSoundSyncSpokenText('MILE', 5), '<phoneme alphabet="ipa" ph="maɪl">mile</phoneme>');
  assert.equal(getSoundSyncSpokenText('PALE', 8), '<phoneme alphabet="ipa" ph="peɪl">pale</phoneme>');
  assert.equal(getSoundSyncSpokenText('MAIN', 6), '<phoneme alphabet="ipa" ph="meɪn">main</phoneme>');
  assert.equal(getSoundSyncSpokenText('SUN', 7), '<phoneme alphabet="ipa" ph="sʌn">sun</phoneme>');
  assert.equal(getSoundSyncSpokenText('RID', 6), '<phoneme alphabet="ipa" ph="ɹɪd">rid</phoneme>');
  assert.equal(getSoundSyncSpokenText('FLOUR', 10), '<phoneme alphabet="ipa" ph="flaʊər">flour</phoneme>');
  assert.equal(getSoundSyncSpokenText('TO', 7), '<phoneme alphabet="ipa" ph="tuː">to</phoneme>');
  assert.equal(getSoundSyncSpokenText('FOR', 7), '<phoneme alphabet="ipa" ph="fɔːr">for</phoneme>');
  assert.equal(getSoundSyncSpokenText('BE', 8), '<phoneme alphabet="ipa" ph="biː">be</phoneme>');
  assert.equal(getSoundSyncSpokenText('READ', 7), '<phoneme alphabet="ipa" ph="ɹɛd">read</phoneme>');
  assert.equal(getSoundSyncSpokenText('READ', 9), '<phoneme alphabet="ipa" ph="ɹiːd">read</phoneme>');
  assert.equal(soundSyncData[6].wordPool.some((p) => p.word1 === 'MET' && p.word2 === 'MEET'), false);
});

test('Master Navigator badge eligibility requires all 10 levels per game without duplicates or cross-game leaks', () => {
  const levels1to9 = Array.from({ length: 9 }, (_, i) => `sound-pop-${i + 1}`);
  const levels1to10 = [...levels1to9, 'sound-pop-10'];

  // 1. Completing Levels 1–9: no badge
  assert.equal(hasCompletedAllLevelsForGame(levels1to9, 'sound-pop', 10), false);

  // 2. Completing Level 10 without completing earlier levels: no badge
  assert.equal(hasCompletedAllLevelsForGame(['sound-pop-10'], 'sound-pop', 10), false);

  // 3. Completing all ten levels: badge awarded
  assert.equal(hasCompletedAllLevelsForGame(levels1to10, 'sound-pop', 10), true);

  // 4. Completing all ten levels in a different game: only that game gets eligibility
  const sync1to10 = Array.from({ length: 10 }, (_, i) => `sound-synk-${i + 1}`);
  assert.equal(hasCompletedAllLevelsForGame(sync1to10, 'sound-sync', 10), true);
  assert.equal(hasCompletedAllLevelsForGame(sync1to10, 'sound-pop', 10), false);
  assert.equal(hasCompletedAllLevelsForGame(sync1to10, 'sound-pilot', 10), false);

  // 5. Replaying a completed level: existing badge guard detects duplicate across aliases
  assert.equal(hasBadgeKey(['sound-synk-master'], 'sound-sync'), true);
  assert.equal(hasBadgeKey(['sound-sync-master'], 'sound-synk'), true);
  assert.equal(hasBadgeKey(['sound-synk-master'], 'sound-pop'), false);

  // 6. Completing the final missing level (e.g. Level 4 missed earlier): badge unlocked when added
  const missingLevel4 = [1, 2, 3, 5, 6, 7, 8, 9, 10].map((lvl) => `sound-pilot-${lvl}`);
  assert.equal(hasCompletedAllLevelsForGame(missingLevel4, 'sound-pilot', 10), false);
  assert.equal(
    hasCompletedAllLevelsForGame([...missingLevel4, 'position-pilot-4'], 'sound-pilot', 10),
    true
  );

  // Canonical route names normalize legacy Sound Synk & Position Pilot consistently
  assert.equal(getCanonicalRouteGameId('sound-synk'), 'sound-sync');
  assert.equal(getCanonicalRouteGameId('position-pilot'), 'sound-pilot');
  assert.equal(getGameDisplayName('sound-synk'), 'Sound Sync');
});

test('Notification panel preserves badge & assignment history and isolates per-item read state across sessions', () => {
  const assignedLevels = ['sound-synk-3', 'sound-pop-4'];
  const earnedBadges = ['sound-synk-master', 'sound-sync-master'];

  // Unread on first derivation; duplicate Sound Synk/Sync aliases collapse into one Sound Sync notification
  const initialNotifs = buildProgressorNotifications({
    assignedLevels,
    earnedBadges,
    readKeys: [],
  });
  assert.equal(initialNotifs.length, 3);
  const badgeNotif = initialNotifs.find((n) => n.kind === 'badge');
  assert.ok(badgeNotif);
  assert.equal(badgeNotif.gameId, 'sound-sync');
  assert.equal(badgeNotif.text.includes('Sound Sync'), true);
  assert.equal(badgeNotif.text.includes('Sound Synk'), false);
  assert.equal(getUnreadNotificationCount(initialNotifs), 3);
  assert.deepEqual(getUnseenBadgeIds(earnedBadges, []), ['sound-sync-master']);

  // Reading one assignment marks only that assignment read and leaves badge + other assignment unread
  const assignNotif = initialNotifs.find((n) => n.key === 'assignment:sound-sync-3')!;
  let state = markNotificationRead({ readKeys: [], viewedBadgeIds: [] }, assignNotif);
  let afterAssign = buildProgressorNotifications({
    assignedLevels,
    earnedBadges,
    readKeys: state.readKeys,
  });
  assert.equal(getUnreadNotificationCount(afterAssign), 2);
  assert.equal(afterAssign.find((n) => n.key === 'assignment:sound-sync-3')?.read, true);
  assert.equal(afterAssign.find((n) => n.key === 'assignment:sound-pop-4')?.read, false);
  assert.equal(afterAssign.find((n) => n.key === 'badge:sound-sync-master')?.read, false);

  // Viewing/acknowledging badge notification clears its unread dot & badge indicator while keeping it in history
  state = markNotificationRead(state, badgeNotif);
  let afterBadge = buildProgressorNotifications({
    assignedLevels,
    earnedBadges,
    readKeys: state.readKeys,
  });
  assert.equal(afterBadge.length, 3);
  assert.equal(afterBadge.find((n) => n.key === 'badge:sound-sync-master')?.read, true);
  assert.equal(afterBadge.find((n) => n.key === 'assignment:sound-pop-4')?.read, false);
  assert.equal(getUnreadNotificationCount(afterBadge), 1);
  assert.deepEqual(getUnseenBadgeIds(earnedBadges, state.viewedBadgeIds), []);

  // Viewing badges popover via markAllBadgesViewed leaves unrelated assignment notifications unread
  const badgeOnlyState = markAllBadgesViewed({ readKeys: [], viewedBadgeIds: [] }, ['sound-pop-master']);
  const afterBadgeView = buildProgressorNotifications({
    assignedLevels: ['sound-pop-4'],
    earnedBadges: ['sound-pop-master'],
    readKeys: badgeOnlyState.readKeys,
  });
  assert.equal(afterBadgeView.find((n) => n.key === 'badge:sound-pop-master')?.read, true);
  assert.equal(afterBadgeView.find((n) => n.key === 'assignment:sound-pop-4')?.read, false);

  // Merging persisted state across sessions/devices preserves read & viewed flags without regression
  const merged = mergeNotificationStates(
    { readKeys: ['assignment:sound-sync-3'], viewedBadgeIds: [] },
    { readKeys: ['badge:sound-sync-master'], viewedBadgeIds: ['sound-synk-master'] }
  );
  assert.deepEqual(merged.readKeys.sort(), ['assignment:sound-sync-3', 'badge:sound-sync-master']);
  assert.deepEqual(merged.viewedBadgeIds, ['sound-sync-master']);
});
