import type { PrismaClient } from '@prisma/client';
import {
  DEMO_MATCH,
  bucketForRuns,
  buildScoreSummary,
  deriveScorecard,
  getActivePredictionWindow,
  getNextBallContext,
  isLegalDelivery,
  scorePrediction,
  toBallView,
  type BallEventData,
  type BallRecord,
  type BallView,
  type ExtraType,
  type MatchDef,
  type MatchEventEnvelope,
  type MatchScorecard,
  type PredictionBucket,
  type ScoreSummary,
  type WicketType,
} from '@krikbuzz/shared';
import type { AppConfig } from '../../env';
import { conflict } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { matchChannel, type RealtimeBackend } from '../../realtime';
import { makeBallEvent, makeEvent } from '../live/events';
import { prismaBallToRecord } from '../matches/match.service';
import { generateDelivery } from './outcome';

export interface SimulatorBallHookInfo {
  ball: BallView;
  score: ScoreSummary;
  loopNo: number;
  innings: 1 | 2;
  overNo: number;
  overEnded: boolean;
  actualOverRuns: number | null;
  inningsJustCompleted: boolean;
  loopJustCompleted: boolean;
  scorecardAfter: MatchScorecard;
}

export interface SimulatorHooks {
  onBall?: (info: SimulatorBallHookInfo) => void | Promise<void>;
}

export interface SimulatorOptions {
  prisma: PrismaClient;
  config: AppConfig;
  backend: RealtimeBackend;
  logger: Logger;
  matchId?: string;
  hooks?: SimulatorHooks;
}

export interface TickResult {
  seq: number;
  loopNo: number;
  innings: 1 | 2;
  overNo: number;
  lockedCount: number;
  scoredCount: number;
  voidedCount: number;
  overEnded: boolean;
  actualOverRuns: number | null;
  actualBucket: PredictionBucket | null;
  inningsJustCompleted: boolean;
  loopJustCompleted: boolean;
  loopAdvanced: boolean;
  ballEvent: MatchEventEnvelope<BallEventData>;
}

export interface SimulatorStatus {
  matchId: string;
  instanceId: string;
  isLeader: boolean;
  started: boolean;
  scheduled: boolean;
  lastTickAt: string | null;
  lastError: string | null;
}

const BUCKETS: PredictionBucket[] = ['LOW', 'MID', 'HIGH'];

/**
 * Single-writer demo match simulator.
 *
 * Only the Redis leader lock holder runs the tick loop. Every tick is one
 * database transaction: derive state from stored balls, generate one delivery
 * deterministically, persist it, lock/scoring predictions, advance the cursor.
 * Only after commit is the ball published to Redis pub/sub.
 */
export class Simulator {
  readonly matchId: string;
  readonly instanceId: string;
  private readonly prisma: PrismaClient;
  private readonly config: AppConfig;
  private readonly backend: RealtimeBackend;
  private readonly logger: Logger;
  private readonly def: MatchDef;
  private readonly hooks?: SimulatorHooks;
  private readonly lockKey: string;

  private started = false;
  private scheduleTicks = false;
  private leader = false;
  private lockTimer: NodeJS.Timeout | null = null;
  private tickTimer: NodeJS.Timeout | null = null;
  private inFlight: Promise<TickResult> | null = null;
  private lastTickAt: string | null = null;
  private lastError: string | null = null;

  constructor(options: SimulatorOptions) {
    this.prisma = options.prisma;
    this.config = options.config;
    this.backend = options.backend;
    this.logger = options.logger.child({ component: 'simulator' });
    this.matchId = options.matchId ?? DEMO_MATCH.id;
    this.def = DEMO_MATCH;
    this.instanceId = options.config.INSTANCE_ID;
    this.hooks = options.hooks;
    this.lockKey = `simulator:${this.matchId}`;
  }

  get isLeader(): boolean {
    return this.leader;
  }

  getStatus(): SimulatorStatus {
    return {
      matchId: this.matchId,
      instanceId: this.instanceId,
      isLeader: this.leader,
      started: this.started,
      scheduled: this.scheduleTicks,
      lastTickAt: this.lastTickAt,
      lastError: this.lastError,
    };
  }

  /**
   * Start leader election. `scheduleTicks: false` is used by tests that want
   * to drive `tickOnce()` manually while still exercising the leader lock.
   */
  async start(options: { scheduleTicks?: boolean } = {}): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.scheduleTicks = options.scheduleTicks ?? true;
    await this.tryAcquireOrRenew();
    this.lockTimer = setInterval(() => {
      void this.tryAcquireOrRenew().catch((err) => {
        this.lastError = (err as Error).message;
        this.logger.warn('leader lock renewal failed', { error: (err as Error).message });
      });
    }, this.config.SIM_LOCK_RENEW_MS);
    this.lockTimer.unref?.();
  }

  async stop(): Promise<void> {
    this.started = false;
    this.scheduleTicks = false;
    if (this.lockTimer) clearInterval(this.lockTimer);
    if (this.tickTimer) clearTimeout(this.tickTimer);
    this.lockTimer = null;
    this.tickTimer = null;
    if (this.leader) {
      this.leader = false;
      try {
        await this.backend.releaseLock(this.lockKey, this.instanceId);
      } catch (err) {
        this.logger.warn('failed to release leader lock', { error: (err as Error).message });
      }
    }
  }

  private async tryAcquireOrRenew(): Promise<void> {
    if (!this.started) return;
    if (this.leader) {
      const renewed = await this.backend.renewLock(
        this.lockKey,
        this.instanceId,
        this.config.SIM_LOCK_TTL_MS,
      );
      if (!renewed) {
        this.leader = false;
        if (this.tickTimer) clearTimeout(this.tickTimer);
        this.tickTimer = null;
        this.logger.warn('lost simulator leader lock', { instanceId: this.instanceId });
      }
      return;
    }
    const acquired = await this.backend.acquireLock(
      this.lockKey,
      this.instanceId,
      this.config.SIM_LOCK_TTL_MS,
    );
    if (!acquired) return;
    this.leader = true;
    this.logger.info('acquired simulator leader lock', { instanceId: this.instanceId });
    if (this.scheduleTicks) await this.onBecameLeader();
  }

  private async onBecameLeader(): Promise<void> {
    let delay = this.config.SIM_TICK_MS;
    try {
      const lastBall = await this.prisma.ball.findFirst({
        where: { matchId: this.matchId },
        orderBy: { seq: 'desc' },
        select: { createdAt: true },
      });
      if (lastBall) {
        // A new leader catches up immediately if a tick is already overdue.
        delay = Math.max(0, lastBall.createdAt.getTime() + this.config.SIM_TICK_MS - Date.now());
      }
    } catch (err) {
      this.lastError = (err as Error).message;
    }
    if (this.leader && this.scheduleTicks) this.scheduleTick(delay);
  }

  private scheduleTick(delayMs: number): void {
    if (this.tickTimer) clearTimeout(this.tickTimer);
    this.tickTimer = setTimeout(() => {
      void this.runScheduledTick();
    }, Math.max(0, delayMs));
    this.tickTimer.unref?.();
  }

  private async runScheduledTick(): Promise<void> {
    if (!this.leader || !this.scheduleTicks) return;
    const startedAt = Date.now();
    try {
      // A forced tick from the admin endpoint may already be running; wait for
      // that ball instead of overlapping, then continue the normal cadence.
      if (this.inFlight) await this.inFlight;
      else await this.tickOnce();
    } catch (err) {
      this.lastError = (err as Error).message;
      this.logger.error('simulator tick failed', { error: err instanceof Error ? err : String(err) });
    }
    if (!this.leader || !this.scheduleTicks) return;
    const elapsed = Date.now() - startedAt;
    // Self-correcting cadence: start-to-start stays at SIM_TICK_MS while ticks
    // are fast, and never busy-loops if a tick runs long.
    this.scheduleTick(Math.max(25, this.config.SIM_TICK_MS - elapsed));
  }

  /** Run one tick as the leader. Throws if this instance does not hold the lock. */
  async tickOnce(): Promise<TickResult> {
    if (!this.leader) throw conflict('This instance is not the simulator leader.', 'NOT_LEADER');
    return this.runExclusiveTick();
  }

  /**
   * Force one tick for the admin simulate endpoint. The DB advisory lock and
   * in-process in-flight promise make this safe while the scheduled loop runs
   * and make concurrent calls coalesce onto the same delivery (no duplicate seq).
   */
  async forceTick(): Promise<TickResult> {
    return this.runExclusiveTick();
  }

  private async runExclusiveTick(): Promise<TickResult> {
    if (this.inFlight) return this.inFlight;
    const promise = (async () => {
      try {
        const txResult = await this.runTickTransaction();
        this.lastTickAt = new Date().toISOString();
        this.lastError = null;
        return await this.publishTickEvents(txResult);
      } catch (err) {
        this.lastError = (err as Error).message;
        throw err;
      }
    })();
    this.inFlight = promise;
    try {
      return await promise;
    } finally {
      if (this.inFlight === promise) this.inFlight = null;
    }
  }

  private async runTickTransaction(): Promise<{
    result: Omit<TickResult, 'ballEvent'>;
    ballEventData: BallEventData;
    hookInfo: SimulatorBallHookInfo;
    predictionChanged: boolean;
  }> {
    const def = this.def;
    const matchId = this.matchId;

    return this.prisma.$transaction(async (tx) => {
      // Serialise simulator ticks per match, even if two leaders ever overlap
      // because of a lock expiry or clock hiccup.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sim'), hashtext(${matchId}))`;

      const state = await tx.matchState.findUnique({ where: { matchId } });
      if (!state) throw new Error(`MatchState missing for ${matchId}`);
      const allRows = await tx.ball.findMany({ where: { matchId }, orderBy: { seq: 'asc' } });
      const records = allRows.map(prismaBallToRecord);

      let currentLoopNo = state.currentLoopNo;
      let scorecard = deriveScorecard(def, records, currentLoopNo);
      const now = new Date();
      let loopAdvanced = false;

      // The previous loop finished on the last tick. Close it, open the next
      // loop and bowl its first ball in this same tick (2.5s after the last ball).
      if (scorecard.completed) {
        await tx.matchLoop.updateMany({
          where: { matchId, loopNo: currentLoopNo, status: 'ACTIVE' },
          data: { status: 'COMPLETED', endedAt: now, result: scorecard.result, winnerTeamId: scorecard.winnerTeamId },
        });
        currentLoopNo += 1;
        await tx.matchLoop.upsert({
          where: { matchId_loopNo: { matchId, loopNo: currentLoopNo } },
          update: {},
          create: { matchId, loopNo: currentLoopNo, status: 'ACTIVE' },
        });
        await tx.matchState.update({ where: { matchId }, data: { currentLoopNo } });
        loopAdvanced = true;
        scorecard = deriveScorecard(def, records, currentLoopNo);
      } else {
        await tx.matchLoop.upsert({
          where: { matchId_loopNo: { matchId, loopNo: currentLoopNo } },
          update: {},
          create: { matchId, loopNo: currentLoopNo, status: 'ACTIVE' },
        });
      }

      const ctx = getNextBallContext(def, scorecard);
      if (!ctx) throw new Error('Unable to derive next-ball context');
      const seq = state.lastSeq + 1;
      const outcome = generateDelivery(matchId, ctx, seq);
      const legal = isLegalDelivery(outcome.extraType);
      const newRecord: BallRecord = {
        seq,
        loopNo: currentLoopNo,
        innings: ctx.innings,
        overNo: ctx.overNo,
        deliveryNo: ctx.deliveryNo,
        legalBall: legal ? ctx.legalBallsInOver + 1 : null,
        strikerId: ctx.strikerId,
        nonStrikerId: ctx.nonStrikerId,
        bowlerId: ctx.bowlerId,
        runsBat: outcome.runsBat,
        extraRuns: outcome.extraRuns,
        extraType: outcome.extraType,
        isWicket: outcome.isWicket,
        wicketType: outcome.wicketType,
        dismissedPlayerId: outcome.dismissedPlayerId,
      };

      // Serialise against prediction submission for this over. If the first
      // ball wins the lock, submission sees the ball and is rejected; if a
      // submission wins, its row exists before we lock it below.
      const overKey = `${matchId}:${currentLoopNo}:${ctx.innings}:${ctx.overNo}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('over'), hashtext(${overKey}))`;

      const created = await tx.ball.create({
        data: {
          matchId,
          seq: newRecord.seq,
          loopNo: newRecord.loopNo,
          innings: newRecord.innings,
          overNo: newRecord.overNo,
          deliveryNo: newRecord.deliveryNo,
          legalBall: newRecord.legalBall,
          strikerId: newRecord.strikerId,
          nonStrikerId: newRecord.nonStrikerId,
          bowlerId: newRecord.bowlerId,
          runsBat: newRecord.runsBat,
          extraRuns: newRecord.extraRuns,
          extraType: newRecord.extraType as ExtraType,
          isWicket: newRecord.isWicket,
          wicketType: newRecord.wicketType as WicketType | null,
          dismissedPlayerId: newRecord.dismissedPlayerId,
          createdAt: now,
        },
      });
      const ballRecord: BallRecord = { ...newRecord, createdAt: created.createdAt.toISOString() };
      const ballView = toBallView(ballRecord, def);
      const recordsAfter = [...records, ballRecord];
      const scorecardAfter = deriveScorecard(def, recordsAfter, currentLoopNo);
      const innBefore = scorecard.innings[ctx.innings - 1];
      const innAfter = scorecardAfter.innings[ctx.innings - 1];
      const lastOver = innAfter.overSummaries[innAfter.overSummaries.length - 1];
      const overEnded = lastOver?.overNo === ctx.overNo && lastOver.complete === true;
      const actualOverRuns = overEnded ? lastOver.runs : null;
      const firstOfOver = ctx.deliveryNo === 1;
      const inningsJustCompleted = innAfter.status === 'COMPLETED' && innBefore.status !== 'COMPLETED';
      const loopJustCompleted = scorecardAfter.completed && !scorecard.completed;

      // 1. Lock predictions for this over on its first delivery.
      let lockedCount = 0;
      if (firstOfOver) {
        const locked = await tx.prediction.updateMany({
          where: { matchId, loopNo: currentLoopNo, innings: ctx.innings, overNo: ctx.overNo, status: 'OPEN' },
          data: { status: 'LOCKED', lockedAt: now },
        });
        lockedCount = locked.count;
      }

      // 2. Score predictions for the over that just ended (or partial final over).
      let scoredCount = 0;
      let actualBucket: PredictionBucket | null = null;
      if (overEnded && actualOverRuns !== null) {
        actualBucket = bucketForRuns(actualOverRuns);
        for (const bucket of BUCKETS) {
          const points = scorePrediction(bucket, actualOverRuns).points;
          const updated = await tx.prediction.updateMany({
            where: {
              matchId,
              loopNo: currentLoopNo,
              innings: ctx.innings,
              overNo: ctx.overNo,
              status: 'LOCKED',
              bucket,
            },
            data: { status: 'SCORED', points, scoredAt: now },
          });
          scoredCount += updated.count;
        }
      }

      // 3. If the innings ended earlier than scheduled, void predictions for
      //    overs that will never be bowled (e.g. predicted over 6, all out in 5).
      let voidedCount = 0;
      if (inningsJustCompleted) {
        const voided = await tx.prediction.updateMany({
          where: {
            matchId,
            loopNo: currentLoopNo,
            innings: ctx.innings,
            overNo: { gt: ctx.overNo },
            status: { in: ['OPEN', 'LOCKED'] },
          },
          data: { status: 'VOID', points: 0, scoredAt: now, lockedAt: now },
        });
        voidedCount = voided.count;
      }

      // 4. Close the loop row on its final ball. The next loop is created on
      //    the next tick so the final score stays on screen during the break.
      if (loopJustCompleted) {
        await tx.matchLoop.updateMany({
          where: { matchId, loopNo: currentLoopNo, status: 'ACTIVE' },
          data: { status: 'COMPLETED', endedAt: now, result: scorecardAfter.result, winnerTeamId: scorecardAfter.winnerTeamId },
        });
      }

      // 5. Advance the never-resetting sequence cursor.
      await tx.matchState.update({ where: { matchId }, data: { lastSeq: seq } });

      const activeWindow = getActivePredictionWindow(scorecardAfter);
      const score = buildScoreSummary(def, scorecardAfter, seq);
      const ballEventData: BallEventData = {
        ball: ballView,
        score,
        thisOver: innAfter.thisOver,
        activeWindow,
        flags: {
          overComplete: overEnded,
          inningsComplete: inningsJustCompleted,
          loopComplete: loopJustCompleted,
          actualOverRuns,
          completedOverNo: overEnded ? ctx.overNo : null,
        },
      };
      const result: Omit<TickResult, 'ballEvent'> = {
        seq,
        loopNo: currentLoopNo,
        innings: ctx.innings,
        overNo: ctx.overNo,
        lockedCount,
        scoredCount,
        voidedCount,
        overEnded,
        actualOverRuns,
        actualBucket,
        inningsJustCompleted,
        loopJustCompleted,
        loopAdvanced,
      };
      const hookInfo: SimulatorBallHookInfo = {
        ball: ballView,
        score,
        loopNo: currentLoopNo,
        innings: ctx.innings,
        overNo: ctx.overNo,
        overEnded,
        actualOverRuns,
        inningsJustCompleted,
        loopJustCompleted,
        scorecardAfter,
      };
      return {
        result,
        ballEventData,
        hookInfo,
        predictionChanged:
          firstOfOver || lockedCount > 0 || scoredCount > 0 || voidedCount > 0 || overEnded || inningsJustCompleted || loopJustCompleted,
      };
    });
  }

  private async publishTickEvents(
    txResult: Awaited<ReturnType<Simulator['runTickTransaction']>>,
  ): Promise<TickResult> {
    const channel = matchChannel(this.matchId);
    const { result, ballEventData, hookInfo, predictionChanged } = txResult;
    const ballEvent = makeBallEvent(this.matchId, ballEventData, result.seq);

    try {
      await this.backend.publish(channel, JSON.stringify(ballEvent));
    } catch (err) {
      // The ball is safely committed. Clients detect the seq gap on the next
      // ball and reconnect with `since`, replaying it from Postgres.
      this.logger.error('failed to publish ball event', { seq: result.seq, error: (err as Error).message });
    }

    if (predictionChanged) {
      const updateEvent = makeEvent(
        'prediction:update',
        this.matchId,
        {
          reason: result.scoredCount > 0 ? 'SCORED' : result.voidedCount > 0 ? 'VOID' : result.lockedCount > 0 ? 'LOCKED' : 'WINDOW',
          loopNo: result.loopNo,
          innings: result.innings,
          overNo: result.overNo,
          completedOverNo: ballEventData.flags.completedOverNo,
          actualOverRuns: result.actualOverRuns,
          actualBucket: result.actualBucket,
          lockedCount: result.lockedCount,
          scoredCount: result.scoredCount,
          voidedCount: result.voidedCount,
          window: ballEventData.activeWindow,
        },
        result.seq,
      );
      try {
        await this.backend.publish(channel, JSON.stringify(updateEvent));
      } catch (err) {
        this.logger.warn('failed to publish prediction update', { error: (err as Error).message });
      }
    }

    if (this.hooks?.onBall) {
      try {
        const maybePromise = this.hooks.onBall(hookInfo);
        if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
          (maybePromise as Promise<void>).catch((err) => {
            this.logger.warn('simulator onBall hook failed', { error: (err as Error).message });
          });
        }
      } catch (err) {
        this.logger.warn('simulator onBall hook threw', { error: (err as Error).message });
      }
    }

    return { ...result, ballEvent };
  }
}
