import bcrypt from 'bcrypt';
import jwt, { type SignOptions } from 'jsonwebtoken';
import type { PrismaClient, User } from '@prisma/client';
import type { PublicUser } from '@krikbuzz/shared';
import type { AppConfig } from '../../env';
import { conflict, unauthorized } from '../../lib/errors';
import type { Logger } from '../../lib/logger';

export interface SignupInput {
  email: string;
  username: string;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface AuthResult {
  token: string;
  user: PublicUser;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    name: user.username,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}

/** A valid bcrypt hash used only to equalise login timing for unknown emails. */
const DUMMY_HASH = bcrypt.hashSync('krikbuzz-timing-equaliser', 10);

export class AuthService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly config: AppConfig,
    private readonly logger?: Logger,
  ) {}

  private signToken(user: Pick<User, 'id' | 'role' | 'username'>): string {
    return jwt.sign({ role: user.role, username: user.username }, this.config.JWT_SECRET, {
      subject: user.id,
      expiresIn: this.config.JWT_EXPIRES_IN as SignOptions['expiresIn'],
      issuer: 'krikbuzz-live',
    });
  }

  verifyToken(token: string): { sub: string; role: string; username: string } | null {
    try {
      const payload = jwt.verify(token, this.config.JWT_SECRET, { issuer: 'krikbuzz-live' });
      if (typeof payload === 'string' || !payload.sub) return null;
      return { sub: payload.sub, role: String(payload.role ?? ''), username: String(payload.username ?? '') };
    } catch {
      return null;
    }
  }

  /** Signup always creates a FAN. Any role supplied by a client is ignored. */
  async signup(input: SignupInput): Promise<AuthResult> {
    const email = input.email.trim().toLowerCase();
    const username = input.username.trim();
    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ email }, { username }] },
      select: { email: true, username: true },
    });
    if (existing) {
      if (existing.email === email) throw conflict('An account with this email already exists.', 'EMAIL_TAKEN');
      throw conflict('That username is already taken.', 'USERNAME_TAKEN');
    }
    const passwordHash = await bcrypt.hash(input.password, this.config.BCRYPT_ROUNDS);
    try {
      const user = await this.prisma.user.create({
        data: { email, username, passwordHash, role: 'FAN' },
      });
      return { token: this.signToken(user), user: toPublicUser(user) };
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw conflict('An account with this email or username already exists.', 'ACCOUNT_TAKEN');
      }
      throw err;
    }
  }

  async login(input: LoginInput): Promise<AuthResult> {
    const email = input.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    const ok = user
      ? await bcrypt.compare(input.password, user.passwordHash)
      : await bcrypt.compare(input.password, DUMMY_HASH).then(() => false);
    if (!user || !ok) throw unauthorized('Invalid email or password.', 'INVALID_CREDENTIALS');
    return { token: this.signToken(user), user: toPublicUser(user) };
  }

  async getUser(id: string): Promise<PublicUser | null> {
    const user = await this.prisma.user.findUnique({ where: { id } });
    return user ? toPublicUser(user) : null;
  }

  async userFromToken(token: string): Promise<PublicUser | null> {
    const payload = this.verifyToken(token);
    if (!payload) return null;
    return this.getUser(payload.sub);
  }

  /**
   * Seed the single admin from environment variables. Idempotent: safe to call
   * from every instance at boot and from `prisma/seed.ts`.
   */
  async seedAdmin(): Promise<PublicUser | null> {
    const email = this.config.ADMIN_EMAIL?.trim().toLowerCase();
    const password = this.config.ADMIN_PASSWORD;
    if (!email || !password) return null;
    if (password.length < 8) throw new Error('ADMIN_PASSWORD must be at least 8 characters');
    const username =
      this.config.ADMIN_USERNAME?.trim() ||
      email.split('@')[0]?.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 20) ||
      'admin';
    const passwordHash = await bcrypt.hash(password, this.config.BCRYPT_ROUNDS);
    const existing = await this.prisma.user.findUnique({ where: { email } });
    try {
      const user = existing
        ? await this.prisma.user.update({ where: { email }, data: { role: 'ADMIN', username, passwordHash } })
        : await this.prisma.user.create({ data: { email, username, passwordHash, role: 'ADMIN' } });
      this.logger?.info('admin account seeded', { email, username });
      return toPublicUser(user);
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new Error(
          `Cannot seed admin: username "${username}" is already used by another account. Set ADMIN_USERNAME to a unique value.`,
        );
      }
      throw err;
    }
  }
}
