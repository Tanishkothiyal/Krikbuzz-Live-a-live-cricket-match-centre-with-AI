import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { InningsScorecard, MatchSnapshot } from '@krikbuzz/shared';
import { TEAMS } from '@krikbuzz/shared';
import { ChevronDown, Loader2, Sparkles } from 'lucide-react';
import { api } from '../lib/api';
import { formatRate } from '../lib/format';
import { EmptyState, ErrorState, LoadingState, Skeleton } from './States';

function InningsSummaryCard({ matchId, loopNo, innings }: { matchId: string; loopNo: number; innings: 1 | 2 }) {
  const query = useQuery({
    queryKey: ['summary', matchId, loopNo, innings],
    queryFn: ({ signal }) => api.getSummary(matchId, loopNo, innings, signal),
    staleTime: 60_000,
    retry: 1,
  });

  return (
    <div className="border-t border-border bg-surface2/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-text">
          <Sparkles className="h-4 w-4 text-accent-text" aria-hidden="true" />
          Innings summary
        </h4>
        {query.data ? (
          <span className="rounded-full border border-border bg-surface px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-muted">
            {query.data.source === 'AI' ? 'AI · stats-grounded' : 'Auto · stats-grounded'}
          </span>
        ) : null}
      </div>

      {query.isLoading ? (
        <div className="mt-3 space-y-2" role="status" aria-label="Loading innings summary">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-3.5 w-4/5" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
      ) : query.isError ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span>Summary unavailable right now.</span>
          <button
            type="button"
            onClick={() => query.refetch()}
            className="inline-flex min-h-11 items-center rounded-lg border border-border bg-surface px-3 text-xs font-bold text-text transition hover:bg-surface2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            Retry summary
          </button>
        </div>
      ) : query.data ? (
        <>
          <p className="mt-2 text-sm leading-relaxed text-text">{query.data.summary}</p>
          {query.data.highlights.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {query.data.highlights.slice(0, 3).map((highlight, index) => (
                <li key={index} className="flex gap-2 text-sm leading-snug text-muted">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/15 text-[10px] font-black text-accent-text">
                    {index + 1}
                  </span>
                  <span>{highlight}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-xs text-muted">No highlights were generated for this innings.</p>
          )}
        </>
      ) : (
        <p className="mt-2 text-xs text-muted">No summary yet.</p>
      )}
    </div>
  );
}

function BattingTable({ innings }: { innings: InningsScorecard }) {
  const batters = innings.batters.filter((batter) => batter.didBat || batter.atCrease);
  const yetToBat = innings.batters.filter((batter) => !batter.didBat && !batter.atCrease);
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[540px] text-left text-sm">
          <caption className="sr-only">{TEAMS[innings.battingTeamId].name} batting</caption>
          <thead>
            <tr className="border-b border-border text-[10px] uppercase tracking-wider text-muted">
              <th scope="col" className="px-4 py-2.5 font-bold">
                Batter
              </th>
              <th scope="col" className="px-2 py-2.5 text-right font-bold">
                R
              </th>
              <th scope="col" className="px-2 py-2.5 text-right font-bold">
                B
              </th>
              <th scope="col" className="px-2 py-2.5 text-right font-bold">
                4s
              </th>
              <th scope="col" className="px-2 py-2.5 text-right font-bold">
                6s
              </th>
              <th scope="col" className="px-4 py-2.5 text-right font-bold">
                SR
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {batters.map((batter) => (
              <tr key={batter.playerId} className={batter.atCrease ? 'bg-accent/[0.06]' : undefined}>
                <td className="px-4 py-2.5">
                  <div className="flex items-center gap-1.5 font-bold text-text">
                    {batter.atCrease ? (
                      <>
                        <span className="text-accent-text" aria-hidden="true">
                          ●
                        </span>
                        <span className="sr-only">At crease: </span>
                      </>
                    ) : null}
                    <span>{batter.name}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-muted">
                    {batter.out ? batter.dismissal : batter.atCrease ? 'not out' : '—'}
                  </p>
                </td>
                <td className="px-2 py-2.5 text-right font-extrabold tabular-nums text-text">{batter.runs}</td>
                <td className="px-2 py-2.5 text-right tabular-nums text-muted">{batter.balls}</td>
                <td className="px-2 py-2.5 text-right tabular-nums text-muted">{batter.fours}</td>
                <td className="px-2 py-2.5 text-right tabular-nums text-muted">{batter.sixes}</td>
                <td className="px-4 py-2.5 text-right tabular-nums text-muted">{formatRate(batter.strikeRate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {yetToBat.length > 0 ? (
        <p className="border-t border-border px-4 py-2 text-[11px] leading-relaxed text-muted">
          <span className="font-bold text-text">Yet to bat:</span> {yetToBat.map((batter) => batter.name).join(', ')}
        </p>
      ) : null}
    </>
  );
}

function BowlingTable({ innings }: { innings: InningsScorecard }) {
  const bowlers = innings.bowlers.filter((bowler) => bowler.balls > 0 || bowler.isCurrent);
  if (bowlers.length === 0) {
    return <p className="px-4 py-3 text-xs text-muted">No bowling figures yet.</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[540px] text-left text-sm">
        <caption className="sr-only">{TEAMS[innings.bowlingTeamId].name} bowling</caption>
        <thead>
          <tr className="border-b border-border text-[10px] uppercase tracking-wider text-muted">
            <th scope="col" className="px-4 py-2.5 font-bold">
              Bowler
            </th>
            <th scope="col" className="px-2 py-2.5 text-right font-bold">
              O
            </th>
            <th scope="col" className="px-2 py-2.5 text-right font-bold">
              M
            </th>
            <th scope="col" className="px-2 py-2.5 text-right font-bold">
              R
            </th>
            <th scope="col" className="px-2 py-2.5 text-right font-bold">
              W
            </th>
            <th scope="col" className="px-4 py-2.5 text-right font-bold">
              Econ
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {bowlers.map((bowler) => (
            <tr key={bowler.playerId} className={bowler.isCurrent ? 'bg-accent/[0.06]' : undefined}>
              <td className="px-4 py-2.5">
                <div className="flex items-center gap-1.5 font-bold text-text">
                  {bowler.isCurrent ? (
                    <>
                      <span className="text-accent-text" aria-hidden="true">
                        ●
                      </span>
                      <span className="sr-only">Currently bowling: </span>
                    </>
                  ) : null}
                  <span>{bowler.name}</span>
                </div>
                <p className="mt-0.5 text-[11px] text-muted">
                  {bowler.wides} wd · {bowler.noBalls} nb
                </p>
              </td>
              <td className="px-2 py-2.5 text-right tabular-nums text-muted">{bowler.overs}</td>
              <td className="px-2 py-2.5 text-right tabular-nums text-muted">{bowler.maidens}</td>
              <td className="px-2 py-2.5 text-right tabular-nums text-muted">{bowler.runsConceded}</td>
              <td className="px-2 py-2.5 text-right font-extrabold tabular-nums text-text">{bowler.wickets}</td>
              <td className="px-4 py-2.5 text-right tabular-nums text-muted">{formatRate(bowler.economy)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function InningsSection({
  innings,
  matchId,
  loopNo,
}: {
  innings: InningsScorecard;
  matchId: string;
  loopNo: number;
}) {
  const battingTeam = TEAMS[innings.battingTeamId];
  const bowlingTeam = TEAMS[innings.bowlingTeamId];
  return (
    <section className="card overflow-hidden" aria-label={`${battingTeam.name} innings`}>
      <header className="flex items-center justify-between gap-3 border-b border-border bg-surface2/60 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: battingTeam.color }}
              aria-hidden="true"
            />
            <h3 className="truncate text-sm font-extrabold text-text">{battingTeam.name}</h3>
          </div>
          <p className="mt-0.5 text-[11px] text-muted">
            {innings.innings === 1 ? '1st innings' : '2nd innings'} · vs {bowlingTeam.shortName}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-2xl font-black leading-none tabular-nums text-text">
            {innings.runs}
            <span className="text-muted">/{innings.wickets}</span>
          </p>
          <p className="mt-1 text-[11px] tabular-nums text-muted">
            {innings.overs} ov · RR {formatRate(innings.runRate)}
          </p>
        </div>
      </header>

      {innings.status === 'NOT_STARTED' ? (
        <div className="p-4">
          <EmptyState
            title="Yet to bat"
            description={`${battingTeam.name} will begin their chase in the second innings.`}
          />
        </div>
      ) : (
        <>
          {innings.status === 'COMPLETED' ? (
            <div className="border-b border-border bg-accent/10 px-4 py-2 text-xs font-bold text-text">
              Innings complete · {innings.runs}/{innings.wickets} in {innings.overs} overs
            </div>
          ) : null}
          <BattingTable innings={innings} />
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border px-4 py-2.5 text-xs">
            <p className="tabular-nums text-muted">
              <span className="font-bold text-text">Extras</span> {innings.extras.total} (wd {innings.extras.wides}, nb{' '}
              {innings.extras.noBalls}, b {innings.extras.byes}, lb {innings.extras.legByes})
            </p>
            <p className="font-extrabold tabular-nums text-text">
              Total {innings.runs}/{innings.wickets} ({innings.overs} ov)
            </p>
          </div>
          {innings.fow.length > 0 ? (
            <div className="border-t border-border px-4 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-muted">Fall of wickets</p>
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums text-muted">
                {innings.fow.map((fall) => (
                  <span key={fall.wicketNo}>
                    <span className="font-bold text-text">
                      {fall.runs}-{fall.wicketNo}
                    </span>{' '}
                    ({fall.batterName}, {fall.over} ov)
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          <details className="group border-t border-border">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-2.5 text-xs font-bold text-text transition hover:bg-surface2/50 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--focus)]">
              <span>Bowling · {bowlingTeam.shortName}</span>
              <ChevronDown
                className="h-4 w-4 text-muted transition group-open:rotate-180 motion-reduce:transition-none"
                aria-hidden="true"
              />
            </summary>
            <div className="border-t border-border">
              <BowlingTable innings={innings} />
            </div>
          </details>
          {innings.status === 'COMPLETED' ? (
            <InningsSummaryCard matchId={matchId} loopNo={loopNo} innings={innings.innings} />
          ) : null}
        </>
      )}
    </section>
  );
}

export function ScorecardPanel({
  matchId,
  snapshot,
  lastSeq,
}: {
  matchId: string;
  snapshot: MatchSnapshot | null;
  lastSeq: number;
}) {
  const query = useQuery({
    queryKey: ['scorecard', matchId, lastSeq],
    queryFn: ({ signal }) => api.getScorecard(matchId, undefined, signal),
    placeholderData: keepPreviousData,
    staleTime: 500,
    retry: 1,
  });

  const current = query.data?.snapshot ?? snapshot;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 px-1">
        <div>
          <h2 className="text-base font-extrabold tracking-tight text-text">Scorecard</h2>
          <p className="text-xs text-muted">
            {current ? `Loop ${current.loopNo} · full batting and bowling cards` : 'Full batting and bowling cards'}
          </p>
        </div>
        {query.isFetching && current ? (
          <span role="status" className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            Updating
          </span>
        ) : null}
      </div>

      {query.isError && current ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn-border bg-warn-bg px-3.5 py-2.5 text-xs text-warn-text">
          <span>The scorecard may be a ball behind. Showing the last update.</span>
          <button
            type="button"
            onClick={() => query.refetch()}
            className="inline-flex min-h-11 items-center rounded-lg border border-warn-border bg-surface px-3 font-bold text-text transition hover:bg-surface2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            Refresh
          </button>
        </div>
      ) : null}

      {query.isLoading && !current ? (
        <LoadingState label="Loading the scorecard…" rows={3} />
      ) : query.isError && !current ? (
        <ErrorState
          title="Scorecard unavailable"
          message="We could not load the full scorecard. Check your connection and try again."
          onRetry={() => query.refetch()}
        />
      ) : current ? (
        <>
          {current.score.result ? (
            <div className="card flex items-start gap-2.5 border-accent/30 bg-accent/10 p-4 text-sm font-bold text-text">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-accent-text" aria-hidden="true" />
              <span>{current.score.result}</span>
            </div>
          ) : null}
          {current.scorecard.innings.map((innings) => (
            <InningsSection key={innings.innings} innings={innings} matchId={matchId} loopNo={current.loopNo} />
          ))}
        </>
      ) : null}
    </div>
  );
}
