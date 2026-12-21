import type { BallTone, BallView, MatchSnapshot } from '@krikbuzz/shared';
import { TEAMS } from '@krikbuzz/shared';
import { Trophy, WifiOff } from 'lucide-react';
import type { SocketStatus } from '../lib/ws';
import { formatRate } from '../lib/format';
import { Skeleton } from './States';

const TONE_CHIP: Record<BallTone, string> = {
  four: 'bg-four-bg text-white ring-1 ring-white/15',
  six: 'bg-six-bg text-white ring-1 ring-white/15',
  wicket: 'bg-wicket-bg text-white ring-1 ring-white/15',
  extra: 'bg-warn-bg text-warn-text border border-warn-border',
  run: 'bg-surface2 text-text border border-border',
  dot: 'bg-surface2 text-muted border border-border',
};

export function toneLabel(tone: BallTone): string {
  switch (tone) {
    case 'four':
      return 'Four runs';
    case 'six':
      return 'Six runs';
    case 'wicket':
      return 'Wicket';
    case 'extra':
      return 'Extra';
    case 'dot':
      return 'Dot ball';
    default:
      return 'Runs';
  }
}

export function BallChip({ ball, size = 'md' }: { ball: BallView; size?: 'sm' | 'md' }) {
  const dimensions = size === 'sm' ? 'h-8 min-w-8 px-1.5 text-xs' : 'h-9 min-w-9 px-2 text-sm';
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-extrabold tabular-nums leading-none ${dimensions} ${TONE_CHIP[ball.tone]}`}
      title={ball.summary}
      aria-label={`${ball.overLabel}: ${ball.label}, ${toneLabel(ball.tone)}. ${ball.summary}`}
    >
      {ball.label}
    </span>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="text-right">
      <dt className="text-[10px] font-bold uppercase tracking-wider text-muted">{label}</dt>
      <dd className="text-sm font-extrabold tabular-nums leading-tight text-text sm:text-base">{value}</dd>
    </div>
  );
}

export function ScoreHeaderSkeleton() {
  return (
    <div className="card p-4" role="status" aria-busy="true" aria-label="Loading live score">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Skeleton className="h-8 w-10 rounded-lg" />
          <div className="space-y-1.5">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-3 w-24" />
          </div>
        </div>
        <Skeleton className="h-6 w-20 rounded-full" />
      </div>
      <div className="mt-4 flex items-end justify-between gap-4">
        <Skeleton className="h-12 w-40" />
        <div className="flex gap-4">
          <Skeleton className="h-9 w-12" />
          <Skeleton className="h-9 w-12" />
          <Skeleton className="h-9 w-12" />
        </div>
      </div>
      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        <Skeleton className="h-14 rounded-xl" />
        <Skeleton className="h-14 rounded-xl" />
      </div>
      <div className="mt-3 flex items-center gap-2">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-8 w-8 rounded-full" />
        <Skeleton className="h-8 w-8 rounded-full" />
        <Skeleton className="h-8 w-8 rounded-full" />
      </div>
      <span className="sr-only">Loading live score…</span>
    </div>
  );
}

export function ScoreHeader({
  snapshot,
  status,
  loading,
}: {
  snapshot: MatchSnapshot | null;
  status: SocketStatus;
  loading: boolean;
}) {
  if (loading || !snapshot) return <ScoreHeaderSkeleton />;

  const { score } = snapshot;
  const battingTeam = score.battingTeam;
  const bowlingTeam = score.bowlingTeam;
  const striker = score.striker;
  const nonStriker = score.nonStriker;
  const bowler = score.bowler;
  const isChasing = score.inningsNo === 2;
  const firstInnings = score.inningsScores.find((item) => item.innings === 1);
  const secondInnings = score.inningsScores.find((item) => item.innings === 2);
  const chaseLine =
    score.runsNeeded !== null && score.ballsRemaining !== null
      ? `Need ${score.runsNeeded} off ${score.ballsRemaining} ${score.ballsRemaining === 1 ? 'ball' : 'balls'}`
      : null;

  return (
    <section className="card floodlight-sheen overflow-hidden p-4" aria-label="Live match score">
      <div className="relative z-10">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-8 w-10 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-xs font-black text-accent-text ring-1 ring-accent/30">
              {battingTeam.code}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold leading-tight text-text">{battingTeam.name}</p>
              <p className="truncate text-[11px] text-muted">
                vs {bowlingTeam.name} · {snapshot.match.venue}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="hidden rounded-md border border-border bg-surface2 px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-muted sm:inline-flex">
              Loop {snapshot.loopNo}
            </span>
            {status === 'live' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-1 text-[11px] font-black uppercase tracking-wider text-live">
                <span className="live-dot" aria-hidden="true" />
                Live
              </span>
            ) : status === 'reconnecting' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-warn-border bg-warn-bg px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-warn-text">
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                Reconnecting
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface2 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-muted">
                <span className="h-2 w-2 rounded-full bg-muted" aria-hidden="true" />
                {status === 'connecting' ? 'Connecting' : 'Offline'}
              </span>
            )}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
              <div
                className="flex items-baseline gap-1"
                aria-live="polite"
                aria-atomic="true"
                aria-label={`${battingTeam.shortName} ${score.runs} for ${score.wickets} after ${score.overs} overs`}
              >
                <span className="text-5xl font-black leading-none tracking-tight tabular-nums text-text sm:text-6xl">
                  {score.runs}
                  <span className="font-bold text-muted">/{score.wickets}</span>
                </span>
                <span className="text-sm font-bold tabular-nums text-muted">({score.overs} ov)</span>
              </div>
              <span className="mb-0.5 rounded-full border border-border bg-surface2 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-muted">
                {isChasing ? '2nd innings' : '1st innings'}
              </span>
            </div>
            {chaseLine && score.status !== 'COMPLETED' ? (
              <p className="mt-1.5 text-xs font-semibold tabular-nums text-accent-text">{chaseLine}</p>
            ) : null}
            {isChasing && score.target !== null && score.status === 'COMPLETED' ? (
              <p className="mt-1.5 text-xs font-semibold tabular-nums text-muted">Target {score.target}</p>
            ) : null}
          </div>

          <dl className="flex items-start gap-4 sm:gap-6">
            <MiniStat label="CRR" value={formatRate(score.crr)} />
            {isChasing ? <MiniStat label="RRR" value={formatRate(score.rrr)} /> : null}
            {score.target !== null ? (
              <MiniStat label="Target" value={String(score.target)} />
            ) : (
              <MiniStat
                label="Balls left"
                value={String(score.ballsRemaining ?? Math.max(0, snapshot.match.oversPerInnings * 6 - score.legalBalls))}
              />
            )}
          </dl>
        </div>

        {score.result ? (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-accent/30 bg-accent/10 px-3 py-2 text-sm font-bold text-text">
            <Trophy className="mt-0.5 h-4 w-4 shrink-0 text-accent-text" aria-hidden="true" />
            <span>{score.result}</span>
          </div>
        ) : null}

        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] tabular-nums">
          {firstInnings ? (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
                score.inningsNo === 1
                  ? 'border-accent/35 bg-accent/10 font-bold text-text'
                  : 'border-border bg-surface2/60 text-muted'
              }`}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: TEAMS[firstInnings.battingTeamId].color }}
                aria-hidden="true"
              />
              {TEAMS[firstInnings.battingTeamId].code} {firstInnings.runs}/{firstInnings.wickets} ({firstInnings.overs})
              {firstInnings.completed ? '' : ' · batting'}
            </span>
          ) : null}
          {secondInnings && (secondInnings.legalBalls > 0 || secondInnings.completed) ? (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
                score.inningsNo === 2
                  ? 'border-accent/35 bg-accent/10 font-bold text-text'
                  : 'border-border bg-surface2/60 text-muted'
              }`}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: TEAMS[secondInnings.battingTeamId].color }}
                aria-hidden="true"
              />
              {TEAMS[secondInnings.battingTeamId].code} {secondInnings.runs}/{secondInnings.wickets} ({secondInnings.overs})
              {secondInnings.completed ? '' : ' · batting'}
            </span>
          ) : null}
        </div>

        {score.status !== 'COMPLETED' && (striker || nonStriker || bowler) ? (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <div className="rounded-xl border border-border bg-surface2/60 px-3 py-2">
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted">At the crease</p>
              <div className="mt-1 grid grid-cols-2 gap-2">
                {[striker, nonStriker].map((batter, index) =>
                  batter ? (
                    <div key={batter.playerId} className="min-w-0">
                      <p className="flex items-center gap-1 truncate text-xs font-bold text-text">
                        {index === 0 ? (
                          <>
                            <span className="text-accent-text" aria-hidden="true">
                              ●
                            </span>
                            <span className="sr-only">On strike: </span>
                          </>
                        ) : null}
                        <span className="truncate">{batter.name}</span>
                      </p>
                      <p className="text-[11px] tabular-nums text-muted">
                        {batter.runs} ({batter.balls}) · SR {formatRate(batter.strikeRate)}
                      </p>
                    </div>
                  ) : (
                    <div key={index} className="text-xs text-muted">
                      —
                    </div>
                  ),
                )}
              </div>
            </div>
            {bowler ? (
              <div className="rounded-xl border border-border bg-surface2/60 px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-muted">Bowling</p>
                <p className="mt-1 truncate text-xs font-bold text-text">{bowler.name}</p>
                <p className="text-[11px] tabular-nums text-muted">
                  {bowler.overs}-{bowler.maidens}-{bowler.runsConceded}-{bowler.wickets} · Econ {formatRate(bowler.economy)}
                </p>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="mt-3 flex items-center gap-2.5">
          <span className="shrink-0 text-[10px] font-bold uppercase tracking-wider text-muted">This over</span>
          <div className="flex min-h-9 flex-wrap items-center gap-1.5">
            {score.thisOver.length > 0 ? (
              score.thisOver.map((ball) => <BallChip key={ball.seq} ball={ball} size="sm" />)
            ) : (
              <span className="text-xs text-muted">No balls yet — first delivery coming up.</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
