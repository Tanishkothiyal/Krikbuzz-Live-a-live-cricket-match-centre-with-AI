/**
 * Krikbuzz Live demo fixture. Every team and player here is fictional.
 * These constants are the single source of truth for match metadata; the
 * database stores a copy of the Match row plus every ball, prediction, chat
 * message, commentary line and summary.
 */

export type TeamId = 'hurricanes' | 'strikers';
export type PlayerRole = 'Batter' | 'Wicket-keeper' | 'All-rounder' | 'Bowler';

export interface Player {
  id: string;
  teamId: TeamId;
  name: string;
  shortName: string;
  role: PlayerRole;
  /** 1-based position in the batting order. */
  battingOrder: number;
}

export interface Team {
  id: TeamId;
  name: string;
  shortName: string;
  code: string;
  /** CSS colour used for subtle team accents. */
  color: string;
}

export interface MatchDef {
  id: string;
  name: string;
  venue: string;
  oversPerInnings: number;
  ballsPerOver: number;
  maxWickets: number;
  teamAId: TeamId;
  teamBId: TeamId;
}

export const TEAMS: Record<TeamId, Team> = {
  hurricanes: {
    id: 'hurricanes',
    name: 'Harbour Hurricanes',
    shortName: 'Hurricanes',
    code: 'HH',
    color: '#38BDF8',
  },
  strikers: {
    id: 'strikers',
    name: 'Summit Strikers',
    shortName: 'Strikers',
    code: 'SS',
    color: '#A78BFA',
  },
};

const HURRICANES_SQUAD: Array<[string, PlayerRole]> = [
  ['Arjun Mehta', 'Batter'],
  ['Kabir Rao', 'Batter'],
  ['Dev Malhotra', 'Batter'],
  ['Rohan Iyer', 'Wicket-keeper'],
  ['Vihaan Kapoor', 'All-rounder'],
  ['Aditya Sethi', 'All-rounder'],
  ['Neel Bhatt', 'Bowler'],
  ['Sameer Khan', 'Bowler'],
  ['Ishaan Verma', 'Bowler'],
  ['Yash Thakur', 'Bowler'],
  ['Om Prakash', 'Bowler'],
];

const STRIKERS_SQUAD: Array<[string, PlayerRole]> = [
  ['Leo Fernandes', 'Batter'],
  ['Marcus Hale', 'Batter'],
  ['Ethan Cole', 'Batter'],
  ['Noah Bennett', 'All-rounder'],
  ['Liam Parker', 'Wicket-keeper'],
  ['Owen Reid', 'Batter'],
  ['Caleb Moore', 'Bowler'],
  ['Dylan Shaw', 'Bowler'],
  ['Felix Grant', 'Bowler'],
  ['Hugo Price', 'Bowler'],
  ['Theo Walsh', 'Bowler'],
];

function makeSquad(teamId: TeamId, prefix: string, squad: Array<[string, PlayerRole]>): Player[] {
  return squad.map(([name, role], index) => {
    const parts = name.split(' ');
    const shortName = `${parts[0][0]} ${parts.slice(1).join(' ')}`;
    return {
      id: `${prefix}-${String(index + 1).padStart(2, '0')}`,
      teamId,
      name,
      shortName,
      role,
      battingOrder: index + 1,
    };
  });
}

export const PLAYERS: Player[] = [
  ...makeSquad('hurricanes', 'hh', HURRICANES_SQUAD),
  ...makeSquad('strikers', 'ss', STRIKERS_SQUAD),
];

export const PLAYERS_BY_ID: Record<string, Player> = Object.fromEntries(
  PLAYERS.map((player) => [player.id, player]),
);

export const DEMO_MATCH: MatchDef = {
  id: 'demo',
  name: 'Hurricanes vs Strikers · Floodlight Cup',
  venue: 'Beacon Oval',
  oversPerInnings: 6,
  ballsPerOver: 6,
  maxWickets: 10,
  teamAId: 'hurricanes',
  teamBId: 'strikers',
};

export const MATCHES: Record<string, MatchDef> = {
  [DEMO_MATCH.id]: DEMO_MATCH,
};

export function getMatchDef(matchId: string): MatchDef {
  const match = MATCHES[matchId];
  if (!match) throw new Error(`Unknown match: ${matchId}`);
  return match;
}

export function getTeam(teamId: TeamId): Team {
  return TEAMS[teamId];
}

export function getBattingOrder(match: MatchDef, teamId: TeamId): Player[] {
  return PLAYERS.filter((player) => player.teamId === teamId).sort(
    (a, b) => a.battingOrder - b.battingOrder,
  );
}

/** Bowlers are the last five players in each fictional squad. */
export function getBowlingAttack(match: MatchDef, teamId: TeamId): Player[] {
  const squad = getBattingOrder(match, teamId);
  return squad.slice(-5);
}

export function teamForInnings(match: MatchDef, innings: 1 | 2): { batting: TeamId; bowling: TeamId } {
  return innings === 1
    ? { batting: match.teamAId, bowling: match.teamBId }
    : { batting: match.teamBId, bowling: match.teamAId };
}

export function playerName(playerId: string | null | undefined): string {
  if (!playerId) return 'Unknown';
  return PLAYERS_BY_ID[playerId]?.name ?? 'Unknown';
}

export function playerShortName(playerId: string | null | undefined): string {
  if (!playerId) return 'Unknown';
  return PLAYERS_BY_ID[playerId]?.shortName ?? 'Unknown';
}

export const SUGGESTED_QUESTIONS = [
  "What's the current score?",
  "Who's the top scorer?",
  "Who's the best bowler so far?",
  "What's the run rate?",
  "How's the current partnership?",
  'What happened in the last over?',
] as const;
