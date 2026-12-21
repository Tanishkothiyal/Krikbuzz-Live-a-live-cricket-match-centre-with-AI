import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { PublicUser } from '@krikbuzz/shared';
import { forbidden, unauthorized } from '../lib/errors';
import type { AuthService } from '../modules/auth/auth.service';

export interface AuthMiddleware {
  requireAuth: RequestHandler;
  optionalAuth: RequestHandler;
  requireRole: (...roles: Array<PublicUser['role']>) => RequestHandler;
}

function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) return null;
  return token.trim() || null;
}

export function createAuthMiddleware(auth: AuthService): AuthMiddleware {
  const requireAuth: RequestHandler = async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = bearerToken(req);
      if (!token) throw unauthorized();
      const user = await auth.userFromToken(token);
      if (!user) throw unauthorized('Your session is invalid or has expired.', 'INVALID_TOKEN');
      req.user = user;
      next();
    } catch (err) {
      next(err);
    }
  };

  const optionalAuth: RequestHandler = async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = bearerToken(req);
      if (token) {
        const user = await auth.userFromToken(token);
        if (user) req.user = user;
      }
      next();
    } catch {
      next();
    }
  };

  const requireRole =
    (...roles: Array<PublicUser['role']>): RequestHandler =>
    (req: Request, _res: Response, next: NextFunction) => {
      if (!req.user) return next(unauthorized());
      if (!roles.includes(req.user.role)) return next(forbidden());
      next();
    };

  return { requireAuth, optionalAuth, requireRole };
}

export function requireUser(req: Request): PublicUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
