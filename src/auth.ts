import type { FastifyReply, FastifyRequest } from 'fastify';

export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string; role: Role };
    user: { sub: string; role: Role };
  }
}

export const requireRole = (...roles: Role[]) =>
  async (req: FastifyRequest, reply: FastifyReply) => {
    await req.jwtVerify(); // 401 if missing or invalid
    if (!roles.includes(req.user.role)) {
      return reply.code(403).send({
        error: { code: 'FORBIDDEN', message: 'Not allowed for this role' },
      });
    }
  };