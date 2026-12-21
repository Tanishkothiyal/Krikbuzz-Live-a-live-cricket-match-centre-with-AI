export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <svg viewBox="0 0 40 40" className="h-9 w-9 shrink-0 drop-shadow-[0_0_12px_rgba(182,242,58,0.35)]" aria-hidden="true">
        <circle cx="20" cy="20" r="18" fill="var(--accent)" />
        <circle cx="20" cy="20" r="18" fill="none" stroke="rgba(11,18,32,0.18)" strokeWidth="1.5" />
        <path
          d="M9.5 10.5C16.5 16 20 21.5 30.5 29.5"
          fill="none"
          stroke="#0B1220"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray="3.2 3.2"
        />
        <path
          d="M30.5 10.5C23.5 16 20 21.5 9.5 29.5"
          fill="none"
          stroke="#0B1220"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray="3.2 3.2"
        />
      </svg>
      <div className="flex items-baseline gap-1.5">
        <span className="text-lg font-black tracking-tight text-text">
          Krik<span className="text-accent-text">buzz</span>
        </span>
        {!compact ? (
          <span className="rounded-md bg-accent px-1.5 py-0.5 text-[10px] font-black uppercase leading-none tracking-widest text-accent-ink">
            Live
          </span>
        ) : null}
      </div>
    </div>
  );
}
