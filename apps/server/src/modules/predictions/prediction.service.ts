import type { Prediction as PrismaPrediction, PrismaClient } from '@prisma/client';
import {
  bucketForRuns,
  deriveScorecard,
  getActivePredictionWindow,
  scorePrediction,
  type LeaderboardRow,
  type PredictionBucket,
  type PredictionDTO,
  type PredictionResultDTO,
  type PredictionWindowResponse,
} from '@krikbuzz/shared';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { prismaBallToRecord, type MatchService } from '../matches/match.service';

export interface SubmitPredictionInput {
  innings: 1 | 2;
  overNo: number;
  bucket: PredictionBucket;
}

export interface SubmitPredictionResult {
  prediction: PredictionDTO;
  created: boolean;
}

export function predictionToDTO(row: PrismaPrediction): PredictionDTO {
  return {
    id: row.id,
    userId: row.userId,
    matchId: row.matchId,
    loopNo: row.loopNo,
    innings: row.innings,
    overNo: row.overNo,
    bucket: row.bucket as PredictionBucket,
    status: row.status,
    lockedAt: row.lockedAt ? row.lockedAt.toISOString() : null,
    points: row.points,
    scoredAt: row.scoredAt ? row.scoredAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

interface LeaderboardAggregate {
  userId: string;
  username: string;
  points: number;
  exact: number;
  adjacent: number;
  missed: number;
  scored: number;
}

function sortLeaderboard(rows: LeaderboardAggregate[]): LeaderboardRow[] {
  return rows
    .slice()
    .sort(
      (a, b) =>
        b.points - a.points ||
        b.exact - a.exact ||
        b.adjacent - a.adjacent ||
        a.username.localeCompare(b.username) ||
        a.userId.localeCompare(b.userId),
    )
    .map((row, index) => ({
      rank: index + 1,
      userId: row.userId,
      username: row.username,
      points: row.points,
      exact: row.exact,
      adjacent: row.adjacent,
      missed: row.missed,
      scored: row.scored,
    }));
}

export class PredictionService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly matchService: MatchService,
  ) {}

  /**
   * Aggregated leaderboard: 10 points = exact, 3 = adjacent, 0 = missed.
   * Only SCORED predictions count; VOID / OPEN / LOCKED rows are ignored.
   */
  async getLeaderboard(
    matchId: string,
    userId: string | null,
    limit = 10,
  ): Promise<{ top: LeaderboardRow[]; me: LeaderboardRow | null }> {
    this.matchService.getMatchDef(matchId);
    const grouped = await this.prisma.prediction.groupBy({
      by: ['userId', 'points'],
      where: { matchId, status: 'SCORED' },
      _count: { _all: true },
    });
    if (grouped.length === 0) return { top: [], me: null };

    const aggregates = new Map<string, Omit<LeaderboardAggregate, 'username'>>();
    for (const group of grouped) {
      const points = group.points ?? 0;
      const count = group._count._all;
      const current =
        aggregates.get(group.userId) ??
        { userId: group.userId, points: 0, exact: 0, adjacent: 0, missed: 0, scored: 0 };
      current.points += points;
      current.scored += count;
      if (points === 10) current.exact += count;
      else if (points === 3) current.adjacent += count;
      else current.missed += count;
      aggregates.set(group.userId, current);
    }

    const users = await this.prisma.user.findMany({
      where: { id: { in: [...aggregates.keys()] } },
      select: { id: true, username: true },
    });
    const usernameById = new Map(users.map((user) => [user.id, user.username]));
    const rows = sortLeaderboard(
      [...aggregates.values()].map((aggregate) => ({
        ...aggregate,
        username: usernameById.get(aggregate.userId) ?? 'Unknown fan',
      })),
    );
    return {
      top: rows.slice(0, Math.min(Math.max(limit, 1), 50)),
      me: userId ? rows.find((row) => row.userId === userId) ?? null : null,
    };
  }

  private async buildLastResult(row: PrismaPrediction): Promise<PredictionResultDTO> {
    const bucket = row.bucket as PredictionBucket;
    if (row.status === 'VOID') {
      return {
        predictionId: row.id,
        loopNo: row.loopNo,
        innings: row.innings,
        overNo: row.overNo,
        bucket,
        actualRuns: 0,
        actualBucket: bucketForRuns(0),
        points: 0,
        outcome: 'VOID',
      };
    }
    const aggregate = await this.prisma.ball.aggregate({
      where: { matchId: row.matchId, loopNo: row.loopNo, innings: row.innings, overNo: row.overNo },
      _sum: { runsBat: true, extraRuns: true },
    });
    const actualRuns = (aggregate._sum.runsBat ?? 0) + (aggregate._sum.extraRuns ?? 0);
    const scored = scorePrediction(bucket, actualRuns);
    return {
      predictionId: row.id,
      loopNo: row.loopNo,
      innings: row.innings,
      overNo: row.overNo,
      bucket,
      actualRuns,
      actualBucket: scored.actualBucket,
      points: row.points ?? scored.points,
      outcome: scored.outcome,
    };
  }

  async getCurrent(matchId: string, userId: string, leaderboardLimit = 10): Promise<PredictionWindowResponse> {
    const snapshot = await this.matchService.getSnapshot(matchId);
    const window = snapshot.activeWindow;

    const myPredictionRow = window
      ? await this.prisma.prediction.findUnique({
          where: {
            userId_matchId_loopNo_innings_overNo: {
              userId,
              matchId,
              loopNo: window.loopNo,
              innings: window.innings,
              overNo: window.overNo,
            },
          },
        })
      : await this.prisma.prediction.findFirst({
          where: {
            userId,
            matchId,
            loopNo: snapshot.loopNo,
            innings: snapshot.score.inningsNo,
          },
          orderBy: { overNo: 'desc' },
        });

    const lastRow = await this.prisma.prediction.findFirst({
      where: { userId, matchId, status: { in: ['SCORED', 'VOID'] } },
      orderBy: [{ scoredAt: 'desc' }, { createdAt: 'desc' }],
    });
    const [lastResult, leaderboard] = await Promise.all([
      lastRow ? this.buildLastResult(lastRow) : Promise.resolve(null),
      this.getLeaderboard(matchId, userId, leaderboardLimit),
    ]);

    return {
      window,
      myPrediction: myPredictionRow ? predictionToDTO(myPredictionRow) : null,
      lastResult,
      leaderboard,
      serverTime: new Date().toISOString(),
    };
  }

  /**
   * Create or change a fan's pick for the currently open window.
   *
   * Lock ordering matches the simulator: both take the per-over advisory lock
   * before touching the first delivery or its predictions. That makes the
   * first-ball cutoff exact: either the pick commits before the ball and the
   * simulator locks it in the same transaction as the delivery, or the
   * simulator commits first and the submission sees the ball and is rejected.
   */
  async submit(userId: string, matchId: string, input: SubmitPredictionInput): Promise<SubmitPredictionResult> {
    const def = this.matchService.getMatchDef(matchId);
    if (input.overNo > def.oversPerInnings) {
      throw badRequest(`Over number must be between 1 and ${def.oversPerInnings}.`, 'VALIDATION_ERROR');
    }

    return this.prisma.$transaction(async (tx) => {
      const initialState = await tx.matchState.findUnique({ where: { matchId } });
      if (!initialState) throw notFound('Match not found.', 'MATCH_NOT_FOUND');
      // The public contract omits loopNo: the server always fills the current
      // loop itself. The active window check below still rejects stale opens.
      const loopNo = initialState.currentLoopNo;
      const overKey = `${matchId}:${loopNo}:${input.innings}:${input.overNo}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('over'), hashtext(${overKey}))`;

      const firstBall = await tx.ball.findFirst({
        where: {
          matchId,
          loopNo,
          innings: input.innings,
          overNo: input.overNo,
        },
        select: { seq: true },
      });
      if (firstBall) {
        throw conflict('That over has already started. Predictions are locked.', 'PREDICTION_LOCKED');
      }

      const state = await tx.matchState.findUnique({ where: { matchId } });
      if (!state) throw notFound('Match not found.', 'MATCH_NOT_FOUND');
      if (state.currentLoopNo !== loopNo) {
        throw conflict('That prediction window has closed or moved on.', 'WINDOW_MISMATCH');
      }
      const currentRows = await tx.ball.findMany({
        where: { matchId, loopNo },
        orderBy: { seq: 'asc' },
      });
      const scorecard = deriveScorecard(def, currentRows.map(prismaBallToRecord), loopNo);
      const activeWindow = getActivePredictionWindow(scorecard);
      if (!activeWindow) {
        throw conflict('There is no open prediction window right now.', 'NO_WINDOW');
      }
      if (
        activeWindow.loopNo !== loopNo ||
        activeWindow.innings !== input.innings ||
        activeWindow.overNo !== input.overNo
      ) {
        throw conflict('That prediction window has closed or moved on.', 'WINDOW_MISMATCH', {
          window: activeWindow,
        });
      }

      const existing = await tx.prediction.findUnique({
        where: {
          userId_matchId_loopNo_innings_overNo: {
            userId,
            matchId,
            loopNo,
            innings: input.innings,
            overNo: input.overNo,
          },
        },
      });
      if (existing) {
        if (existing.status !== 'OPEN') {
          throw conflict('That over has already started. Predictions are locked.', 'PREDICTION_LOCKED');
        }
        if (existing.bucket === input.bucket) {
          return { prediction: predictionToDTO(existing), created: false };
        }
        const updated = await tx.prediction.update({
          where: { id: existing.id },
          data: { bucket: input.bucket },
        });
        return { prediction: predictionToDTO(updated), created: false };
      }

      const created = await tx.prediction.create({
        data: {
          userId,
          matchId,
          loopNo,
          innings: input.innings,
          overNo: input.overNo,
          bucket: input.bucket,
          status: 'OPEN',
        },
      });
      return { prediction: predictionToDTO(created), created: true };
    });
  }
}
