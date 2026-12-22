import { z } from 'zod';
import {
  PLAYERS,
  TEAMS,
  playerName,
  type BatterCard,
  type BowlerCard,
  type InningsScorecard,
  type MatchDef,
  type MatchSnapshot,
  type TeamId,
} from '@krikbuzz/shared';
import { round2 } from './grounding';

export class QueryNoDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QueryNoDataError';
  }
}

export interface AskQueryContext {
  snapshot: MatchSnapshot;
  def: MatchDef;
}

export interface AskQuerySelection {
  query: string;
  args: Record<string, unknown>;
}

export interface AskQueryExecution {
  query: string;
  data: Record<string, unknown>;
  answer: string;
}

export interface AskQueryDefinition {
  name: string;
  description: string;
  argsSchema: z.ZodTypeAny;
  run(ctx: AskQueryContext, args: Record<string, unknown>): AskQueryExecution | null;
}

function teamName(teamId: TeamId): string {
  return TEAMS[teamId]?.name ?? teamId;
}

function teamShortName(teamId: TeamId): string {
  return TEAMS[teamId]?.shortName ?? teamId;
}

function rate(value: number | null | undefined): number | null {
  return value === null || value === undefined || !Number.isFinite(value) ? null : round2(value);
}

function currentInnings(snapshot: MatchSnapshot): InningsScorecard {
  return snapshot.scorecard.current;
}

function normalizeTeamId(input: string): TeamId | null {
  const q = input.trim().toLowerCase();
  if (!q) return null;
  for (const team of Object.values(TEAMS)) {
    if (
      q === team.id ||
      q === team.name.toLowerCase() ||
      q === team.shortName.toLowerCase() ||
      q === team.code.toLowerCase()
    ) {
      return team.id;
    }
  }
  return null;
}

function findTeamInnings(ctx: AskQueryContext, team: TeamId): 1 | 2 {
  return ctx.snapshot.scorecard.innings[0].battingTeamId === team ? 1 : 2;
}

function topScorerInInnings(inn: InningsScorecard) {
  const candidates = inn.batters
    .filter((batter) => batter.didBat || batter.atCrease)
    .map((batter) => ({
      name: batter.name,
      team: teamName(inn.battingTeamId),
      innings: inn.innings,
      runs: batter.runs,
      balls: batter.balls,
      fours: batter.fours,
      sixes: batter.sixes,
      strikeRate: round2(batter.strikeRate),
    }));
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) => b.runs - a.runs || a.balls - b.balls || a.name.localeCompare(b.name),
  );
  return candidates[0];
}

function bestBowlerInInnings(inn: InningsScorecard) {
  const candidates = inn.bowlers
    .filter((bowler) => bowler.balls > 0)
    .map((bowler) => ({
      name: bowler.name,
      team: teamName(inn.bowlingTeamId),
      innings: inn.innings,
      overs: bowler.overs,
      balls: bowler.balls,
      maidens: bowler.maidens,
      runsConceded: bowler.runsConceded,
      wickets: bowler.wickets,
      economy: round2(bowler.economy),
    }));
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) =>
      b.wickets - a.wickets ||
      a.economy - b.economy ||
      b.balls - a.balls ||
      a.name.localeCompare(b.name),
  );
  return candidates[0];
}

function topPartnershipInInnings(inn: InningsScorecard) {
  if (inn.partnerships.length === 0) return null;
  const sorted = inn.partnerships
    .slice()
    .sort((a, b) => b.runs - a.runs || b.balls - a.balls);
  const best = sorted[0];
  return {
    batters: best.batterIds.map((id) => playerName(id)),
    runs: best.runs,
    balls: best.balls,
    unbroken: best.unbroken,
  };
}

const currentScoreQuery: AskQueryDefinition = {
  name: 'current_score',
  description:
    'Current score of the match: innings, batting team, runs, wickets, overs, run rate, target, runs needed, balls remaining and result.',
  argsSchema: z.object({}),
  run(ctx) {
    const snapshot = ctx.snapshot;
    const inn = currentInnings(snapshot);
    const battingTeam = teamName(inn.battingTeamId);
    const bowlingTeam = teamName(inn.bowlingTeamId);
    const data = {
      match: snapshot.match.name,
      loopNo: snapshot.loopNo,
      innings: inn.innings,
      battingTeam,
      bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      legalBalls: inn.legalBalls,
      status: inn.status,
      runRate: round2(inn.runRate),
      target: inn.target,
      runsNeeded: inn.runsNeeded,
      ballsRemaining: inn.ballsRemaining,
      requiredRunRate: rate(inn.requiredRunRate),
      result: inn.result ?? snapshot.scorecard.result,
      matchCompleted: snapshot.scorecard.completed,
      firstInnings: {
        team: teamName(snapshot.scorecard.innings[0].battingTeamId),
        runs: snapshot.scorecard.innings[0].runs,
        wickets: snapshot.scorecard.innings[0].wickets,
        overs: snapshot.scorecard.innings[0].overs,
        status: snapshot.scorecard.innings[0].status,
      },
    };
    let answer: string;
    if (inn.status === 'NOT_STARTED') {
      answer =
        inn.target !== null && inn.runsNeeded !== null
          ? `${battingTeam} need ${inn.runsNeeded} runs from ${inn.ballsRemaining ?? 0} balls to beat ${teamShortName(inn.bowlingTeamId)}; they are yet to face a ball.`
          : `${battingTeam} are yet to face a ball against ${teamShortName(inn.bowlingTeamId)}.`;
    } else if (inn.status === 'COMPLETED') {
      answer = `${battingTeam} finished on ${inn.runs}/${inn.wickets} from ${inn.overs} overs at ${round2(inn.runRate).toFixed(2)} an over.${inn.result ? ` ${inn.result}` : ''}`;
    } else if (inn.target !== null && inn.runsNeeded !== null && inn.requiredRunRate !== null) {
      answer = `${battingTeam} are ${inn.runs}/${inn.wickets} after ${inn.overs} overs, chasing ${inn.target} against ${teamShortName(inn.bowlingTeamId)}. They need ${inn.runsNeeded} runs from ${inn.ballsRemaining ?? 0} balls at ${round2(inn.requiredRunRate).toFixed(2)} an over.`;
    } else {
      answer = `${battingTeam} are ${inn.runs}/${inn.wickets} after ${inn.overs} overs against ${teamShortName(inn.bowlingTeamId)}, scoring at ${round2(inn.runRate).toFixed(2)} an over.`;
    }
    return { query: 'current_score', data, answer };
  },
};

const runRateQuery: AskQueryDefinition = {
  name: 'run_rate',
  description:
    'Run rates: current run rate, required run rate for a chase, target, runs needed and balls remaining.',
  argsSchema: z.object({}),
  run(ctx) {
    const inn = currentInnings(ctx.snapshot);
    const team = teamName(inn.battingTeamId);
    const data = {
      innings: inn.innings,
      team,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      legalBalls: inn.legalBalls,
      runRate: round2(inn.runRate),
      target: inn.target,
      runsNeeded: inn.runsNeeded,
      ballsRemaining: inn.ballsRemaining,
      requiredRunRate: rate(inn.requiredRunRate),
      status: inn.status,
    };
    let answer = `${team}'s run rate is ${round2(inn.runRate).toFixed(2)} after ${inn.overs} overs (${inn.runs}/${inn.wickets}).`;
    if (inn.requiredRunRate !== null && inn.runsNeeded !== null) {
      answer += ` They need ${inn.runsNeeded} runs from ${inn.ballsRemaining ?? 0} balls, a required rate of ${round2(inn.requiredRunRate).toFixed(2)} an over.`;
    }
    return { query: 'run_rate', data, answer };
  },
};

const topScorerQuery: AskQueryDefinition = {
  name: 'top_scorer',
  description: 'Leading run scorer across both innings with runs, balls, fours, sixes and strike rate.',
  argsSchema: z.object({}),
  run(ctx) {
    const candidates = ctx.snapshot.scorecard.innings
      .map((inn) => topScorerInInnings(inn))
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => b.runs - a.runs || a.balls - b.balls || a.name.localeCompare(b.name));
    if (candidates.length === 0) return null;
    const top = candidates[0];
    const data = { topScorer: top, leaderboard: candidates.slice(0, 3) };
    const answer = `${top.name} (${top.team}) is the top scorer with ${top.runs} runs from ${top.balls} balls, including ${top.fours} fours and ${top.sixes} sixes (strike rate ${top.strikeRate.toFixed(2)}).`;
    return { query: 'top_scorer', data, answer };
  },
};

const bestBowlerQuery: AskQueryDefinition = {
  name: 'best_bowler',
  description:
    'Best bowler across both innings, ranked by wickets then economy, with overs, runs conceded, wickets and economy.',
  argsSchema: z.object({}),
  run(ctx) {
    const candidates = ctx.snapshot.scorecard.innings
      .map((inn) => bestBowlerInInnings(inn))
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort(
        (a, b) =>
          b.wickets - a.wickets ||
          a.economy - b.economy ||
          b.balls - a.balls ||
          a.name.localeCompare(b.name),
      );
    if (candidates.length === 0) return null;
    const best = candidates[0];
    const data = { bestBowler: best, leaderboard: candidates.slice(0, 3) };
    const answer = `${best.name} (${best.team}) has the best bowling figures so far: ${best.wickets}/${best.runsConceded} from ${best.overs} overs at an economy of ${best.economy.toFixed(2)}.`;
    return { query: 'best_bowler', data, answer };
  },
};

const currentPartnershipQuery: AskQueryDefinition = {
  name: 'current_partnership',
  description: 'Current unbroken partnership: batters, runs, balls and team.',
  argsSchema: z.object({}),
  run(ctx) {
    const inn = currentInnings(ctx.snapshot);
    if (inn.status === 'COMPLETED' || inn.partnerships.length === 0) return null;
    const latest = inn.partnerships[inn.partnerships.length - 1];
    if (!latest.unbroken) return null;
    const batters = latest.batterIds.map((id) => playerName(id));
    const data = {
      team: teamName(inn.battingTeamId),
      innings: inn.innings,
      runs: latest.runs,
      balls: latest.balls,
      batters,
      unbroken: latest.unbroken,
    };
    const answer = `${batters.join(' and ')} have an unbroken partnership of ${latest.runs} runs from ${latest.balls} balls for ${teamName(inn.battingTeamId)}.`;
    return { query: 'current_partnership', data, answer };
  },
};

const lastOverQuery: AskQueryDefinition = {
  name: 'last_over',
  description:
    'Latest over (ongoing or most recent): over number, runs, wickets, legal balls, bowler and ball-by-ball summaries.',
  argsSchema: z.object({}),
  run(ctx) {
    const inn = currentInnings(ctx.snapshot);
    if (inn.overSummaries.length === 0) return null;
    const over = inn.overSummaries[inn.overSummaries.length - 1];
    const bowler = over.bowlerId ? playerName(over.bowlerId) : null;
    const balls = over.balls.map((ball) => ({
      label: ball.label,
      summary: ball.summary,
      runs: ball.totalRuns,
      isWicket: ball.isWicket,
      extraType: ball.extraType,
    }));
    const data = {
      team: teamName(inn.battingTeamId),
      innings: inn.innings,
      overNo: over.overNo,
      runs: over.runs,
      wickets: over.wickets,
      legalBalls: over.legalBalls,
      complete: over.complete,
      bowler,
      balls,
    };
    const runWord = over.runs === 1 ? 'run' : 'runs';
    const wicketPart = over.wickets > 0 ? ` and ${over.wickets} ${over.wickets === 1 ? 'wicket' : 'wickets'}` : '';
    const answer = `${over.complete ? 'Over' : 'Ongoing over'} ${over.overNo} for ${teamName(inn.battingTeamId)}: ${over.runs} ${runWord}${wicketPart}${bowler ? `, bowled by ${bowler}` : ''}.`;
    return { query: 'last_over', data, answer };
  },
};

const extrasQuery: AskQueryDefinition = {
  name: 'extras',
  description: 'Extras breakdown for the current innings: total, wides, no-balls, byes and leg byes.',
  argsSchema: z.object({}),
  run(ctx) {
    const inn = currentInnings(ctx.snapshot);
    const data = {
      team: teamName(inn.battingTeamId),
      innings: inn.innings,
      total: inn.extras.total,
      wides: inn.extras.wides,
      noBalls: inn.extras.noBalls,
      byes: inn.extras.byes,
      legByes: inn.extras.legByes,
    };
    const answer = `${data.team} have ${data.total} extras in innings ${data.innings}: ${data.wides} wides, ${data.noBalls} no-balls, ${data.byes} byes and ${data.legByes} leg byes.`;
    return { query: 'extras', data, answer };
  },
};

const wicketsQuery: AskQueryDefinition = {
  name: 'wickets',
  description: 'Fall of wickets in the current innings: wicket number, batter, dismissal, runs and over.',
  argsSchema: z.object({}),
  run(ctx) {
    const inn = currentInnings(ctx.snapshot);
    if (inn.fow.length === 0) return null;
    const team = teamName(inn.battingTeamId);
    const wickets = inn.fow.map((item) => ({
      wicketNo: item.wicketNo,
      runs: item.runs,
      legalBalls: item.legalBalls,
      over: item.over,
      batterName: item.batterName,
      dismissal: item.dismissal,
    }));
    const data = { team, innings: inn.innings, wickets };
    const answer = `${team} wickets in innings ${inn.innings}: ${wickets
      .map((item) => `${item.batterName} ${item.dismissal} at ${item.runs}/${item.wicketNo} in over ${item.over}`)
      .join('; ')}.`;
    return { query: 'wickets', data, answer };
  },
};

const matchSummaryQuery: AskQueryDefinition = {
  name: 'match_summary',
  description: 'Both innings scores, current match status, chase equation and result.',
  argsSchema: z.object({}),
  run(ctx) {
    const snapshot = ctx.snapshot;
    const scorecard = snapshot.scorecard;
    const innings = scorecard.innings.map((inn) => ({
      innings: inn.innings,
      team: teamName(inn.battingTeamId),
      battingTeamId: inn.battingTeamId,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      legalBalls: inn.legalBalls,
      status: inn.status,
      runRate: round2(inn.runRate),
      target: inn.target,
      runsNeeded: inn.runsNeeded,
      ballsRemaining: inn.ballsRemaining,
      requiredRunRate: rate(inn.requiredRunRate),
    }));
    const current = innings[snapshot.scorecard.currentInningsNo - 1];
    const data = {
      match: snapshot.match.name,
      loopNo: snapshot.loopNo,
      completed: scorecard.completed,
      result: scorecard.result,
      currentInnings: snapshot.scorecard.currentInningsNo,
      innings,
    };
    const scoreLine = innings
      .map((inn) => `${inn.team} ${inn.runs}/${inn.wickets} (${inn.overs} overs)`)
      .join(' vs ');
    let answer = `${scoreLine}.`;
    if (scorecard.completed && scorecard.result) {
      answer = `${scorecard.result} ${scoreLine}.`;
    } else if (current && current.runsNeeded !== null && current.ballsRemaining !== null) {
      answer += ` ${current.team} need ${current.runsNeeded} runs from ${current.ballsRemaining} balls to win.`;
    }
    return { query: 'match_summary', data, answer };
  },
};

const playerStatsArgsSchema = z.object({
  player: z.string().trim().min(1).max(80),
});

const playerStatsQuery: AskQueryDefinition = {
  name: 'player_stats',
  description:
    'Batting and bowling stats for one named player from this match. Args: {"player": "full player name"}.',
  argsSchema: playerStatsArgsSchema,
  run(ctx, rawArgs) {
    const { player: playerQuery } = playerStatsArgsSchema.parse(rawArgs);
    const q = playerQuery.trim().toLowerCase();
    let matches = PLAYERS.filter(
      (player) => player.name.toLowerCase() === q || player.shortName.toLowerCase() === q,
    );
    if (matches.length === 0) {
      matches = PLAYERS.filter(
        (player) => player.name.toLowerCase().includes(q) || player.shortName.toLowerCase().includes(q),
      );
    }
    if (matches.length === 0) {
      throw new QueryNoDataError(`I couldn't find a player called "${playerQuery}" in this match.`);
    }
    if (matches.length > 1) {
      throw new QueryNoDataError(`More than one player matches "${playerQuery}". Try their full name.`);
    }
    const player = matches[0];
    const team = teamName(player.teamId);

    const batting = ctx.snapshot.scorecard.innings
      .flatMap((inn) =>
        inn.batters
          .filter((card: BatterCard) => card.playerId === player.id && (card.didBat || card.atCrease))
          .map((card: BatterCard) => ({
            innings: inn.innings,
            team: teamName(inn.battingTeamId),
            runs: card.runs,
            balls: card.balls,
            fours: card.fours,
            sixes: card.sixes,
            strikeRate: round2(card.strikeRate),
            out: card.out,
            dismissal: card.dismissal,
          })),
      );
    const bowling = ctx.snapshot.scorecard.innings
      .flatMap((inn) =>
        inn.bowlers
          .filter((card: BowlerCard) => card.playerId === player.id && card.balls > 0)
          .map((card: BowlerCard) => ({
            innings: inn.innings,
            team: teamName(inn.bowlingTeamId),
            overs: card.overs,
            balls: card.balls,
            maidens: card.maidens,
            runsConceded: card.runsConceded,
            wickets: card.wickets,
            economy: round2(card.economy),
          })),
      );
    if (batting.length === 0 && bowling.length === 0) {
      throw new QueryNoDataError(`${player.name} hasn't batted or bowled yet in this match.`);
    }

    const data = {
      player: { id: player.id, name: player.name, shortName: player.shortName, role: player.role, team },
      batting,
      bowling,
    };
    const parts: string[] = [];
    for (const item of batting) {
      parts.push(
        `${player.name} scored ${item.runs} runs from ${item.balls} balls in innings ${item.innings} (${item.fours} fours, ${item.sixes} sixes, strike rate ${item.strikeRate.toFixed(2)}${item.out ? '' : ', not out'}).`,
      );
    }
    for (const item of bowling) {
      parts.push(
        `${player.name} took ${item.wickets}/${item.runsConceded} from ${item.overs} overs in innings ${item.innings} at an economy of ${item.economy.toFixed(2)}.`,
      );
    }
    return { query: 'player_stats', data, answer: parts.join(' ') };
  },
};

const inningsScoreArgsSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]).optional(),
  team: z.string().trim().min(1).max(80).optional(),
});

const inningsScoreQuery: AskQueryDefinition = {
  name: 'innings_score',
  description:
    'Score of a specific innings or team: runs, wickets, overs, run rate, target and chase equation. Args: {"innings"?: 1|2, "team"?: team name}.',
  argsSchema: inningsScoreArgsSchema,
  run(ctx, rawArgs) {
    const args = inningsScoreArgsSchema.parse(rawArgs);
    let inningsNo: 1 | 2 | undefined = args.innings;
    if (args.team) {
      const teamId = normalizeTeamId(args.team);
      if (!teamId) {
        throw new QueryNoDataError(`I couldn't find a team called "${args.team}" in this match.`);
      }
      const teamInnings = findTeamInnings(ctx, teamId);
      if (inningsNo !== undefined && inningsNo !== teamInnings) {
        throw new QueryNoDataError(`${teamName(teamId)} did not bat in innings ${inningsNo}.`);
      }
      inningsNo = teamInnings;
    }
    if (inningsNo === undefined) inningsNo = ctx.snapshot.scorecard.currentInningsNo;
    const inn = ctx.snapshot.scorecard.innings[inningsNo - 1];
    const team = teamName(inn.battingTeamId);
    if (inn.status === 'NOT_STARTED') {
      throw new QueryNoDataError(`${team} haven't started their innings yet.`);
    }
    const data = {
      innings: inn.innings,
      team,
      bowlingTeam: teamName(inn.bowlingTeamId),
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      legalBalls: inn.legalBalls,
      status: inn.status,
      runRate: round2(inn.runRate),
      target: inn.target,
      runsNeeded: inn.runsNeeded,
      ballsRemaining: inn.ballsRemaining,
      requiredRunRate: rate(inn.requiredRunRate),
      result: inn.result ?? null,
    };
    let answer: string;
    if (inn.status === 'COMPLETED') {
      answer = `${team} ${inn.wickets >= ctx.def.maxWickets ? `were all out for ${inn.runs}` : `finished on ${inn.runs}/${inn.wickets}`} from ${inn.overs} overs at ${round2(inn.runRate).toFixed(2)} an over.${inn.result ? ` ${inn.result}` : ''}`;
    } else if (inn.target !== null && inn.runsNeeded !== null && inn.requiredRunRate !== null) {
      answer = `${team} are ${inn.runs}/${inn.wickets} after ${inn.overs} overs, chasing ${inn.target}. They need ${inn.runsNeeded} runs from ${inn.ballsRemaining ?? 0} balls at ${round2(inn.requiredRunRate).toFixed(2)} an over.`;
    } else {
      answer = `${team} are ${inn.runs}/${inn.wickets} after ${inn.overs} overs at ${round2(inn.runRate).toFixed(2)} an over.`;
    }
    return { query: 'innings_score', data, answer };
  },
};

export const ASK_QUERIES: AskQueryDefinition[] = [
  currentScoreQuery,
  runRateQuery,
  topScorerQuery,
  bestBowlerQuery,
  currentPartnershipQuery,
  lastOverQuery,
  extrasQuery,
  wicketsQuery,
  matchSummaryQuery,
  playerStatsQuery,
  inningsScoreQuery,
];

export const ASK_QUERIES_BY_NAME: Map<string, AskQueryDefinition> = new Map(
  ASK_QUERIES.map((query) => [query.name, query]),
);

export function describeAskQueries(): Array<{ name: string; description: string }> {
  return ASK_QUERIES.map((query) => ({ name: query.name, description: query.description }));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeQuestion(question: string): string {
  return question
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const PLAYER_TOKENS: Array<{ playerId: string; token: string }> = PLAYERS.flatMap((player) => {
  const full = player.name.toLowerCase();
  const parts = full.split(' ');
  const tokens = new Set<string>([full, parts[0], parts.slice(1).join(' ')]);
  return [...tokens].filter(Boolean).map((token) => ({ playerId: player.id, token }));
});

function matchPlayers(q: string): string[] {
  const ids = new Set<string>();
  for (const { playerId, token } of PLAYER_TOKENS) {
    if (new RegExp(`\\b${escapeRegex(token)}\\b`).test(q)) ids.add(playerId);
  }
  return [...ids];
}

function matchTeam(q: string): TeamId | null {
  for (const team of Object.values(TEAMS)) {
    const names = [team.id, team.name.toLowerCase(), team.shortName.toLowerCase(), team.code.toLowerCase()];
    if (names.some((name) => new RegExp(`\\b${escapeRegex(name)}\\b`).test(q))) return team.id;
  }
  return null;
}

function matchPlayerName(playerId: string): string {
  return PLAYERS.find((player) => player.id === playerId)?.name ?? playerId;
}

/**
 * Deterministic local selector used when no remote LLM is configured. It maps
 * natural-language questions onto the same typed query registry the LLM uses,
 * so all numbers are still computed by code.
 */
export function selectQueryLocally(question: string, ctx: AskQueryContext): AskQuerySelection | null {
  const q = normalizeQuestion(question);
  if (!q) return null;

  const playerIds = matchPlayers(q);
  const team = matchTeam(q);
  const firstInnings = /\b(?:first|1st) innings?\b/.test(q);
  const secondInnings = /\b(?:second|2nd) innings?\b/.test(q);

  if (playerIds.length > 1) return null;
  if (playerIds.length === 1) {
    if (/top scorer|highest scorer|best bowler|most wickets|most runs/.test(q)) return null;
    return { query: 'player_stats', args: { player: matchPlayerName(playerIds[0]) } };
  }

  if (/top scorer|highest scorer|leading scorer|most runs|top run scorer|best batter|best batsman/.test(q)) {
    return { query: 'top_scorer', args: {} };
  }
  if (/best bowler|top bowler|leading wicket|most wickets|best bowling|best figures|top wicket/.test(q)) {
    return { query: 'best_bowler', args: {} };
  }
  if (/partnership|batting together|pair at the crease|\bstand\b/.test(q)) {
    return { query: 'current_partnership', args: {} };
  }
  if (/last over|previous over|recent over|this over|what happened in the over/.test(q)) {
    return { query: 'last_over', args: {} };
  }
  if (/\bextras?\b|\bwides?\b|no ?balls?|\bbyes?\b|leg ?byes?/.test(q)) {
    return { query: 'extras', args: {} };
  }
  if (/fall of wicket|\bfow\b|who got out|who was dismissed|who is out|which wickets|wickets fell|how many wickets (?:have )?(?:fallen|lost)|list of wickets/.test(q)) {
    return { query: 'wickets', args: {} };
  }
  if (/match summary|both innings|full scorecard|overall score|match result|who won|who is winning|whos winning|scorecard summary/.test(q)) {
    return { query: 'match_summary', args: {} };
  }
  if (/run rate|\brrr\b|required rate|asking rate|\btarget\b|runs needed|how many (?:runs )?(?:do|does|are|is) .*need|balls remaining|chase equation/.test(q)) {
    return { query: 'run_rate', args: {} };
  }
  if (firstInnings || secondInnings || (team && /score|scored|runs|total|finish|finished|made|set|chasing/.test(q))) {
    const args: Record<string, unknown> = {};
    if (firstInnings) args.innings = 1;
    else if (secondInnings) args.innings = 2;
    if (team) args.team = team;
    return { query: 'innings_score', args };
  }
  if (/current score|what s the score|whats the score|what is the score|score right now|score update|how many runs|what s the total|whats the total|\bscore\b/.test(q)) {
    return { query: 'current_score', args: {} };
  }
  return null;
}
