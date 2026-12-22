import {
  fromApiPredictionBucket,
  toApiPredictionBucket,
  type ApiPredictionBucket,
  type AskResponse,
  type BallWithCommentary,
  type ChatMessageDTO,
  type InningsSummaryDTO,
  type LeaderboardRow,
  type MatchSnapshot,
  type PredictionBucket,
  type PredictionDTO,
  type PredictionOption,
  type PredictionResultDTO,
  type PredictionWindow,
  type PredictionWindowResponse,
  type PublicUser,
} from '@krikbuzz/shared';

type WirePredictionDTO = Omit<PredictionDTO, 'bucket'> & { bucket: ApiPredictionBucket };
type WirePredictionResultDTO = Omit<PredictionResultDTO, 'bucket' | 'actualBucket'> & {
  bucket: ApiPredictionBucket;
  actualBucket: ApiPredictionBucket;
};
type WirePredictionOption = Omit<PredictionOption, 'bucket'> & { bucket: ApiPredictionBucket };
type WirePredictionWindow = Omit<PredictionWindow, 'options'> & { options: WirePredictionOption[] };
type WirePredictionWindowResponse = Omit<PredictionWindowResponse, 'window' | 'myPrediction' | 'lastResult'> & {
  window: WirePredictionWindow | null;
  myPrediction: WirePredictionDTO | null;
  lastResult: WirePredictionResultDTO | null;
};

function fromWirePrediction(prediction: WirePredictionDTO): PredictionDTO {
  return { ...prediction, bucket: fromApiPredictionBucket(prediction.bucket) };
}

function fromWireWindow(window: WirePredictionWindow | null): PredictionWindow | null {
  if (!window) return null;
  return {
    ...window,
    options: window.options.map((option) => ({
      ...option,
      bucket: fromApiPredictionBucket(option.bucket),
    })),
  };
}

function fromWireWindowResponse(response: WirePredictionWindowResponse): PredictionWindowResponse {
  return {
    ...response,
    window: fromWireWindow(response.window),
    myPrediction: response.myPrediction ? fromWirePrediction(response.myPrediction) : null,
    lastResult: response.lastResult
      ? {
          ...response.lastResult,
          bucket: fromApiPredictionBucket(response.lastResult.bucket),
          actualBucket: fromApiPredictionBucket(response.lastResult.actualBucket),
        }
      : null,
  };
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    status: number,
    code = 'REQUEST_FAILED',
    details?: unknown,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface AuthResponse {
  token: string;
  user: PublicUser;
}

export interface MatchBootstrapResponse {
  snapshot: MatchSnapshot;
  recentBalls: BallWithCommentary[];
  serverTime: string;
}

export interface ChatHistoryResponse {
  messages: ChatMessageDTO[];
  count: number;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  token?: string | null;
  signal?: AbortSignal;
}

export function apiBaseUrl(): string {
  return (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch (err) {
    if ((err as { name?: string }).name === 'AbortError') throw err;
    throw new ApiError('We could not reach the match centre. Check your connection and try again.', 0, 'NETWORK_ERROR');
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const errorBody = (payload as { error?: { code?: string; message?: string; details?: unknown }; retryAfterSeconds?: number } | null) ?? null;
    const retryAfter = errorBody?.retryAfterSeconds ?? Number(response.headers.get('Retry-After') ?? '') ?? undefined;
    throw new ApiError(
      errorBody?.error?.message ?? `Request failed with status ${response.status}.`,
      response.status,
      errorBody?.error?.code ?? 'REQUEST_FAILED',
      errorBody?.error?.details,
      Number.isFinite(retryAfter) ? retryAfter : undefined,
    );
  }

  return payload as T;
}

export const api = {
  signup(input: { email: string; username: string; password: string }): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/signup', { method: 'POST', body: input });
  },

  login(input: { email: string; password: string }): Promise<AuthResponse> {
    return request<AuthResponse>('/api/auth/login', { method: 'POST', body: input });
  },

  me(token: string): Promise<{ user: PublicUser }> {
    return request<{ user: PublicUser }>('/api/auth/me', { token });
  },

  getMatch(matchId: string, signal?: AbortSignal): Promise<MatchBootstrapResponse> {
    return request<MatchBootstrapResponse>(`/api/matches/${encodeURIComponent(matchId)}`, { signal });
  },

  getScorecard(matchId: string, loopNo?: number, signal?: AbortSignal): Promise<{ snapshot: MatchSnapshot; serverTime: string }> {
    const query = loopNo ? `?loopNo=${loopNo}` : '';
    return request<{ snapshot: MatchSnapshot; serverTime: string }>(
      `/api/matches/${encodeURIComponent(matchId)}/scorecard${query}`,
      { signal },
    );
  },

  getBalls(matchId: string, beforeSeq: number, limit = 40, signal?: AbortSignal): Promise<{ balls: BallWithCommentary[]; count: number }> {
    return request<{ balls: BallWithCommentary[]; count: number }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?beforeSeq=${beforeSeq}&limit=${limit}`,
      { signal },
    );
  },

  async getPredictionWindow(matchId: string, token: string, signal?: AbortSignal): Promise<PredictionWindowResponse> {
    const response = await request<WirePredictionWindowResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/current`,
      { token, signal },
    );
    return fromWireWindowResponse(response);
  },

  async submitPrediction(
    matchId: string,
    token: string,
    input: { loopNo: number; innings: 1 | 2; overNo: number; bucket: PredictionBucket },
  ): Promise<{ prediction: PredictionDTO }> {
    const response = await request<{ prediction: WirePredictionDTO }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      {
        method: 'POST',
        token,
        // Contract: loopNo is filled by the server; `over` and the range label
        // are the public wire names. UI code keeps the internal bucket enum.
        body: {
          innings: input.innings,
          over: input.overNo,
          bucket: toApiPredictionBucket(input.bucket),
        },
      },
    );
    return { prediction: fromWirePrediction(response.prediction) };
  },

  getLeaderboard(matchId: string, token?: string | null, limit = 10): Promise<{ top: LeaderboardRow[]; me: LeaderboardRow | null }> {
    return request<{ top: LeaderboardRow[]; me: LeaderboardRow | null }>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard?limit=${limit}`,
      { token },
    );
  },

  getChat(matchId: string, limit = 50, signal?: AbortSignal): Promise<ChatHistoryResponse> {
    return request<ChatHistoryResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/chat?limit=${limit}`,
      { signal },
    );
  },

  sendChat(matchId: string, token: string, body: string): Promise<{ message: ChatMessageDTO }> {
    return request<{ message: ChatMessageDTO }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      { method: 'POST', token, body: { text: body } },
    );
  },

  ask(matchId: string, token: string, question: string, signal?: AbortSignal): Promise<AskResponse> {
    return request<AskResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/ask`,
      { method: 'POST', token, body: { question }, signal },
    );
  },

  getSummary(matchId: string, loopNo: number, innings: 1 | 2, signal?: AbortSignal): Promise<InningsSummaryDTO> {
    return request<InningsSummaryDTO>(
      `/api/matches/${encodeURIComponent(matchId)}/summary?loopNo=${loopNo}&innings=${innings}`,
      { signal },
    );
  },
};
