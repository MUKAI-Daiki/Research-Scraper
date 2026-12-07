import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppEnv } from '../appTypes';

export const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14日
export const SESSION_REFRESH_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000; // 残7日未満で延長
export const OAUTH_STATE_TTL_SECONDS = 10 * 60; // 10分

export function isHttpsOrigin(origin: string): boolean {
  return origin.trim().toLowerCase().startsWith('https://');
}

export function getSessionCookieName(isSecure: boolean): string {
  return isSecure ? '__Host-session' : 'session';
}

export function getOAuthStateCookieName(isSecure: boolean): string {
  return isSecure ? '__Host-oauth_state' : 'oauth_state';
}

export function readSessionCookie(c: Context<AppEnv>): string | undefined {
  const secure = isHttpsOrigin(c.env.APP_ORIGIN);
  return getCookie(c, getSessionCookieName(secure));
}

export function writeSessionCookie(c: Context<AppEnv>, token: string): void {
  const secure = isHttpsOrigin(c.env.APP_ORIGIN);
  setCookie(c, getSessionCookieName(secure), token, {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  const secure = isHttpsOrigin(c.env.APP_ORIGIN);
  deleteCookie(c, getSessionCookieName(secure), {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/',
  });
}

export function readOAuthStateCookie(c: Context<AppEnv>): string | undefined {
  const secure = isHttpsOrigin(c.env.APP_ORIGIN);
  return getCookie(c, getOAuthStateCookieName(secure));
}

export function writeOAuthStateCookie(c: Context<AppEnv>, payload: string): void {
  const secure = isHttpsOrigin(c.env.APP_ORIGIN);
  setCookie(c, getOAuthStateCookieName(secure), payload, {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: OAUTH_STATE_TTL_SECONDS,
  });
}

export function clearOAuthStateCookie(c: Context<AppEnv>): void {
  const secure = isHttpsOrigin(c.env.APP_ORIGIN);
  deleteCookie(c, getOAuthStateCookieName(secure), {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/',
  });
}
