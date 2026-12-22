import { Router } from 'express';
import type { AuthMiddleware } from '../../middleware/auth';
import { requireUser } from '../../middleware/auth';
import { loginSchema, signupSchema } from './auth.schemas';
import type { AuthService } from './auth.service';

export function createAuthRouter(auth: AuthService, middleware: AuthMiddleware): Router {
  const router = Router();

  router.post('/signup', async (req, res) => {
    const input = signupSchema.parse(req.body ?? {});
    const result = await auth.signup({
      email: input.email,
      password: input.password,
      username: input.username ?? input.name!,
    });
    res.status(201).json(result);
  });

  router.post('/login', async (req, res) => {
    const input = loginSchema.parse(req.body ?? {});
    const result = await auth.login(input);
    res.json(result);
  });

  router.get('/me', middleware.requireAuth, async (req, res) => {
    const user = requireUser(req);
    res.json({ user });
  });

  return router;
}
