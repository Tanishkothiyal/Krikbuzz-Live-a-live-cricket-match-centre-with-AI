import { Router } from 'express';
import { z } from 'zod';
import { requireUser, type AuthMiddleware } from '../../middleware/auth';
import type { AskService } from './ask.service';

const askSchema = z.object({
  question: z
    .string()
    .transform((value) => value.replace(/\s+/g, ' ').trim())
    .pipe(z.string().min(1, 'Question cannot be empty.').max(200, 'Question must be 200 characters or fewer.')),
});

export function createAskRouter(service: AskService, authMiddleware: AuthMiddleware): Router {
  const router = Router({ mergeParams: true });

  router.post('/', authMiddleware.requireAuth, async (req, res) => {
    requireUser(req);
    const { question } = askSchema.parse(req.body ?? {});
    const response = await service.ask(String(req.params.matchId), question);
    res.json(response);
  });

  return router;
}
