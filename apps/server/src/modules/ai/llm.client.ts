import type { AppConfig } from '../../env';
import type { Logger } from '../../lib/logger';

export type RemoteLlmProvider = 'gemini' | 'groq';
export type LlmErrorCode =
  | 'NOT_CONFIGURED'
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'PROVIDER_ERROR'
  | 'EMPTY_RESPONSE';

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly status?: number;

  constructor(code: LlmErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
    this.status = status;
  }
}

export interface LlmCompletionRequest {
  system: string;
  user: string;
  timeoutMs?: number;
  temperature?: number;
  maxOutputTokens?: number;
  /** Ask providers that support it for a JSON object response. */
  json?: boolean;
}

export interface LlmClientLike {
  readonly provider: RemoteLlmProvider;
  complete(request: LlmCompletionRequest): Promise<string>;
}

export interface LlmClientOptions {
  fetchImpl?: typeof fetch;
}

function extractMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  if (typeof obj.error === 'object' && obj.error !== null) {
    const error = obj.error as Record<string, unknown>;
    if (typeof error.message === 'string') return error.message;
  }
  return null;
}

function statusError(provider: RemoteLlmProvider, status: number, detail: string | null): LlmError {
  if (status === 429) {
    return new LlmError('RATE_LIMITED', `${provider} rate limit reached${detail ? `: ${detail}` : ''}`, status);
  }
  return new LlmError('PROVIDER_ERROR', `${provider} returned HTTP ${status}${detail ? `: ${detail}` : ''}`, status);
}

async function requestWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  provider: RemoteLlmProvider,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      throw new LlmError('TIMEOUT', `${provider} request timed out after ${timeoutMs}ms`);
    }
    throw new LlmError(
      'PROVIDER_ERROR',
      `${provider} request failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(response: Response, provider: RemoteLlmProvider): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new LlmError('PROVIDER_ERROR', `${provider} returned a non-JSON response`, response.status);
  }
}

export class GeminiLlmClient implements LlmClientLike {
  readonly provider = 'gemini' as const;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async complete(request: LlmCompletionRequest): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.model,
    )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const body = {
      systemInstruction: { parts: [{ text: request.system }] },
      contents: [{ role: 'user', parts: [{ text: request.user }] }],
      generationConfig: {
        temperature: request.temperature ?? 0.4,
        maxOutputTokens: request.maxOutputTokens ?? 120,
        ...(request.json ? { responseMimeType: 'application/json' } : {}),
      },
    };
    const response = await requestWithTimeout(
      this.fetchImpl,
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      request.timeoutMs ?? 4000,
      this.provider,
    );
    const payload = await readJson(response, this.provider);
    if (!response.ok) throw statusError(this.provider, response.status, extractMessage(payload));
    const data = payload as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? '')
      .join('')
      .trim();
    if (!text) throw new LlmError('EMPTY_RESPONSE', 'gemini returned an empty response');
    return text;
  }
}

export class GroqLlmClient implements LlmClientLike {
  readonly provider = 'groq' as const;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async complete(request: LlmCompletionRequest): Promise<string> {
    const body = {
      model: this.model,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
      temperature: request.temperature ?? 0.4,
      max_tokens: request.maxOutputTokens ?? 120,
      ...(request.json ? { response_format: { type: 'json_object' } } : {}),
    };
    const response = await requestWithTimeout(
      this.fetchImpl,
      'https://api.groq.com/openai/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
      },
      request.timeoutMs ?? 4000,
      this.provider,
    );
    const payload = await readJson(response, this.provider);
    if (!response.ok) throw statusError(this.provider, response.status, extractMessage(payload));
    const data = payload as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim() ?? '';
    if (!text) throw new LlmError('EMPTY_RESPONSE', 'groq returned an empty response');
    return text;
  }
}

/**
 * Build the configured remote LLM client. Returns null when the app is running
 * in local mode or the selected provider has no API key — callers then use
 * their deterministic local fallback instead of failing requests.
 */
export function createLlmClient(
  config: Pick<
    AppConfig,
    'LLM_PROVIDER' | 'GEMINI_API_KEY' | 'GEMINI_MODEL' | 'GROQ_API_KEY' | 'GROQ_MODEL'
  >,
  logger?: Logger,
  options: LlmClientOptions = {},
): LlmClientLike | null {
  if (config.LLM_PROVIDER === 'local') return null;
  const fetchImpl = options.fetchImpl ?? fetch;
  if (config.LLM_PROVIDER === 'gemini') {
    if (!config.GEMINI_API_KEY) {
      logger?.warn('LLM_PROVIDER=gemini but GEMINI_API_KEY is not set; using local fallback');
      return null;
    }
    return new GeminiLlmClient(config.GEMINI_API_KEY, config.GEMINI_MODEL, fetchImpl);
  }
  if (!config.GROQ_API_KEY) {
    logger?.warn('LLM_PROVIDER=groq but GROQ_API_KEY is not set; using local fallback');
    return null;
  }
  return new GroqLlmClient(config.GROQ_API_KEY, config.GROQ_MODEL, fetchImpl);
}
