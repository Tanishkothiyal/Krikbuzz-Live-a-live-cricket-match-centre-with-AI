import { describe, expect, it } from 'vitest';
import {
  collectAllowedNumbers,
  isGroundedInData,
  parseJsonObject,
  round2,
  stripCodeFence,
} from '../../src/modules/ai/grounding';

describe('LLM output grounding helpers', () => {
  it('parses JSON objects from plain, fenced and prose-wrapped LLM output', () => {
    expect(parseJsonObject('{"query":"current_score","args":{}}')).toEqual({
      query: 'current_score',
      args: {},
    });
    expect(parseJsonObject('```json\n{"query":null,"args":{}}\n```')).toEqual({
      query: null,
      args: {},
    });
    expect(parseJsonObject('Sure! {"summary":"ok","highlights":["a","b","c"]} hope that helps')).toEqual({
      summary: 'ok',
      highlights: ['a', 'b', 'c'],
    });
    expect(parseJsonObject('not json at all')).toBeNull();
    expect(parseJsonObject('[1,2,3]')).toBeNull();
    expect(parseJsonObject('{"broken":')).toBeNull();
    expect(parseJsonObject('')).toBeNull();
  });

  it('strips markdown code fences and rounds to two decimals', () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripCodeFence('  plain text  ')).toBe('plain text');
    expect(round2(13)).toBe(13);
    expect(round2(13.166666)).toBe(13.17);
    expect(round2(7.005)).toBe(7.01);
  });

  it('collects allowed numbers from nested data and numeric strings', () => {
    const allowed = collectAllowedNumbers({
      runs: 78,
      overs: '6.0',
      nested: [{ rate: 13.1666, label: 'over 2.4' }],
      flag: true,
      missing: null,
      note: 'no numbers',
    });
    expect(allowed.has(78)).toBe(true);
    expect(allowed.has(6)).toBe(true);
    expect(allowed.has(13.1666)).toBe(true);
    expect(allowed.has(2.4)).toBe(true);
    expect(allowed.has(4)).toBe(false);
    expect(allowed.has(999)).toBe(false);
  });

  it('accepts only answers whose numbers all appear in the computed data', () => {
    const data = {
      runs: 78,
      wickets: 0,
      overs: '6.0',
      runRate: 13,
      topScorer: { name: 'Arjun Mehta', runs: 31, strikeRate: 147.62 },
      result: null,
    };

    expect(isGroundedInData('Harbour Hurricanes scored 78/0 in 6.0 overs at 13.00 an over.', data)).toBe(
      true,
    );
    expect(isGroundedInData('Arjun Mehta has 31 runs at a strike rate of 147.62.', data)).toBe(true);
    expect(isGroundedInData('No wickets have fallen.', data)).toBe(true);
    expect(isGroundedInData('', data)).toBe(true);

    expect(isGroundedInData('Harbour Hurricanes scored 79/0 in 6.0 overs.', data)).toBe(false);
    expect(isGroundedInData('Arjun Mehta has 31 runs at a strike rate of 147.63.', data)).toBe(false);
    expect(isGroundedInData('They need 42 runs from 18 balls.', data)).toBe(false);
    expect(isGroundedInData('The score is 78/1.', data)).toBe(false);
  });

  it('normalises equivalent numeric representations such as 13.00 vs 13 and 6.0 vs 6', () => {
    expect(isGroundedInData('Rate 13.00', { rate: 13 })).toBe(true);
    expect(isGroundedInData('Overs 6.0', { overs: '6.0' })).toBe(true);
    expect(isGroundedInData('Overs 6.1', { overs: '6.0' })).toBe(false);
    expect(isGroundedInData('Negative -1 is not here', { value: 1 })).toBe(false);
  });
});
