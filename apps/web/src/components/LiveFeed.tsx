import { useEffect, useRef, useState } from 'react';
import type { BallTone, BallView, BallWithCommentary, MatchSnapshot } from '@krikbuzz/shared';
import { TEAMS } from '@krikbuzz/shared';
import { ArrowUp, Radio } from 'lucide-react';
import { BallChip } from './ScoreHeader';
import { EmptyState, ErrorState, LoadingState, Skeleton } from './States';

interface BallGroup {
  key: string;
  loopNo: number;
  innings: 1 | 2;
  overNo: number;
  battingTeamId: BallView['battingTeamId'];
  balls: BallWithCommentary[];
}

function groupBalls(balls: BallWithCommentary[]): BallGroup[] {
  const groups = new Map<string, BallGroup>();
  for (const item of balls) {
    const { ball } = item;
    const key = `${ball.loopNo}:${ball.innings}:${ball.overNo}`;
    const existing = groups.get(key);
    if (existing) {
      existing.balls.push(item);
    } else {
      groups.set(key, {
        key,
        loopNo: ball.loopNo,
        innings: ball.innings,
        overNo: ball.overNo,
        battingTeamId: ball.battingTeamId,
        balls: [item],
      });
    }
  }
  // Balls arrive newest-first, so the first group created is the newest over.
  return [...groups.values()];
}

function extraLabel(extraType: BallView['extraType']): string | null {
  switch (extraType) {
    case 'WIDE':
      return 'Wide';
    case 'NO_BALL':
      return 'No ball';
    case 'BYE':
      return 'Bye';
    case 'LEG_BYE':
      return 'Leg bye';
    default:
      return null;
  }
}

function flashClassFor(tone: BallTone, flash: boolean): string {
  if (!flash) return '';
  if (tone === 'four') return 'ball-flash-four';
  if (tone === 'six') return 'ball-flash-six';
  if (tone === 'wicket') return 'ball-flash-wicket';
  return '';
}

function BallRow({ item, flash }: { item: BallWithCommentary; flash: boolean }) {
  const { ball, commentary } = item;
  const extra = extraLabel(ball.extraType);
  return (
    <li className={`flex items-start gap-3 px-3 py-3.5 sm:px-4 ${flashClassFor(ball.tone, flash)}`}>
      <BallChip ball={ball} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
          <span className="font-bold tabular-nums text-text">{ball.overLabel}</span>
          <span className="min-w-0 truncate">
            {ball.bowlerName} to {ball.strikerName}
          </span>
          {extra ? (
            <span className="rounded bg-warn-bg px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-warn-text">
              {extra}
            </span>
          ) : null}
        </div>
        <p className="mt-1 text-sm font-semibold leading-snug text-text">{ball.summary}</p>
        {commentary ? (
          <p className="mt-1.5 flex items-start gap-1.5 text-sm leading-relaxed text-muted">
            <span className="mt-0.5 shrink-0 rounded bg-surface2 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-muted">
              {commentary.source === 'AI' ? 'AI' : 'Auto'}
            </span>
            <span className="min-w-0">{commentary.text}</span>
          </p>
        ) : (
          <div className="mt-2 flex items-center gap-2" aria-label="Commentary loading">
            <Skeleton className="h-3 w-4/5 max-w-sm" />
          </div>
        )}
      </div>
    </li>
  );
}

function overTotals(group: BallGroup, snapshot: MatchSnapshot): { runs: number; wickets: number; complete: boolean } {
  if (group.loopNo === snapshot.loopNo) {
    const innings = snapshot.scorecard.innings.find((item) => item.innings === group.innings);
    const summary = innings?.overSummaries.find((item) => item.overNo === group.overNo);
    if (summary) return { runs: summary.runs, wickets: summary.wickets, complete: summary.complete };
  }
  let runs = 0;
  let wickets = 0;
  let legal = 0;
  for (const item of group.balls) {
    runs += item.ball.totalRuns;
    if (item.ball.isWicket) wickets += 1;
    if (item.ball.isLegal) legal += 1;
  }
  return { runs, wickets, complete: legal >= snapshot.match.ballsPerOver };
}

function OverGroup({
  group,
  snapshot,
  latestLiveSeq,
}: {
  group: BallGroup;
  snapshot: MatchSnapshot;
  latestLiveSeq: number | null;
}) {
  const team = TEAMS[group.battingTeamId];
  const totals = overTotals(group, snapshot);
  const isOldLoop = group.loopNo !== snapshot.loopNo;
  return (
    <section className="overflow-hidden rounded-2xl border border-border bg-surface" aria-label={`Over ${group.overNo}`}>
      <header className="flex items-center justify-between gap-2 border-b border-border bg-surface2/70 px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="text-sm font-extrabold tabular-nums text-text">Over {group.overNo}</h3>
          <span className="truncate text-[11px] font-medium text-muted">
            {isOldLoop ? `Loop ${group.loopNo} · ` : ''}
            {group.innings === 1 ? '1st innings' : '2nd innings'} · {team.code} {team.shortName}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-[11px] font-bold tabular-nums text-muted">
          <span>
            {totals.runs} {totals.runs === 1 ? 'run' : 'runs'}
            {totals.wickets > 0 ? ` · ${totals.wickets} ${totals.wickets === 1 ? 'wkt' : 'wkts'}` : ''}
          </span>
          {!totals.complete ? (
            <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider text-accent-text">
              Live
            </span>
          ) : null}
        </div>
      </header>
      <ol className="divide-y divide-border">
        {group.balls.map((item) => (
          <BallRow key={item.ball.seq} item={item} flash={item.ball.seq === latestLiveSeq} />
        ))}
      </ol>
    </section>
  );
}

export function LiveFeed({
  balls,
  snapshot,
  loading,
  error,
  onRetry,
  latestLiveSeq,
}: {
  balls: BallWithCommentary[];
  snapshot: MatchSnapshot | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  latestLiveSeq: number | null;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const atTopRef = useRef(true);
  const newestSeqRef = useRef<number | null>(null);
  const [unseen, setUnseen] = useState(0);

  const newestSeq = balls[0]?.ball.seq ?? null;

  useEffect(() => {
    const previous = newestSeqRef.current;
    newestSeqRef.current = newestSeq;
    if (newestSeq === null || previous === null) return;
    if (newestSeq > previous && !atTopRef.current) {
      setUnseen((count) => count + (newestSeq - previous));
    }
  }, [newestSeq]);

  const handleScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const atTop = element.scrollTop <= 16;
    atTopRef.current = atTop;
    if (atTop) setUnseen(0);
  };

  const jumpToLatest = () => {
    const element = scrollRef.current;
    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    element?.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    atTopRef.current = true;
    setUnseen(0);
  };

  if (loading) return <LoadingState label="Tuning in to the live feed…" rows={4} />;
  if (error) {
    return <ErrorState title="Feed unavailable" message={error} onRetry={onRetry} retryLabel="Reload match" />;
  }
  if (!snapshot) return null;
  if (balls.length === 0) {
    return (
      <EmptyState
        icon={<Radio className="h-5 w-5" aria-hidden="true" />}
        title="Waiting for the first ball"
        description="The floodlights are on and the players are taking their marks. The first delivery will land here in a moment."
      />
    );
  }

  const groups = groupBalls(balls);

  return (
    <div className="relative">
      {unseen > 0 ? (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute left-1/2 top-2 z-20 inline-flex min-h-11 -translate-x-1/2 items-center gap-1.5 rounded-full bg-accent px-4 py-2 text-sm font-bold text-accent-ink shadow-lg shadow-black/25 transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          aria-label={`${unseen} new ${unseen === 1 ? 'ball' : 'balls'} — jump to latest`}
        >
          <ArrowUp className="h-4 w-4" aria-hidden="true" />
          {unseen} new {unseen === 1 ? 'ball' : 'balls'}
        </button>
      ) : null}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        tabIndex={0}
        role="region"
        aria-label="Ball-by-ball feed. Newest ball at the top; scroll for earlier balls."
        className="feed-scroll max-h-[min(62vh,640px)] space-y-3 overflow-y-auto rounded-2xl pr-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] lg:max-h-[calc(100vh-340px)] lg:min-h-[360px]"
      >
        {groups.map((group) => (
          <OverGroup key={group.key} group={group} snapshot={snapshot} latestLiveSeq={latestLiveSeq} />
        ))}
        <p className="pb-1 text-center text-[11px] text-muted">
          Showing the latest {balls.length} {balls.length === 1 ? 'delivery' : 'deliveries'}.
        </p>
      </div>
    </div>
  );
}
