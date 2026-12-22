import type { Ball as PrismaBall, BallCommentary as PrismaCommentary, Prisma, PrismaClient } from '@prisma/client';
import {
  DEMO_MATCH,
  buildScoreSummary,
  deriveScorecard,
  getActivePredictionWindow,
  getMatchDef,
  toBallView,
  type BallRecord,
  type BallWithCommentary,
  type CommentaryDTO,
  type ExtraType,
  type MatchDef,
  type MatchSnapshot,
  type WicketType,
} from '@krikbuzz/shared';
import type { AppConfig } from '../../env';
import { notFound } from '../../lib/errors';

export type PrismaBallWithCommentary = PrismaBall & { commentary: PrismaCommentary | null };

export function prismaBallToRecord(ball: PrismaBall): BallRecord {
  return {
    seq: ball.seq,
    loopNo: ball.loopNo,
    innings: ball.innings === 2 ? 2 : 1,
    overNo: ball.overNo,
    deliveryNo: ball.deliveryNo,
    legalBall: ball.legalBall,
    strikerId: ball.strikerId,
    nonStrikerId: ball.nonStrikerId,
    bowlerId: ball.bowlerId,
    runsBat: ball.runsBat,
    extraRuns: ball.extraRuns,
    extraType: ball.extraType as ExtraType,
    isWicket: ball.isWicket,
    wicketType: (ball.wicketType as WicketType | null) ?? null,
    dismissedPlayerId: ball.dismissedPlayerId,
    createdAt: ball.createdAt.toISOString(),
  };
}

export function commentaryToDTO(c: PrismaCommentary | null | undefined): CommentaryDTO | null {
  if (!c || c.status !== 'READY' || !c.text || !c.source) return null;
  return { seq: c.ballSeq, loopNo: c.loopNo, text: c.text, source: c.source, status: c.status };
}

export function toBallWithCommentary(
  row: PrismaBallWithCommentary,
  match: MatchDef = DEMO_MATCH,
): BallWithCommentary {
  const record = prismaBallToRecord(row);
  return { ball: toBallView(record, match), commentary: commentaryToDTO(row.commentary) };
}

/**
 * Make sure the demo match, its state cursor and its first loop exist.
 * Idempotent and safe for two instances to run concurrently at boot.
 */
export async function ensureDemoMatch(prisma: PrismaClient | Prisma.TransactionClient): Promise<void> {
  const def = DEMO_MATCH;
  await prisma.match.upsert({
    where: { id: def.id },
    update: {
      name: def.name,
      venue: def.venue,
      oversPerInnings: def.oversPerInnings,
      ballsPerOver: def.ballsPerOver,
      teamAId: def.teamAId,
      teamBId: def.teamBId,
    },
    create: {
      id: def.id,
      name: def.name,
      venue: def.venue,
      oversPerInnings: def.oversPerInnings,
      ballsPerOver: def.ballsPerOver,
      teamAId: def.teamAId,
      teamBId: def.teamBId,
    },
  });
  const state = await prisma.matchState.upsert({
    where: { matchId: def.id },
    update: {},
    create: { matchId: def.id, currentLoopNo: 1, lastSeq: 0 },
  });
  const existingLoop = await prisma.matchLoop.findUnique({
    where: { matchId_loopNo: { matchId: def.id, loopNo: state.currentLoopNo } },
  });
  if (!existingLoop) {
    await prisma.matchLoop.create({ data: { matchId: def.id, loopNo: state.currentLoopNo, status: 'ACTIVE' } });
  }
}

export interface RecentBallsOptions {
  limit?: number;
  beforeSeq?: number;
  loopNo?: number;
}

export class MatchService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
  ) {}

  getMatchDef(matchId: string): MatchDef {
    try {
      return getMatchDef(matchId);
    } catch {
      throw notFound('Match not found.', 'MATCH_NOT_FOUND');
    }
  }

  /** Public match directory. Always includes the seeded demo match. */
  async listMatches(): Promise<
    Array<{
      id: string;
      name: string;
      venue: string;
      oversPerInnings: number;
      ballsPerOver: number;
      teamAId: string;
      teamBId: string;
      loopNo: number;
      lastSeq: number;
    }>
  > {
    await ensureDemoMatch(this.prisma);
    const matches = await this.prisma.match.findMany({
      orderBy: { createdAt: 'asc' },
      include: { state: true },
    });
    return matches.map((match) => ({
      id: match.id,
      name: match.name,
      venue: match.venue,
      oversPerInnings: match.oversPerInnings,
      ballsPerOver: match.ballsPerOver,
      teamAId: match.teamAId,
      teamBId: match.teamBId,
      loopNo: match.state?.currentLoopNo ?? 1,
      lastSeq: match.state?.lastSeq ?? 0,
    }));
  }

  async getSnapshot(matchId: string, loopNoOverride?: number): Promise<MatchSnapshot> {
    const def = this.getMatchDef(matchId);
    const [match, state] = await Promise.all([
      this.prisma.match.findUnique({ where: { id: matchId } }),
      this.prisma.matchState.findUnique({ where: { matchId } }),
    ]);
    if (!match || !state) throw notFound('Match not found.', 'MATCH_NOT_FOUND');
    const currentLoopNo = state.currentLoopNo;
    const loopNo = loopNoOverride ?? currentLoopNo;
    const rows = await this.prisma.ball.findMany({
      where: { matchId, loopNo },
      orderBy: { seq: 'asc' },
    });
    const records = rows.map(prismaBallToRecord);
    const scorecard = deriveScorecard(def, records, loopNo);
    const activeWindow = loopNo === currentLoopNo ? getActivePredictionWindow(scorecard) : null;
    const score = buildScoreSummary(def, scorecard, state.lastSeq);
    return {
      matchId,
      match: {
        id: match.id,
        name: match.name,
        venue: match.venue,
        oversPerInnings: match.oversPerInnings,
        ballsPerOver: match.ballsPerOver,
        teamAId: def.teamAId,
        teamBId: def.teamBId,
      },
      loopNo,
      lastSeq: state.lastSeq,
      scorecard,
      score,
      activeWindow,
      serverTime: new Date().toISOString(),
    };
  }

  async getRecentBalls(matchId: string, options: RecentBallsOptions = {}): Promise<BallWithCommentary[]> {
    const def = this.getMatchDef(matchId);
    const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
    const where: Prisma.BallWhereInput = { matchId };
    if (options.loopNo !== undefined) where.loopNo = options.loopNo;
    if (options.beforeSeq !== undefined) where.seq = { lt: options.beforeSeq };
    const rows = await this.prisma.ball.findMany({
      where,
      orderBy: { seq: 'desc' },
      take: limit,
      include: { commentary: true },
    });
    return rows.map((row) => toBallWithCommentary(row, def));
  }

  /** Every ball in seq order with commentary, used to rebuild replay payloads. */
  async getAllBallsWithCommentary(matchId: string): Promise<PrismaBallWithCommentary[]> {
    return this.prisma.ball.findMany({
      where: { matchId },
      orderBy: { seq: 'asc' },
      include: { commentary: true },
    });
  }

  /** Ascending balls after a sequence number, used by WebSocket replay and GET /balls?since=. */
  async getBallsSince(matchId: string, sinceSeq: number, limit?: number): Promise<BallWithCommentary[]> {
    const def = this.getMatchDef(matchId);
    const rows = await this.getBallsAfter(matchId, sinceSeq, limit);
    return rows.map((row) => toBallWithCommentary(row, def));
  }

  /** Added for contract replay: every ball with seq strictly greater than `sinceSeq`. */
  async getBallsAfter(matchId: string, sinceSeq: number, limit?: number): Promise<PrismaBallWithCommentary[]> {
    return this.prisma.ball.findMany({
      where: { matchId, seq: { gt: sinceSeq } },
      orderBy: { seq: 'asc' },
      take: limit,
      include: { commentary: true },
    });
  }

  async getBallsBySeqs(matchId: string, seqs: number[]): Promise<PrismaBallWithCommentary[]> {
    if (seqs.length === 0) return [];
    return this.prisma.ball.findMany({
      where: { matchId, seq: { in: seqs } },
      orderBy: { seq: 'asc' },
      include: { commentary: true },
    });
  }

  async getBallBySeq(matchId: string, seq: number): Promise<PrismaBallWithCommentary | null> {
    return this.prisma.ball.findFirst({ where: { matchId, seq }, include: { commentary: true } });
  }
}
