import { Router } from 'express';
import { z } from 'zod';
import {
  fromApiPredictionBucket,
  toApiPredictionBucket,
  type ApiPredictionBucket,
  type PredictionDTO,
  type PredictionOption,
  type PredictionResultDTO,
  type PredictionWindow,
  type PredictionWindowResponse,
} from '@krikbuzz/shared';
import { requireUser, type AuthMiddleware } from '../../middleware/auth';
import type { PredictionService } from './prediction.service';

const submitPredictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.coerce.number().int().min(1),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

const currentQuerySchema = z.object({
  leaderboardLimit: z.coerce.number().int().min(1).max(50).default(10),
});

const leaderboardQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export type ApiPredictionDTO = Omit<PredictionDTO, 'bucket'> & { bucket: ApiPredictionBucket };
export type ApiPredictionOption = Omit<PredictionOption, 'bucket'> & { bucket: ApiPredictionBucket };
export type ApiPredictionWindow = Omit<PredictionWindow, 'options'> & { options: ApiPredictionOption[] };
export type ApiPredictionResultDTO = Omit<PredictionResultDTO, 'bucket' | 'actualBucket'> & {
  bucket: ApiPredictionBucket;
  actualBucket: ApiPredictionBucket;
};
export type ApiPredictionWindowResponse = Omit<
  PredictionWindowResponse,
  'window' | 'myPrediction' | 'lastResult'
> & {
  window: ApiPredictionWindow | null;
  myPrediction: ApiPredictionDTO | null;
  lastResult: ApiPredictionResultDTO | null;
};

function apiWindow(window: PredictionWindow | null): ApiPredictionWindow | null {
  if (!window) return null;
  return {
    ...window,
    options: window.options.map((option) => {
      const bucket = toApiPredictionBucket(option.bucket);
      return { ...option, bucket, label: bucket };
    }),
  };
}

function apiPrediction(prediction: PredictionDTO): ApiPredictionDTO {
  return { ...prediction, bucket: toApiPredictionBucket(prediction.bucket) };
}

function apiResult(result: PredictionResultDTO | null): ApiPredictionResultDTO | null {
  if (!result) return null;
  return {
    ...result,
    bucket: toApiPredictionBucket(result.bucket),
    actualBucket: toApiPredictionBucket(result.actualBucket),
  };
}

export function serializePredictionWindowResponse(result: PredictionWindowResponse): ApiPredictionWindowResponse {
  return {
    ...result,
    window: apiWindow(result.window),
    myPrediction: result.myPrediction ? apiPrediction(result.myPrediction) : null,
    lastResult: apiResult(result.lastResult),
  };
}

export function createLeaderboardRouter(service: PredictionService, authMiddleware: AuthMiddleware): Router {
  const router = Router({ mergeParams: true });

  router.get('/', authMiddleware.optionalAuth, async (req, res) => {
    const { limit } = leaderboardQuerySchema.parse(req.query);
    const userId = req.user?.id ?? null;
    const result = await service.getLeaderboard(String(req.params.matchId), userId, limit);
    res.json(result);
  });

  return router;
}

export function createPredictionRouter(service: PredictionService, authMiddleware: AuthMiddleware): Router {
  const router = Router({ mergeParams: true });

  router.get('/current', authMiddleware.requireAuth, async (req, res) => {
    const user = requireUser(req);
    const { leaderboardLimit } = currentQuerySchema.parse(req.query);
    const result = await service.getCurrent(String(req.params.matchId), user.id, leaderboardLimit);
    res.json(serializePredictionWindowResponse(result));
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
    const result = await service.submit(user.id, String(req.params.matchId), {
      innings: input.innings,
      overNo: input.over,
      bucket: fromApiPredictionBucket(input.bucket),
    });
    const prediction = apiPrediction(result.prediction);
    res.status(result.created ? 201 : 200).json({ prediction, bucket: prediction.bucket });
  });

  return router;
}
