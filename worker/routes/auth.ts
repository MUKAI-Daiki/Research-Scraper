import { Hono } from 'hono';
import type { AppEnv, UserRole } from '../appTypes';
import {
  clearOAuthStateCookie,
  clearSessionCookie,
  readOAuthStateCookie,
  SESSION_TTL_SECONDS,
  writeOAuthStateCookie,
  writeSessionCookie,
} from '../lib/cookies';
import {
  fromBase64Url,
  randomBase64Url,
  sha256Base64Url,
  sha256Hex,
  timingSafeEqualStrings,
} from '../lib/crypto';
import {
  getAllowedDomain,
  isAdminEmail,
  isAllowedDomainEmail,
  isAllowedHostedDomain,
} from '../lib/domain';
import { apiError } from '../lib/errors';
import { getLimitOptions, getRoleLimits } from '../lib/searchLimits';
import { getDailyUsed } from '../services/quota';

const FETCH_TIMEOUT_MS = 15_000;
const ALLOWED_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

interface OAuthStatePayload {
  state: string;
  nonce: string;
  codeVerifier: string;
}

interface GoogleIdTokenClaims {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  nonce?: unknown;
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
  hd?: unknown;
  name?: unknown;
  picture?: unknown;
}

function decodeJwtPayload(jwt: string): GoogleIdTokenClaims | null {
  const parts = jwt.split('.');
  if (parts.length !== 3) return null;
  try {
    const bytes = fromBase64Url(parts[1]);
    return JSON.parse(new TextDecoder().decode(bytes)) as GoogleIdTokenClaims;
  } catch {
    return null;
  }
}

export const authRoutes = new Hono<AppEnv>();

authRoutes.get('/google', async (c) => {
  if (!c.env.GOOGLE_CLIENT_ID || !c.env.APP_ORIGIN) {
    return apiError(c, 500, 'INTERNAL_ERROR', 'OAuth 設定が不足しています');
  }

  const state = randomBase64Url(32);
  const nonce = randomBase64Url(32);
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const allowedDomain = getAllowedDomain(c.env);
  const appOrigin = new URL(c.env.APP_ORIGIN).origin;

  const statePayload: OAuthStatePayload = { state, nonce, codeVerifier };
  writeOAuthStateCookie(c, JSON.stringify(statePayload));

  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', c.env.GOOGLE_CLIENT_ID);
  authUrl.searchParams.set('redirect_uri', `${appOrigin}/api/auth/google/callback`);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('nonce', nonce);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('hd', allowedDomain);
  authUrl.searchParams.set('prompt', 'select_account');

  return c.redirect(authUrl.toString(), 302);
});

authRoutes.get('/google/callback', async (c) => {
  const rawStateCookie = readOAuthStateCookie(c);
  // 検証成否にかかわらず一時 Cookie は即座に破棄する
  clearOAuthStateCookie(c);

  const oauthError = c.req.query('error');
  const code = c.req.query('code');
  const queryState = c.req.query('state');

  if (oauthError || !code || !queryState || !rawStateCookie) {
    return c.redirect('/#/?auth_error=failed', 302);
  }

  let saved: OAuthStatePayload;
  try {
    saved = JSON.parse(rawStateCookie) as OAuthStatePayload;
  } catch {
    return c.redirect('/#/?auth_error=failed', 302);
  }

  if (
    !saved.state ||
    !saved.nonce ||
    !saved.codeVerifier ||
    !(await timingSafeEqualStrings(saved.state, queryState))
  ) {
    return c.redirect('/#/?auth_error=failed', 302);
  }

  const appOrigin = new URL(c.env.APP_ORIGIN).origin;
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: c.env.GOOGLE_CLIENT_ID,
      client_secret: c.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${appOrigin}/api/auth/google/callback`,
      grant_type: 'authorization_code',
      code_verifier: saved.codeVerifier,
    }).toString(),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (!tokenRes.ok) {
    console.error(JSON.stringify({ message: 'Google token exchange failed', status: tokenRes.status }));
    return c.redirect('/#/?auth_error=failed', 302);
  }

  const tokenJson = (await tokenRes.json()) as { id_token?: string };
  if (!tokenJson.id_token) {
    return c.redirect('/#/?auth_error=failed', 302);
  }

  const claims = decodeJwtPayload(tokenJson.id_token);
  if (!claims) {
    return c.redirect('/#/?auth_error=failed', 302);
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const validClaims =
    typeof claims.iss === 'string' &&
    ALLOWED_ISSUERS.has(claims.iss) &&
    claims.aud === c.env.GOOGLE_CLIENT_ID &&
    typeof claims.exp === 'number' &&
    claims.exp > nowSec &&
    typeof claims.nonce === 'string' &&
    (await timingSafeEqualStrings(claims.nonce, saved.nonce)) &&
    typeof claims.sub === 'string' &&
    claims.sub.length > 0;

  if (!validClaims) {
    return c.redirect('/#/?auth_error=failed', 302);
  }

  const allowedDomain = getAllowedDomain(c.env);
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  const isAllowedWorkspace =
    claims.email_verified === true &&
    isAllowedHostedDomain(claims.hd, allowedDomain) &&
    isAllowedDomainEmail(email, allowedDomain);

  if (!isAllowedWorkspace) {
    return c.redirect('/#/?auth_error=domain', 302);
  }

  const googleSub = claims.sub as string;
  const displayName = typeof claims.name === 'string' ? claims.name : '';
  const avatarUrl = typeof claims.picture === 'string' ? claims.picture : '';
  const nowIso = new Date().toISOString();

  // 1. google_sub で既存プロフィール検索
  let profile = await c.env.DB.prepare(
    'SELECT id, role FROM profiles WHERE google_sub = ?1',
  )
    .bind(googleSub)
    .first<{ id: string; role: UserRole }>();

  let userId: string;

  if (profile) {
    userId = profile.id;
    await c.env.DB.prepare(
      'UPDATE profiles SET email = ?1, display_name = ?2, avatar_url = ?3, updated_at = ?4 WHERE id = ?5',
    )
      .bind(email, displayName, avatarUrl, nowIso, userId)
      .run();
  } else {
    // 2. 移行済み / 事前登録済みプロフィールをメールアドレスで照合して紐付け
    profile = await c.env.DB.prepare(
      'SELECT id, role FROM profiles WHERE lower(email) = ?1',
    )
      .bind(email)
      .first<{ id: string; role: UserRole }>();

    if (profile) {
      userId = profile.id;
      const linkRes = await c.env.DB.prepare(
        `UPDATE profiles
         SET google_sub = ?1, display_name = ?2, avatar_url = ?3, updated_at = ?4
         WHERE id = ?5 AND google_sub IS NULL`,
      )
        .bind(googleSub, displayName, avatarUrl, nowIso, userId)
        .run();

      if (linkRes.meta.changes !== 1) {
        return c.redirect('/#/?auth_error=failed', 302);
      }
    } else {
      // 3. 新規ユーザー作成
      userId = crypto.randomUUID();
      const role: UserRole = isAdminEmail(email, c.env.ADMIN_EMAILS) ? 'admin' : 'user';
      await c.env.DB.prepare(
        `INSERT INTO profiles (id, google_sub, email, display_name, avatar_url, role, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`,
      )
        .bind(userId, googleSub, email, displayName, avatarUrl, role, nowIso)
        .run();
    }
  }

  // セッション発行
  const rawToken = randomBase64Url(32);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();

  await c.env.DB.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?1, ?2, ?3, ?4)',
  )
    .bind(tokenHash, userId, expiresAt, nowIso)
    .run();

  writeSessionCookie(c, rawToken);
  return c.redirect('/#/', 302);
});

authRoutes.get('/me', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.json({ user: null, limits: null });
  }

  const roleLimits = getRoleLimits(user.role, c.env);
  const dailyUsed = await getDailyUsed(c.env.DB, user.id);

  return c.json({
    user,
    limits: {
      max_per_search: roleLimits.maxPerSearch,
      daily_limit: roleLimits.dailyItemLimit,
      daily_used: dailyUsed,
      options: getLimitOptions(roleLimits.maxPerSearch),
    },
  });
});

authRoutes.post('/logout', async (c) => {
  const tokenHash = c.get('sessionTokenHash');
  if (tokenHash) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(tokenHash).run();
  }
  clearSessionCookie(c);
  return c.json({ ok: true });
});
