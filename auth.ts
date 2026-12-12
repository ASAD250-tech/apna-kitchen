import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getServerConfig } from '../config/env.ts';

export interface AuthenticatedRequest extends Request {
  user?: {
    uid: string;
    email?: string;
    emailVerified: boolean;
    isDemo?: boolean;
  };
}

function ensureFirebaseAdmin() {
  const { firebaseProjectId } = getServerConfig();
  if (!firebaseProjectId) {
    return null;
  }
  const app = getApps().length
    ? getApp()
    : initializeApp({ projectId: firebaseProjectId });
  return getAuth(app);
}

/**
 * Verifies Firebase ID tokens on protected API endpoints.
 * Uses verifyIdToken(token) without IAM dependency so it works reliably
 * across both Starter Tier and User-Owned GCP/Firebase projects.
 */
export async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Authentication required. Missing Bearer ID token.',
      code: 'AUTH_MISSING_TOKEN',
    });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({
      error: 'Authentication required. Empty Bearer token.',
      code: 'AUTH_EMPTY_TOKEN',
    });
    return;
  }

  const adminAuth = ensureFirebaseAdmin();
  if (!adminAuth) {
    res.status(503).json({
      error: 'Firebase project configuration is not initialized on the server.',
      code: 'FIREBASE_NOT_CONFIGURED',
    });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = {
      uid: decoded.uid,
      email: decoded.email,
      emailVerified: Boolean(decoded.email_verified),
    };
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid token';
    res.status(401).json({
      error: `Invalid or expired Firebase authentication token: ${message}`,
      code: 'AUTH_INVALID_TOKEN',
    });
  }
}

/**
 * Optional auth middleware for public/demo endpoints that inspect user identity if present
 * or explicitly permit sandbox demo mode requests marked with x-demo-mode: true.
 */
export async function optionalFirebaseOrDemo(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const isDemoHeader = req.headers['x-demo-mode'] === 'true';
  const authHeader = req.headers.authorization;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    return requireFirebaseAuth(req, res, next);
  }

  if (isDemoHeader) {
    req.user = {
      uid: 'demo-household',
      email: 'demo@carttokitchen.local',
      emailVerified: true,
      isDemo: true,
    };
    next();
    return;
  }

  res.status(401).json({
    error: 'Please sign in with Firebase or switch to Demo Mode to run AI orchestration.',
    code: 'AUTH_OR_DEMO_REQUIRED',
  });
}
