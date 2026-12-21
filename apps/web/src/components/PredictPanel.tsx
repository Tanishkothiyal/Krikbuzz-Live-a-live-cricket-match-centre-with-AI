import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  LeaderboardRow,
  MatchSnapshot,
  PredictionBucket,
  PredictionOption,
  PredictionWindowResponse,
  PublicUser,
} from '@krikbuzz/shared';
import { POINTS_ADJACENT, POINTS_EXACT, PREDICTION_OPTIONS } from '@krikbuzz/shared';
import { CheckCircle2, Loader2, Lock, Target, Trophy } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import { pluralize } from '../lib/format';
import { AuthPrompt, EmptyState, ErrorState, InlineNotice, LoadingState, Skeleton } from './States';

const OUTCOME_LABEL: Record<string, string> = {
  EXACT: 'Exact call',
  ADJACENT: 'One bucket away',
  MISS: 'Missed',
  VOID: 'Void — over not bowled',
};

function bucketRange(bucket: PredictionBucket): string {
  return PREDICTION_OPTIONS.find((option) => option.bucket === bucket)?.range ?? bucket;
}

function outcomeClasses(outcome: string): string {
  if (outcome === 'EXACT') return 'border border-success-border bg-success-bg text-success-text';
  if (outcome === 'ADJACENT') return 'border border-info-border bg-info-bg text-info-text';
  if (outcome === 'VOID') return 'border border-border bg-surface2 text-muted';
  return 'border border-warn-border bg-warn-bg text-warn-text';
}

function LeaderboardList({ top, me }: { top: LeaderboardRow[]; me: LeaderboardRow | null }) {
  const visibleTop = top.slice(0, 5);
  const meInTop = me ? visibleTop.some((row) => row.userId === me.userId) : false;
  if (visibleTop.length === 0 && !me) {
    return (
      <div className="p-4">
        <EmptyState
          icon={<Trophy className="h-5 w-5" aria-hidden="true" />}
          title="No points on the board yet"
          description="Be the first to call an over correctly. Exact calls are worth 10 points and one bucket away earns 3."
        />
      </div>
    );
  }
  return (
    <ul className="divide-y divide-border">
      {visibleTop.map((row) => {
        const isMe = Boolean(me && row.userId === me.userId);
        return (
          <li key={row.userId} className={`flex items-center gap-3 px-4 py-2.5 ${isMe ? 'bg-accent/10' : ''}`}>
            <span
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-black tabular-nums ${
                row.rank === 1 ? 'bg-accent text-accent-ink' : 'bg-surface2 text-muted'
              }`}
              aria-label={`Rank ${row.rank}`}
            >
              {row.rank}
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 truncate text-sm font-bold text-text">
                <span className="truncate">{row.username}</span>
                {isMe ? (
                  <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider text-accent-ink">
                    You
                  </span>
                ) : null}
              </p>
              <p className="text-[11px] tabular-nums text-muted">
                {row.exact} exact · {row.adjacent} close · {row.scored} scored
              </p>
            </div>
            <span className="shrink-0 text-base font-black tabular-nums text-text">
              {row.points}
              <span className="ml-1 text-[10px] font-bold text-muted">pts</span>
            </span>
          </li>
        );
      })}
      {me && !meInTop ? (
        <li className="flex items-center gap-3 border-t-2 border-accent/40 bg-accent/10 px-4 py-2.5" aria-label="Your pinned leaderboard row">
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-black tabular-nums text-accent-ink"
            aria-label={`Rank ${me.rank}`}
          >
            {me.rank}
          </span>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 truncate text-sm font-bold text-text">
              <span className="truncate">{me.username}</span>
              <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider text-accent-ink">
                You · pinned
              </span>
            </p>
            <p className="text-[11px] tabular-nums text-muted">
              {me.exact} exact · {me.adjacent} close · {me.scored} scored
            </p>
          </div>
          <span className="shrink-0 text-base font-black tabular-nums text-text">
            {me.points}
            <span className="ml-1 text-[10px] font-bold text-muted">pts</span>
          </span>
        </li>
      ) : null}
      {!me ? (
        <li className="flex items-center gap-3 border-t-2 border-accent/30 bg-surface2/40 px-4 py-2.5" aria-label="Your leaderboard row">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface2 text-xs font-black text-muted">—</span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-text">You</p>
            <p className="text-[11px] text-muted">No scored predictions yet — lock in an over to get on the board.</p>
          </div>
          <span className="shrink-0 text-base font-black tabular-nums text-text">
            0<span className="ml-1 text-[10px] font-bold text-muted">pts</span>
          </span>
        </li>
      ) : null}
    </ul>
  );
}

function PredictPanelAuthed({
  matchId,
  user,
  token,
  snapshot,
  predictionTick,
}: {
  matchId: string;
  user: PublicUser;
  token: string;
  snapshot: MatchSnapshot | null;
  predictionTick: number;
}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['predictions', matchId, user.id, predictionTick],
    queryFn: ({ signal }) => api.getPredictionWindow(matchId, token, signal),
    staleTime: 0,
    retry: 1,
  });

  const window = snapshot ? snapshot.activeWindow : query.data?.window ?? null;
  const windowKey = window ? `${window.loopNo}:${window.innings}:${window.overNo}` : 'none';
  const [pendingChoice, setPendingChoice] = useState<PredictionBucket | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    setPendingChoice(null);
    setSubmitError(null);
  }, [windowKey]);

  const myPrediction = query.data?.myPrediction ?? null;
  const activePrediction =
    myPrediction &&
    window &&
    myPrediction.loopNo === window.loopNo &&
    myPrediction.innings === window.innings &&
    myPrediction.overNo === window.overNo
      ? myPrediction
      : null;
  const lastPrediction = myPrediction && !activePrediction ? myPrediction : null;
  const chosen = activePrediction?.bucket ?? pendingChoice;
  const lastResult = query.data?.lastResult ?? null;
  const leaderboard = query.data?.leaderboard ?? { top: [], me: null };

  const mutation = useMutation({
    mutationFn: async (bucket: PredictionBucket) => {
      if (!window) throw new ApiError('There is no open prediction window right now.', 409, 'NO_WINDOW');
      return api.submitPrediction(matchId, token, {
        loopNo: window.loopNo,
        innings: window.innings,
        overNo: window.overNo,
        bucket,
      });
    },
    onSuccess: (result) => {
      setPendingChoice(null);
      setSubmitError(null);
      queryClient.setQueryData<PredictionWindowResponse>(
        ['predictions', matchId, user.id, predictionTick],
        (previous) => (previous ? { ...previous, myPrediction: result.prediction } : previous),
      );
      void queryClient.invalidateQueries({ queryKey: ['predictions', matchId, user.id] });
    },
    onError: (error: unknown) => {
      setPendingChoice(null);
      if (error instanceof ApiError) {
        if (error.status === 409 || error.code === 'PREDICTION_LOCKED' || error.code === 'NO_WINDOW') {
          setSubmitError('That over has already started, so the pick missed the lock. Wait for the next window and try again.');
          void queryClient.invalidateQueries({ queryKey: ['predictions', matchId, user.id] });
          return;
        }
        setSubmitError(error.message);
        return;
      }
      setSubmitError('We could not save your prediction. Check your connection and try again.');
    },
  });

  const handlePick = (bucket: PredictionBucket) => {
    if (!window || mutation.isPending) return;
    if (activePrediction?.bucket === bucket) return;
    setPendingChoice(bucket);
    setSubmitError(null);
    mutation.mutate(bucket);
  };

  const options: PredictionOption[] = window?.options ?? PREDICTION_OPTIONS;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 px-1">
        <div>
          <h2 className="text-base font-extrabold tracking-tight text-text">Predict the next over</h2>
          <p className="text-xs text-muted">Call the runs before the first ball is bowled.</p>
        </div>
        {query.isFetching ? (
          <span role="status" className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            Updating
          </span>
        ) : null}
      </div>

      {query.isLoading && !query.data ? (
        <LoadingState label="Opening the prediction window…" rows={2} />
      ) : query.isError && !query.data ? (
        <ErrorState
          title="Predictions unavailable"
          message={query.error instanceof Error ? query.error.message : 'We could not load the prediction window.'}
          onRetry={() => query.refetch()}
        />
      ) : (
        <>
          {query.isError ? (
            <InlineNotice tone="warn" role="status">
              We could not refresh the prediction window. Showing the last update — retrying on the next ball.
            </InlineNotice>
          ) : null}

          {window ? (
            <section className="card p-4" aria-label="Next over prediction">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-muted">Next over</p>
                  <h3 className="mt-0.5 text-base font-extrabold tabular-nums text-text">{window.label}</h3>
                </div>
                <span className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-accent/35 bg-accent/10 px-2.5 py-1 text-[11px] font-bold tabular-nums text-accent-text">
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  {window.ballsUntilLock > 0
                    ? `Locks in ${pluralize(window.ballsUntilLock, 'ball')}`
                    : 'Locks on the next ball'}
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-muted">
                How many runs will over {window.overNo} {window.loopNo !== (snapshot?.loopNo ?? window.loopNo) ? 'of the next loop' : ''} produce? Exact bucket ={' '}
                <span className="font-bold text-text">{POINTS_EXACT} pts</span>; one bucket away ={' '}
                <span className="font-bold text-text">{POINTS_ADJACENT} pts</span>.
              </p>

              <div className="mt-3 grid gap-2 sm:grid-cols-3" role="group" aria-label="Choose a runs bucket">
                {options.map((option) => {
                  const isChosen = chosen === option.bucket;
                  return (
                    <button
                      key={option.bucket}
                      type="button"
                      aria-pressed={isChosen}
                      disabled={mutation.isPending}
                      onClick={() => handlePick(option.bucket)}
                      className={`relative flex min-h-[92px] flex-col items-center justify-center gap-1 rounded-2xl border-2 px-3 py-3 text-center transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-wait disabled:opacity-80 ${
                        isChosen
                          ? 'border-accent bg-accent text-accent-ink shadow-lg shadow-accent/20'
                          : 'border-border bg-surface2/50 text-text hover:border-accent/60 hover:bg-surface2'
                      }`}
                    >
                      {isChosen ? (
                        <CheckCircle2 className="absolute right-2.5 top-2.5 h-4 w-4" aria-hidden="true" />
                      ) : null}
                      <span className="text-2xl font-black leading-none tabular-nums">{option.label}</span>
                      <span className={`text-[11px] font-semibold ${isChosen ? 'text-accent-ink/80' : 'text-muted'}`}>
                        {option.range} · {option.hint}
                      </span>
                      <span
                        className={`text-[10px] font-black uppercase tracking-wider ${
                          isChosen ? 'text-accent-ink' : 'text-accent-text'
                        }`}
                      >
                        {isChosen ? (mutation.isPending ? 'Saving…' : 'Your pick') : 'Pick this'}
                      </span>
                    </button>
                  );
                })}
              </div>

              {activePrediction && !mutation.isPending ? (
                <p className="mt-2.5 text-[11px] leading-relaxed text-muted">
                  Your pick is saved and stays editable until over {window.overNo} begins. The server locks it on the first delivery.
                </p>
              ) : null}
              {mutation.isPending ? (
                <p role="status" className="mt-2.5 flex items-center gap-1.5 text-xs font-semibold text-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Saving your pick…
                </p>
              ) : null}
              {submitError ? (
                <div className="mt-3">
                  <InlineNotice tone="warn" role="alert">
                    {submitError}
                  </InlineNotice>
                </div>
              ) : null}
            </section>
          ) : (
            <EmptyState
              icon={<Lock className="h-5 w-5" aria-hidden="true" />}
              title="Predictions are closed for this over"
              description="The final over of the chase is under way. The next prediction window opens as soon as this loop ends."
            />
          )}

          <section className="card p-4" aria-label="Your last prediction result">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-extrabold text-text">Last result</h3>
              <Target className="h-4 w-4 text-accent-text" aria-hidden="true" />
            </div>
            {lastResult ? (
              <div className="mt-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-black ${outcomeClasses(
                      lastResult.outcome,
                    )}`}
                  >
                    {lastResult.outcome === 'EXACT' ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> : null}
                    {OUTCOME_LABEL[lastResult.outcome] ?? lastResult.outcome}
                  </span>
                  <span className="text-lg font-black tabular-nums text-text">+{lastResult.points} pts</span>
                </div>
                <p className="mt-1.5 text-sm leading-relaxed text-muted">
                  Over {lastResult.overNo} (loop {lastResult.loopNo}, innings {lastResult.innings}) finished with{' '}
                  <span className="font-bold text-text">{lastResult.actualRuns} runs</span> — {bucketRange(lastResult.actualBucket)}.
                  You picked {bucketRange(lastResult.bucket)}.
                </p>
              </div>
            ) : (
              <p className="mt-2 text-sm leading-relaxed text-muted">
                No scored predictions yet. Your first result will appear here once an over you predicted finishes.
              </p>
            )}
            {lastPrediction && lastPrediction.status === 'LOCKED' ? (
              <p className="mt-2.5 flex items-start gap-1.5 text-xs leading-relaxed text-muted">
                <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  Locked in: over {lastPrediction.overNo} · {bucketRange(lastPrediction.bucket)} — waiting for the over to finish.
                </span>
              </p>
            ) : null}
          </section>

          <section className="card overflow-hidden" aria-label="Prediction leaderboard">
            <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div>
                <h3 className="text-sm font-extrabold text-text">Leaderboard</h3>
                <p className="text-[11px] text-muted">Top predictors this match</p>
              </div>
              <Trophy className="h-4 w-4 text-accent-text" aria-hidden="true" />
            </header>
            {query.isLoading ? (
              <div className="space-y-2 p-4" role="status" aria-label="Loading leaderboard">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            ) : (
              <LeaderboardList top={leaderboard.top} me={leaderboard.me} />
            )}
          </section>
        </>
      )}
    </div>
  );
}

export function PredictPanel({
  matchId,
  user,
  token,
  onRequireAuth,
  snapshot,
  predictionTick,
}: {
  matchId: string;
  user: PublicUser | null;
  token: string | null;
  onRequireAuth: (reason: string) => void;
  snapshot: MatchSnapshot | null;
  predictionTick: number;
}) {
  if (!user || !token) {
    return (
      <AuthPrompt
        icon={<Target className="h-7 w-7" aria-hidden="true" />}
        title="Predict the next over"
        description="Call the next over's runs before the first ball is bowled. Exact calls earn 10 points, one bucket away earns 3, and you can climb the leaderboard."
        actionLabel="Sign in to predict"
        onSignIn={() => onRequireAuth('predict')}
      />
    );
  }
  return (
    <PredictPanelAuthed
      matchId={matchId}
      user={user}
      token={token}
      snapshot={snapshot}
      predictionTick={predictionTick}
    />
  );
}
