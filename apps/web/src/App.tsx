import { useCallback, useState } from 'react';
import { Activity, ListOrdered, MessageCircle, Sparkles, Target } from 'lucide-react';
import { AskPanel } from './components/AskPanel';
import { AuthModal } from './components/AuthModal';
import { BottomNav, type MobileTab } from './components/BottomNav';
import { ChatPanel } from './components/ChatPanel';
import { LiveFeed } from './components/LiveFeed';
import { PredictPanel } from './components/PredictPanel';
import { ReconnectBanner } from './components/ReconnectBanner';
import { ScoreHeader } from './components/ScoreHeader';
import { ScorecardPanel } from './components/ScorecardPanel';
import { ErrorState, LoadingState } from './components/States';
import { TopBar } from './components/TopBar';
import { useAuth } from './hooks/useAuth';
import { useMatchFeed } from './hooks/useMatchFeed';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useTheme } from './hooks/useTheme';

const MATCH_ID = 'demo';

type RightTab = 'predict' | 'chat' | 'ask';
type LeftView = 'live' | 'scorecard';

const RIGHT_TABS: Array<{ id: RightTab; label: string; icon: typeof Target }> = [
  { id: 'predict', label: 'Predict', icon: Target },
  { id: 'chat', label: 'Chat', icon: MessageCircle },
  { id: 'ask', label: 'Ask', icon: Sparkles },
];

function segmentedClass(active: boolean): string {
  return `inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3.5 text-sm font-bold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] ${
    active ? 'bg-accent text-accent-ink shadow-sm' : 'text-muted hover:text-text'
  }`;
}

export function App() {
  const { user, token, loading: authLoading, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const isDesktop = useMediaQuery('(min-width: 1024px)');
  const feed = useMatchFeed(MATCH_ID);

  const [mobileTab, setMobileTab] = useState<MobileTab>('live');
  const [leftView, setLeftView] = useState<LeftView>('live');
  const [rightTab, setRightTab] = useState<RightTab>('predict');
  const [authModal, setAuthModal] = useState<{ open: boolean; mode: 'login' | 'signup'; reason: string | null }>({
    open: false,
    mode: 'login',
    reason: null,
  });

  const openAuth = useCallback((reason: string | null) => {
    setAuthModal({ open: true, mode: 'login', reason });
  }, []);
  const closeAuth = useCallback(() => {
    setAuthModal((previous) => ({ ...previous, open: false }));
  }, []);
  const openSignIn = useCallback(() => openAuth(null), [openAuth]);

  const snapshot = feed.snapshot;
  const showStickyScore = feed.loading || snapshot !== null;

  const feedNode = (
    <LiveFeed
      balls={feed.balls}
      snapshot={snapshot}
      loading={feed.loading}
      error={feed.error}
      onRetry={feed.reload}
      latestLiveSeq={feed.lastLiveSeq}
    />
  );

  const predictNode = (
    <PredictPanel
      matchId={MATCH_ID}
      user={user}
      token={token}
      onRequireAuth={openAuth}
      snapshot={snapshot}
      predictionTick={feed.predictionTick}
    />
  );
  const chatNode = (
    <ChatPanel
      matchId={MATCH_ID}
      user={user}
      token={token}
      onRequireAuth={openAuth}
      chatEvents={feed.chatEvents}
    />
  );
  const askNode = <AskPanel matchId={MATCH_ID} user={user} token={token} onRequireAuth={openAuth} />;

  return (
    <div className="stadium-bg min-h-dvh">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <TopBar
        user={user}
        authLoading={authLoading}
        theme={theme}
        onToggleTheme={toggleTheme}
        onSignIn={openSignIn}
        onSignOut={logout}
        matchName={snapshot?.match.name}
      />

      {showStickyScore ? (
        <div className="sticky top-0 z-40 bg-bg/90 pb-2 backdrop-blur-md supports-[backdrop-filter]:bg-bg/75">
          <div className="mx-auto max-w-7xl px-3 pt-2 sm:px-5">
            <ScoreHeader snapshot={snapshot} status={feed.status} loading={feed.loading} />
            <ReconnectBanner banner={feed.banner} />
          </div>
        </div>
      ) : null}

      <main id="main-content" className="mx-auto max-w-7xl px-3 pb-24 pt-4 sm:px-5 lg:pb-8">
        {feed.loading ? (
          <LoadingState label="Loading the match centre…" rows={4} />
        ) : feed.error || !snapshot ? (
          <ErrorState
            title="Match centre unavailable"
            message={feed.error ?? 'We could not load the match right now. Please try again.'}
            onRetry={feed.reload}
            retryLabel="Reload match"
          />
        ) : isDesktop ? (
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]">
            <section aria-label="Live match centre" className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <div>
                  <h1 className="text-lg font-black tracking-tight text-text">Match centre</h1>
                  <p className="text-xs text-muted">Every ball, as it happens at {snapshot.match.venue}.</p>
                </div>
                <div role="tablist" aria-label="Match centre view" className="inline-flex rounded-xl border border-border bg-surface p-1">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftView === 'live'}
                    onClick={() => setLeftView('live')}
                    className={segmentedClass(leftView === 'live')}
                  >
                    <Activity className="h-4 w-4" aria-hidden="true" />
                    Live
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={leftView === 'scorecard'}
                    onClick={() => setLeftView('scorecard')}
                    className={segmentedClass(leftView === 'scorecard')}
                  >
                    <ListOrdered className="h-4 w-4" aria-hidden="true" />
                    Scorecard
                  </button>
                </div>
              </div>

              {leftView === 'live' ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <h2 className="text-sm font-extrabold text-text">Live feed</h2>
                    <span className="text-[11px] text-muted">Newest ball first · commentary lands as it&apos;s written</span>
                  </div>
                  {feedNode}
                </div>
              ) : (
                <div role="tabpanel" aria-label="Scorecard">
                  <ScorecardPanel matchId={MATCH_ID} snapshot={snapshot} lastSeq={snapshot.lastSeq} />
                </div>
              )}
            </section>

            <aside aria-label="Fan zone" className="min-w-0 space-y-3">
              <div role="tablist" aria-label="Fan zone" className="inline-flex rounded-xl border border-border bg-surface p-1">
                {RIGHT_TABS.map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={rightTab === tab.id}
                      onClick={() => setRightTab(tab.id)}
                      className={segmentedClass(rightTab === tab.id)}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                      {tab.label}
                    </button>
                  );
                })}
              </div>
              <div role="tabpanel" aria-label={`${rightTab} panel`}>
                {rightTab === 'predict' ? predictNode : rightTab === 'chat' ? chatNode : askNode}
              </div>
            </aside>
          </div>
        ) : (
          <div>
            {mobileTab === 'live' ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 px-1">
                  <div>
                    <h1 className="text-lg font-black tracking-tight text-text">Live feed</h1>
                    <p className="text-xs text-muted">Newest ball first · commentary lands as it&apos;s written</p>
                  </div>
                  <span className="shrink-0 rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] font-bold tabular-nums text-muted">
                    {feed.balls.length} recent
                  </span>
                </div>
                {feedNode}
              </div>
            ) : mobileTab === 'scorecard' ? (
              <ScorecardPanel matchId={MATCH_ID} snapshot={snapshot} lastSeq={snapshot.lastSeq} />
            ) : mobileTab === 'predict' ? (
              predictNode
            ) : mobileTab === 'chat' ? (
              chatNode
            ) : (
              askNode
            )}
          </div>
        )}

        <footer className="mt-6 text-center text-[11px] leading-relaxed text-muted">
          Fictional teams and players · Every ball simulated live under the floodlights · Krikbuzz Live
        </footer>
      </main>

      <BottomNav active={mobileTab} onChange={setMobileTab} />

      <AuthModal
        open={authModal.open}
        initialMode={authModal.mode}
        reason={authModal.reason}
        onClose={closeAuth}
      />
    </div>
  );
}

export default App;
