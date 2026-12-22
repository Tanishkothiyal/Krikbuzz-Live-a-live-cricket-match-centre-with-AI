import type { InningsSummary, Prisma, PrismaClient } from '@prisma/client';
import {
  DEMO_MATCH,
  TEAMS,
  playerName,
  type InningsScorecard,
  type InningsSummaryDTO,
  type MatchSnapshot,
  type TeamId,
} from '@krikbuzz/shared';
import type { AppConfig } from '../../env';
import { notFound } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import type { MatchService } from '../matches/match.service';
import type { LlmClientLike } from './llm.client';
import { isGroundedInData, parseJsonObject, round2, stripCodeFence } from './grounding';

export interface InningsSummaryStats {
  loopNo: number;
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  completed: boolean;
  status: InningsScorecard['status'];
  result: string | null;
  maxWickets: number;
  runs: number;
  wickets: number;
  overs: string;
  legalBalls: number;
  runRate: number;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  extras: InningsScorecard['extras'];
  fours: number;
  sixes: number;
  dotBalls: number;
  topScorer: {
    name: string;
    runs: number;
    balls: number;
    fours: number;
    sixes: number;
    strikeRate: number;
  } | null;
  bestBowler: {
    name: string;
    overs: string;
    balls: number;
    maidens: number;
    runsConceded: number;
    wickets: number;
    economy: number;
  } | null;
  topPartnership: {
    batters: string[];
    runs: number;
    balls: number;
    unbroken: boolean;
  } | null;
  fallOfWickets: Array<{
    wicketNo: number;
    runs: number;
    over: string;
    batterName: string;
    dismissal: string;
  }>;
}

const SUMMARY_SYSTEM_PROMPT = [
  'You are a cricket stats writer summarising one innings for fans.',
  'Use ONLY the numbers in the provided stats JSON. Copy every number exactly as it appears; never invent, estimate, round or calculate a new number.',
  'Write one short summary paragraph and exactly 3 highlight sentences.',
  'Respond with JSON only, exactly: {"summary": string, "highlights": [string, string, string]}.',
  'No markdown, no extra keys.',
].join(' ');

export interface SummaryServiceOptions {
  prisma: PrismaClient;
  config: AppConfig;
  logger: Logger;
  matchService: MatchService;
  llm: LlmClientLike | null;
}

function teamName(teamId: TeamId): string {
  return TEAMS[teamId]?.name ?? teamId;
}

export function computeInningsSummaryStats(
  snapshot: MatchSnapshot,
  innings: 1 | 2,
): InningsSummaryStats {
  const card = snapshot.scorecard.innings[innings - 1];

  const batters = card.batters
    .filter((batter) => batter.didBat || batter.atCrease)
    .map((batter) => ({
      name: batter.name,
      runs: batter.runs,
      balls: batter.balls,
      fours: batter.fours,
      sixes: batter.sixes,
      strikeRate: round2(batter.strikeRate),
    }))
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls || a.name.localeCompare(b.name));
  const topScorer = batters[0] ?? null;

  const bowlers = card.bowlers
    .filter((bowler) => bowler.balls > 0)
    .map((bowler) => ({
      name: bowler.name,
      overs: bowler.overs,
      balls: bowler.balls,
      maidens: bowler.maidens,
      runsConceded: bowler.runsConceded,
      wickets: bowler.wickets,
      economy: round2(bowler.economy),
    }))
    .sort(
      (a, b) =>
        b.wickets - a.wickets ||
        a.economy - b.economy ||
        b.balls - a.balls ||
        a.name.localeCompare(b.name),
    );
  const bestBowler = bowlers[0] ?? null;

  let topPartnership: InningsSummaryStats['topPartnership'] = null;
  if (card.partnerships.length > 0) {
    const best = card.partnerships
      .slice()
      .sort((a, b) => b.runs - a.runs || b.balls - a.balls)[0];
    topPartnership = {
      batters: best.batterIds.map((id) => playerName(id)),
      runs: best.runs,
      balls: best.balls,
      unbroken: best.unbroken,
    };
  }

  const completed = card.status === 'COMPLETED';
  const result =
    card.result ?? (snapshot.scorecard.completed && innings === 2 ? snapshot.scorecard.result : null);

  return {
    loopNo: snapshot.loopNo,
    innings,
    battingTeam: teamName(card.battingTeamId),
    bowlingTeam: teamName(card.bowlingTeamId),
    completed,
    status: card.status,
    result,
    maxWickets: DEMO_MATCH.maxWickets,
    runs: card.runs,
    wickets: card.wickets,
    overs: card.overs,
    legalBalls: card.legalBalls,
    runRate: round2(card.runRate),
    target: card.target,
    runsNeeded: card.runsNeeded,
    ballsRemaining: card.ballsRemaining,
    requiredRunRate:
      card.requiredRunRate === null || card.requiredRunRate === undefined
        ? null
        : round2(card.requiredRunRate),
    extras: { ...card.extras },
    fours: card.boundaryCount.fours,
    sixes: card.boundaryCount.sixes,
    dotBalls: card.dotBalls,
    topScorer,
    bestBowler,
    topPartnership,
    fallOfWickets: card.fow.map((item) => ({
      wicketNo: item.wicketNo,
      runs: item.runs,
      over: item.over,
      batterName: item.batterName,
      dismissal: item.dismissal,
    })),
  };
}

export function buildTemplateSummary(stats: InningsSummaryStats): {
  summary: string;
  highlights: string[];
} {
  if (stats.status === 'NOT_STARTED') {
    return {
      summary: `${stats.battingTeam} are yet to begin their innings against ${stats.bowlingTeam}; the scoreboard reads ${stats.runs}/${stats.wickets} after ${stats.overs} overs.`,
      highlights: [
        `${stats.battingTeam} are yet to face a ball in this innings.`,
        `The innings starts at ${stats.overs} overs with ${stats.runs}/${stats.wickets} on the board.`,
        `${stats.bowlingTeam} are waiting to bowl at ${stats.battingTeam}.`,
      ],
    };
  }

  const pieces: string[] = [];
  if (stats.wickets >= stats.maxWickets) {
    pieces.push(
      `${stats.battingTeam} were bowled out for ${stats.runs} in ${stats.overs} overs at ${stats.runRate.toFixed(2)} an over.`,
    );
  } else {
    pieces.push(
      `${stats.battingTeam} ${stats.completed ? 'finished on' : 'are'} ${stats.runs}/${stats.wickets} from ${stats.overs} overs at ${stats.runRate.toFixed(2)} an over.`,
    );
  }
  if (stats.topScorer) {
    pieces.push(
      `${stats.topScorer.name} top-scored with ${stats.topScorer.runs} runs from ${stats.topScorer.balls} balls.`,
    );
  }
  if (stats.bestBowler && stats.bestBowler.balls > 0) {
    pieces.push(
      `${stats.bestBowler.name} took ${stats.bestBowler.wickets}/${stats.bestBowler.runsConceded} from ${stats.bestBowler.overs} overs.`,
    );
  }
  if (
    !stats.completed &&
    stats.target !== null &&
    stats.runsNeeded !== null &&
    stats.ballsRemaining !== null
  ) {
    pieces.push(
      `They need ${stats.runsNeeded} runs from ${stats.ballsRemaining} balls to reach ${stats.target}.`,
    );
  }
  if (stats.result) pieces.push(stats.result);

  const highlights: string[] = [];
  if (stats.wickets >= stats.maxWickets) {
    highlights.push(
      `${stats.battingTeam} were bowled out for ${stats.runs} in ${stats.overs} overs.`,
    );
  } else {
    highlights.push(
      `${stats.battingTeam} ${stats.completed ? 'finished' : 'are'} ${stats.runs}/${stats.wickets} in ${stats.overs} overs at ${stats.runRate.toFixed(2)} an over.`,
    );
  }
  if (stats.topScorer) {
    highlights.push(
      `${stats.topScorer.name} top-scored with ${stats.topScorer.runs} runs from ${stats.topScorer.balls} balls (${stats.topScorer.fours} fours, ${stats.topScorer.sixes} sixes).`,
    );
  } else {
    highlights.push(`${stats.battingTeam} have not lost a wicket or scored a run yet.`);
  }
  if (stats.bestBowler && stats.bestBowler.wickets > 0) {
    highlights.push(
      `${stats.bestBowler.name} led the attack with ${stats.bestBowler.wickets}/${stats.bestBowler.runsConceded} from ${stats.bestBowler.overs} overs.`,
    );
  } else if (stats.bestBowler && stats.bestBowler.balls > 0) {
    highlights.push(
      `${stats.bestBowler.name} was the most economical bowler with ${stats.bestBowler.runsConceded} runs from ${stats.bestBowler.overs} overs at ${stats.bestBowler.economy.toFixed(2)} an over.`,
    );
  } else if (stats.extras.total > 0) {
    highlights.push(
      `Extras added ${stats.extras.total} runs (${stats.extras.wides} wides, ${stats.extras.noBalls} no-balls, ${stats.extras.byes} byes, ${stats.extras.legByes} leg byes).`,
    );
  } else {
    highlights.push(
      `${stats.fours} fours and ${stats.sixes} sixes have been hit, with ${stats.dotBalls} dot balls bowled.`,
    );
  }

  return { summary: pieces.join(' '), highlights };
}

function summaryRowToDTO(row: InningsSummary): InningsSummaryDTO {
  return {
    loopNo: row.loopNo,
    innings: row.innings === 2 ? 2 : 1,
    completed: true,
    summary: row.summary,
    highlights: Array.isArray(row.highlights)
      ? row.highlights.filter((item): item is string => typeof item === 'string').slice(0, 3)
      : [],
    stats:
      row.stats && typeof row.stats === 'object' && !Array.isArray(row.stats)
        ? (row.stats as Record<string, unknown>)
        : {},
    source: row.source === 'AI' ? 'AI' : 'TEMPLATE',
  };
}

export class SummaryService {
  private readonly prisma: PrismaClient;
  private readonly config: AppConfig;
  private readonly logger: Logger;
  private readonly matchService: MatchService;
  private readonly llm: LlmClientLike | null;

  constructor(options: SummaryServiceOptions) {
    this.prisma = options.prisma;
    this.config = options.config;
    this.logger = options.logger;
    this.matchService = options.matchService;
    this.llm = options.llm;
  }

  private async generateWithLlm(
    snapshot: MatchSnapshot,
    stats: InningsSummaryStats,
  ): Promise<{ summary: string; highlights: string[] } | null> {
    if (!this.llm) return null;
    try {
      const raw = await this.llm.complete({
        system: SUMMARY_SYSTEM_PROMPT,
        user: JSON.stringify({
          match: snapshot.match.name,
          loopNo: snapshot.loopNo,
          innings: stats.innings,
          stats,
        }),
        timeoutMs: this.config.LLM_TIMEOUT_MS,
        temperature: 0.35,
        maxOutputTokens: 320,
        json: true,
      });
      const parsed = parseJsonObject(raw);
      if (!parsed) return null;
      if (typeof parsed.summary !== 'string' || !Array.isArray(parsed.highlights)) return null;
      const summary = stripCodeFence(parsed.summary).replace(/\s+/g, ' ').trim();
      if (!summary || summary.length > 700) return null;
      const highlights = parsed.highlights.map((item) =>
        typeof item === 'string' ? item.replace(/\s+/g, ' ').trim() : '',
      );
      if (highlights.length !== 3 || highlights.some((item) => !item || item.length > 240)) {
        return null;
      }
      if (!isGroundedInData(summary, stats)) return null;
      if (highlights.some((item) => !isGroundedInData(item, stats))) return null;
      return { summary, highlights };
    } catch (err) {
      this.logger.warn('summary LLM generation failed; using template', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  async getSummary(
    matchId: string,
    loopNoInput: number | undefined,
    innings: 1 | 2,
  ): Promise<InningsSummaryDTO> {
    this.matchService.getMatchDef(matchId);
    const state = await this.prisma.matchState.findUnique({ where: { matchId } });
    if (!state) throw notFound('Match not found.', 'MATCH_NOT_FOUND');

    let loopNo = loopNoInput;
    if (loopNo === undefined) {
      loopNo = state.currentLoopNo;
    } else {
      const loop = await this.prisma.matchLoop.findUnique({
        where: { matchId_loopNo: { matchId, loopNo } },
      });
      if (!loop) throw notFound('No summary exists for that loop.', 'SUMMARY_NOT_FOUND');
    }

    const snapshot = await this.matchService.getSnapshot(matchId, loopNo);
    const stats = computeInningsSummaryStats(snapshot, innings);

    if (stats.completed) {
      const existing = await this.prisma.inningsSummary.findUnique({
        where: { matchId_loopNo_innings: { matchId, loopNo, innings } },
      });
      if (existing) return summaryRowToDTO(existing);
    }

    let generated: { summary: string; highlights: string[] } | null = null;
    let source: 'AI' | 'TEMPLATE' = 'TEMPLATE';
    if (stats.status !== 'NOT_STARTED') {
      generated = await this.generateWithLlm(snapshot, stats);
      if (generated) source = 'AI';
    }
    if (!generated) generated = buildTemplateSummary(stats);

    if (stats.completed) {
      const highlightsJson = generated.highlights as unknown as Prisma.InputJsonValue;
      const statsJson = stats as unknown as Prisma.InputJsonValue;
      await this.prisma.inningsSummary.upsert({
        where: { matchId_loopNo_innings: { matchId, loopNo, innings } },
        create: {
          matchId,
          loopNo,
          innings,
          summary: generated.summary,
          highlights: highlightsJson,
          stats: statsJson,
          source,
        },
        update: {
          summary: generated.summary,
          highlights: highlightsJson,
          stats: statsJson,
          source,
        },
      });
    }

    return {
      loopNo,
      innings,
      completed: stats.completed,
      summary: generated.summary,
      highlights: generated.highlights,
      stats: stats as unknown as Record<string, unknown>,
      source,
    };
  }
}
