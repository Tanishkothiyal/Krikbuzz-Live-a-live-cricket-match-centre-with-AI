import type { PublicUser } from '@krikbuzz/shared';
import { LogIn, LogOut, Moon, Sun } from 'lucide-react';
import type { Theme } from '../lib/storage';
import { initials } from '../lib/format';
import { Logo } from './Logo';
import { Skeleton } from './States';

export function TopBar({
  user,
  authLoading,
  theme,
  onToggleTheme,
  onSignIn,
  onSignOut,
  matchName,
}: {
  user: PublicUser | null;
  authLoading: boolean;
  theme: Theme;
  onToggleTheme: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
  matchName?: string;
}) {
  return (
    <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-3 py-2.5 sm:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <Logo />
        <div className="hidden min-w-0 items-center gap-2 border-l border-border pl-3 text-xs text-muted md:flex">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
          <span className="truncate">{matchName ?? 'Hurricanes vs Strikers · Floodlight Cup'}</span>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={onToggleTheme}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
          className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-surface text-text transition hover:bg-surface2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        >
          {theme === 'dark' ? <Sun className="h-5 w-5" aria-hidden="true" /> : <Moon className="h-5 w-5" aria-hidden="true" />}
        </button>

        {authLoading ? (
          <Skeleton className="h-11 w-24 rounded-xl" />
        ) : user ? (
          <div className="flex items-center gap-1.5">
            <span className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border bg-surface px-2.5 text-sm font-bold text-text">
              <span
                className="flex h-7 w-7 items-center justify-center rounded-full bg-accent text-[11px] font-black text-accent-ink"
                aria-hidden="true"
              >
                {initials(user.username)}
              </span>
              <span className="hidden max-w-[9rem] truncate sm:inline">{user.username}</span>
              <span className="sr-only">Signed in as {user.username}</span>
            </span>
            <button
              type="button"
              onClick={onSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-border bg-surface text-muted transition hover:bg-surface2 hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
            >
              <LogOut className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onSignIn}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2.5 text-sm font-bold text-accent-ink transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            <LogIn className="h-4 w-4" aria-hidden="true" />
            Sign in
          </button>
        )}
      </div>
    </div>
  );
}
