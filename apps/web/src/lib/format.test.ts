import { describe, expect, it } from 'vitest';
import { backoffDelay } from '../lib/backoff';
import { formatOvers, formatRate, initials, pluralize } from '../lib/format';

describe('web formatting helpers', () => {
  it('formats overs as cricket overs, not decimals', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(7)).toBe('1.1');
    expect(formatOvers(35)).toBe('5.5');
  });

  it('formats rates and handles missing values', () => {
    expect(formatRate(8.4)).toBe('8.40');
    expect(formatRate(null)).toBe('—');
    expect(formatRate(undefined)).toBe('—');
  });

  it('builds initials, plurals and clamps safely', () => {
    expect(initials('Arjun Mehta')).toBe('AM');
    expect(initials('prince')).toBe('PR');
    expect(initials('   ')).toBe('?');
    expect(pluralize(1, 'ball')).toBe('1 ball');
    expect(pluralize(3, 'ball')).toBe('3 balls');
  });
});

describe('web reconnect backoff', () => {
  it('grows exponentially with full jitter and stops at the cap', () => {
    expect(backoffDelay(0, 500, 15000, () => 0.5)).toBe(250);
    expect(backoffDelay(1, 500, 15000, () => 0.5)).toBe(500);
    expect(backoffDelay(2, 500, 15000, () => 0.5)).toBe(1000);
    expect(backoffDelay(3, 500, 15000, () => 0.5)).toBe(2000);
    expect(backoffDelay(20, 500, 15000, () => 1)).toBe(15000);
    expect(backoffDelay(20, 500, 15000, () => 0)).toBe(0);
  });
});
