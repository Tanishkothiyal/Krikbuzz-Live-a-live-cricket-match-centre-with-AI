import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Eye, EyeOff, Loader2, X } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { ApiError } from '../lib/api';
import { InlineNotice } from './States';
import { Logo } from './Logo';

const REASON_COPY: Record<string, string> = {
  predict: 'Sign in to predict the next over and climb the leaderboard.',
  chat: 'Sign in to join the match chat and cheer with the crowd.',
  ask: 'Sign in to ask the match brain about the live scorecard.',
};

type Mode = 'login' | 'signup';

export function AuthModal({
  open,
  initialMode = 'login',
  reason,
  onClose,
  onSuccess,
}: {
  open: boolean;
  initialMode?: Mode;
  reason?: string | null;
  onClose: () => void;
  onSuccess?: () => void;
}) {
  const { login, signup } = useAuth();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setEmail('');
    setUsername('');
    setPassword('');
    setShowPassword(false);
    setError(null);
    setSubmitting(false);
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = setTimeout(() => firstFieldRef.current?.focus(), 30);
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus?.();
    };
  }, [open, initialMode]);

  if (!open) return null;

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.offsetParent !== null || element === document.activeElement);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const cleanEmail = email.trim().toLowerCase();
    const cleanUsername = username.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (mode === 'signup') {
      if (cleanUsername.length < 3 || cleanUsername.length > 20) {
        setError('Username must be 3–20 characters.');
        return;
      }
      if (!/^[a-zA-Z0-9_]+$/.test(cleanUsername)) {
        setError('Username can only contain letters, numbers and underscores.');
        return;
      }
      if (password.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
    } else if (password.length === 0) {
      setError('Enter your password.');
      return;
    }
    setSubmitting(true);
    try {
      if (mode === 'signup') {
        await signup({ email: cleanEmail, username: cleanUsername, password });
      } else {
        await login({ email: cleanEmail, password });
      }
      onSuccess?.();
      onClose();
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
        onKeyDown={handleDialogKeyDown}
        className="card relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-b-none rounded-t-3xl p-5 sm:rounded-2xl sm:p-6"
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close sign in dialog"
          className="absolute right-3 top-3 inline-flex h-11 w-11 items-center justify-center rounded-xl text-muted transition hover:bg-surface2 hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        <div className="pr-10">
          <Logo compact />
          <h2 id="auth-title" className="mt-3 text-xl font-black tracking-tight text-text">
            {mode === 'login' ? 'Welcome back to the stands' : 'Join the floodlight crowd'}
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-muted">
            {mode === 'login'
              ? 'Sign in to predict overs, chat with fans and ask the match brain.'
              : 'Create a fan account to predict overs, chat and ask about the match.'}
          </p>
        </div>

        {reason && REASON_COPY[reason] ? (
          <div className="mt-3">
            <InlineNotice tone="info">{REASON_COPY[reason]}</InlineNotice>
          </div>
        ) : null}

        <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-border bg-surface2/60 p-1" role="group" aria-label="Account mode">
          <button
            type="button"
            aria-pressed={mode === 'login'}
            onClick={() => switchMode('login')}
            className={`min-h-11 rounded-lg px-3 text-sm font-bold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] ${
              mode === 'login' ? 'bg-accent text-accent-ink shadow-sm' : 'text-muted hover:text-text'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            aria-pressed={mode === 'signup'}
            onClick={() => switchMode('signup')}
            className={`min-h-11 rounded-lg px-3 text-sm font-bold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] ${
              mode === 'signup' ? 'bg-accent text-accent-ink shadow-sm' : 'text-muted hover:text-text'
            }`}
          >
            Create account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5" noValidate>
          {error ? (
            <InlineNotice tone="danger" role="alert">
              {error}
            </InlineNotice>
          ) : null}

          <div>
            <label htmlFor="auth-email" className="mb-1.5 block text-xs font-bold text-text">
              Email
            </label>
            <input
              ref={firstFieldRef}
              id="auth-email"
              type="email"
              autoComplete="email"
              inputMode="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="fan@example.com"
              className="min-h-11 w-full rounded-xl border border-border bg-surface2/60 px-3.5 py-2.5 text-base text-text placeholder:text-muted focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] sm:text-sm"
            />
          </div>

          {mode === 'signup' ? (
            <div>
              <label htmlFor="auth-username" className="mb-1.5 block text-xs font-bold text-text">
                Username
              </label>
              <input
                id="auth-username"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="FloodlightFan"
                maxLength={20}
                className="min-h-11 w-full rounded-xl border border-border bg-surface2/60 px-3.5 py-2.5 text-base text-text placeholder:text-muted focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] sm:text-sm"
              />
              <p className="mt-1 text-[11px] text-muted">3–20 characters: letters, numbers and underscores.</p>
            </div>
          ) : null}

          <div>
            <label htmlFor="auth-password" className="mb-1.5 block text-xs font-bold text-text">
              Password
            </label>
            <div className="relative">
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
                maxLength={72}
                className="min-h-11 w-full rounded-xl border border-border bg-surface2/60 py-2.5 pl-3.5 pr-12 text-base text-text placeholder:text-muted focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] sm:text-sm"
              />
              <button
                type="button"
                onClick={() => setShowPassword((visible) => !visible)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                className="absolute right-0.5 top-0.5 inline-flex h-11 w-11 items-center justify-center rounded-lg text-muted transition hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              >
                {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
              </button>
            </div>
            {mode === 'signup' ? <p className="mt-1 text-[11px] text-muted">New accounts always join as a fan.</p> : null}
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-extrabold text-accent-ink transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-wait disabled:opacity-70"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {submitting ? 'One moment…' : mode === 'login' ? 'Sign in' : 'Create fan account'}
          </button>
        </form>

        <p className="mt-4 text-center text-xs text-muted">
          {mode === 'login' ? 'New to Krikbuzz?' : 'Already have an account?'}{' '}
          <button
            type="button"
            onClick={() => switchMode(mode === 'login' ? 'signup' : 'login')}
            className="inline-flex min-h-11 items-center rounded px-1 font-bold text-accent-text underline decoration-accent/50 underline-offset-4 hover:decoration-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            {mode === 'login' ? 'Create a fan account' : 'Sign in instead'}
          </button>
        </p>
      </div>
    </div>
  );
}
