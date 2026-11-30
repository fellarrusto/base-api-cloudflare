import { createRoute } from '@hono/zod-openapi';
import { withAuditLog, withAuth } from '../../middleware';
import { UserSchema } from '../../schemas/user.schema';
import { bearerSecurity, createRouter, errorResponses } from './openapi';

const authRouter = createRouter();

const meRoute = createRoute({
  method: 'get',
  path: '/me',
  tags: ['Auth'],
  description: 'Current user. The first call with a token of the identity provider creates the user (role user)',
  security: bearerSecurity,
  middleware: [withAuditLog('me', { metadata: { service: 'auth' } }), withAuth()],
  responses: {
    200: {
      content: { 'application/json': { schema: UserSchema } },
      description: 'Current user',
    },
    ...errorResponses(401, 502),
  },
});

authRouter.openapi(meRoute, (c) => {
  return c.json(c.get('currentUser'), 200);
});

export { authRouter };
