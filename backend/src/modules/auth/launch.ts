import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { settings } from '../../core/config/env';
import { notAuthenticated } from '../../core/errors';

// What astra-meta puts in the token it signs when a student opens SAT (see astra-meta modules/launch)
const claimsSchema = z.object({
  sub: z.string().uuid(),
  jti: z.string().min(8),
  exp: z.number(),
  name: z.string().min(1),
  email: z.string().min(3),
  ends: z.string().nullable().optional(),
  org: z.object({
    id: z.string().uuid(),
    slug: z.string().min(1),
    name: z.string().min(1),
    logoUrl: z.string().nullable(),
  }),
});
export type LaunchClaims = z.infer<typeof claimsSchema>;

/** Checks the signature, the audience and the expiry. A forged, expired or other platform's token is refused. */
export function verifyLaunchToken(token: string): LaunchClaims {
  try {
    const payload = jwt.verify(token, settings.meta.publicKey, {
      algorithms: ['RS256'],
      audience: 'sat',
      issuer: 'astra-meta',
    });
    return claimsSchema.parse(payload);
  } catch {
    throw notAuthenticated('This link is not valid or has expired. Open SAT again from Astra.');
  }
}
