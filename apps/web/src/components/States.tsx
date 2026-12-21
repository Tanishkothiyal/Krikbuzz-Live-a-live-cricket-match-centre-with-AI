import type { ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Inbox,
  Loader2,
  LogIn,
  RefreshCw,
  ShieldAlert,
  WifiOff,
} from 'lucide-react';

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`shimmer rounded-lg ${className}`} aria-hidden="true" />;
}

export function LoadingState({ label = 'Loading…', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3 p-1">
      <span className="sr-only">{label}</span>
      <div className="flex items-center gap-2 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        <span>{label}</span>
      </div>
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="card flex items-start gap-3 p-4">
          <Skeleton className="h-10 w-10 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-1/3" />
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3.5 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
  retryLabel = 'Try again',
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div role="alert" className="card flex flex-col items-center gap-3 p-6 text-center">
      <span className="flex h-12 w-12 items-center justify-center rounded-full bg-danger-bg text-danger-text">
        <WifiOff className="h-6 w-6" aria-hidden="true" />
      </span>
      <div>
        <h2 className="text-base font-bold text-text">{title}</h2>
        <p className="mt-1 max-w-sm text-sm leading-relaxed text-muted">{message}</p>
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-accent-ink transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {retryLabel}
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  icon,
  action,
}: {
  title: string;
  description: string;
  icon?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-surface/60 p-6 text-center">
      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-surface2 text-muted">
        {icon ?? <Inbox className="h-5 w-5" aria-hidden="true" />}
      </span>
      <div>
        <h3 className="text-sm font-bold text-text">{title}</h3>
        <p className="mt-1 max-w-sm text-sm leading-relaxed text-muted">{description}</p>
      </div>
      {action}
    </div>
  );
}

export function AuthPrompt({
  title,
  description,
  actionLabel,
  onSignIn,
  icon,
}: {
  title: string;
  description: string;
  actionLabel: string;
  onSignIn: () => void;
  icon?: ReactNode;
}) {
  return (
    <div className="card flex flex-col items-center gap-4 p-6 text-center sm:p-8">
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent/15 text-accent-text ring-1 ring-accent/30">
        {icon ?? <LogIn className="h-7 w-7" aria-hidden="true" />}
      </span>
      <div>
        <h2 className="text-lg font-extrabold tracking-tight text-text">{title}</h2>
        <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-muted">{description}</p>
      </div>
      <button
        type="button"
        onClick={onSignIn}
        className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-bold text-accent-ink transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
      >
        <LogIn className="h-4 w-4" aria-hidden="true" />
        {actionLabel}
      </button>
      <p className="text-xs text-muted">Watching is always free — no account needed for Live or Scorecard.</p>
    </div>
  );
}

export function InlineNotice({
  tone = 'info',
  children,
  icon,
  role,
}: {
  tone?: 'info' | 'warn' | 'danger' | 'success';
  children: ReactNode;
  icon?: ReactNode;
  role?: 'status' | 'alert';
}) {
  const classes: Record<string, string> = {
    info: 'border-info-border bg-info-bg text-info-text',
    warn: 'border-warn-border bg-warn-bg text-warn-text',
    danger: 'border-danger-border bg-danger-bg text-danger-text',
    success: 'border-success-border bg-success-bg text-success-text',
  };
  const fallbackIcon: Record<string, ReactNode> = {
    info: <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />,
    warn: <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />,
    danger: <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />,
    success: <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />,
  };
  return (
    <div
      role={role}
      className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm leading-relaxed ${classes[tone]}`}
    >
      {icon ?? fallbackIcon[tone]}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
