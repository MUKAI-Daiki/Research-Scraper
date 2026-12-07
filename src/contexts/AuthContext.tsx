import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react';
import { ApiError, fetchMe, logoutApi } from '@/lib/api';
import { ALLOWED_EMAIL_DOMAIN, isAllowedEmail } from '@/lib/authDomain';
import type { AuthUser, UserRole, UserSearchLimits } from '@/types';

const DOMAIN_ERROR_MESSAGE =
  `本サービスは @${ALLOWED_EMAIL_DOMAIN} のGoogleアカウント（Google Workspace）でのみ利用できます。大学のアカウントでサインインしてください。`;

const GENERIC_AUTH_ERROR_MESSAGE =
  'サインインに失敗しました。しばらくしてからもう一度お試しください。';

interface AuthState {
  user: AuthUser | null;
  loading: boolean;
  role: UserRole;
  isAdmin: boolean;
  limits: UserSearchLimits | null;
  authError: string;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  updateDailyUsed: (dailyUsed: number) => void;
}

const AuthContext = createContext<AuthState | undefined>(undefined);

/**
 * OAuth コールバックから返された認証エラーを URL ハッシュから読み取り、URL を元に戻す。
 */
function consumeOAuthErrorFromUrl(): string {
  const rawHash = window.location.hash;
  const qIndex = rawHash.indexOf('?');
  if (qIndex < 0) return '';

  const params = new URLSearchParams(rawHash.slice(qIndex + 1));
  const code = params.get('auth_error');
  if (!code) return '';

  window.history.replaceState(null, '', `${window.location.pathname}#/`);
  return code === 'domain' ? DOMAIN_ERROR_MESSAGE : GENERIC_AUTH_ERROR_MESSAGE;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [limits, setLimits] = useState<UserSearchLimits | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    const urlError = consumeOAuthErrorFromUrl();
    if (urlError) setAuthError(urlError);

    let cancelled = false;
    (async () => {
      try {
        const data = await fetchMe();
        if (cancelled) return;

        if (data.user && !isAllowedEmail(data.user.email)) {
          setAuthError(DOMAIN_ERROR_MESSAGE);
          setUser(null);
          setLimits(null);
          await logoutApi().catch(() => {});
          return;
        }

        setUser(data.user);
        setLimits(data.limits);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.code === 'DOMAIN_NOT_ALLOWED') {
          setAuthError(DOMAIN_ERROR_MESSAGE);
        }
        setUser(null);
        setLimits(null);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthError('');
    window.location.assign('/api/auth/google');
  }, []);

  const signOut = useCallback(async () => {
    await logoutApi();
    setUser(null);
    setLimits(null);
  }, []);

  const updateDailyUsed = useCallback((dailyUsed: number) => {
    setLimits((prev) => (prev ? { ...prev, daily_used: dailyUsed } : prev));
  }, []);

  const role: UserRole = user?.role ?? 'user';

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        role,
        isAdmin: role === 'admin',
        limits,
        authError,
        signInWithGoogle,
        signOut,
        updateDailyUsed,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
