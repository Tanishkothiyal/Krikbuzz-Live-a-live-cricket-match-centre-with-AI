import { CheckCircle2, Loader2 } from 'lucide-react';
import type { FeedBanner as Banner } from '../hooks/useMatchFeed';

export function ReconnectBanner({ banner }: { banner: Banner }) {
  if (!banner) return null;
  const reconnecting = banner.kind === 'reconnecting';
  return (
    <div
      role="status"
      aria-live="polite"
      className={`mt-2 flex items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold ${
        reconnecting
          ? 'border-info-border bg-info-bg text-info-text'
          : 'border-success-border bg-success-bg text-success-text'
      }`}
    >
      {reconnecting ? (
        <>
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Reconnecting…</span>
        </>
      ) : (
        <>
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          <span>
            {banner.count > 0
              ? `Caught up ${banner.count} ${banner.count === 1 ? 'ball' : 'balls'}`
              : "Caught up — you're live"}
          </span>
        </>
      )}
    </div>
  );
}
