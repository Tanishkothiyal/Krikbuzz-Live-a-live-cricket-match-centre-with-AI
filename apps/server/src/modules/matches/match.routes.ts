import { Router } from 'express';
import { z } from 'zod';
import type { MatchService } from './match.service';

const ballsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  beforeSeq: z.coerce.number().int().min(1).optional(),
  loopNo: z.coerce.number().int().min(1).optional(),
});

const scorecardQuerySchema = z.object({
  loopNo: z.coerce.number().int().min(1).optional(),
});

export function createMatchRouter(matchService: MatchService): Router {
  const router = Router();

  // Bootstrap payload: snapshot + the newest 40 balls (newest first) for the feed.
  router.get('/:matchId', async (req, res) => {
    const matchId = req.params.matchId;
    const [snapshot, recentBalls] = await Promise.all([
      matchService.getSnapshot(matchId),
      matchService.getRecentBalls(matchId, { limit: 40 }),
    ]);
    res.json({ snapshot, recentBalls, serverTime: new Date().toISOString() });
  });

  router.get('/:matchId/scorecard', async (req, res) => {
    const { loopNo } = scorecardQuerySchema.parse(req.query);
    const snapshot = await matchService.getSnapshot(req.params.matchId, loopNo);
    res.json({ snapshot, serverTime: new Date().toISOString() });
  });

  // Newest first. Use `beforeSeq` to page backwards through history.
  router.get('/:matchId/balls', async (req, res) => {
    const { limit, beforeSeq, loopNo } = ballsQuerySchema.parse(req.query);
    const balls = await matchService.getRecentBalls(req.params.matchId, { limit, beforeSeq, loopNo });
    res.json({ balls, count: balls.length });
  });

  return router;
}
