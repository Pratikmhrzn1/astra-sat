import jwt from 'jsonwebtoken';
import { settings } from '../config/env';

/**
 * Access tokens are short-lived (15 min) and sent as a bearer header. The refresh token is a random string in an
 * httpOnly cookie and is only ever stored server-side as a sha256 hash (see modules/auth).
 */
export interface AccessClaims {
  /** User id. Also exposed as `sub`. */
  id: string;
  sub: string;
  email: string;
  name: string;
  /** Always "student": this platform has no other kind of user. */
  role: string;
}

export function mintAccessToken(user: { id: string; email: string; name: string }): string {
  return jwt.sign({ sub: user.id, email: user.email, name: user.name, role: 'student' }, settings.jwt.accessSecret, {
    expiresIn: settings.jwt.accessTtl,
  });
}

export function readAccessToken(token: string): AccessClaims {
  const payload = jwt.verify(token, settings.jwt.accessSecret) as Omit<AccessClaims, 'id'>;
  return { ...payload, id: payload.sub };
}
