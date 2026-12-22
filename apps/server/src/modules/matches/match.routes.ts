import { Router } from 'express';
import { z } from 'zod';
import type { BallWithCommentary } from '@krikbuzz/shared';
import type { MatchService } from './match.service';

const ballsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  beforeSeq: z.coerce.number().int().min(1).optional(),
  since: z.coerce.number().int().min(0).optional(),
  loopNo: z.coerce.number().int().min(1).optional(),
});

function enrichBall(item: BallWithCommentary) {
  return { ...item.ball, ball: item.ball, commentary: item.commentary };
}

const scorecardQuerySchema = z.object({
  loopNo: z.coerce.number().int().min(1).optional(),
});

export function createMatchRouter(matchService: MatchService): Router {
  const router = Router();

  // Public match directory. The response keeps a `matches` array so clients can
  // discover fixtures without knowing the demo id in advance.
  router.get('/', async (_req, res) => {
    const matches = await matchService.listMatches();
    res.json({ matches, count: matches.length });
  });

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

  // Contract replay mode: `?since=<seq>` returns every ball after seq in
  // ascending order. Legacy `beforeSeq` mode remains newest-first for paging.
  router.get('/:matchId/balls', async (req, res) => {
    const { limit, beforeSeq, since, loopNo } = ballsQuerySchema.parse(req.query);
    if (since !== undefined) {
      const balls = (await matchService.getBallsSince(req.params.matchId, since, limit)).map(enrichBall);
      res.json({ balls, count: balls.length });
      return;
    }
    const balls = (await matchService.getRecentBalls(req.params.matchId, { limit, beforeSeq, loopNo })).map(enrichBall);
    res.json({ balls, count: balls.length });
  });

  return router;
}
