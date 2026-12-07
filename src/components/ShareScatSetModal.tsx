import { useState, useEffect, useMemo } from 'react';
import { X, Share2, Loader2, Users } from 'lucide-react';
import { fetchAdminUsers, shareAdminScatSetToUser } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import type { AdminProfile, LabelShareRecord, ScatSet } from '@/types';

interface ShareScatSetModalProps {
  sourceSet: ScatSet;
  segmentCount: number;
  codedCount: number;
  onShared?: (share: LabelShareRecord) => void;
  onClose: () => void;
}

export default function ShareScatSetModal({
  sourceSet,
  segmentCount,
  codedCount,
  onShared,
  onClose,
}: ShareScatSetModalProps) {
  const { user: currentAdmin } = useAuth();
  const { addToast } = useToast();

  const [users, setUsers] = useState<AdminProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [targetUserId, setTargetUserId] = useState('');
  const [titleOverride, setTitleOverride] = useState(sourceSet.title);
  const [includeComments, setIncludeComments] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const candidates = useMemo(
    () => users.filter((u) => u.id !== currentAdmin?.id),
    [users, currentAdmin?.id],
  );

  useEffect(() => {
    let mounted = true;
    (async () => {
      setLoading(true);
      try {
        const list = await fetchAdminUsers();
        if (!mounted) return;
        setUsers(list);
        const firstOther = list.find((u) => u.id !== currentAdmin?.id);
        if (firstOther) setTargetUserId(firstOther.id);
      } catch {
        if (mounted) addToast('ユーザー一覧の取得に失敗しました', 'error');
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [currentAdmin?.id, addToast]);

  const handleShare = async () => {
    if (!targetUserId || submitting) return;
    setSubmitting(true);
    try {
      const res = await shareAdminScatSetToUser({
        source_set_id: sourceSet.id,
        target_user_id: targetUserId,
        title_override: titleOverride.trim() || sourceSet.title,
        include_comments: includeComments,
      });
      addToast(
        `「${res.set.title}」（${res.copied_segments_count}セグメント）を ${res.share.to_user_display_name || res.share.to_user_email} へコピー共有しました`,
        'success',
      );
      onShared?.(res.share);
      onClose();
    } catch (e) {
      addToast(
        e instanceof Error && e.message ? e.message : 'SCAT記述セットの共有に失敗しました',
        'error',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="card border border-slate-700 w-full max-w-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700/50">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Share2 className="h-4 w-4 text-amber-400" />
            SCAT記述セットを学生へ共有（コピー）
          </h3>
          <button type="button" onClick={onClose} className="btn-ghost p-1">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="p-3 rounded-lg bg-brand-800/50 border border-slate-700/60 text-xs space-y-1">
            <p className="text-white font-medium">{sourceSet.title}</p>
            <p className="text-slate-400">
              全 {segmentCount} セグメント（うち途中・記入済み {codedCount} 件）をそのまま学生の DB へコピーします。共有後は独立したセットとして学生が追記・修正でき、教員は管理画面からコメントや追加記述を行えます。
            </p>
            {sourceSet.linked_label_name && (
              <p className="text-amber-300 text-[11px]">
                連携ラベル: {sourceSet.linked_label_name}（後から増えた記述の差分追記に対応）
              </p>
            )}
          </div>

          {loading ? (
            <div className="flex items-center justify-center py-6 text-xs text-slate-400 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> ユーザー一覧を読み込み中...
            </div>
          ) : candidates.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-4">
              共有先のユーザーが存在しません。
            </p>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1 flex items-center gap-1">
                  <Users className="h-3.5 w-3.5" /> 共有先ユーザー
                </label>
                <select
                  value={targetUserId}
                  onChange={(e) => setTargetUserId(e.target.value)}
                  className="input-field text-xs py-2"
                >
                  {candidates.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.display_name ? `${u.display_name} (${u.email})` : u.email}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  共有先での記述セット名
                </label>
                <input
                  type="text"
                  value={titleOverride}
                  onChange={(e) => setTitleOverride(e.target.value)}
                  className="input-field text-xs py-2"
                  placeholder="記述セット名"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeComments}
                  onChange={(e) => setIncludeComments(e.target.checked)}
                  className="accent-indigo-500"
                />
                元データに付けた教員コメント・セット内コメントも引き継ぐ
              </label>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-slate-700/50 bg-brand-950/60">
          <button type="button" onClick={onClose} className="btn-ghost text-xs">
            キャンセル
          </button>
          <button
            type="button"
            onClick={handleShare}
            disabled={!targetUserId || submitting}
            className="btn-primary text-xs"
          >
            {submitting ? (
              <><Loader2 className="h-3.5 w-3.5 animate-spin" /> 共有中...</>
            ) : (
              <><Share2 className="h-3.5 w-3.5" /> コピーして共有</>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
