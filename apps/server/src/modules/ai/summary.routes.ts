import { Router } from 'express';
import { z } from 'zod';
import type { SummaryService } from './summary.service';

const summaryQuerySchema = z.object({
  loopNo: z.coerce.number().int().min(1).optional(),
  innings: z.coerce.number().int().min(1).max(2),
});

export function createSummaryRouter(service: SummaryService): Router {
  const router = Router({ mergeParams: true });

  router.get('/', async (req, res) => {
    const { loopNo, innings } = summaryQuerySchema.parse(req.query);
    const matchId = String((req.params as Record<string, string | undefined>).matchId ?? '');
    const summary = await service.getSummary(matchId, loopNo, innings === 2 ? 2 : 1);
    res.json(summary);
  });

  return router;
}
