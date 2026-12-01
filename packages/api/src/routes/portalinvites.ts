/**
 * Inviting existing customers online (Everton, 30 Nov 2026).
 * Service: services/portalinvites.ts. Admin only.
 */

import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/index.ts';
import type { Actor } from '../services/core.ts';
import type { Session } from '../lib/auth.ts';
import * as invites from '../services/portalinvites.ts';

type Guard = (...roles: Session['role'][]) => (req: never, reply: never) => Promise<void>;

export function registerPortalInviteRoutes(
  app: FastifyInstance,
  db: Db,
  h: { allow: Guard; actorOf: (req: { session?: Session }) => Actor },
) {
  const admin = { preHandler: h.allow('admin') as never };

  app.get('/api/portal-invites', admin, async (req) => invites.inviteBoard(db, h.actorOf(req as never)));

  app.post('/api/portal-invites', admin, async (req) => {
    const b = (req.body ?? {}) as { customerIds?: string[]; sendAt?: string };
    return invites.scheduleInvites(db, h.actorOf(req as never), b.customerIds ?? [], String(b.sendAt ?? ''));
  });

  app.post('/api/portal-invites/cancel', admin, async (req) => {
    const b = (req.body ?? {}) as { inviteIds?: string[] };
    return { cancelled: await invites.cancelInvites(db, h.actorOf(req as never), b.inviteIds ?? []) };
  });

  app.get('/api/portal-invites/preview/:customerId', admin, async (req, reply) => {
    const { customerId } = req.params as { customerId: string };
    const html = await invites.previewInvite(db, h.actorOf(req as never), customerId);
    return reply.type('text/html; charset=utf-8').send(html);
  });
}
