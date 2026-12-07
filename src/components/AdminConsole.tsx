import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  fetchAdminMyLabels,
  fetchAdminMyScatSets,
  fetchAdminUsage,
  fetchAdminUsers,
  shareAdminLabelToUser,
  shareAdminScatSetToUser,
} from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/contexts/ToastContext';
import UserDetailView from '@/components/UserDetailView';
import type {
  AdminLabelSummary,
  AdminProfile,
  AdminScatSetSummary,
  DailyUsage,
  LabelShareRecord,
  UsageStat,
} from '@/types';
import {
  Users, Activity, BarChart3, ChevronRight,
  Twitter, Calendar, Hash, Newspaper, Share2, Sparkles, Loader2, Tag, Layers,
} from 'lucide-react';

export default function AdminConsole() {
  const { user: currentAdmin } = useAuth();
  const { addToast } = useToast();
  const [users, setUsers] = useState<AdminProfile[]>([]);
  const [usageStats, setUsageStats] = useState<UsageStat[]>([]);
  const [dailyUsage, setDailyUsage] = useState<DailyUsage[]>([]);
  const [myLabels, setMyLabels] = useState<AdminLabelSummary[]>([]);
  const [myScatSets, setMyScatSets] = useState<AdminScatSetSummary[]>([]);
  const [shareHistory, setShareHistory] = useState<LabelShareRecord[]>([]);
  const [shareTab, setShareTab] = useState<'scat' | 'label'>('scat');
  const [selectedScatSetId, setSelectedScatSetId] = useState('');
  const [includeScatComments, setIncludeScatComments] = useState(true);
  const [selectedLabel, setSelectedLabel] = useState('');
  const [shareTargetUserId, setShareTargetUserId] = useState('');
  const [sharing, setSharing] = useState(false);

  const [selectedUserTarget, setSelectedUserTarget] = useState<{
    userId: string;
    tab?: 'searches' | 'scat' | 'codes' | 'codings';
    scatSetId?: string | null;
  } | null>(null);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingStats, setLoadingStats] = useState(true);
  const [loadingShares, setLoadingShares] = useState(true);

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    try {
      const data = await fetchAdminUsers();
      setUsers(data);
    } catch {
      addToast('ユーザー一覧の読み込みに失敗しました', 'error');
    }
    setLoadingUsers(false);
  }, [addToast]);

  const loadStats = useCallback(async () => {
    setLoadingStats(true);
    try {
      const data = await fetchAdminUsage();
      setUsageStats(data.summary);
      setDailyUsage(data.daily);
    } catch {
      addToast('API使用量の読み込みに失敗しました', 'error');
    }
    setLoadingStats(false);
  }, [addToast]);

  const loadMyLabels = useCallback(async () => {
    setLoadingShares(true);
    try {
      const [labelData, scatSetsData] = await Promise.all([
        fetchAdminMyLabels(),
        fetchAdminMyScatSets(),
      ]);
      setMyLabels(labelData.labels);
      setShareHistory(labelData.shares);
      setMyScatSets(scatSetsData);
      setSelectedLabel(prev => prev || labelData.labels[0]?.label_name || '');
      setSelectedScatSetId(prev => prev || scatSetsData[0]?.id || '');
    } catch {
      addToast('共有情報の読み込みに失敗しました', 'error');
    }
    setLoadingShares(false);
  }, [addToast]);

  useEffect(() => {
    loadUsers();
    loadStats();
    loadMyLabels();
  }, [loadUsers, loadStats, loadMyLabels]);

  const targetCandidates = useMemo(
    () => users.filter(u => u.id !== currentAdmin?.id),
    [users, currentAdmin?.id],
  );

  useEffect(() => {
    if (!shareTargetUserId && targetCandidates.length > 0) {
      setShareTargetUserId(targetCandidates[0].id);
    }
  }, [targetCandidates, shareTargetUserId]);

  const handleShareByLabel = async () => {
    if (!selectedLabel || !shareTargetUserId || sharing) return;
    setSharing(true);
    try {
      const record = await shareAdminLabelToUser(selectedLabel, shareTargetUserId);
      setShareHistory(prev => [record, ...prev]);
      addToast(
        `ラベル「${record.label_name}」の ${record.item_count}件を ${record.to_user_display_name || record.to_user_email} へコピー共有しました`,
        'success',
      );
    } catch (e) {
      addToast(
        e instanceof Error && e.message ? e.message : '共有に失敗しました',
        'error',
      );
    } finally {
      setSharing(false);
    }
  };

  const handleShareScatSet = async () => {
    if (!selectedScatSetId || !shareTargetUserId || sharing) return;
    setSharing(true);
    try {
      const res = await shareAdminScatSetToUser({
        source_set_id: selectedScatSetId,
        target_user_id: shareTargetUserId,
        include_comments: includeScatComments,
      });
      setShareHistory(prev => [res.share, ...prev]);
      addToast(
        `SCATセット「${res.set.title}」（${res.copied_segments_count}件）を ${res.share.to_user_display_name || res.share.to_user_email} へ共有しました`,
        'success',
      );
    } catch (e) {
      addToast(
        e instanceof Error && e.message ? e.message : 'SCAT記述セットの共有に失敗しました',
        'error',
      );
    } finally {
      setSharing(false);
    }
  };

  const selectedUser = users.find(u => u.id === selectedUserTarget?.userId);

  if (selectedUser && selectedUserTarget) {
    return (
      <UserDetailView
        user={selectedUser}
        initialTab={selectedUserTarget.tab}
        initialScatSetId={selectedUserTarget.scatSetId}
        onBack={() => setSelectedUserTarget(null)}
      />
    );
  }

  const xStats = usageStats.find(s => s.api_type === 'x_api');
  const newsStats = usageStats.find(s => s.api_type === 'news_api');

  return (
    <div className="min-h-screen bg-brand-950">
      <div className="mx-auto max-w-[1200px] px-4 py-6 space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            icon={<Users className="h-5 w-5" />}
            label="ユーザー数"
            value={users.length}
            loading={loadingUsers}
            accent="accent"
          />
          <StatCard
            icon={<Activity className="h-5 w-5" />}
            label="総API呼び出し"
            value={usageStats.reduce((s, u) => s + u.total_calls, 0)}
            loading={loadingStats}
            accent="accent"
          />
          <StatCard
            icon={<Twitter className="h-5 w-5" />}
            label="X API 呼び出し"
            value={xStats?.total_calls ?? 0}
            sub={`${xStats?.total_results ?? 0} 件取得`}
            loading={loadingStats}
            accent="blue"
          />
          <StatCard
            icon={<Newspaper className="h-5 w-5" />}
            label="ニュースAPI 呼び出し"
            value={newsStats?.total_calls ?? 0}
            sub={`${newsStats?.total_results ?? 0} 件取得`}
            loading={loadingStats}
            accent="emerald"
          />
        </div>

        <section className="card p-5">
          <h2 className="text-sm font-semibold text-white mb-4 flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-accent-400" />
            日別API使用量（直近）
          </h2>
          {loadingStats ? (
            <LoadingRows count={5} />
          ) : dailyUsage.length === 0 ? (
            <p className="text-xs text-slate-500 py-4 text-center">まだAPI使用履歴がありません</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-700/50">
                    <th className="text-left py-2 px-3 text-slate-400 font-medium">日付</th>
                    <th className="text-left py-2 px-3 text-slate-400 font-medium">API</th>
                    <th className="text-right py-2 px-3 text-slate-400 font-medium">呼び出し</th>
                    <th className="text-right py-2 px-3 text-slate-400 font-medium">取得件数</th>
                  </tr>
                </thead>
                <tbody>
                  {dailyUsage.map((d) => (
                    <tr key={`${d.day}_${d.api_type}`} className="border-b border-slate-800/50 hover:bg-brand-900/50">
                      <td className="py-2 px-3 text-slate-300 flex items-center gap-1.5">
                        <Calendar className="h-3 w-3 text-slate-500" />
                        {d.day}
                      </td>
                      <td className="py-2 px-3">
                        <ApiTypeBadge type={d.api_type} />
                      </td>
                      <td className="py-2 px-3 text-right text-slate-300">{d.calls}</td>
                      <td className="py-2 px-3 text-right text-slate-300">{d.results}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card p-5">
          <h2 className="text-sm font-semibold text-white mb-4 flex items-center gap-2">
            <Users className="h-4 w-4 text-accent-400" />
            ユーザー一覧
          </h2>
          {loadingUsers ? (
            <LoadingRows count={4} />
          ) : users.length === 0 ? (
            <p className="text-xs text-slate-500 py-4 text-center">ユーザーがいません</p>
          ) : (
            <div className="space-y-1">
              {users.map(u => (
                <button
                  key={u.id}
                  onClick={() => setSelectedUserTarget({ userId: u.id })}
                  className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-brand-800/60 transition-colors group text-left"
                >
                  {u.avatar_url ? (
                    <img src={u.avatar_url} alt="" className="h-8 w-8 rounded-full shrink-0" />
                  ) : (
                    <div className="h-8 w-8 rounded-full bg-brand-700 flex items-center justify-center text-xs font-medium text-slate-300 shrink-0">
                      {(u.display_name || u.email || '?').charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-white font-medium truncate">
                        {u.display_name || u.email}
                      </span>
                      {u.role === 'admin' && (
                        <span className="text-[10px] font-semibold bg-accent-600/20 text-accent-400 px-1.5 py-0.5 rounded">
                          管理者
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 text-xs text-slate-500 mt-0.5">
                      <span className="truncate">{u.email}</span>
                      <span className="flex items-center gap-1 shrink-0">
                        <Hash className="h-3 w-3" />
                        {new Date(u.created_at).toLocaleDateString('ja-JP')}
                      </span>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-slate-600 group-hover:text-slate-400 transition-colors shrink-0" />
                </button>
              ))}
            </div>
          )}
        </section>

        {/* 教員データのユーザー共有（SCAT記述セット／ラベル検索コピー） */}
        <section className="card p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Share2 className="h-4 w-4 text-amber-400" />
                教員データのユーザー共有（スナップショットコピー）
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                教員が準備した SCAT 記述セット（一部記入済みコーディング含む）やラベル付き記述を指定ユーザーの DB へコピーします。共有後の追記やコメントは「学生のSCATを開く」から行えます。
              </p>
            </div>
            <div className="flex border border-slate-700 rounded-lg p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setShareTab('scat')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  shareTab === 'scat' ? 'bg-accent-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Layers className="h-3.5 w-3.5" /> SCAT記述セット共有
              </button>
              <button
                type="button"
                onClick={() => setShareTab('label')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  shareTab === 'label' ? 'bg-amber-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Tag className="h-3.5 w-3.5" /> ラベル検索履歴コピー
              </button>
            </div>
          </div>

          {loadingShares ? (
            <LoadingRows count={2} />
          ) : (
            <>
              {shareTab === 'scat' ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                    <div className="md:col-span-5">
                      <label className="block text-xs text-slate-400 mb-1">
                        共有する教員の SCAT 記述セット（途中コーディング込み）
                      </label>
                      <select
                        value={selectedScatSetId}
                        onChange={e => setSelectedScatSetId(e.target.value)}
                        disabled={myScatSets.length === 0}
                        className="input-field text-xs py-2"
                      >
                        {myScatSets.length === 0 ? (
                          <option value="">教員の SCAT 記述セットがありません</option>
                        ) : (
                          myScatSets.map(s => (
                            <option key={s.id} value={s.id}>
                              {s.title}（全{s.segment_count}件 / 記入済{s.coded_count}件
                              {s.linked_label_name ? ` / ラベル:${s.linked_label_name}` : ''}）
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    <div className="md:col-span-5">
                      <label className="block text-xs text-slate-400 mb-1">共有先ユーザー</label>
                      <select
                        value={shareTargetUserId}
                        onChange={e => setShareTargetUserId(e.target.value)}
                        disabled={targetCandidates.length === 0}
                        className="input-field text-xs py-2"
                      >
                        {targetCandidates.length === 0 ? (
                          <option value="">共有先ユーザーがいません</option>
                        ) : (
                          targetCandidates.map(u => (
                            <option key={u.id} value={u.id}>
                              {u.display_name ? `${u.display_name} (${u.email})` : u.email}
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    <div className="md:col-span-2">
                      <button
                        type="button"
                        onClick={handleShareScatSet}
                        disabled={!selectedScatSetId || !shareTargetUserId || sharing}
                        className="btn-primary text-xs w-full justify-center py-2"
                      >
                        {sharing ? (
                          <><Loader2 className="h-3.5 w-3.5 animate-spin" /> 共有中...</>
                        ) : (
                          <><Share2 className="h-3.5 w-3.5" /> セット共有</>
                        )}
                      </button>
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeScatComments}
                      onChange={e => setIncludeScatComments(e.target.checked)}
                      className="accent-indigo-500"
                    />
                    元データの教員コメント・セット内コメントも引き継ぐ
                  </label>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-5">
                    <label className="block text-xs text-slate-400 mb-1">共有する教員ラベル</label>
                    <select
                      value={selectedLabel}
                      onChange={e => setSelectedLabel(e.target.value)}
                      disabled={myLabels.length === 0}
                      className="input-field text-xs py-2"
                    >
                      {myLabels.length === 0 ? (
                        <option value="">教員データのラベルがありません</option>
                      ) : (
                        myLabels.map(l => (
                          <option key={l.label_name} value={l.label_name}>
                            {l.label_name}（{l.item_count}件）
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div className="md:col-span-5">
                    <label className="block text-xs text-slate-400 mb-1">共有先ユーザー</label>
                    <select
                      value={shareTargetUserId}
                      onChange={e => setShareTargetUserId(e.target.value)}
                      disabled={targetCandidates.length === 0}
                      className="input-field text-xs py-2"
                    >
                      {targetCandidates.length === 0 ? (
                        <option value="">共有先ユーザーがいません</option>
                      ) : (
                        targetCandidates.map(u => (
                          <option key={u.id} value={u.id}>
                            {u.display_name ? `${u.display_name} (${u.email})` : u.email}
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div className="md:col-span-2">
                    <button
                      type="button"
                      onClick={handleShareByLabel}
                      disabled={!selectedLabel || !shareTargetUserId || sharing}
                      className="btn-primary text-xs w-full justify-center py-2"
                    >
                      {sharing ? (
                        <><Loader2 className="h-3.5 w-3.5 animate-spin" /> 共有中...</>
                      ) : (
                        <><Share2 className="h-3.5 w-3.5" /> コピー共有</>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {shareHistory.length > 0 && (
                <div className="pt-2 border-t border-slate-800 space-y-2">
                  <h3 className="text-xs font-medium text-slate-400">共有・追記履歴（直近）</h3>
                  <div className="space-y-1.5 max-h-60 overflow-y-auto">
                    {shareHistory.map(sh => {
                      const isScatShare =
                        sh.share_type === 'scat_set_copy' || sh.share_type === 'scat_set_append';
                      const typeLabel =
                        sh.share_type === 'scat_set_copy'
                          ? 'SCAT共有'
                          : sh.share_type === 'scat_set_append'
                            ? 'SCAT追記'
                            : '検索コピー';
                      const typeCls =
                        sh.share_type === 'scat_set_copy'
                          ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30'
                          : sh.share_type === 'scat_set_append'
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                            : 'bg-amber-500/15 text-amber-300 border-amber-500/30';

                      return (
                        <div
                          key={sh.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-brand-900/50 border border-slate-800 text-xs"
                        >
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border ${typeCls}`}>
                              {typeLabel}
                            </span>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-brand-800 text-slate-200 border border-slate-700">
                              <Tag className="h-3 w-3 text-amber-400" /> {sh.label_name}
                            </span>
                            <span className="text-slate-300 truncate">
                              → {sh.to_user_display_name || sh.to_user_email}
                            </span>
                            <span className="text-slate-500">({sh.item_count}件)</span>
                            <span className="text-slate-600 text-[11px]">
                              {new Date(sh.created_at).toLocaleString('ja-JP')}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedUserTarget({
                                userId: sh.to_user_id,
                                tab: isScatShare ? 'scat' : 'searches',
                                scatSetId: sh.target_set_id ?? null,
                              })
                            }
                            className="btn-ghost text-xs py-1 px-2 text-accent-300"
                          >
                            {isScatShare ? '学生のSCATを開く' : 'このユーザーを閲覧'}{' '}
                            <ChevronRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

function StatCard({
  icon, label, value, sub, loading, accent,
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  sub?: string;
  loading: boolean;
  accent: 'accent' | 'blue' | 'emerald';
}) {
  const accentClasses = {
    accent: 'bg-accent-600/20 text-accent-400',
    blue: 'bg-blue-600/20 text-blue-400',
    emerald: 'bg-emerald-600/20 text-emerald-400',
  };

  return (
    <div className="card p-4">
      <div className="flex items-center gap-3">
        <div className={`flex items-center justify-center w-10 h-10 rounded-lg ${accentClasses[accent]}`}>
          {icon}
        </div>
        <div>
          <p className="text-xs text-slate-400">{label}</p>
          {loading ? (
            <div className="h-6 w-16 bg-brand-800 rounded animate-pulse mt-0.5" />
          ) : (
            <>
              <p className="text-xl font-bold text-white">{value.toLocaleString()}</p>
              {sub && <p className="text-[11px] text-slate-500">{sub}</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ApiTypeBadge({ type }: { type: string }) {
  if (type === 'x_api') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium bg-blue-600/15 text-blue-400 px-2 py-0.5 rounded-full">
        <Twitter className="h-3 w-3" /> X API
      </span>
    );
  }
  if (type === 'news_api') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium bg-emerald-600/15 text-emerald-400 px-2 py-0.5 rounded-full">
        <Newspaper className="h-3 w-3" /> ニュースAPI
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium bg-indigo-600/15 text-indigo-300 px-2 py-0.5 rounded-full">
      <Sparkles className="h-3 w-3" /> Gemini API (SCAT)
    </span>
  );
}

function LoadingRows({ count }: { count: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="h-10 bg-brand-800/50 rounded animate-pulse" />
      ))}
    </div>
  );
}
