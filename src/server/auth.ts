import { SignJWT, createRemoteJWKSet, jwtVerify } from 'jose';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

const rawSecret = process.env.JWT_SECRET || 'kuispro-local-dev-jwt-secret-key-2026';
const secret = new TextEncoder().encode(rawSecret);

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);
const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
const ADMIN_EMAIL = 'avaelisabeth20@gmail.com';

export interface ParticipantTokenPayload {
  participantId: string;
  loginId: string;
  name: string;
  quizId: string;
  sessionVersion: number;
  role: 'participant';
}

export async function signParticipantToken(payload: Omit<ParticipantTokenPayload, 'role'>): Promise<string> {
  return new SignJWT({ ...payload, role: 'participant' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('8h')
    .sign(secret);
}

export async function verifyParticipantToken(token: string): Promise<ParticipantTokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, secret);
    if (payload.role !== 'participant' || typeof payload.participantId !== 'string') {
      return null;
    }
    return {
      participantId: payload.participantId,
      loginId: String(payload.loginId || ''),
      name: String(payload.name || ''),
      quizId: String(payload.quizId || ''),
      sessionVersion: Number(payload.sessionVersion || 1),
      role: 'participant',
    };
  } catch {
    return null;
  }
}

export async function signAdminToken(username: string): Promise<string> {
  return new SignJWT({ username, role: 'admin' })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(secret);
}

export async function verifyAdminToken(token: string): Promise<{ username: string; role: 'admin' } | null> {
  try {
    const { payload } = await jwtVerify(token, secret);
    if (payload.role === 'admin') {
      return {
        username: String(payload.username || 'admin'),
        role: 'admin',
      };
    }
  } catch {
    // Fallback to Firebase ID Token verification
  }

  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      audience: FIREBASE_PROJECT_ID,
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
    });
    const email = String(payload.email || '').trim().toLowerCase();
    const verified = payload.email_verified === true;
    if (verified && email === ADMIN_EMAIL) {
      return { username: email, role: 'admin' };
    }
  } catch {
    return null;
  }

  return null;
}
