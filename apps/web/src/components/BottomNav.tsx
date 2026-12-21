import { Activity, ListOrdered, MessageCircle, Sparkles, Target } from 'lucide-react';

export type MobileTab = 'live' | 'scorecard' | 'predict' | 'chat' | 'ask';

const ITEMS: Array<{ id: MobileTab; label: string; icon: typeof Activity }> = [
  { id: 'live', label: 'Live', icon: Activity },
  { id: 'scorecard', label: 'Scorecard', icon: ListOrdered },
  { id: 'predict', label: 'Predict', icon: Target },
  { id: 'chat', label: 'Chat', icon: MessageCircle },
  { id: 'ask', label: 'Ask', icon: Sparkles },
];

export function BottomNav({ active, onChange }: { active: MobileTab; onChange: (tab: MobileTab) => void }) {
  return (
    <nav
      aria-label="Match sections"
      className="safe-bottom fixed inset-x-0 bottom-0 z-50 border-t border-border bg-surface/95 backdrop-blur-md lg:hidden"
    >
      <div className="mx-auto grid max-w-lg grid-cols-5">
        {ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChange(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 py-2 text-[11px] font-bold transition focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--focus)] ${
                isActive ? 'text-accent-text' : 'text-muted hover:text-text'
              }`}
            >
              <span
                className={`flex h-7 w-11 items-center justify-center rounded-full transition ${
                  isActive ? 'bg-accent/15 ring-1 ring-accent/30' : ''
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
              {item.label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
