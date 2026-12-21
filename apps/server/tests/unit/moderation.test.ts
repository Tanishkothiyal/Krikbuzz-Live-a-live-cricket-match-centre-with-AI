import { describe, expect, it } from 'vitest';
import { localModeration, normalizeForModeration } from '../../src/modules/chat/moderation';

describe('local chat moderation blocklist', () => {
  it('allows ordinary cricket banter and avoids substring false positives', () => {
    const allowed = [
      'What a six! Go Hurricanes 🔥',
      'Strikers need 18 off 6. Game on.',
      'That umpiring decision was terrible, but credit to the bowler.',
      'Classic cover drive through the covers.',
      'My dictionary says that was a wide.',
      'Mahatma Gandhi was a great leader.',
      'Chutney sandwich at lunch.',
      'He is a legend of the game.',
      'Bowl him a yorker!',
    ];
    for (const message of allowed) {
      expect(localModeration(message).blocked, message).toBe(false);
    }
  });

  it('blocks English abuse, including repeated letters and separators', () => {
    expect(localModeration('You are an idiot').blocked).toBe(true);
    expect(localModeration('what the f.u.c.k was that').blocked).toBe(true);
    expect(localModeration('shut up you fuuucking moron').blocked).toBe(true);
    expect(localModeration('go kill yourself').blocked).toBe(true);
    expect(localModeration('kys').blocked).toBe(true);
    expect(localModeration('stfu').blocked).toBe(true);
  });

  it('blocks Hinglish abuse and leet evasions', () => {
    const blocked = [
      'tu ek chutiya hai',
      'madar chod',
      'm@darchod',
      'bhosdike',
      'bhen ke lode',
      'gaandu',
      'tu kutta hai',
      'teri maa ki',
      'harami kahin ka',
      'bsdk',
      'mc',
      'bc',
      'ch0tiya',
    ];
    for (const message of blocked) {
      expect(localModeration(message).blocked, message).toBe(true);
    }
  });

  it('blocks Hindi abuse in Devanagari, with or without nukta', () => {
    const blocked = [
      'तू मादरचोद है',
      'भोसड़ीके',
      'भोसडीके',
      'चूतिया',
      'गांडू',
      'कमीना',
      'तेरी माँ की',
      'हरामखोर',
      'लौड़े',
      'बेवकूफ',
    ];
    for (const message of blocked) {
      expect(localModeration(message).blocked, message).toBe(true);
    }
  });

  it('normalises zero-width characters and leetspeak before matching', () => {
    expect(normalizeForModeration('CHU\u200BTIYA')).toBe('chutiya');
    expect(localModeration('chu\u200Btiya').blocked).toBe(true);
    expect(localModeration('b h o s d i k e').blocked).toBe(true);
  });
});
