import { auth } from './firebase.ts';

const ADMIN_TOKEN_KEY = 'kuispro_admin_token';
const QUIZ_TOKEN_KEY = 'kuispro_quiz_token';

export function setAdminSessionToken(token: string) {
  try {
    sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
  } catch {
    // ignore storage errors
  }
}

export function getAdminSessionToken(): string | null {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function clearAdminSessionToken() {
  try {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    // ignore
  }
}

export function setQuizSessionToken(token: string) {
  try {
    sessionStorage.setItem(QUIZ_TOKEN_KEY, token);
  } catch {
    // ignore
  }
}

export function getQuizSessionToken(): string | null {
  try {
    return sessionStorage.getItem(QUIZ_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function clearQuizSessionToken() {
  try {
    sessionStorage.removeItem(QUIZ_TOKEN_KEY);
  } catch {
    // ignore
  }
}

export async function adminFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const token = getAdminSessionToken();
  const headers = new Headers(init.headers);
  if (!headers.has('Authorization')) {
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    } else if (auth.currentUser) {
      try {
        const fbToken = await auth.currentUser.getIdToken();
        if (fbToken) {
          headers.set('Authorization', `Bearer ${fbToken}`);
        }
      } catch {
        // ignore token fetch error
      }
    }
  }
  return fetch(input, {
    ...init,
    credentials: 'include',
    headers,
  });
}

export function quizFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const token = getQuizSessionToken();
  const headers = new Headers(init.headers);
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(input, {
    ...init,
    credentials: 'include',
    headers,
  });
}
