import type { ChatMessage as PrismaChatMessage, PrismaClient } from '@prisma/client';
import type { ChatMessageDTO, PublicUser } from '@krikbuzz/shared';
import type { AppConfig } from '../../env';
import { tooManyRequests, unprocessable } from '../../lib/errors';
import type { Logger } from '../../lib/logger';
import { matchChannel, type RealtimeBackend } from '../../realtime';
import { makeEvent } from '../live/events';
import type { MatchService } from '../matches/match.service';
import { createLlmClient } from '../ai/llm.client';
import { ModerationService } from './moderation';

export type PrismaChatMessageWithUser = PrismaChatMessage & {
  user: { id: string; username: string };
};

export function chatMessageToDTO(row: PrismaChatMessageWithUser): ChatMessageDTO {
  return {
    id: row.id,
    matchId: row.matchId,
    userId: row.userId,
    username: row.user.username,
    body: row.body,
    text: row.body,
    createdAt: row.createdAt.toISOString(),
  };
}

export function normalizeChatBody(body: string): string {
  return body.replace(/\s+/g, ' ').trim();
}

export interface ChatServiceOptions {
  prisma: PrismaClient;
  config: AppConfig;
  logger: Logger;
  matchService: MatchService;
  backend: RealtimeBackend;
  moderation?: ModerationService;
}

export class ChatService {
  private readonly prisma: PrismaClient;
  private readonly config: AppConfig;
  private readonly logger: Logger;
  private readonly matchService: MatchService;
  private readonly backend: RealtimeBackend;
  private readonly moderation: ModerationService;

  constructor(options: ChatServiceOptions) {
    this.prisma = options.prisma;
    this.config = options.config;
    this.logger = options.logger;
    this.matchService = options.matchService;
    this.backend = options.backend;
    this.moderation =
      options.moderation ??
      new ModerationService(
        createLlmClient(options.config, options.logger.child({ component: 'llm' })),
        options.config,
        options.logger.child({ component: 'moderation' }),
      );
  }

  async list(matchId: string, limit = 50): Promise<ChatMessageDTO[]> {
    this.matchService.getMatchDef(matchId);
    const take = Math.min(Math.max(limit, 1), 100);
    const rows = await this.prisma.chatMessage.findMany({
      where: { matchId },
      orderBy: { createdAt: 'desc' },
      take,
      include: { user: { select: { id: true, username: true } } },
    });
    return rows.reverse().map(chatMessageToDTO);
  }

  async send(user: PublicUser, matchId: string, rawBody: string): Promise<ChatMessageDTO> {
    this.matchService.getMatchDef(matchId);
    const body = normalizeChatBody(rawBody);

    // 1) Sliding-window rate limit: 5 messages per 10 seconds per user.
    const rate = await this.backend.consumeRateLimit(
      `chat:${matchId}:${user.id}`,
      this.config.CHAT_RATE_LIMIT,
      this.config.CHAT_RATE_WINDOW_MS,
    );
    if (!rate.allowed) {
      const seconds = Math.max(1, Math.ceil(rate.retryAfterMs / 1000));
      throw tooManyRequests(
        `You're sending messages a little too fast. Try again in ${seconds}s.`,
        seconds,
        'CHAT_RATE_LIMITED',
      );
    }

    // 2) AI moderation, with a local English/Hindi/Hinglish blocklist fallback.
    const moderation = await this.moderation.moderate(body);
    if (!moderation.allowed) {
      throw unprocessable("Let's keep it friendly — that message can't be sent.", 'MESSAGE_BLOCKED', {
        reason: 'ABUSIVE',
      });
    }

    // 3) Persist first, then broadcast. If publish fails the message is still
    //    saved and fans can recover it with GET /chat.
    const row = await this.prisma.chatMessage.create({
      data: { matchId, userId: user.id, body },
      include: { user: { select: { id: true, username: true } } },
    });
    const message = chatMessageToDTO(row);
    try {
      await this.backend.publish(
        matchChannel(matchId),
        JSON.stringify(makeEvent('chat:message', matchId, message)),
      );
    } catch (err) {
      this.logger.warn('failed to publish chat message', {
        error: err instanceof Error ? err.message : String(err),
        matchId,
        messageId: message.id,
      });
    }
    return message;
  }
}
