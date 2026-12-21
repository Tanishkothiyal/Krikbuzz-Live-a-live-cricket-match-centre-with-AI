import { Router } from 'express';
import { z } from 'zod';
import { requireUser, type AuthMiddleware } from '../../middleware/auth';
import type { PredictionService } from './prediction.service';

const submitPredictionSchema = z.object({
  loopNo: z.number().int().min(1),
  innings: z.union([z.literal(1), z.literal(2)]),
  overNo: z.number().int().min(1),
  bucket: z.enum(['LOW', 'MID', 'HIGH']),
});

const currentQuerySchema = z.object({
  leaderboardLimit: z.coerce.number().int().min(1).max(50).default(10),
});

const leaderboardQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export function createPredictionRouter(service: PredictionService, authMiddleware: AuthMiddleware): Router {
  const router = Router({ mergeParams: true });

  router.get('/current', authMiddleware.requireAuth, async (req, res) => {
    const user = requireUser(req);
    const { leaderboardLimit } = currentQuerySchema.parse(req.query);
    const result = await service.getCurrent(String(req.params.matchId), user.id, leaderboardLimit);
    res.json(result);
  });

  router.get('/leaderboard', authMiddleware.optionalAuth, async (req, res) => {
    const { limit } = leaderboardQuerySchema.parse(req.query);
    const userId = req.user?.id ?? null;
    const result = await service.getLeaderboard(String(req.params.matchId), userId, limit);
    res.json(result);
  });

  router.post('/', authMiddleware.requireAuth, async (req, res) => {
    const user = requireUser(req);
    const input = submitPredictionSchema.parse(req.body ?? {});
    const result = await service.submit(user.id, String(req.params.matchId), input);
    res.status(result.created ? 201 : 200).json({ prediction: result.prediction });
  });

  return router;
}
