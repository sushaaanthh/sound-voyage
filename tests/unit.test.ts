import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validatePasswordStrength,
  isValidEmail,
  isValidGameId,
  isLevelUnlockedForProgressor,
  generateSecureProgressorId,
  isSafeAvatarUrl,
} from '@/lib/security';
import { getSpokenPhonemeSSML, formatQuestionForTTS } from '@/utils/audioUtils';
import { getPhonemeAudioStr } from '@/data/phonemeAudioMap';
import { scrubTelemetryText } from '@/lib/monitoring';
import { phonemePopData } from '@/data/phonemePopData';
import { positionPilotData } from '@/data/positionPilotData';
import { soundTrailData } from '@/data/soundTrailData';
import { soundSyncData } from '@/data/soundSyncData';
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
  assert.equal(isLevelUnlockedForProgressor('phoneme-pop', 1, [], []), true);
  assert.equal(isLevelUnlockedForProgressor('phoneme-pop', 2, [], []), false);
  assert.equal(isLevelUnlockedForProgressor('phoneme-pop', 2, ['phoneme-pop-1'], []), true);
  assert.equal(isLevelUnlockedForProgressor('phoneme-pop', 3, ['phoneme-pop-1', 'phoneme-pop-2'], []), false);
  assert.equal(isLevelUnlockedForProgressor('phoneme-pop', 3, [], ['phoneme-pop-3']), true);
  assert.equal(isLevelUnlockedForProgressor('sound-sync', 3, [], ['sound-synk-3']), true);
  assert.equal(isLevelUnlockedForProgressor('sound-synk', 2, ['sound-sync-1'], []), true);
  assert.equal(isLevelUnlockedForProgressor('phoneme-pop', 0, [], []), false);
  assert.equal(isLevelUnlockedForProgressor('phoneme-pop', 21, [], ['phoneme-pop-21']), false);
});

test('isValidGameId accepts known games and rejects unknown IDs', () => {
  for (const id of ['phoneme-pop', 'position-pilot', 'sound-trail', 'sound-synk', 'sound-sync', 'sound-sorter']) {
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

test('audioUtils preserves phoneme SSML pronunciation formatting', () => {
  assert.equal(getSpokenPhonemeSSML('/b/'), 'b');
  assert.equal(getSpokenPhonemeSSML('/sh/'), '<sub alias="shh">sh</sub>');
  assert.equal(getSpokenPhonemeSSML('/a/'), '<sub alias="aa">a</sub>');
  assert.equal(
    formatQuestionForTTS(1, { targetSound: '/sh/' }, '/sh/'),
    'Does the word have the <break time="200ms"/><sub alias="shh">sh</sub><break time="200ms"/> sound?'
  );
  assert.equal(
    formatQuestionForTTS(3, { targetSound: '/k/' }, '/k/'),
    'Select the picture with the <break time="200ms"/>k<break time="200ms"/> sound.'
  );
  assert.ok(getPhonemeAudioStr('/o/', 'dog'));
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
  assert.ok(phonemePopData.length >= 5);
  assert.ok(positionPilotData.length >= 5);
  assert.ok(soundTrailData.length >= 5);
  assert.ok(soundSyncData.length >= 5);
  assert.ok(gameData && typeof gameData === 'object');
  for (const lvl of phonemePopData) {
    assert.ok(Array.isArray(lvl.questions) && lvl.questions.length > 0);
  }
  for (const lvl of soundTrailData) {
    assert.ok(Array.isArray(lvl.chains) && lvl.chains.length > 0);
  }
});
