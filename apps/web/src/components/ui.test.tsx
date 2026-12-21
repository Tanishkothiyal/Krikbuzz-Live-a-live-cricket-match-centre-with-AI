import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LeaderboardRow, PredictionDTO, PublicUser } from '@krikbuzz/shared';
import { AskPanel } from './AskPanel';
import { AuthModal } from './AuthModal';
import { ChatPanel } from './ChatPanel';
import { LiveFeed } from './LiveFeed';
import { PredictPanel } from './PredictPanel';
import { BallChip, ScoreHeader } from './ScoreHeader';
import { AuthProvider } from '../hooks/useAuth';
import { ApiError, api } from '../lib/api';
import { buildTestMatch } from '../test/fixtures';

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      ask: vi.fn(),
      getChat: vi.fn(),
      sendChat: vi.fn(),
      getPredictionWindow: vi.fn(),
      submitPrediction: vi.fn(),
    },
  };
});

const testUser: PublicUser = {
  id: 'user-1',
  email: 'fan@example.com',
  username: 'FloodlightFan',
  role: 'FAN',
  createdAt: '2026-01-01T00:00:00.000Z',
};

function withQueryClient(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('ScoreHeader', () => {
  it('shows teams, big score, overs, rates, batters, bowler, this-over chips and a polite live region', () => {
    const { snapshot } = buildTestMatch();
    render(<ScoreHeader snapshot={snapshot} status="live" loading={false} />);

    expect(screen.getByText('Harbour Hurricanes')).toBeInTheDocument();
    expect(screen.getByText(/vs Summit Strikers/)).toBeInTheDocument();
    expect(screen.getByText('(0.4 ov)')).toBeInTheDocument();
    expect(screen.getByText('Live')).toBeInTheDocument();
    expect(screen.getByText('CRR')).toBeInTheDocument();
    expect(screen.getByText('16.50')).toBeInTheDocument();
    expect(screen.getByText('Balls left')).toBeInTheDocument();
    expect(screen.getByText('At the crease')).toBeInTheDocument();
    expect(screen.getByText('Kabir Rao')).toBeInTheDocument();
    expect(screen.getByText('Arjun Mehta')).toBeInTheDocument();
    expect(screen.getByText('Caleb Moore')).toBeInTheDocument();
    expect(screen.getByLabelText(/^1\.1: 4, Four runs/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^1\.3: 6, Six runs/)).toBeInTheDocument();

    const liveRegion = screen.getByLabelText('Hurricanes 11 for 0 after 0.4 overs');
    expect(liveRegion).toHaveAttribute('aria-live', 'polite');
    expect(liveRegion).toHaveAttribute('aria-atomic', 'true');
    expect(liveRegion).toHaveTextContent('11/0');
  });

  it('renders a loading skeleton with aria-busy', () => {
    render(<ScoreHeader snapshot={null} status="connecting" loading />);
    expect(screen.getByRole('status', { name: /Loading live score/i })).toHaveAttribute('aria-busy', 'true');
  });
});

describe('BallChip tones', () => {
  it('uses colour plus a readable label for fours, sixes, wickets and extras', () => {
    const { recentBalls } = buildTestMatch();
    const dot = recentBalls[0].ball;
    const six = recentBalls[1].ball;
    const four = recentBalls[3].ball;
    const wicket = { ...dot, seq: 10, label: 'W', tone: 'wicket' as const, isWicket: true, summary: 'Wicket! Bowled.' };
    const wide = { ...dot, seq: 11, label: 'wd', tone: 'extra' as const, extraType: 'WIDE' as const, totalRuns: 1, summary: 'Wide.' };

    render(
      <div>
        <BallChip ball={four} />
        <BallChip ball={six} />
        <BallChip ball={wicket} />
        <BallChip ball={wide} />
      </div>,
    );

    const fourChip = screen.getByLabelText(/Four runs/);
    expect(fourChip).toHaveTextContent('4');
    expect(fourChip.className).toContain('bg-four-bg');

    const sixChip = screen.getByLabelText(/Six runs/);
    expect(sixChip).toHaveTextContent('6');
    expect(sixChip.className).toContain('bg-six-bg');

    const wicketChip = screen.getByLabelText(/Wicket/);
    expect(wicketChip).toHaveTextContent('W');
    expect(wicketChip.className).toContain('bg-wicket-bg');

    const wideChip = screen.getByLabelText(/Extra/);
    expect(wideChip).toHaveTextContent('wd');
    expect(wideChip.className).toContain('bg-warn-bg');
  });
});

describe('LiveFeed', () => {
  it('groups by over with newest ball first, shows async commentary states and flashes live boundaries', () => {
    const { snapshot, recentBalls } = buildTestMatch();
    const pendingNewest = { ...recentBalls[0], commentary: null };
    render(
      <LiveFeed
        balls={[pendingNewest, ...recentBalls.slice(1)]}
        snapshot={snapshot}
        loading={false}
        error={null}
        onRetry={() => {}}
        latestLiveSeq={3}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Over 1' })).toBeInTheDocument();
    expect(screen.getByText('Commentary for delivery 3.')).toBeInTheDocument();
    expect(screen.getByLabelText('Commentary loading')).toBeInTheDocument();

    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('1.4');
    expect(rows[rows.length - 1]).toHaveTextContent('1.1');
    const sixRow = rows.find((row) => row.textContent?.includes('1.3'));
    expect(sixRow?.className).toContain('ball-flash-six');
  });

  it('shows a "new balls" pill when scrolled up and jumps back to latest on click', () => {
    const { snapshot, recentBalls } = buildTestMatch();
    const { rerender } = render(
      <LiveFeed
        balls={recentBalls}
        snapshot={snapshot}
        loading={false}
        error={null}
        onRetry={() => {}}
        latestLiveSeq={4}
      />,
    );

    const region = screen.getByRole('region', { name: /Ball-by-ball feed/i });
    Object.defineProperty(region, 'scrollTop', { value: 240, writable: true, configurable: true });
    fireEvent.scroll(region);

    const newBall = {
      ball: { ...recentBalls[0].ball, seq: 5, deliveryNo: 5, legalBall: 5, overLabel: '1.5', summary: '1 run.' },
      commentary: { seq: 5, loopNo: 1, text: 'Placed into the gap for one.', source: 'AI' as const, status: 'READY' as const },
    };
    rerender(
      <LiveFeed
        balls={[newBall, ...recentBalls]}
        snapshot={snapshot}
        loading={false}
        error={null}
        onRetry={() => {}}
        latestLiveSeq={5}
      />,
    );

    const pill = screen.getByRole('button', { name: /1 new ball — jump to latest/i });
    expect(pill).toBeInTheDocument();
    fireEvent.click(pill);
    expect(screen.queryByRole('button', { name: /1 new ball — jump to latest/i })).not.toBeInTheDocument();
  });

  it('renders loading, empty and error states', () => {
    const { snapshot } = buildTestMatch();
    const { rerender } = render(
      <LiveFeed balls={[]} snapshot={snapshot} loading error={null} onRetry={() => {}} latestLiveSeq={null} />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(/Tuning in to the live feed/);

    rerender(<LiveFeed balls={[]} snapshot={snapshot} loading={false} error={null} onRetry={() => {}} latestLiveSeq={null} />);
    expect(screen.getByText('Waiting for the first ball')).toBeInTheDocument();

    rerender(
      <LiveFeed
        balls={[]}
        snapshot={snapshot}
        loading={false}
        error="Network down"
        onRetry={() => {}}
        latestLiveSeq={null}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Feed unavailable');
    expect(screen.getByRole('button', { name: /Reload match/i })).toBeInTheDocument();
  });
});

describe('logged-out prompts', () => {
  it('asks only when Predict, Chat or Ask is opened without an account', () => {
    const { snapshot } = buildTestMatch();
    const onRequireAuth = vi.fn();

    const predict = render(
      <PredictPanel
        matchId="demo"
        user={null}
        token={null}
        onRequireAuth={onRequireAuth}
        snapshot={snapshot}
        predictionTick={0}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Sign in to predict/i }));
    expect(onRequireAuth).toHaveBeenLastCalledWith('predict');
    expect(screen.getByText(/Watching is always free/i)).toBeInTheDocument();
    predict.unmount();

    const chat = render(
      <ChatPanel matchId="demo" user={null} token={null} onRequireAuth={onRequireAuth} chatEvents={[]} />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Sign in to chat/i }));
    expect(onRequireAuth).toHaveBeenLastCalledWith('chat');
    chat.unmount();

    render(<AskPanel matchId="demo" user={null} token={null} onRequireAuth={onRequireAuth} />);
    fireEvent.click(screen.getByRole('button', { name: /Sign in to ask/i }));
    expect(onRequireAuth).toHaveBeenLastCalledWith('ask');
  });
});

describe('AuthModal', () => {
  it('explains why sign-in is needed, switches to signup and closes on Escape', () => {
    const onClose = vi.fn();
    render(
      <AuthProvider>
        <AuthModal open initialMode="login" reason="predict" onClose={onClose} />
      </AuthProvider>,
    );

    expect(screen.getByRole('dialog', { name: /Welcome back to the stands/i })).toBeInTheDocument();
    expect(screen.getByText(/Sign in to predict the next over/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(screen.getByLabelText('Username')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Create fan account/i }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address.');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('AskPanel', () => {
  it('shows a clearly styled refusal when the data cannot answer', async () => {
    vi.mocked(api.ask).mockResolvedValueOnce({
      kind: 'refusal',
      answer: "I can't answer that from the match data.",
      query: null,
      data: null,
      grounded: false,
      source: 'local',
      reason: 'UNANSWERABLE',
    });
    render(<AskPanel matchId="demo" user={testUser} token="token" onRequireAuth={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: "What's the current score?" }));
    expect(await screen.findByText('I can only answer from match data')).toBeInTheDocument();
    expect(screen.getByText("I can't answer that from the match data.")).toBeInTheDocument();
    expect(screen.queryByText('Grounded in stats')).not.toBeInTheDocument();
    expect(screen.getByText(/I only answer from live match stats/)).toBeInTheDocument();
    expect(api.ask).toHaveBeenCalledWith('demo', 'token', "What's the current score?");
  });

  it('renders a grounded answer with its source badge and query', async () => {
    vi.mocked(api.ask).mockResolvedValueOnce({
      kind: 'answer',
      answer: 'Harbour Hurricanes are 11/0 after 0.4 overs.',
      query: 'current_score',
      data: { runs: 11 },
      grounded: true,
      source: 'local',
    });
    render(<AskPanel matchId="demo" user={testUser} token="token" onRequireAuth={() => {}} />);

    fireEvent.change(screen.getByLabelText('Ask about the match'), { target: { value: 'Score?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask the match' }));
    expect(await screen.findByText('Grounded in stats')).toBeInTheDocument();
    expect(screen.getByText('Harbour Hurricanes are 11/0 after 0.4 overs.')).toBeInTheDocument();
    expect(screen.getByText(/Source: live match data · current score/i)).toBeInTheDocument();
  });
});

describe('ChatPanel', () => {
  it('shows a rate-limit countdown and disables sending after a 429', async () => {
    vi.mocked(api.getChat).mockResolvedValueOnce({ messages: [], count: 0 });
    vi.mocked(api.sendChat).mockRejectedValueOnce(new ApiError('Too many messages.', 429, 'RATE_LIMITED', undefined, 10));
    withQueryClient(<ChatPanel matchId="demo" user={testUser} token="token" onRequireAuth={() => {}} chatEvents={[]} />);

    expect(await screen.findByText('Quiet in the stands')).toBeInTheDocument();
    const input = screen.getByLabelText('Message to the crowd');
    fireEvent.change(input, { target: { value: 'Go Hurricanes!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(await screen.findByText(/You can cheer again in/i)).toBeInTheDocument();
    expect(screen.getByText('10s')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(input).toHaveAttribute('placeholder', 'Rate limit active…');
  });

  it('shows a kind blocked message for a 422 without clearing the input', async () => {
    vi.mocked(api.getChat).mockResolvedValueOnce({ messages: [], count: 0 });
    vi.mocked(api.sendChat).mockRejectedValueOnce(new ApiError('Blocked', 422, 'MESSAGE_BLOCKED'));
    withQueryClient(<ChatPanel matchId="demo" user={testUser} token="token" onRequireAuth={() => {}} chatEvents={[]} />);

    expect(await screen.findByText('Quiet in the stands')).toBeInTheDocument();
    const input = screen.getByLabelText('Message to the crowd');
    fireEvent.change(input, { target: { value: 'something unkind' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(await screen.findByText(/Let's keep it friendly/i)).toBeInTheDocument();
    expect(input).toHaveValue('something unkind');
  });
});

describe('PredictPanel', () => {
  it('renders three large buckets, locks in a pick and pins the user row outside the top five', async () => {
    const { snapshot } = buildTestMatch();
    const top: LeaderboardRow[] = Array.from({ length: 5 }, (_, index) => ({
      rank: index + 1,
      userId: `other-${index}`,
      username: `fan_${index + 1}`,
      points: 40 - index * 5,
      exact: 4 - index,
      adjacent: 1,
      missed: 0,
      scored: 5,
    }));
    const me: LeaderboardRow = {
      rank: 9,
      userId: testUser.id,
      username: testUser.username,
      points: 10,
      exact: 1,
      adjacent: 0,
      missed: 0,
      scored: 1,
    };
    const prediction: PredictionDTO = {
      id: 'pred-1',
      userId: testUser.id,
      matchId: 'demo',
      loopNo: 1,
      innings: 1,
      overNo: 2,
      bucket: 'LOW',
      status: 'OPEN',
      lockedAt: null,
      points: null,
      scoredAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    vi.mocked(api.getPredictionWindow)
      .mockResolvedValueOnce({
        window: snapshot.activeWindow,
        myPrediction: null,
        lastResult: null,
        leaderboard: { top, me },
        serverTime: new Date().toISOString(),
      })
      .mockResolvedValue({
        window: snapshot.activeWindow,
        myPrediction: prediction,
        lastResult: null,
        leaderboard: { top, me },
        serverTime: new Date().toISOString(),
      });
    vi.mocked(api.submitPrediction).mockResolvedValueOnce({ prediction });

    withQueryClient(
      <PredictPanel
        matchId="demo"
        user={testUser}
        token="token"
        onRequireAuth={() => {}}
        snapshot={snapshot}
        predictionTick={0}
      />,
    );

    expect(await screen.findByText(/Locks in 2 balls/i)).toBeInTheDocument();
    expect(screen.getByText('You · pinned')).toBeInTheDocument();
    expect(screen.getByText('fan_1')).toBeInTheDocument();

    const lowButton = screen.getByRole('button', { name: /Tight over/i });
    fireEvent.click(lowButton);

    await waitFor(() => {
      expect(api.submitPrediction).toHaveBeenCalledWith('demo', 'token', {
        loopNo: 1,
        innings: 1,
        overNo: 2,
        bucket: 'LOW',
      });
    });
    await waitFor(() => expect(lowButton).toHaveAttribute('aria-pressed', 'true'));
    expect(lowButton).toHaveTextContent('Your pick');
  });

  it('renders all three bucket buttons with large touch targets even before loading resolves', async () => {
    const { snapshot } = buildTestMatch();
    vi.mocked(api.getPredictionWindow).mockResolvedValue({
      window: snapshot.activeWindow,
      myPrediction: null,
      lastResult: null,
      leaderboard: { top: [], me: null },
      serverTime: new Date().toISOString(),
    });
    withQueryClient(
      <PredictPanel
        matchId="demo"
        user={testUser}
        token="token"
        onRequireAuth={() => {}}
        snapshot={snapshot}
        predictionTick={0}
      />,
    );

    expect(await screen.findByText(/Locks in 2 balls/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tight over/i })).toHaveClass('min-h-[92px]');
    expect(screen.getByRole('button', { name: /Steady over/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Big over/i })).toBeInTheDocument();
    expect(screen.getByText('No scored predictions yet. Your first result will appear here once an over you predicted finishes.')).toBeInTheDocument();
  });
});
