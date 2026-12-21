import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ChatMessageDTO, PublicUser } from '@krikbuzz/shared';
import { Loader2, MessageCircle, Send } from 'lucide-react';
import { ApiError, api, type ChatHistoryResponse } from '../lib/api';
import { formatTime } from '../lib/format';
import { AuthPrompt, EmptyState, ErrorState, InlineNotice, LoadingState } from './States';

const MAX_LENGTH = 280;

type Notice =
  | { kind: 'rate-limit' }
  | { kind: 'blocked' }
  | { kind: 'error'; text: string }
  | null;

function ChatPanelAuthed({
  matchId,
  user,
  token,
  chatEvents,
}: {
  matchId: string;
  user: PublicUser;
  token: string;
  chatEvents: ChatMessageDTO[];
}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['chat', matchId],
    queryFn: ({ signal }) => api.getChat(matchId, 50, signal),
    staleTime: 10_000,
    retry: 1,
  });

  const [body, setBody] = useState('');
  const [notice, setNotice] = useState<Notice>(null);
  const [cooldown, setCooldown] = useState(0);
  const cooling = cooldown > 0;
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const merged = useMemo(() => {
    const map = new Map<string, ChatMessageDTO>();
    for (const message of query.data?.messages ?? []) map.set(message.id, message);
    for (const message of chatEvents) map.set(message.id, message);
    return [...map.values()].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }, [query.data?.messages, chatEvents]);

  useEffect(() => {
    if (!cooling) return;
    const timer = setInterval(() => {
      setCooldown((previous) => Math.max(0, previous - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooling]);

  useEffect(() => {
    const element = listRef.current;
    if (element && stickToBottomRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [merged.length]);

  const handleScroll = () => {
    const element = listRef.current;
    if (!element) return;
    stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
  };

  const sendMutation = useMutation({
    mutationFn: (text: string) => api.sendChat(matchId, token, text),
    onSuccess: (result) => {
      setBody('');
      setNotice(null);
      queryClient.setQueryData<ChatHistoryResponse>(['chat', matchId], (previous) => {
        if (!previous) return { messages: [result.message], count: 1 };
        if (previous.messages.some((message) => message.id === result.message.id)) return previous;
        return { messages: [...previous.messages, result.message], count: previous.count + 1 };
      });
    },
    onError: (error: unknown) => {
      if (error instanceof ApiError) {
        if (error.status === 429) {
          const seconds = Math.max(1, error.retryAfterSeconds ?? 10);
          setCooldown(seconds);
          setNotice({ kind: 'rate-limit' });
          return;
        }
        if (error.status === 422) {
          setNotice({ kind: 'blocked' });
          return;
        }
        if (error.status === 401) {
          setNotice({ kind: 'error', text: 'Your session expired. Sign in again to join the chat.' });
          return;
        }
        setNotice({ kind: 'error', text: error.message });
        return;
      }
      setNotice({ kind: 'error', text: 'Message not sent. Check your connection and try again.' });
    },
  });

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (cooling || sendMutation.isPending) return;
    const trimmed = body.trim();
    if (!trimmed) return;
    setNotice(null);
    sendMutation.mutate(trimmed);
  };

  const disabled = cooling || sendMutation.isPending || body.trim().length === 0;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 px-1">
        <div>
          <h2 className="text-base font-extrabold tracking-tight text-text">Match chat</h2>
          <p className="text-xs text-muted">Cheer with the crowd. Messages are checked before they appear.</p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-[11px] font-bold text-muted">
          <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
          {merged.length} {merged.length === 1 ? 'message' : 'messages'}
        </span>
      </div>

      <section className="card overflow-hidden" aria-label="Match chat">
        <div
          ref={listRef}
          onScroll={handleScroll}
          className="feed-scroll h-[min(46vh,420px)] min-h-[240px] overflow-y-auto p-3 lg:h-[min(42vh,380px)]"
        >
          {query.isLoading ? (
            <LoadingState label="Loading the crowd…" rows={3} />
          ) : query.isError && !query.data ? (
            <ErrorState
              title="Chat unavailable"
              message="We could not load the chat history. Check your connection and try again."
              onRetry={() => query.refetch()}
            />
          ) : merged.length === 0 ? (
            <EmptyState
              icon={<MessageCircle className="h-5 w-5" aria-hidden="true" />}
              title="Quiet in the stands"
              description="No messages yet. Say hello to the crowd and get the buzz going."
            />
          ) : (
            <ol className="space-y-2.5" role="log" aria-live="polite" aria-relevant="additions" aria-label="Chat messages">
              {merged.map((message) => {
                const isOwn = message.userId === user.id;
                return (
                  <li key={message.id} className={`flex ${isOwn ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm ${
                        isOwn
                          ? 'rounded-br-md bg-accent text-accent-ink'
                          : 'rounded-bl-md border border-border bg-surface2 text-text'
                      }`}
                    >
                      <div
                        className={`flex items-baseline gap-2 text-[11px] font-bold ${
                          isOwn ? 'text-accent-ink/80' : 'text-muted'
                        }`}
                      >
                        <span>{isOwn ? 'You' : message.username}</span>
                        <time dateTime={message.createdAt} className="font-normal">
                          {formatTime(message.createdAt)}
                        </time>
                      </div>
                      <p className="mt-0.5 break-words leading-relaxed">{message.body}</p>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-2 border-t border-border p-3" noValidate>
          {query.isError && query.data ? (
            <InlineNotice tone="warn" role="status">
              Chat history may be out of date. New messages will still appear.
            </InlineNotice>
          ) : null}

          {cooldown > 0 ? (
            <InlineNotice tone="warn" role="status">
              You&apos;re sending messages a little fast. You can cheer again in{' '}
              <strong className="tabular-nums">{cooldown}s</strong>.
            </InlineNotice>
          ) : notice?.kind === 'blocked' ? (
            <InlineNotice tone="warn" role="alert">
              Let&apos;s keep it friendly — that message can&apos;t be sent. Try a cheer for your team instead.
            </InlineNotice>
          ) : notice?.kind === 'error' ? (
            <InlineNotice tone="danger" role="alert">
              {notice.text}
            </InlineNotice>
          ) : null}

          <div className="flex items-center gap-2">
            <label htmlFor="chat-message" className="sr-only">
              Message to the crowd
            </label>
            <input
              id="chat-message"
              type="text"
              value={body}
              onChange={(event) => {
                setBody(event.target.value);
                if (notice?.kind === 'blocked') setNotice(null);
              }}
              maxLength={MAX_LENGTH}
              disabled={sendMutation.isPending}
              autoComplete="off"
              placeholder={cooling ? 'Rate limit active…' : 'Cheer for your team…'}
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-border bg-surface2/60 px-3.5 py-2.5 text-base text-text placeholder:text-muted focus-visible:border-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:opacity-60 sm:text-sm"
            />
            <button
              type="submit"
              disabled={disabled}
              aria-label="Send message"
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-accent px-3.5 py-2.5 text-sm font-bold text-accent-ink transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sendMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-4 w-4" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{sendMutation.isPending ? 'Sending…' : 'Send'}</span>
            </button>
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
            <span>5 messages per 10 seconds · be kind</span>
            <span className="shrink-0 tabular-nums">
              {body.length}/{MAX_LENGTH}
            </span>
          </div>
        </form>
      </section>
    </div>
  );
}

export function ChatPanel({
  matchId,
  user,
  token,
  onRequireAuth,
  chatEvents,
}: {
  matchId: string;
  user: PublicUser | null;
  token: string | null;
  onRequireAuth: (reason: string) => void;
  chatEvents: ChatMessageDTO[];
}) {
  if (!user || !token) {
    return (
      <AuthPrompt
        icon={<MessageCircle className="h-7 w-7" aria-hidden="true" />}
        title="Join the match chat"
        description="Cheer with other fans in real time. Sign in to send messages — reading along is part of the fun once you're in."
        actionLabel="Sign in to chat"
        onSignIn={() => onRequireAuth('chat')}
      />
    );
  }
  return <ChatPanelAuthed matchId={matchId} user={user} token={token} chatEvents={chatEvents} />;
}
