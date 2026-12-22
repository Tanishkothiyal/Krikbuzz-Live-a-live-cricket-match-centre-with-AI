/**
 * Helpers for treating LLM output as untrusted text. Numbers in an answer are
 * only allowed if the same value appears somewhere in the typed query result
 * (including numeric strings such as an over label "1.4").
 */

export function stripCodeFence(raw: string): string {
  return raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

/** Extract the first JSON object from an LLM response, tolerating prose/fences. */
export function parseJsonObject(raw: string): Record<string, unknown> | null {
  const text = stripCodeFence(raw);
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function collectNumbers(value: unknown, out: Set<number>, depth = 0): void {
  if (depth > 10 || value === null || value === undefined) return;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) out.add(Object.is(value, -0) ? 0 : value);
    return;
  }
  if (typeof value === 'string') {
    for (const match of value.matchAll(/-?\d+(?:\.\d+)?/g)) {
      const num = Number(match[0]);
      if (Number.isFinite(num)) out.add(Object.is(num, -0) ? 0 : num);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectNumbers(item, out, depth + 1);
    }
  }
}

export function collectAllowedNumbers(data: unknown): Set<number> {
  const numbers = new Set<number>();
  collectNumbers(data, numbers);
  return numbers;
}

/**
 * True when every numeric token in `text` appears in `data` (as a number or
 * inside a string such as "1.4"). "7.50" matches 7.5 because both parse to the
 * same number; "999" is rejected unless the data actually contains 999.
 */
export function isGroundedInData(text: string, data: unknown): boolean {
  const allowed = collectAllowedNumbers(data);
  const tokens = text.match(/-?\d+(?:\.\d+)?/g) ?? [];
  for (const token of tokens) {
    const value = Number(token);
    if (!Number.isFinite(value)) return false;
    if (allowed.has(value)) continue;
    let matched = false;
    for (const candidate of allowed) {
      if (Math.abs(candidate - value) < 1e-9) {
        matched = true;
        break;
      }
    }
    if (!matched) return false;
  }
  return true;
}
