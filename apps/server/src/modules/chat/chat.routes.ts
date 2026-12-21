import { Router } from 'express';
import { z } from 'zod';
import { requireUser, type AuthMiddleware } from '../../middleware/auth';
import type { ChatService } from './chat.service';

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

const sendSchema = z.object({
  body: z.string().trim().min(1, 'Message cannot be empty.').max(280, 'Message must be 280 characters or fewer.'),
});

export function createChatRouter(service: ChatService, authMiddleware: AuthMiddleware): Router {
  const router = Router({ mergeParams: true });

  router.get('/', authMiddleware.requireAuth, async (req, res) => {
    const { limit } = listQuerySchema.parse(req.query);
    const messages = await service.list(String(req.params.matchId), limit);
    res.json({ messages, count: messages.length });
  });

  router.post('/', authMiddleware.requireAuth, async (req, res) => {
    const user = requireUser(req);
    const { body } = sendSchema.parse(req.body ?? {});
    const message = await service.send(user, String(req.params.matchId), body);
    res.status(201).json({ message });
  });

  return router;
}
