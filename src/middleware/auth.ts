import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';

export interface VerifiedFirebasePrincipal {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  photoUrl: string | null;
  authTimeMs: number;
  issuer: string;
  audience: string;
}

export interface AuthenticatedRequest extends Request {
  firebaseUser?: VerifiedFirebasePrincipal;
}

export type IdTokenVerifier = (idToken: string) => Promise<DecodedIdToken>;

export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return null;
  const token = trimmed.slice(7).trim();
  return token.length >= 20 ? token : null;
}

export function mapDecodedTokenToPrincipal(decoded: DecodedIdToken): VerifiedFirebasePrincipal {
  const email = (decoded.email ?? '').trim().toLowerCase();
  const displayName =
    (typeof decoded.name === 'string' && decoded.name.trim()) ||
    (email ? email.split('@')[0] : '') ||
    'Workspace User';

  return {
    uid: decoded.uid,
    email: email || `${decoded.uid}@users.local`,
    emailVerified: Boolean(decoded.email_verified),
    displayName,
    photoUrl: typeof decoded.picture === 'string' ? decoded.picture : null,
    authTimeMs: typeof decoded.auth_time === 'number' ? decoded.auth_time * 1000 : Date.now(),
    issuer: decoded.iss,
    audience: decoded.aud,
  };
}

export function createAuthMiddleware(
  verifyIdToken: IdTokenVerifier = (token) => adminAuth.verifyIdToken(token),
) {
  const verifyOptionalAuth = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      next();
      return;
    }

    const token = extractBearerToken(authHeader);
    if (!token) {
      res.status(401).json({ error: 'Invalid Authorization header format.', code: 'INVALID_AUTH_HEADER' });
      return;
    }

    try {
      const decoded = await verifyIdToken(token);
      req.firebaseUser = mapDecodedTokenToPrincipal(decoded);
      next();
    } catch {
      res.status(401).json({ error: 'Authentication token is invalid or expired. Please sign in again.', code: 'INVALID_TOKEN' });
    }
  };

  const requireAuth = async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      res.status(401).json({ error: 'Authentication required. Please sign in to continue.', code: 'AUTHENTICATION_REQUIRED' });
      return;
    }

    try {
      const decoded = await verifyIdToken(token);
      req.firebaseUser = mapDecodedTokenToPrincipal(decoded);
      next();
    } catch {
      res.status(401).json({ error: 'Authentication token is invalid or expired. Please sign in again.', code: 'INVALID_TOKEN' });
    }
  };

  return { verifyOptionalAuth, requireAuth };
}

const defaultAuthMiddleware = createAuthMiddleware();
export const verifyOptionalAuth = defaultAuthMiddleware.verifyOptionalAuth;
export const requireAuth = defaultAuthMiddleware.requireAuth;

/**
 * Validates that state-changing browser requests originate from the same host
 * (or configured APP_URL), protecting against cross-site request forgery.
 */
export function verifySameOrigin(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const origin = req.headers.origin;
  if (!origin) {
    next();
    return;
  }

  try {
    const parsedOrigin = new URL(origin);
    const requestHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim().toLowerCase();
    const allowedHosts = new Set<string>();
    if (requestHost) allowedHosts.add(requestHost);

    const appUrl = process.env['APP_URL']?.trim();
    if (appUrl) {
      try {
        allowedHosts.add(new URL(appUrl).host.toLowerCase());
      } catch {
        // Ignore malformed APP_URL
      }
    }

    const originHost = parsedOrigin.host.toLowerCase();
    const isLocalDev =
      (parsedOrigin.hostname === 'localhost' || parsedOrigin.hostname === '127.0.0.1') &&
      (requestHost.startsWith('localhost') || requestHost.startsWith('127.0.0.1'));

    if (allowedHosts.has(originHost) || isLocalDev) {
      next();
      return;
    }

    res.status(403).json({ error: 'Cross-origin state-changing request rejected.', code: 'ORIGIN_MISMATCH' });
  } catch {
    res.status(403).json({ error: 'Invalid request Origin header.', code: 'INVALID_ORIGIN' });
  }
}
