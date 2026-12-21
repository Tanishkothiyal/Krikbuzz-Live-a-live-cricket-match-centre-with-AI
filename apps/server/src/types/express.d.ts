import type { PublicUser } from '@krikbuzz/shared';

declare global {
  namespace Express {
    interface Request {
      user?: PublicUser;
    }
  }
}

export {};
