import { describe, expect, it } from 'vitest';
import { backoffDelay, isSlowConsumer, planReplayBalls } from '../../src/modules/live/replay';

describe('replay planner', () => {
  it('orders buffered balls, fills gaps from Postgres and counts duplicates', () => {
    const plan = planReplayBalls(5, [], [9, 7, 9, 6, 11]);
    expect(plan.ordered).toEqual([6, 7, 8, 9, 10, 11]);
    expect(plan.missingFromDb).toEqual([8, 10]);
    expect(plan.duplicates).toBe(1);
  });

  it('uses database sequences when the buffer is empty and ignores already-sent seqs', () => {
    const plan = planReplayBalls(10, [11, 12, 13], []);
    expect(plan.ordered).toEqual([11, 12, 13]);
    expect(plan.missingFromDb).toEqual([]);
    expect(plan.duplicates).toBe(0);
    const filtered = planReplayBalls(10, [5, 10, 11], [2, 10, 12]);
    expect(filtered.ordered).toEqual([11, 12]);
    expect(filtered.missingFromDb).toEqual([]);
  });
});

describe('backpressure + backoff helpers', () => {
  it('flags only clients above the buffered-bytes limit', () => {
    expect(isSlowConsumer(100, 100)).toBe(false);
    expect(isSlowConsumer(101, 100)).toBe(true);
  });

  it('backs off exponentially with full jitter and a cap', () => {
    expect(backoffDelay(0, 500, 15000, () => 0.5)).toBe(250);
    expect(backoffDelay(1, 500, 15000, () => 0.5)).toBe(500);
    expect(backoffDelay(2, 500, 15000, () => 0.5)).toBe(1000);
    expect(backoffDelay(20, 500, 15000, () => 1)).toBe(15000);
    expect(backoffDelay(3, 500, 15000, () => 0)).toBe(0);
  });
});
