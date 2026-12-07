/*
# ログインドメイン制限（@nua.ac.jp）・取得件数の上限・集計ビューの権限修正

## 概要

1. **ログインドメイン制限**
   - `@nua.ac.jp` 以外のメールアドレスでの新規登録・メールアドレス変更を
     `auth.users` の BEFORE トリガーで拒否する。
   - 既存の全データテーブルに RESTRICTIVE ポリシーを追加し、JWT の `email` が
     `@nua.ac.jp` でないセッションからは一切の読み書きをできなくする
     （既存の許可ポリシーと AND 条件で評価される多層防御）。

2. **取得件数の上限（クォータ）**
   - `search_quota_events` テーブル（検索ごとの取得件数の台帳）を追加。
   - `consume_search_quota()` で、ユーザー単位の「1日あたりの取得件数」を
     日本時間（Asia/Tokyo）基準でアトミックに判定・予約する。残り枠が要求件数より
     少ない場合は残り枠の範囲で許可する。同一ユーザーの同時実行は advisory lock で直列化する。
   - `settle_search_quota()` で、実際に取得できた件数に予約を確定（減額のみ）する。
   - 関数は service_role（Edge Function）からのみ実行可能。
   - 上限値（ロール別）は Edge Function の環境変数で設定する。
     学生: 1回 20件・1日 100件 ／ 教員（admin）: 1回 40件・1日 500件（既定値）

3. **集計ビューの権限修正**
   - `api_usage_summary` / `api_usage_daily` に `security_invoker = true` を設定し、
     元テーブル `api_usage_logs` の管理者限定 RLS がビュー経由でも適用されるようにする。

## 注意
- 既存ユーザーのうち `@nua.ac.jp` 以外のアカウントは、本マイグレーション適用後に
  データへアクセスできなくなる（データ自体は削除されない）。
- 上限値は Edge Function の環境変数（STUDENT_MAX_PER_SEARCH / STUDENT_DAILY_ITEM_LIMIT /
  TEACHER_MAX_PER_SEARCH / TEACHER_DAILY_ITEM_LIMIT）で設定する。
*/

-- ============================================================
-- 1. 許可ドメイン判定関数
-- ============================================================
CREATE OR REPLACE FUNCTION public.is_allowed_email(p_email text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT coalesce(lower(p_email) ~ '^[^@[:space:]]+@nua\.ac\.jp$', false);
$$;

CREATE OR REPLACE FUNCTION public.is_allowed_user()
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT public.is_allowed_email(auth.jwt() ->> 'email');
$$;

REVOKE EXECUTE ON FUNCTION public.is_allowed_email(text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.is_allowed_user() FROM anon;
GRANT EXECUTE ON FUNCTION public.is_allowed_email(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_allowed_user() TO authenticated, service_role;

-- ============================================================
-- 2. auth.users への登録・メール変更時のドメイン検証
-- ============================================================
CREATE OR REPLACE FUNCTION public.enforce_allowed_email_domain()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_allowed_email(NEW.email) THEN
    RAISE EXCEPTION 'Sign-up is restricted to @nua.ac.jp accounts'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_allowed_email_domain_on_insert ON auth.users;
CREATE TRIGGER enforce_allowed_email_domain_on_insert
  BEFORE INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_allowed_email_domain();

DROP TRIGGER IF EXISTS enforce_allowed_email_domain_on_update ON auth.users;
CREATE TRIGGER enforce_allowed_email_domain_on_update
  BEFORE UPDATE OF email ON auth.users
  FOR EACH ROW
  WHEN (NEW.email IS DISTINCT FROM OLD.email)
  EXECUTE FUNCTION public.enforce_allowed_email_domain();

-- ============================================================
-- 3. 取得件数の上限（クォータ）台帳
-- ============================================================
CREATE TABLE IF NOT EXISTS public.search_quota_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_count integer NOT NULL DEFAULT 0 CHECK (item_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.search_quota_events ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_search_quota_events_user_created
  ON public.search_quota_events(user_id, created_at DESC);

-- 閲覧: 本人または管理者。書き込みポリシーは設けない（service_role のみ書き込み可）。
DROP POLICY IF EXISTS "select_search_quota_events" ON public.search_quota_events;
CREATE POLICY "select_search_quota_events" ON public.search_quota_events FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

/*
  取得件数の予約。
  - 本日（日本時間）の取得件数の合計に対して、残り枠の範囲で要求件数を許可する。
  - 残り枠が 0 の場合は allowed = false。
  - 戻り値: allowed, event_id, granted（許可件数）, daily_used（予約後の使用量）, daily_limit
*/
CREATE OR REPLACE FUNCTION public.consume_search_quota(
  p_user_id uuid,
  p_daily_item_limit integer,
  p_requested_items integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now_jst timestamp := now() AT TIME ZONE 'Asia/Tokyo';
  v_day_start timestamptz := date_trunc('day', v_now_jst) AT TIME ZONE 'Asia/Tokyo';
  v_used integer;
  v_granted integer;
  v_event_id uuid;
BEGIN
  IF p_user_id IS NULL OR p_daily_item_limit IS NULL OR p_requested_items IS NULL
     OR p_requested_items < 1 THEN
    RAISE EXCEPTION 'invalid arguments';
  END IF;

  -- 同一ユーザーの同時リクエストを直列化（トランザクション終了で自動解放）
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  SELECT coalesce(sum(item_count), 0)::integer
  INTO v_used
  FROM public.search_quota_events
  WHERE user_id = p_user_id
    AND created_at >= v_day_start;

  v_granted := least(p_requested_items, greatest(p_daily_item_limit - v_used, 0));

  IF v_granted < 1 THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'granted', 0,
      'daily_used', v_used,
      'daily_limit', p_daily_item_limit
    );
  END IF;

  INSERT INTO public.search_quota_events (user_id, item_count)
  VALUES (p_user_id, v_granted)
  RETURNING id INTO v_event_id;

  RETURN jsonb_build_object(
    'allowed', true,
    'event_id', v_event_id,
    'granted', v_granted,
    'daily_used', v_used + v_granted,
    'daily_limit', p_daily_item_limit
  );
END;
$$;

/*
  予約の確定。実際に取得できた件数が予約より少ない場合に減額する（増額はしない）。
*/
CREATE OR REPLACE FUNCTION public.settle_search_quota(
  p_event_id uuid,
  p_item_count integer
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.search_quota_events
  SET item_count = least(item_count, greatest(coalesce(p_item_count, 0), 0))
  WHERE id = p_event_id;
$$;

REVOKE ALL ON FUNCTION public.consume_search_quota(uuid, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_search_quota(uuid, integer, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_search_quota(uuid, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.settle_search_quota(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.settle_search_quota(uuid, integer) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_search_quota(uuid, integer) TO service_role;

-- ============================================================
-- 4. 全データテーブルへのドメイン制限 RESTRICTIVE ポリシー
-- ============================================================
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'profiles', 'searches', 'scraped_items', 'qualitative_codes',
    'item_codings', 'api_usage_logs', 'admin_labels', 'admin_comments',
    'search_quota_events'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS "restrict_to_allowed_domain" ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY "restrict_to_allowed_domain" ON public.%I AS RESTRICTIVE FOR ALL '
      'TO authenticated USING (public.is_allowed_user()) WITH CHECK (public.is_allowed_user())',
      t
    );
  END LOOP;
END $$;

-- ============================================================
-- 5. 集計ビューを呼び出し元権限で実行（RLS バイパスの解消）
-- ============================================================
ALTER VIEW public.api_usage_summary SET (security_invoker = true);
ALTER VIEW public.api_usage_daily SET (security_invoker = true);
