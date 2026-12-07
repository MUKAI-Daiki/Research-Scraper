/**
 * ログインを許可するメールドメインの判定。
 * サーバー側（auth.users トリガー・RLS の RESTRICTIVE ポリシー・Edge Function）でも
 * 同一条件を強制しており、ここでの判定は UX 用の早期チェックである。
 */
export const ALLOWED_EMAIL_DOMAIN = 'nua.ac.jp';

const ALLOWED_EMAIL_PATTERN = /^[^@\s]+@nua\.ac\.jp$/i;

export function isAllowedEmail(email: string | null | undefined): boolean {
  return !!email && ALLOWED_EMAIL_PATTERN.test(email);
}
