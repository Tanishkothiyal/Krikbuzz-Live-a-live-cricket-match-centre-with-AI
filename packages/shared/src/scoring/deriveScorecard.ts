import {
  DEMO_MATCH,
  PLAYERS_BY_ID,
  getBattingOrder,
  getBowlingAttack,
  getTeam,
  playerName,
  playerShortName,
  teamForInnings,
  type MatchDef,
  type Player,
  type TeamId,
} from '../demo-data';
import type {
  BallRecord,
  BallTone,
  BallView,
  BatterCard,
  BowlerCard,
  Extras,
  FallOfWicket,
  InningsScorecard,
  MatchScorecard,
  OverSummary,
  Partnership,
  ScoreSummary,
  WicketType,
} from '../types';
import { formatOvers, isLegalDelivery, requiredRunRate, round2, runRate } from './overs';

export interface BallViewContext {
  battingTeamId: TeamId;
  bowlingTeamId: TeamId;
  /** Overrides derived from the pure scoring pass; DB rows can pass stored values. */
  overNo?: number;
  deliveryNo?: number;
  legalBall?: number | null;
}

function toneFor(ball: Pick<BallRecord, 'extraType' | 'isWicket' | 'runsBat'>): BallTone {
  if (ball.isWicket) return 'wicket';
  if (ball.extraType !== 'NONE') return 'extra';
  if (ball.runsBat === 4) return 'four';
  if (ball.runsBat === 6) return 'six';
  if (ball.runsBat === 0) return 'dot';
  return 'run';
}

function labelFor(ball: Pick<BallRecord, 'extraType' | 'extraRuns' | 'runsBat' | 'isWicket'>): string {
  if (ball.isWicket) return 'W';
  switch (ball.extraType) {
    case 'WIDE':
      return ball.extraRuns > 1 ? `wd+${ball.extraRuns - 1}` : 'wd';
    case 'NO_BALL':
      return ball.runsBat > 0 ? `nb+${ball.runsBat}` : 'nb';
    case 'BYE':
      return `b${ball.extraRuns}`;
    case 'LEG_BYE':
      return `lb${ball.extraRuns}`;
    default:
      return ball.runsBat === 0 ? '•' : String(ball.runsBat);
  }
}

function summaryFor(ball: BallRecord, strikerName: string, bowlerName: string): string {
  const total = ball.runsBat + ball.extraRuns;
  if (ball.isWicket) {
    const kind = ball.wicketType ? ball.wicketType.replace('_', ' ').toLowerCase() : 'wicket';
    return `Wicket! ${strikerName} ${kind === 'run out' ? 'is run out' : `is out ${kind}`} — ${bowlerName} strikes`;
  }
  switch (ball.extraType) {
    case 'WIDE':
      return ball.extraRuns > 1 ? `Wide, ${ball.extraRuns} runs` : 'Wide, 1 run';
    case 'NO_BALL':
      return ball.runsBat > 0
        ? `No ball and ${ball.runsBat} off the bat, ${total} runs`
        : 'No ball, 1 run';
    case 'BYE':
      return `Bye, ${ball.extraRuns} ${ball.extraRuns === 1 ? 'run' : 'runs'}`;
    case 'LEG_BYE':
      return `Leg bye, ${ball.extraRuns} ${ball.extraRuns === 1 ? 'run' : 'runs'}`;
    default:
      if (ball.runsBat === 4) return `FOUR! ${strikerName} finds the gap off ${bowlerName}`;
      if (ball.runsBat === 6) return `SIX! ${strikerName} launches ${bowlerName} into the stands`;
      if (ball.runsBat === 0) return `Dot ball, ${bowlerName} keeps ${strikerName} quiet`;
      return `${strikerName} takes ${ball.runsBat} off ${bowlerName}`;
  }
}

/** Convert a raw delivery into the enriched view used by the API and feed. */
export function toBallView(ball: BallRecord, match: MatchDef = DEMO_MATCH, ctx?: BallViewContext): BallView {
  const sides = teamForInnings(match, ball.innings);
  const battingTeamId = ctx?.battingTeamId ?? sides.batting;
  const bowlingTeamId = ctx?.bowlingTeamId ?? sides.bowling;
  const overNo = ctx?.overNo ?? ball.overNo;
  const deliveryNo = ctx?.deliveryNo ?? ball.deliveryNo;
  const legalBall = ctx?.legalBall !== undefined ? ctx.legalBall : ball.legalBall;
  const isLegal = isLegalDelivery(ball.extraType);
  const totalRuns = ball.runsBat + ball.extraRuns;
  const strikerName = playerName(ball.strikerId);
  const bowlerName = playerName(ball.bowlerId);
  return {
    ...ball,
    battingTeamId,
    bowlingTeamId,
    strikerName,
    nonStrikerName: playerName(ball.nonStrikerId),
    bowlerName,
    dismissedPlayerName: ball.dismissedPlayerId ? playerName(ball.dismissedPlayerId) : null,
    isLegal,
    totalRuns,
    label: labelFor(ball),
    tone: toneFor(ball),
    summary: summaryFor(ball, strikerName, bowlerName),
    overLabel: `${overNo}.${deliveryNo}`,
    overNo,
    deliveryNo,
    legalBall,
  };
}

export function dismissalText(type: WicketType | null, bowlerName: string): string {
  switch (type) {
    case 'BOWLED':
      return `b ${bowlerName}`;
    case 'CAUGHT':
      return `c b ${bowlerName}`;
    case 'LBW':
      return `lbw b ${bowlerName}`;
    case 'STUMPED':
      return `st b ${bowlerName}`;
    case 'RUN_OUT':
      return 'run out';
    case 'HIT_WICKET':
      return `hit wicket b ${bowlerName}`;
    default:
      return 'out';
  }
}

interface InternalBatter {
  card: BatterCard;
}

interface InternalBowler {
  card: BowlerCard;
  overRunsConceded: number;
  overLegalBalls: number;
}

interface InningsWorking {
  innings: 1 | 2;
  battingTeamId: TeamId;
  bowlingTeamId: TeamId;
  order: Player[];
  bowlers: InternalBowler[];
  bowlerById: Map<string, InternalBowler>;
  batters: InternalBatter[];
  batterById: Map<string, InternalBatter>;
  strikerId: string | null;
  nonStrikerId: string | null;
  nextBatterIndex: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  ballsInOver: number;
  overNo: number;
  deliveryInOver: number;
  extras: Extras;
  fow: FallOfWicket[];
  overSummaries: OverSummary[];
  partnerships: Partnership[];
  currentOverBalls: BallView[];
  boundaryCount: { fours: number; sixes: number };
  dotBalls: number;
  started: boolean;
  status: InningsScorecard['status'];
  target: number | null;
  result: string | null;
  winnerTeamId: TeamId | null;
  firstInningsRuns: number | null;
}

function makeBatter(player: Player): BatterCard {
  return {
    playerId: player.id,
    name: player.name,
    shortName: player.shortName,
    battingOrder: player.battingOrder,
    didBat: false,
    atCrease: false,
    out: false,
    runs: 0,
    balls: 0,
    fours: 0,
    sixes: 0,
    strikeRate: 0,
    dismissal: 'yet to bat',
    dismissedBy: null,
  };
}

function createInningsWorking(
  match: MatchDef,
  innings: 1 | 2,
  firstInningsRuns: number | null,
): InningsWorking {
  const sides = teamForInnings(match, innings);
  const order = getBattingOrder(match, sides.batting);
  const attack = getBowlingAttack(match, sides.bowling);
  const batters = order.map((player) => ({ card: makeBatter(player) }));
  const batterById = new Map(batters.map((b) => [b.card.playerId, b]));
  const bowlers: InternalBowler[] = attack.map((player) => ({
    card: {
      playerId: player.id,
      name: player.name,
      shortName: player.shortName,
      balls: 0,
      overs: '0.0',
      maidens: 0,
      runsConceded: 0,
      wickets: 0,
      economy: 0,
      wides: 0,
      noBalls: 0,
      isCurrent: false,
    },
    overRunsConceded: 0,
    overLegalBalls: 0,
  }));
  const bowlerById = new Map(bowlers.map((b) => [b.card.playerId, b]));
  const target = innings === 2 && firstInningsRuns !== null ? firstInningsRuns + 1 : null;
  return {
    innings,
    battingTeamId: sides.batting,
    bowlingTeamId: sides.bowling,
    order,
    bowlers,
    bowlerById,
    batters,
    batterById,
    strikerId: order[0]?.id ?? null,
    nonStrikerId: order[1]?.id ?? null,
    nextBatterIndex: 2,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    ballsInOver: 0,
    overNo: 1,
    deliveryInOver: 0,
    extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 },
    fow: [],
    overSummaries: [],
    partnerships: [],
    currentOverBalls: [],
    boundaryCount: { fours: 0, sixes: 0 },
    dotBalls: 0,
    started: false,
    status: 'NOT_STARTED',
    target,
    result: null,
    winnerTeamId: null,
    firstInningsRuns,
  };
}

function ensurePartnership(w: InningsWorking): Partnership {
  let current = w.partnerships[w.partnerships.length - 1];
  if (!current || !current.unbroken) {
    current = {
      runs: 0,
      balls: 0,
      batterIds: [w.strikerId, w.nonStrikerId].filter((id): id is string => Boolean(id)),
      unbroken: true,
    };
    w.partnerships.push(current);
  }
  return current;
}

function getOrCreateBowler(w: InningsWorking, playerId: string): InternalBowler {
  let bowler = w.bowlerById.get(playerId);
  if (!bowler) {
    // A bowler outside the normal attack was supplied (e.g. a hand-written test).
    const player = PLAYERS_BY_ID[playerId];
    bowler = {
      card: {
        playerId,
        name: player?.name ?? playerName(playerId),
        shortName: player?.shortName ?? playerShortName(playerId),
        balls: 0,
        overs: '0.0',
        maidens: 0,
        runsConceded: 0,
        wickets: 0,
        economy: 0,
        wides: 0,
        noBalls: 0,
        isCurrent: false,
      },
      overRunsConceded: 0,
      overLegalBalls: 0,
    };
    w.bowlers.push(bowler);
    w.bowlerById.set(playerId, bowler);
  }
  return bowler;
}

function inningsComplete(w: InningsWorking, match: MatchDef): boolean {
  if (w.wickets >= match.maxWickets) return true;
  if (w.legalBalls >= match.oversPerInnings * match.ballsPerOver) return true;
  if (w.innings === 2 && w.target !== null && w.runs >= w.target) return true;
  return false;
}

function applyDelivery(w: InningsWorking, match: MatchDef, ball: BallRecord): BallView {
  const legal = isLegalDelivery(ball.extraType);
  const totalRuns = ball.runsBat + ball.extraRuns;
  w.started = true;
  w.status = 'IN_PROGRESS';

  const striker = w.strikerId ? w.batterById.get(w.strikerId) : undefined;
  const nonStriker = w.nonStrikerId ? w.batterById.get(w.nonStrikerId) : undefined;
  if (striker) {
    striker.card.didBat = true;
    striker.card.atCrease = true;
  }
  if (nonStriker) {
    nonStriker.card.didBat = true;
    nonStriker.card.atCrease = true;
  }
  const partnership = ensurePartnership(w);
  partnership.runs += totalRuns;
  if (legal) partnership.balls += 1;

  const bowler = getOrCreateBowler(w, ball.bowlerId);
  bowler.card.isCurrent = true;
  for (const other of w.bowlers) {
    if (other !== bowler) other.card.isCurrent = false;
  }

  // Extras
  if (ball.extraType === 'WIDE') w.extras.wides += ball.extraRuns;
  else if (ball.extraType === 'NO_BALL') w.extras.noBalls += ball.extraRuns;
  else if (ball.extraType === 'BYE') w.extras.byes += ball.extraRuns;
  else if (ball.extraType === 'LEG_BYE') w.extras.legByes += ball.extraRuns;
  w.extras.total = w.extras.wides + w.extras.noBalls + w.extras.byes + w.extras.legByes;

  // Batter
  if (striker) {
    if (ball.extraType !== 'WIDE') striker.card.balls += 1;
    striker.card.runs += ball.runsBat;
    if (ball.runsBat === 4) {
      striker.card.fours += 1;
      w.boundaryCount.fours += 1;
    }
    if (ball.runsBat === 6) {
      striker.card.sixes += 1;
      w.boundaryCount.sixes += 1;
    }
  }

  // Bowler: byes and leg byes are not charged to the bowler.
  const bowlerConceded =
    ball.extraType === 'BYE' || ball.extraType === 'LEG_BYE'
      ? 0
      : ball.runsBat + (ball.extraType === 'WIDE' || ball.extraType === 'NO_BALL' ? ball.extraRuns : 0);
  bowler.card.runsConceded += bowlerConceded;
  bowler.overRunsConceded += bowlerConceded;
  if (ball.extraType === 'WIDE') bowler.card.wides += 1;
  if (ball.extraType === 'NO_BALL') bowler.card.noBalls += 1;
  if (legal) {
    bowler.card.balls += 1;
    bowler.overLegalBalls += 1;
    w.legalBalls += 1;
    w.ballsInOver += 1;
    if (ball.extraType === 'NONE' && !ball.isWicket && ball.runsBat === 0) w.dotBalls += 1;
  }

  // Wicket (always credited to the bowler except run outs).
  if (ball.isWicket) {
    const dismissedId = ball.dismissedPlayerId ?? w.strikerId;
    const dismissed =
      dismissedId === w.strikerId ? striker : dismissedId === w.nonStrikerId ? nonStriker : undefined;
    if (dismissed) {
      dismissed.card.out = true;
      dismissed.card.atCrease = false;
      dismissed.card.dismissal = dismissalText(ball.wicketType, bowler.card.name);
      dismissed.card.dismissedBy =
        ball.wicketType === 'RUN_OUT' ? null : bowler.card.playerId;
      w.wickets += 1;
      w.fow.push({
        wicketNo: w.wickets,
        runs: w.runs + totalRuns,
        legalBalls: w.legalBalls,
        over: formatOvers(w.legalBalls),
        batterId: dismissed.card.playerId,
        batterName: dismissed.card.name,
        dismissal: dismissed.card.dismissal,
      });
      if (ball.wicketType !== 'RUN_OUT') bowler.card.wickets += 1;

      partnership.unbroken = false;

      const replacement = w.order[w.nextBatterIndex];
      if (replacement && w.wickets < match.maxWickets) {
        w.nextBatterIndex += 1;
        const newBatter = w.batterById.get(replacement.id);
        if (newBatter) {
          newBatter.card.didBat = true;
          newBatter.card.atCrease = true;
        }
        if (dismissedId === w.strikerId) w.strikerId = replacement.id;
        else w.nonStrikerId = replacement.id;
        if (w.strikerId && w.nonStrikerId && !inningsComplete(w, match)) {
          // Start the next partnership lazily on the next delivery.
        }
      }
    }
  }

  // Runs and strike rotation
  w.runs += totalRuns;
  let runsRun = ball.runsBat;
  if (ball.extraType === 'WIDE') runsRun = Math.max(0, ball.extraRuns - 1);
  else if (ball.extraType === 'BYE' || ball.extraType === 'LEG_BYE') runsRun = ball.extraRuns;
  if (runsRun % 2 === 1) {
    const tmp = w.strikerId;
    w.strikerId = w.nonStrikerId;
    w.nonStrikerId = tmp;
  }

  // End of over: swap strike, close over, credit a maiden.
  const overComplete = legal && w.ballsInOver === match.ballsPerOver;
  const legalBallForView = legal ? w.ballsInOver : null;
  const view = toBallView(
    { ...ball, innings: w.innings },
    match,
    {
      battingTeamId: w.battingTeamId,
      bowlingTeamId: w.bowlingTeamId,
      overNo: w.overNo,
      // w.deliveryInOver is 0-based while the ball is being processed; the
      // public ball view is always 1-based (first ball of the over = x.1).
      deliveryNo: w.deliveryInOver + 1,
      legalBall: legalBallForView,
    },
  );
  w.currentOverBalls.push(view);

  if (overComplete) {
    const tmp = w.strikerId;
    w.strikerId = w.nonStrikerId;
    w.nonStrikerId = tmp;
  }

  const completed = inningsComplete(w, match);
  const summary: OverSummary = {
    overNo: w.overNo,
    runs: w.currentOverBalls.reduce((sum, b) => sum + b.totalRuns, 0),
    wickets: w.currentOverBalls.filter((b) => b.isWicket).length,
    legalBalls: w.currentOverBalls.filter((b) => b.isLegal).length,
    complete: overComplete || completed,
    bowlerId: w.currentOverBalls[0]?.bowlerId ?? ball.bowlerId,
    balls: [...w.currentOverBalls],
  };
  const lastSummary = w.overSummaries[w.overSummaries.length - 1];
  if (lastSummary && lastSummary.overNo === w.overNo) {
    w.overSummaries[w.overSummaries.length - 1] = summary;
  } else {
    w.overSummaries.push(summary);
  }

  if (overComplete) {
    if (bowler.overRunsConceded === 0) bowler.card.maidens += 1;
    bowler.overRunsConceded = 0;
    bowler.overLegalBalls = 0;
    w.ballsInOver = 0;
    w.overNo += 1;
    w.deliveryInOver = 0;
    w.currentOverBalls = [];
  } else if (completed) {
    // Innings ended mid-over (all out or target reached): keep partial over.
    w.deliveryInOver = 0;
    w.currentOverBalls = [];
  } else {
    w.deliveryInOver += 1;
  }

  if (completed) {
    w.status = 'COMPLETED';
    finaliseResult(w, match);
  }

  return view;
}

function finaliseResult(w: InningsWorking, match: MatchDef): void {
  if (w.innings !== 2 || w.firstInningsRuns === null) return;
  const first = w.firstInningsRuns;
  const second = w.runs;
  const teamA = getTeam(match.teamAId);
  const teamB = getTeam(match.teamBId);
  if (second > first) {
    const margin = match.maxWickets - w.wickets;
    w.result = `${teamB.name} won by ${margin} ${margin === 1 ? 'wicket' : 'wickets'}`;
    w.winnerTeamId = match.teamBId;
  } else if (second === first) {
    w.result = 'Match tied';
    w.winnerTeamId = null;
  } else {
    const margin = first - second;
    w.result = `${teamA.name} won by ${margin} ${margin === 1 ? 'run' : 'runs'}`;
    w.winnerTeamId = match.teamAId;
  }
}

function finishWorking(w: InningsWorking, match: MatchDef): InningsScorecard {
  for (const b of w.batters) {
    b.card.strikeRate = b.card.balls > 0 ? round2((b.card.runs / b.card.balls) * 100) : 0;
    if (w.status === 'COMPLETED') b.card.atCrease = false;
    if (!b.card.out && b.card.didBat && w.status !== 'COMPLETED') {
      b.card.dismissal = 'not out';
    }
  }
  for (const b of w.bowlers) {
    b.card.overs = formatOvers(b.card.balls);
    b.card.economy = b.card.balls > 0 ? round2(b.card.runsConceded / (b.card.balls / 6)) : 0;
    if (w.status === 'COMPLETED') b.card.isCurrent = false;
  }
  const maxBalls = match.oversPerInnings * match.ballsPerOver;
  const runsNeeded = w.target !== null ? Math.max(0, w.target - w.runs) : null;
  const ballsRemaining = w.status === 'COMPLETED' ? 0 : Math.max(0, maxBalls - w.legalBalls);
  const thisOver = w.overSummaries.length > 0 ? w.overSummaries[w.overSummaries.length - 1].balls : [];
  const currentBowler =
    w.status === 'IN_PROGRESS' && thisOver.length > 0
      ? w.bowlerById.get(thisOver[0].bowlerId)?.card ?? null
      : null;
  const strikerCard = w.strikerId ? w.batterById.get(w.strikerId)?.card ?? null : null;
  const nonStrikerCard = w.nonStrikerId ? w.batterById.get(w.nonStrikerId)?.card ?? null : null;
  // Before the first ball the openers are shown as the current pair, even
  // though they are still marked "yet to bat" on the card.
  const openers =
    w.status === 'NOT_STARTED'
      ? {
          striker: w.batterById.get(w.order[0]?.id ?? '')?.card ?? null,
          nonStriker: w.batterById.get(w.order[1]?.id ?? '')?.card ?? null,
        }
      : w.status === 'COMPLETED'
        ? { striker: null, nonStriker: null }
        : { striker: strikerCard, nonStriker: nonStrikerCard };
  return {
    innings: w.innings,
    battingTeamId: w.battingTeamId,
    bowlingTeamId: w.bowlingTeamId,
    status: w.status,
    runs: w.runs,
    wickets: w.wickets,
    legalBalls: w.legalBalls,
    overs: formatOvers(w.legalBalls),
    runRate: runRate(w.runs, w.legalBalls),
    target: w.target,
    runsNeeded,
    ballsRemaining,
    requiredRunRate:
      w.innings === 2 && runsNeeded !== null && w.status !== 'COMPLETED'
        ? requiredRunRate(runsNeeded, ballsRemaining ?? 0)
        : null,
    batters: w.batters.map((b) => ({ ...b.card })),
    bowlers: w.bowlers.map((b) => ({ ...b.card })),
    extras: { ...w.extras },
    fow: w.fow.map((f) => ({ ...f })),
    overSummaries: w.overSummaries.map((o) => ({ ...o, balls: [...o.balls] })),
    thisOver: [...thisOver],
    lastOverNo: w.overSummaries.length > 0 ? w.overSummaries[w.overSummaries.length - 1].overNo : 0,
    currentBatters: openers,
    currentBowler,
    partnerships: w.partnerships.map((p) => ({ ...p, batterIds: [...p.batterIds] })),
    boundaryCount: { ...w.boundaryCount },
    dotBalls: w.dotBalls,
    result: w.result,
    winnerTeamId: w.winnerTeamId,
  };
}

/**
 * The single pure scoring function. Give it the match definition and every
 * delivery ever stored (any loop, any order) and it returns the scorecard for
 * the requested loop. Nothing here touches the database, clock or randomness.
 */
export function deriveScorecard(
  match: MatchDef,
  allBalls: BallRecord[],
  loopNo: number,
): MatchScorecard {
  const balls = allBalls
    .filter((b) => b.loopNo === loopNo)
    .slice()
    .sort((a, b) => a.seq - b.seq);

  const first = createInningsWorking(match, 1, null);
  for (const ball of balls.filter((b) => b.innings === 1)) applyDelivery(first, match, ball);
  if (first.status === 'IN_PROGRESS') {
    // The innings is only complete once a limit is reached; keep status in progress.
    if (inningsComplete(first, match)) {
      first.status = 'COMPLETED';
      finaliseResult(first, match);
    }
  }
  const firstCard = finishWorking(first, match);
  const firstRuns = firstCard.status === 'COMPLETED' ? firstCard.runs : null;

  const second = createInningsWorking(match, 2, firstRuns);
  for (const ball of balls.filter((b) => b.innings === 2)) applyDelivery(second, match, ball);
  if (second.status === 'IN_PROGRESS' && inningsComplete(second, match)) {
    second.status = 'COMPLETED';
    finaliseResult(second, match);
  }
  const secondCard = finishWorking(second, match);

  const completed = secondCard.status === 'COMPLETED';
  const currentInningsNo: 1 | 2 =
    secondCard.status !== 'NOT_STARTED' || firstCard.status === 'COMPLETED' ? 2 : 1;
  const lastSeq = balls.length > 0 ? balls[balls.length - 1].seq : 0;

  return {
    matchId: match.id,
    loopNo,
    oversPerInnings: match.oversPerInnings,
    innings: [firstCard, secondCard],
    currentInningsNo,
    current: currentInningsNo === 1 ? firstCard : secondCard,
    completed,
    result: completed ? secondCard.result : null,
    winnerTeamId: completed ? secondCard.winnerTeamId : null,
    lastSeq,
  };
}

/** Derive a scorecard for whichever loop has the highest loop number in the data. */
export function deriveLatestScorecard(match: MatchDef, allBalls: BallRecord[], minLoopNo = 1): MatchScorecard {
  const maxLoop = allBalls.reduce((max, b) => Math.max(max, b.loopNo), minLoopNo);
  return deriveScorecard(match, allBalls, maxLoop);
}

export function buildScoreSummary(
  match: MatchDef,
  scorecard: MatchScorecard,
  lastSeqOverride?: number,
): ScoreSummary {
  const inn = scorecard.current;
  const batting = getTeam(inn.battingTeamId);
  const bowling = getTeam(inn.bowlingTeamId);
  return {
    matchId: match.id,
    loopNo: scorecard.loopNo,
    inningsNo: inn.innings,
    battingTeam: {
      id: batting.id,
      name: batting.name,
      shortName: batting.shortName,
      code: batting.code,
      color: batting.color,
    },
    bowlingTeam: {
      id: bowling.id,
      name: bowling.name,
      shortName: bowling.shortName,
      code: bowling.code,
      color: bowling.color,
    },
    runs: inn.runs,
    wickets: inn.wickets,
    legalBalls: inn.legalBalls,
    overs: inn.overs,
    crr: inn.runRate,
    rrr: inn.requiredRunRate,
    target: inn.target,
    runsNeeded: inn.runsNeeded,
    ballsRemaining: inn.ballsRemaining,
    status: inn.status,
    result: scorecard.result,
    completed: scorecard.completed,
    striker: inn.currentBatters.striker,
    nonStriker: inn.currentBatters.nonStriker,
    bowler: inn.currentBowler,
    thisOver: inn.thisOver,
    inningsScores: scorecard.innings.map((i) => ({
      innings: i.innings,
      battingTeamId: i.battingTeamId,
      bowlingTeamId: i.bowlingTeamId,
      runs: i.runs,
      wickets: i.wickets,
      legalBalls: i.legalBalls,
      overs: i.overs,
      completed: i.status === 'COMPLETED',
      runRate: i.runRate,
    })),
    lastSeq: lastSeqOverride ?? scorecard.lastSeq,
  };
}

export interface NextBallContext {
  loopNo: number;
  innings: 1 | 2;
  overNo: number;
  deliveryNo: number;
  legalBallsInOver: number;
  strikerId: string;
  nonStrikerId: string;
  bowlerId: string;
  wickets: number;
  runs: number;
  target: number | null;
  maxOvers: number;
  maxWickets: number;
  ballsRemainingInnings: number;
  firstInningsRuns: number | null;
}

/**
 * Work out who faces, who bowls and which over/delivery is next from a derived
 * scorecard. Returns null when the loop is complete.
 */
export function getNextBallContext(match: MatchDef, scorecard: MatchScorecard): NextBallContext | null {
  if (scorecard.completed) return null;
  const inningsNo = scorecard.currentInningsNo;
  const inn = scorecard.current;
  const sides = teamForInnings(match, inningsNo);
  const order = getBattingOrder(match, sides.batting);
  const attack = getBowlingAttack(match, sides.bowling);
  const maxBalls = match.oversPerInnings * match.ballsPerOver;

  let overNo: number;
  let deliveryNo: number;
  let legalBallsInOver: number;
  let strikerId: string | undefined;
  let nonStrikerId: string | undefined;
  let bowlerId: string;

  if (inn.status === 'NOT_STARTED') {
    overNo = 1;
    deliveryNo = 1;
    legalBallsInOver = 0;
    strikerId = order[0]?.id;
    nonStrikerId = order[1]?.id;
    bowlerId = attack[0]?.id ?? '';
  } else {
    const lastOver = inn.overSummaries[inn.overSummaries.length - 1];
    if (!lastOver) return null;
    if (lastOver.legalBalls >= match.ballsPerOver) {
      overNo = lastOver.overNo + 1;
      deliveryNo = 1;
      legalBallsInOver = 0;
    } else {
      overNo = lastOver.overNo;
      deliveryNo = lastOver.balls.length + 1;
      legalBallsInOver = lastOver.legalBalls;
    }
    strikerId = inn.currentBatters.striker?.playerId;
    nonStrikerId = inn.currentBatters.nonStriker?.playerId;
    bowlerId =
      legalBallsInOver > 0
        ? lastOver.bowlerId
        : attack[(overNo - 1) % attack.length]?.id ?? lastOver.bowlerId;
  }

  if (!strikerId || !nonStrikerId || !bowlerId) return null;
  return {
    loopNo: scorecard.loopNo,
    innings: inningsNo,
    overNo,
    deliveryNo,
    legalBallsInOver,
    strikerId,
    nonStrikerId,
    bowlerId,
    wickets: inn.wickets,
    runs: inn.runs,
    target: inn.target,
    maxOvers: match.oversPerInnings,
    maxWickets: match.maxWickets,
    ballsRemainingInnings: Math.max(0, maxBalls - inn.legalBalls),
    firstInningsRuns: inningsNo === 2 ? scorecard.innings[0].runs : null,
  };
}
