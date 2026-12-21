import type { PublicUser } from '@krikbuzz/shared';

export type Theme = 'dark' | 'light';

const AUTH_KEY = 'krikbuzz.auth.v1';
const THEME_KEY = 'krikbuzz.theme.v1';

export interface StoredAuth {
  token: string;
  user: PublicUser;
}

export function loadStoredAuth(): StoredAuth | null {
  try {
    const raw = window.localStorage.getItem(AUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAuth>;
    if (!parsed.token || !parsed.user) return null;
    return { token: parsed.token, user: parsed.user as PublicUser };
  } catch {
    return null;
  }
}

export function saveStoredAuth(auth: StoredAuth | null): void {
  try {
    if (!auth) {
      window.localStorage.removeItem(AUTH_KEY);
      return;
    }
    window.localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
  } catch {
    // Storage can be unavailable in private mode; the in-memory session still works.
  }
}

export function loadTheme(): Theme | null {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

export function saveTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Ignore storage failures.
  }
}
