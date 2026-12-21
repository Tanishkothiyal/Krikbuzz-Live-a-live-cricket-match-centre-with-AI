import { useEffect, useRef, useState } from 'react';
import type { AskResponse, PublicUser } from '@krikbuzz/shared';
import { SUGGESTED_QUESTIONS } from '@krikbuzz/shared';
import { Bot, CheckCircle2, Loader2, Send, ShieldAlert, Sparkles } from 'lucide-react';
import { ApiError, api } from '../lib/api';
import { AuthPrompt, EmptyState, InlineNotice } from './States';

interface AskTurn {
  id: string;
  question: string;
  pending?: boolean;
  response?: AskResponse;
  error?: string;
}

function refusalTitle(reason: AskResponse['reason']): string {
  switch (reason) {
    case 'NO_DATA':
      return 'No match data for that yet';
    case 'UNGROUNDED':
      return "I can't back that up with stats";
    case 'LLM_UNAVAILABLE':
      return 'The match brain is taking a breather';
    case 'UNANSWERABLE':
    default:
      return 'I can only answer from match data';
  }
}

function AnswerCard({ response }: { response: AskResponse }) {
  if (response.kind === 'refusal') {
    return (
      <div
        className="mt-2 rounded-2xl border-2 border-dashed border-warn-border bg-warn-bg p-3.5"
        role="note"
        aria-label="Answer refused"
      >
        <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-warn-text">
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          {refusalTitle(response.reason)}
        </div>
        <p className="mt-1.5 text-sm leading-relaxed text-warn-text">{response.answer}</p>
        <p className="mt-2 text-[11px] leading-relaxed text-warn-text/85">
          I only answer from live match stats — I won&apos;t guess or invent numbers.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-2 rounded-2xl border border-border bg-surface p-3.5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-accent-text">
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          Match answer
        </span>
        <span className="inline-flex items-center gap-1 rounded-full border border-success-border bg-success-bg px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-success-text">
          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
          Grounded in stats
        </span>
      </div>
      <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-text">{response.answer}</p>
      {response.query ? (
        <p className="mt-2 text-[10px] uppercase tracking-wider text-muted">
          Source: live match data · {response.query.replace(/_/g, ' ')}
        </p>
      ) : null}
    </div>
  );
}

function TypingIndicator() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="mt-2 inline-flex items-center gap-2 rounded-2xl border border-border bg-surface2/60 px-3.5 py-2.5 text-sm text-muted"
    >
      <Bot className="h-4 w-4" aria-hidden="true" />
      <span>Reading the scorecard</span>
      <span className="inline-flex items-center gap-1" aria-hidden="true">
        <span className="typing-dot" />
        <span className="typing-dot" />
        <span className="typing-dot" />
      </span>
      <span className="sr-only">Thinking…</span>
    </div>
  );
}

function AskPanelAuthed({ matchId, token }: { matchId: string; token: string }) {
  const [turns, setTurns] = useState<AskTurn[]>([]);
  const [input, setInput] = useState('');
  const [asking, setAsking] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const turnCounterRef = useRef(0);

  useEffect(() => {
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [turns]);

  const nextId = () => {
    turnCounterRef.current += 1;
    return `ask-${turnCounterRef.current}`;
  };

  const askQuestion = async (question: string, existingTurnId?: string) => {
    const trimmed = question.trim();
    if (!trimmed || asking) return;
    const id = existingTurnId ?? nextId();
    setAsking(true);
    setInput('');
    setTurns((previous) => {
      if (existingTurnId) {
        return previous.map((turn) =>
          turn.id === id ? { id, question: trimmed, pending: true } : turn,
        );
      }
      return [...previous, { id, question: trimmed, pending: true }];
    });
    try {
      const response = await api.ask(matchId, token, trimmed);
      setTurns((previous) => previous.map((turn) => (turn.id === id ? { id, question: trimmed, response } : turn)));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError
          ? error.message
          : 'We could not reach the match brain. Check your connection and try again.';
      setTurns((previous) => previous.map((turn) => (turn.id === id ? { id, question: trimmed, error: message } : turn)));
    } finally {
      setAsking(false);
    }
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void askQuestion(input);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 px-1">
        <div>
          <h2 className="text-base font-extrabold tracking-tight text-text">Ask the match</h2>
          <p className="text-xs text-muted">Numbers come from the live scorecard, never from guesswork.</p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] font-bold text-muted">
          <Bot className="h-3.5 w-3.5" aria-hidden="true" />
          Stats-grounded
        </span>
      </div>

      <section className="card overflow-hidden" aria-label="Ask the match">
        <div
          ref={scrollRef}
          className="feed-scroll h-[min(46vh,440px)] min-h-[240px] overflow-y-auto p-3 lg:h-[min(44vh,420px)]"
        >
          {turns.length === 0 ? (
            <EmptyState
              icon={<Bot className="h-5 w-5" aria-hidden="true" />}
              title="Ask the match anything"
              description="Scores, run rates, top scorers, partnerships, the last over — answers are built from the live scorecard. If the data can't answer it, I'll say so clearly."
            />
          ) : (
            <ol className="space-y-4" role="log" aria-live="polite" aria-relevant="additions text" aria-label="Conversation">
              {turns.map((turn) => (
                <li key={turn.id}>
                  <div className="flex justify-end">
                    <p className="max-w-[88%] rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-sm font-medium leading-relaxed text-accent-ink">
                      {turn.question}
                    </p>
                  </div>
                  {turn.pending ? (
                    <TypingIndicator />
                  ) : turn.error ? (
                    <div className="mt-2">
                      <InlineNotice tone="danger" role="alert">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span>{turn.error}</span>
                          <button
                            type="button"
                            onClick={() => void askQuestion(turn.question, turn.id)}
                            disabled={asking}
                            className="inline-flex min-h-11 items-center rounded-lg border border-danger-border bg-surface px-3 text-xs font-bold text-text transition hover:bg-surface2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:opacity-50"
                          >
                            Try again
                          </button>
                        </div>
                      </InlineNotice>
                    </div>
                  ) : turn.response ? (
                    <AnswerCard response={turn.response} />
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="space-y-2.5 border-t border-border p-3">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Suggested questions">
            {SUGGESTED_QUESTIONS.map((question) => (
              <button
                key={question}
                type="button"
                disabled={asking}
                onClick={() => void askQuestion(question)}
                className="inline-flex min-h-11 items-center rounded-full border border-border bg-surface2/60 px-3 py-2 text-left text-xs font-semibold text-text transition hover:border-accent/60 hover:bg-surface2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {question}
              </button>
            ))}
          </div>
          <form onSubmit={handleSubmit} className="flex items-center gap-2" noValidate>
            <label htmlFor="ask-input" className="sr-only">
              Ask about the match
            </label>
            <input
              id="ask-input"
              type="text"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              maxLength={200}
              disabled={asking}
              autoComplete="off"
              placeholder="Ask about the score, run rate, players…"
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-border bg-surface2/60 px-3.5 py-2.5 text-base text-text placeholder:text-muted focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:opacity-60 sm:text-sm"
            />
            <button
              type="submit"
              disabled={asking || input.trim().length === 0}
              aria-label="Ask the match"
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-accent px-3.5 py-2.5 text-sm font-bold text-accent-ink transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {asking ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-4 w-4" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{asking ? 'Thinking…' : 'Ask'}</span>
            </button>
          </form>
          <p className="text-[11px] leading-relaxed text-muted">
            Answers are computed from live match stats. Anything outside the scorecard gets a clear refusal.
          </p>
        </div>
      </section>
    </div>
  );
}

export function AskPanel({
  matchId,
  user,
  token,
  onRequireAuth,
}: {
  matchId: string;
  user: PublicUser | null;
  token: string | null;
  onRequireAuth: (reason: string) => void;
}) {
  if (!user || !token) {
    return (
      <AuthPrompt
        icon={<Bot className="h-7 w-7" aria-hidden="true" />}
        title="Ask the match"
        description="Ask about the score, run rate, top scorers or the last over. The match brain answers only from live scorecard data — and refuses when the stats can't back it up."
        actionLabel="Sign in to ask"
        onSignIn={() => onRequireAuth('ask')}
      />
    );
  }
  return <AskPanelAuthed matchId={matchId} token={token} />;
}
