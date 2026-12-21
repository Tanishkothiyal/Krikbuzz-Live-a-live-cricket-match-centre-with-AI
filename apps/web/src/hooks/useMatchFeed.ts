import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BallEventData,
  BallWithCommentary,
  ChatMessageDTO,
  MatchEventEnvelope,
  MatchSnapshot,
} from '@krikbuzz/shared';
import { api } from '../lib/api';
import { MatchSocket, type SocketStatus } from '../lib/ws';

export type FeedBanner =
  | { kind: 'reconnecting' }
  | { kind: 'caught-up'; count: number }
  | null;

const MAX_FEED_BALLS = 120;

function upsertBall(list: BallWithCommentary[], incoming: BallWithCommentary): BallWithCommentary[] {
  const index = list.findIndex((item) => item.ball.seq === incoming.ball.seq);
  if (index >= 0) {
    const next = [...list];
    const existing = next[index];
    next[index] = { ball: incoming.ball, commentary: incoming.commentary ?? existing.commentary };
    return next;
  }
  return [incoming, ...list].sort((a, b) => b.ball.seq - a.ball.seq).slice(0, MAX_FEED_BALLS);
}

export interface MatchFeedState {
  snapshot: MatchSnapshot | null;
  balls: BallWithCommentary[];
  loading: boolean;
  error: string | null;
  status: SocketStatus;
  banner: FeedBanner;
  /** Sequence of the newest ball that arrived live over WebSocket (used for flash motion). */
  lastLiveSeq: number | null;
  /** Increments whenever a prediction is locked or scored, to refetch prediction panels. */
  predictionTick: number;
  chatEvents: ChatMessageDTO[];
  reload: () => void;
}

export function useMatchFeed(matchId: string): MatchFeedState {
  const [snapshot, setSnapshot] = useState<MatchSnapshot | null>(null);
  const [balls, setBalls] = useState<BallWithCommentary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<SocketStatus>('idle');
  const [banner, setBanner] = useState<FeedBanner>(null);
  const [lastLiveSeq, setLastLiveSeq] = useState<number | null>(null);
  const [predictionTick, setPredictionTick] = useState(0);
  const [chatEvents, setChatEvents] = useState<ChatMessageDTO[]>([]);
  const [reloadKey, setReloadKey] = useState(0);

  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSeqRef = useRef(0);
  const hasCaughtUpRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let socket: MatchSocket | null = null;
    const controller = new AbortController();

    setLoading(true);
    setError(null);
    setSnapshot(null);
    setBalls([]);
    setBanner(null);
    setLastLiveSeq(null);
    setPredictionTick(0);
    setChatEvents([]);
    setStatus('connecting');
    lastSeqRef.current = 0;
    hasCaughtUpRef.current = false;
    if (bannerTimerRef.current) {
      clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = null;
    }

    const showCaughtUp = (count: number) => {
      setBanner({ kind: 'caught-up', count });
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = setTimeout(() => {
        setBanner((current) => (current?.kind === 'caught-up' ? null : current));
      }, 4500);
    };

    const handleEvent = (event: MatchEventEnvelope) => {
      switch (event.type) {
        case 'snapshot': {
          const data = event.data as { snapshot?: MatchSnapshot };
          if (data.snapshot) {
            setSnapshot(data.snapshot);
            lastSeqRef.current = Math.max(lastSeqRef.current, data.snapshot.lastSeq);
          }
          break;
        }
        case 'ball': {
          const data = event.data as BallEventData;
          const seq = data.ball.seq;
          // A hole in the live sequence means we missed a broadcast; resync from
          // the last ball we actually hold so the server replays from Postgres.
          if (lastSeqRef.current > 0 && seq > lastSeqRef.current + 1) {
            socket?.resync(lastSeqRef.current);
            return;
          }
          lastSeqRef.current = Math.max(lastSeqRef.current, seq);
          setLastLiveSeq(seq);
          setBalls((previous) => upsertBall(previous, { ball: data.ball, commentary: null }));
          setSnapshot((previous) =>
            previous
              ? {
                  ...previous,
                  loopNo: data.ball.loopNo,
                  lastSeq: Math.max(previous.lastSeq, data.score.lastSeq),
                  score: data.score,
                  activeWindow: data.activeWindow,
                }
              : previous,
          );
          break;
        }
        case 'commentary': {
          const data = event.data as { seq?: number; text?: string; source?: 'AI' | 'TEMPLATE' };
          const seq = data.seq ?? event.seq;
          if (!seq || !data.text) break;
          setBalls((previous) =>
            previous.map((item) =>
              item.ball.seq === seq
                ? {
                    ...item,
                    commentary: {
                      seq,
                      loopNo: item.ball.loopNo,
                      text: data.text as string,
                      source: data.source ?? 'TEMPLATE',
                      status: 'READY',
                    },
                  }
                : item,
            ),
          );
          break;
        }
        case 'caught_up': {
          const data = event.data as { replayedBalls: number; lastSeq: number; snapshot: MatchSnapshot };
          setSnapshot(data.snapshot);
          lastSeqRef.current = Math.max(lastSeqRef.current, data.lastSeq);
          if (hasCaughtUpRef.current) {
            showCaughtUp(data.replayedBalls);
          } else {
            hasCaughtUpRef.current = true;
          }
          break;
        }
        case 'prediction:update': {
          setPredictionTick((tick) => tick + 1);
          break;
        }
        case 'chat:message': {
          const raw = event.data as ChatMessageDTO | { message?: ChatMessageDTO };
          const message = (raw as { message?: ChatMessageDTO }).message ?? (raw as ChatMessageDTO);
          if (!message || typeof message.id !== 'string') break;
          setChatEvents((previous) =>
            previous.some((item) => item.id === message.id) ? previous : [...previous, message].slice(-100),
          );
          break;
        }
        default:
          break;
      }
    };

    socket = new MatchSocket({
      matchId,
      onStatus: (next) => {
        if (cancelled) return;
        setStatus(next);
        if (next === 'reconnecting') setBanner({ kind: 'reconnecting' });
      },
      onEvent: (event) => {
        if (!cancelled) handleEvent(event);
      },
    });

    api
      .getMatch(matchId, controller.signal)
      .then((result) => {
        if (cancelled) return;
        setSnapshot(result.snapshot);
        setBalls(result.recentBalls);
        lastSeqRef.current = result.snapshot.lastSeq;
        setLoading(false);
        socket?.connect(result.snapshot.lastSeq);
      })
      .catch((err: unknown) => {
        if (cancelled || (err as { name?: string }).name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'We could not load the match.');
        setLoading(false);
        setStatus('idle');
      });

    return () => {
      cancelled = true;
      controller.abort();
      if (bannerTimerRef.current) {
        clearTimeout(bannerTimerRef.current);
        bannerTimerRef.current = null;
      }
      socket?.close();
    };
  }, [matchId, reloadKey]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  return {
    snapshot,
    balls,
    loading,
    error,
    status,
    banner,
    lastLiveSeq,
    predictionTick,
    chatEvents,
    reload,
  };
}
