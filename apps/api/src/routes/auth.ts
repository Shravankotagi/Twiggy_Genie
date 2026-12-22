import type { FastifyInstance, FastifyReply } from 'fastify';
import { loginRequestSchema, signupRequestSchema } from '@twiggy/contracts';
import { DomainError, loginUser, logoutSession, signupUser } from '@twiggy/domain';
import { SESSION_COOKIE_NAME, createAuthGuard } from '../middleware/auth.js';
import type { ApiPluginOptions } from '../types.js';

function setSessionCookie(
  reply: FastifyReply,
  sessionToken: string,
  expiresAt: Date,
  isProd: boolean,
): void {
  reply.setCookie(SESSION_COOKIE_NAME, sessionToken, {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

export function registerAuthRoutes(app: FastifyInstance, opts: ApiPluginOptions): void {
  const sessionOrBearerGuard = createAuthGuard(opts, { allowBearer: true, requireCsrf: true });
  const sessionOnlyGuard = createAuthGuard(opts, { allowBearer: false, requireCsrf: true });

  app.post('/api/auth/signup', async (req, reply) => {
    const body = signupRequestSchema.parse(req.body);
    const result = await signupUser(opts.db, body);
    setSessionCookie(reply, result.sessionToken, result.expiresAt, opts.isProd);
    return reply.status(201).send({
      user: result.user,
      csrfToken: result.csrfToken,
    });
  });

  app.post('/api/auth/login', async (req, reply) => {
    const body = loginRequestSchema.parse(req.body);
    const result = await loginUser(opts.db, body);
    setSessionCookie(reply, result.sessionToken, result.expiresAt, opts.isProd);
    return reply.status(200).send({
      user: result.user,
      csrfToken: result.csrfToken,
    });
  });

  app.post('/api/auth/logout', { preHandler: sessionOnlyGuard }, async (req, reply) => {
    const sessionToken = req.cookies[SESSION_COOKIE_NAME];
    if (sessionToken) {
      await logoutSession(opts.db, sessionToken);
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return reply.status(200).send({ ok: true });
  });

  app.get('/api/auth/me', { preHandler: sessionOrBearerGuard }, (req, reply) => {
    if (!req.authUser) {
      throw new DomainError('UNAUTHORIZED', 'Authentication required', 401);
    }
    return reply.status(200).send({
      userId: req.authUser.userId,
      authType: req.authUser.authType,
      csrfToken: req.authUser.csrfSecret ?? null,
    });
  });
}
