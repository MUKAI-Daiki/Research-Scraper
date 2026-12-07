/**
 * ログイン許可ドメインおよび管理者メールの判定ヘルパー。
 * 正規表現のメタ文字エスケープ漏れを防ぐため、ドメイン判定は文字列分割による厳密一致で行う。
 */
export function getAllowedDomain(env: Pick<Env, 'ALLOWED_EMAIL_DOMAIN'>): string {
  return (env.ALLOWED_EMAIL_DOMAIN || 'nua.ac.jp').trim().toLowerCase();
}

export function isAllowedDomainEmail(
  email: string | null | undefined,
  allowedDomain: string,
): boolean {
  if (!email) return false;
  const trimmed = email.trim().toLowerCase();
  if (!trimmed || /\s/.test(trimmed)) return false;
  const parts = trimmed.split('@');
  return parts.length === 2 && parts[0].length > 0 && parts[1] === allowedDomain.toLowerCase();
}

export function isAllowedHostedDomain(
  hd: unknown,
  allowedDomain: string,
): boolean {
  return typeof hd === 'string' && hd.trim().toLowerCase() === allowedDomain.toLowerCase();
}

export function isAdminEmail(
  email: string | null | undefined,
  adminEmailsRaw: string | undefined,
): boolean {
  if (!email || !adminEmailsRaw) return false;
  const target = email.trim().toLowerCase();
  const list = adminEmailsRaw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(target);
}
