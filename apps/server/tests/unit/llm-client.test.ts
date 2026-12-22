import { describe, expect, it, vi } from 'vitest';
import {
  createLlmClient,
  GeminiLlmClient,
  GroqLlmClient,
  LlmError,
} from '../../src/modules/ai/llm.client';
import { parseConfig } from '../../src/env';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function configFor(env: Record<string, string>) {
  return parseConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://unused:unused@127.0.0.1:55432/unused',
    JWT_SECRET: 'test-secret-that-is-long-enough-123456',
    LOG_LEVEL: 'silent',
    ...env,
  });
}

async function expectLlmError(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).code).toBe(code);
    return;
  }
  throw new Error(`Expected LlmError(${code}) but the call resolved`);
}

describe('LLM client abstraction (Gemini / Groq / local fallback)', () => {
  it('creates the configured provider or returns null in local/missing-key mode', () => {
    expect(createLlmClient(configFor({ LLM_PROVIDER: 'local' }))).toBeNull();
    expect(createLlmClient(configFor({ LLM_PROVIDER: 'gemini' }))).toBeNull();
    expect(createLlmClient(configFor({ LLM_PROVIDER: 'groq' }))).toBeNull();

    const gemini = createLlmClient(configFor({ LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'g-key' }));
    expect(gemini).toBeInstanceOf(GeminiLlmClient);
    expect(gemini?.provider).toBe('gemini');

    const groq = createLlmClient(configFor({ LLM_PROVIDER: 'groq', GROQ_API_KEY: 'q-key' }));
    expect(groq).toBeInstanceOf(GroqLlmClient);
    expect(groq?.provider).toBe('groq');
  });

  it('calls Gemini with system/user parts, JSON mode and parses candidate text', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ candidates: [{ content: { parts: [{ text: '  first ' }, { text: 'second  ' }] } }] }),
    ) as unknown as typeof fetch;
    const client = new GeminiLlmClient('test-key', 'gemini-2.0-flash', fetchImpl);
    const text = await client.complete({
      system: 'system prompt',
      user: 'user prompt',
      temperature: 0.1,
      maxOutputTokens: 55,
      json: true,
      timeoutMs: 500,
    });
    expect(text).toBe('first second');

    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toContain('/models/gemini-2.0-flash:generateContent?key=test-key');
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body)) as {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: Array<{ role: string; parts: Array<{ text: string }> }>;
      generationConfig: {
        temperature: number;
        maxOutputTokens: number;
        responseMimeType?: string;
      };
    };
    expect(body.systemInstruction.parts[0].text).toBe('system prompt');
    expect(body.contents[0]).toMatchObject({ role: 'user', parts: [{ text: 'user prompt' }] });
    expect(body.generationConfig).toEqual({
      temperature: 0.1,
      maxOutputTokens: 55,
      responseMimeType: 'application/json',
    });
  });

  it('maps Gemini HTTP 429, provider errors, empty responses and timeouts to LlmError codes', async () => {
    const rateLimited = new GeminiLlmClient(
      'k',
      'm',
      vi.fn(async () => jsonResponse({ error: { message: 'quota exceeded' } }, 429)) as unknown as typeof fetch,
    );
    await expectLlmError(rateLimited.complete({ system: 's', user: 'u' }), 'RATE_LIMITED');

    const broken = new GeminiLlmClient(
      'k',
      'm',
      vi.fn(async () => jsonResponse({ error: { message: 'boom' } }, 500)) as unknown as typeof fetch,
    );
    await expectLlmError(broken.complete({ system: 's', user: 'u' }), 'PROVIDER_ERROR');

    const empty = new GeminiLlmClient(
      'k',
      'm',
      vi.fn(async () => jsonResponse({ candidates: [{ content: { parts: [] } }] })) as unknown as typeof fetch,
    );
    await expectLlmError(empty.complete({ system: 's', user: 'u' }), 'EMPTY_RESPONSE');

    const nonJson = new GeminiLlmClient(
      'k',
      'm',
      vi.fn(async () => new Response('not json', { status: 200 })) as unknown as typeof fetch,
    );
    await expectLlmError(nonJson.complete({ system: 's', user: 'u' }), 'PROVIDER_ERROR');

    const hangingFetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    ) as unknown as typeof fetch;
    const slow = new GeminiLlmClient('k', 'm', hangingFetch);
    await expectLlmError(slow.complete({ system: 's', user: 'u', timeoutMs: 20 }), 'TIMEOUT');
  });

  it('calls Groq with OpenAI-compatible messages, auth header and response_format', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: '  groq answer  ' } }] }),
    ) as unknown as typeof fetch;
    const client = new GroqLlmClient('groq-key', 'llama-test', fetchImpl);
    const text = await client.complete({
      system: 'sys',
      user: 'usr',
      json: true,
      temperature: 0.3,
      maxOutputTokens: 99,
      timeoutMs: 500,
    });
    expect(text).toBe('groq answer');

    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer groq-key');
    const body = JSON.parse(String(init.body)) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
      temperature: number;
      max_tokens: number;
      response_format: { type: string };
    };
    expect(body).toMatchObject({
      model: 'llama-test',
      temperature: 0.3,
      max_tokens: 99,
      response_format: { type: 'json_object' },
    });
    expect(body.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'usr' },
    ]);
  });

  it('maps Groq rate limits, server failures and missing choices', async () => {
    const rateLimited = new GroqLlmClient(
      'k',
      'm',
      vi.fn(async () => jsonResponse({ error: { message: 'too many' } }, 429)) as unknown as typeof fetch,
    );
    await expectLlmError(rateLimited.complete({ system: 's', user: 'u' }), 'RATE_LIMITED');

    const failed = new GroqLlmClient(
      'k',
      'm',
      vi.fn(async () => jsonResponse({ error: { message: 'down' } }, 503)) as unknown as typeof fetch,
    );
    await expectLlmError(failed.complete({ system: 's', user: 'u' }), 'PROVIDER_ERROR');

    const empty = new GroqLlmClient(
      'k',
      'm',
      vi.fn(async () => jsonResponse({ choices: [] })) as unknown as typeof fetch,
    );
    await expectLlmError(empty.complete({ system: 's', user: 'u' }), 'EMPTY_RESPONSE');
  });
});
