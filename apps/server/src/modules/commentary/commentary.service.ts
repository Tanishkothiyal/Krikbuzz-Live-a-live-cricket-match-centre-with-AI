import type { PrismaClient } from '@prisma/client';
import {
  DEMO_MATCH,
  TEAMS,
  type BallView,
  type CommentaryDTO,
  type TeamId,
} from '@krikbuzz/shared';
import type { AppConfig } from '../../env';
import type { Logger } from '../../lib/logger';
import { matchChannel, type RealtimeBackend } from '../../realtime';
import { makeEvent } from '../live/events';
import type { SimulatorBallHookInfo } from '../simulator/simulator';
import type { LlmClientLike } from '../ai/llm.client';
import { isGroundedInData, stripCodeFence } from '../ai/grounding';

export interface CommentaryServiceOptions {
  prisma: PrismaClient;
  config: AppConfig;
  backend: RealtimeBackend;
  logger: Logger;
  llm: LlmClientLike | null;
  matchId?: string;
}

const COMMENTARY_SYSTEM_PROMPT = [
  'You are a live cricket radio commentator.',
  'Write ONE short commentary line (at most 24 words) about the provided delivery JSON only.',
  'Use only facts and numbers present in that JSON. Never mention other balls, the total score, targets, weather, crowd or anything not in the JSON.',
  'Do not invent or round numbers. No emojis, no quotes, no markdown, one sentence.',
  'For a wicket start with "WICKET!" and for a boundary you may start with "FOUR!" or "SIX!".',
].join(' ');

function teamName(teamId: TeamId): string {
  return TEAMS[teamId]?.name ?? teamId;
}

/** The only data an AI commentary line is allowed to see for one delivery. */
export function buildBallContext(ball: BallView): Record<string, unknown> {
  return {
    battingTeam: teamName(ball.battingTeamId),
    bowlingTeam: teamName(ball.bowlingTeamId),
    innings: ball.innings,
    over: ball.overLabel,
    overNo: ball.overNo,
    deliveryNo: ball.deliveryNo,
    bowler: ball.bowlerName,
    striker: ball.strikerName,
    nonStriker: ball.nonStrikerName,
    runsOffBat: ball.runsBat,
    extraRuns: ball.extraRuns,
    extraType: ball.extraType,
    totalRuns: ball.totalRuns,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    dismissed: ball.dismissedPlayerName,
    label: ball.label,
    summary: ball.summary,
  };
}

/** Deterministic one-line fallback built only from the delivery's fields. */
export function buildTemplateCommentary(ball: BallView): string {
  const bowler = ball.bowlerName;
  const striker = ball.strikerName;
  if (ball.isWicket) {
    const dismissed = ball.dismissedPlayerName ?? striker;
    if (ball.wicketType === 'RUN_OUT') {
      return `WICKET! Run out — ${dismissed} has to go.`;
    }
    const phrases: Record<string, string> = {
      BOWLED: 'bowled',
      CAUGHT: 'caught',
      LBW: 'trapped lbw',
      STUMPED: 'stumped',
      HIT_WICKET: 'hit wicket',
    };
    const phrase = ball.wicketType ? phrases[ball.wicketType] ?? 'gone' : 'gone';
    return `WICKET! ${bowler} gets ${dismissed} ${phrase}.`;
  }
  if (ball.extraType === 'WIDE') {
    return `${bowler} sprays it wide — ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} added.`;
  }
  if (ball.extraType === 'NO_BALL') {
    return `No-ball! ${bowler} oversteps — ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} added.`;
  }
  if (ball.extraType === 'BYE') {
    return `Byes — ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} taken after ${bowler}'s delivery.`;
  }
  if (ball.extraType === 'LEG_BYE') {
    return `Leg byes — ${ball.totalRuns} run${ball.totalRuns === 1 ? '' : 's'} added off ${bowler}.`;
  }
  if (ball.runsBat === 6) {
    return `SIX! ${striker} launches ${bowler} over the ropes.`;
  }
  if (ball.runsBat === 4) {
    return `FOUR! ${striker} finds the gap and races to the boundary off ${bowler}.`;
  }
  if (ball.runsBat === 0) {
    return `Dot ball — ${bowler} keeps ${striker} quiet.`;
  }
  return `${striker} works ${bowler} away for ${ball.runsBat} run${ball.runsBat === 1 ? '' : 's'}.`;
}

function cleanCommentaryLine(raw: string): string {
  return stripCodeFence(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .trim();
}

export class CommentaryService {
  private readonly prisma: PrismaClient;
  private readonly config: AppConfig;
  private readonly backend: RealtimeBackend;
  private readonly logger: Logger;
  private readonly llm: LlmClientLike | null;
  readonly matchId: string;

  constructor(options: CommentaryServiceOptions) {
    this.prisma = options.prisma;
    this.config = options.config;
    this.backend = options.backend;
    this.logger = options.logger;
    this.llm = options.llm;
    this.matchId = options.matchId ?? DEMO_MATCH.id;
  }

  /** Hooked into the simulator after the ball has already been published. */
  async handleBall(info: SimulatorBallHookInfo): Promise<void> {
    const matchId = this.matchId;
    const ball = info.ball;
    const seq = ball.seq;
    const loopNo = info.loopNo;

    try {
      await this.prisma.ballCommentary.upsert({
        where: { matchId_ballSeq: { matchId, ballSeq: seq } },
        create: { matchId, ballSeq: seq, loopNo, status: 'PENDING' },
        update: {},
      });
    } catch (err) {
      this.logger.warn('failed to mark commentary pending', {
        seq,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const ballContext = buildBallContext(ball);
    let text: string | null = null;
    let source: 'AI' | 'TEMPLATE' = 'TEMPLATE';

    if (this.llm) {
      try {
        const raw = await this.llm.complete({
          system: COMMENTARY_SYSTEM_PROMPT,
          user: JSON.stringify(ballContext),
          timeoutMs: this.config.COMMENTARY_TIMEOUT_MS,
          temperature: 0.7,
          maxOutputTokens: 70,
        });
        const candidate = cleanCommentaryLine(raw);
        if (
          candidate.length >= 8 &&
          candidate.length <= 220 &&
          isGroundedInData(candidate, ballContext)
        ) {
          text = candidate;
          source = 'AI';
        } else {
          this.logger.warn('commentary line rejected by validation; using template', { seq });
        }
      } catch (err) {
        this.logger.warn('commentary LLM failed; using template', {
          seq,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (!text) {
      text = buildTemplateCommentary(ball);
      source = 'TEMPLATE';
    }

    try {
      await this.prisma.ballCommentary.upsert({
        where: { matchId_ballSeq: { matchId, ballSeq: seq } },
        create: { matchId, ballSeq: seq, loopNo, text, source, status: 'READY' },
        update: { text, source, status: 'READY', error: null },
      });
      const dto: CommentaryDTO = { seq, loopNo, text, source, status: 'READY' };
      await this.backend.publish(
        matchChannel(matchId),
        JSON.stringify(makeEvent('commentary', matchId, dto, seq)),
      );
    } catch (err) {
      this.logger.error('failed to persist or publish commentary', {
        seq,
        error: err instanceof Error ? err.message : String(err),
      });
      try {
        await this.prisma.ballCommentary.upsert({
          where: { matchId_ballSeq: { matchId, ballSeq: seq } },
          create: {
            matchId,
            ballSeq: seq,
            loopNo,
            source,
            status: 'FAILED',
            error: err instanceof Error ? err.message : String(err),
          },
          update: { status: 'FAILED', error: err instanceof Error ? err.message : String(err) },
        });
      } catch {
        // Best-effort failure marker; the ball itself is already committed.
      }
    }
  }
}
