import { useState, useEffect, useCallback } from 'react';
import {
  X, Tag, Layers, Plus, Loader2, CheckSquare, Square, MessageSquare,
} from 'lucide-react';
import {
  appendToStudentScatSet,
  fetchAdminMyLabelItems,
  fetchAdminMyLabels,
  fetchAdminMyScatSets,
} from '@/lib/api';
import { useToast } from '@/contexts/ToastContext';
import ExpandableText from '@/components/ExpandableText';
import type {
  AdminLabelItemCandidate,
  AdminLabelSummary,
  AdminScatSetSummary,
  ScatSegment,
  ScatSet,
} from '@/types';

interface AdminScatAppendModalProps {
  targetUserId: string;
  targetSet: ScatSet;
  onAppended: (segments: ScatSegment[], skippedCount: number) => void;
  onClose: () => void;
}

type AppendTab = 'label' | 'scat_set' | 'manual';

export default function AdminScatAppendModal({
  targetUserId,
  targetSet,
  onAppended,
  onClose,
}: AdminScatAppendModalProps) {
  const { addToast } = useToast();

  const [tab, setTab] = useState<AppendTab>('label');
  const [labels, setLabels] = useState<AdminLabelSummary[]>([]);
  const [mySets, setMySets] = useState<AdminScatSetSummary[]>([]);
  const [loadingSources, setLoadingSources] = useState(true);

  // タブ1: 教員ラベルから追記
  const [selectedLabel, setSelectedLabel] = useState('');
  const [labelItems, setLabelItems] = useState<AdminLabelItemCandidate[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [includeItemComments, setIncludeItemComments] = useState(true);

  // タブ2: 教員SCATセットから差分追記
  const [selectedSourceSetId, setSelectedSourceSetId] = useState('');
  const [includeSetComments, setIncludeSetComments] = useState(true);

  // タブ3: 手動追加
  const [manualLabel, setManualLabel] = useState(
    targetSet.linked_label_name ? `ラベル: ${targetSet.linked_label_name}` : '教員追加',
  );
  const [manualTitle, setManualTitle] = useState('');
  const [manualAuthor, setManualAuthor] = useState('');
  const [manualText, setManualText] = useState('');
  const [manualStep1, setManualStep1] = useState('');
  const [manualStep2, setManualStep2] = useState('');

  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      setLoadingSources(true);
      try {
        const [labelRes, setsRes] = await Promise.all([
          fetchAdminMyLabels(),
          fetchAdminMyScatSets(),
        ]);
        if (!mounted) return;
        setLabels(labelRes.labels);
        setMySets(setsRes);

        const defaultLabel =
          (targetSet.linked_label_name &&
            labelRes.labels.some((l) => l.label_name === targetSet.linked_label_name) &&
            targetSet.linked_label_name) ||
          labelRes.labels[0]?.label_name ||
          '';
        setSelectedLabel(defaultLabel);

        const defaultSetId =
          (targetSet.source_set_id &&
            setsRes.some((s) => s.id === targetSet.source_set_id) &&
            targetSet.source_set_id) ||
          setsRes[0]?.id ||
          '';
        setSelectedSourceSetId(defaultSetId);
      } catch {
        if (mounted) addToast('教員側のラベル・セット情報の読み込みに失敗しました', 'error');
      } finally {
        if (mounted) setLoadingSources(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [targetSet.linked_label_name, targetSet.source_set_id, addToast]);

  const loadLabelItems = useCallback(
    async (labelName: string) => {
      if (!labelName) {
        setLabelItems([]);
        setSelectedItemIds(new Set());
        return;
      }
      setLoadingItems(true);
      try {
        const list = await fetchAdminMyLabelItems(labelName, targetSet.id);
        setLabelItems(list);
        // 未追加の新規記述だけ自動選択（重複を自動除外）
        setSelectedItemIds(new Set(list.filter((i) => !i.already_in_set).map((i) => i.id)));
      } catch {
        addToast('ラベル別記述の読み込みに失敗しました', 'error');
      } finally {
        setLoadingItems(false);
      }
    },
    [targetSet.id, addToast],
  );

  useEffect(() => {
    if (tab === 'label' && selectedLabel) {
      loadLabelItems(selectedLabel);
    }
  }, [tab, selectedLabel, loadLabelItems]);

  const selectableItems = labelItems.filter((i) => !i.already_in_set);

  const toggleItem = (id: string) => {
    setSelectedItemIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllNew = () => {
    if (selectableItems.length === 0) return;
    if (selectedItemIds.size === selectableItems.length) {
      setSelectedItemIds(new Set());
    } else {
      setSelectedItemIds(new Set(selectableItems.map((i) => i.id)));
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      let res: { segments: ScatSegment[]; skipped_count: number };
      if (tab === 'label') {
        if (!selectedLabel || selectedItemIds.size === 0) return;
        const orderedIds = labelItems
          .filter((i) => !i.already_in_set && selectedItemIds.has(i.id))
          .map((i) => i.id);
        res = await appendToStudentScatSet(targetUserId, targetSet.id, {
          mode: 'label',
          label_name: selectedLabel,
          item_ids: orderedIds,
          include_item_comments: includeItemComments,
          ...(targetSet.source_set_id ? { copy_coding_from_set_id: targetSet.source_set_id } : {}),
        });
      } else if (tab === 'scat_set') {
        if (!selectedSourceSetId) return;
        res = await appendToStudentScatSet(targetUserId, targetSet.id, {
          mode: 'scat_set',
          source_set_id: selectedSourceSetId,
          include_comments: includeSetComments,
        });
      } else {
        if (!manualText.trim()) return;
        res = await appendToStudentScatSet(targetUserId, targetSet.id, {
          mode: 'manual',
          source_label: manualLabel.trim() || '教員追加',
          source_title: manualTitle.trim(),
          source_author: manualAuthor.trim(),
          text_content: manualText.trim(),
          step1_notable_words: manualStep1.trim(),
          step2_paraphrase: manualStep2.trim(),
        });
      }

      if (res.segments.length === 0) {
        addToast(
          res.skipped_count > 0
            ? `対象 ${res.skipped_count} 件はすべて追加済みのため新規追加はありませんでした`
            : '追加できる新規記述がありませんでした',
          'info',
        );
      } else {
        addToast(
          `${res.segments.length} 件の記述をセット末尾に追加しました${res.skipped_count > 0 ? `（既存 ${res.skipped_count} 件はスキップ）` : ''}`,
          'success',
        );
        onAppended(res.segments, res.skipped_count);
        onClose();
      }
    } catch (e) {
      addToast(
        e instanceof Error && e.message ? e.message : '記述の追加に失敗しました',
        'error',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const canSubmit =
    !submitting &&
    (tab === 'label'
      ? Boolean(selectedLabel) && selectedItemIds.size > 0
      : tab === 'scat_set'
        ? Boolean(selectedSourceSetId)
        : manualText.trim().length > 0);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="card border border-slate-700 w-full max-w-3xl max-h-[86vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700/50">
          <div>
            <h3 className="text-sm font-semibold text-white">
              学生の記述セット「{targetSet.title}」へ記述を追加
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              既存のセグメントや学生のコーディング内容は保持され、新規の記述だけが末尾に追加されます。
            </p>
          </div>
          <button type="button" onClick={onClose} className="btn-ghost p-1">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-4 pt-3 pb-3 flex flex-wrap gap-2 border-b border-slate-700/50">
          <button
            type="button"
            onClick={() => setTab('label')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              tab === 'label'
                ? 'bg-amber-600/20 text-amber-300 border border-amber-500/40'
                : 'text-slate-400 hover:bg-brand-800'
            }`}
          >
            <Tag className="h-3.5 w-3.5" /> 教員ラベルから追記 ({labels.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('scat_set')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              tab === 'scat_set'
                ? 'bg-accent-600/20 text-accent-300 border border-accent-500/40'
                : 'text-slate-400 hover:bg-brand-800'
            }`}
          >
            <Layers className="h-3.5 w-3.5" /> 教員SCATセットから差分追記 ({mySets.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('manual')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              tab === 'manual'
                ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40'
                : 'text-slate-400 hover:bg-brand-800'
            }`}
          >
            <Plus className="h-3.5 w-3.5" /> 手動で1件追加
          </button>
        </div>

        <div className="p-4 flex-1 overflow-y-auto space-y-3">
          {loadingSources ? (
            <div className="flex items-center justify-center py-10 text-xs text-slate-400 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> 読み込み中...
            </div>
          ) : tab === 'label' ? (
            <>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  教員がラベル付けした記述群を選択
                </label>
                {labels.length === 0 ? (
                  <p className="text-xs text-slate-500 py-2">
                    教員データに付与されたラベルがありません。研究ツールで記述にラベルを付けてください。
                  </p>
                ) : (
                  <select
                    value={selectedLabel}
                    onChange={(e) => setSelectedLabel(e.target.value)}
                    className="input-field text-xs py-2"
                  >
                    {labels.map((l) => (
                      <option key={l.label_name} value={l.label_name}>
                        {l.label_name}（全 {l.item_count} 件）
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeItemComments}
                  onChange={(e) => setIncludeItemComments(e.target.checked)}
                  className="accent-indigo-500"
                />
                元データに付けた教員コメントも一緒に追加する
              </label>

              {loadingItems ? (
                <div className="flex items-center justify-center py-8 text-xs text-slate-400 gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> 候補を取得中...
                </div>
              ) : labelItems.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <button
                      type="button"
                      onClick={toggleAllNew}
                      disabled={selectableItems.length === 0}
                      className="btn-ghost text-xs py-1 px-2 disabled:opacity-40"
                    >
                      {selectableItems.length > 0 && selectedItemIds.size === selectableItems.length ? (
                        <><CheckSquare className="h-3.5 w-3.5 text-accent-400" /> 新規分をすべて解除</>
                      ) : (
                        <><Square className="h-3.5 w-3.5" /> 新規分をすべて選択</>
                      )}
                    </button>
                    <span className="text-slate-400">
                      新規 {selectableItems.length} 件中 {selectedItemIds.size} 件選択 / 追加済み{' '}
                      {labelItems.length - selectableItems.length} 件
                    </span>
                  </div>

                  <div className="space-y-2">
                    {labelItems.map((item) => {
                      const disabled = item.already_in_set;
                      const checked = !disabled && selectedItemIds.has(item.id);
                      return (
                        <div
                          key={item.id}
                          onClick={() => { if (!disabled) toggleItem(item.id); }}
                          className={`p-3 rounded-lg border transition-colors ${
                            disabled
                              ? 'border-slate-800 bg-brand-950/40 opacity-55 cursor-not-allowed'
                              : checked
                                ? 'border-accent-500/50 bg-accent-600/10 cursor-pointer'
                                : 'border-slate-700/60 bg-brand-900/50 hover:border-slate-600 cursor-pointer'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={disabled}
                              onChange={() => {}}
                              className="mt-1 accent-indigo-500"
                            />
                            <div className="flex-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-medium text-white truncate">
                                  {item.title || item.author_name || '(無題)'}
                                </span>
                                {disabled && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                    追加済み
                                  </span>
                                )}
                                {item.comment_count > 0 && (
                                  <span className="text-[10px] inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                                    <MessageSquare className="h-2.5 w-2.5" /> コメント {item.comment_count}
                                  </span>
                                )}
                              </div>
                              <div className="mt-1">
                                <ExpandableText text={item.content} clampLines={2} />
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : selectedLabel ? (
                <p className="text-xs text-slate-500 text-center py-6">該当する記述がありません</p>
              ) : null}
            </>
          ) : tab === 'scat_set' ? (
            <div className="space-y-3">
              <p className="text-xs text-slate-400">
                教員側の SCAT 記述セットに新しく追加したセグメント（一部コーディング済みを含む）のうち、学生のこのセットに未登録のものだけを差分追記します。
              </p>
              {mySets.length === 0 ? (
                <p className="text-xs text-slate-500 py-2">教員の SCAT 記述セットがありません。</p>
              ) : (
                <select
                  value={selectedSourceSetId}
                  onChange={(e) => setSelectedSourceSetId(e.target.value)}
                  className="input-field text-xs py-2"
                >
                  {mySets.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}（全 {s.segment_count} 件 / 記入済 {s.coded_count} 件）
                    </option>
                  ))}
                </select>
              )}
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeSetComments}
                  onChange={(e) => setIncludeSetComments(e.target.checked)}
                  className="accent-indigo-500"
                />
                教員セット内のコメントも引き継ぐ
              </label>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={manualLabel}
                  onChange={(e) => setManualLabel(e.target.value)}
                  placeholder="ラベル表記（例: 課題事例A）"
                  className="input-field text-xs py-1.5"
                />
                <input
                  type="text"
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="タイトル（任意）"
                  className="input-field text-xs py-1.5"
                />
                <input
                  type="text"
                  value={manualAuthor}
                  onChange={(e) => setManualAuthor(e.target.value)}
                  placeholder="投稿者・出典（任意）"
                  className="input-field text-xs py-1.5"
                />
              </div>
              <textarea
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                rows={4}
                placeholder="学生の記述セットに追加するテクスト本文（必須）..."
                className="input-field text-xs py-2"
              />
              <input
                type="text"
                value={manualStep1}
                onChange={(e) => setManualStep1(e.target.value)}
                placeholder="〈1〉注目すべき語句（初期記入・任意）"
                className="input-field text-xs py-1.5"
              />
              <input
                type="text"
                value={manualStep2}
                onChange={(e) => setManualStep2(e.target.value)}
                placeholder="〈2〉語句の言いかえ（初期記入・任意）"
                className="input-field text-xs py-1.5"
              />
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-slate-700/50 bg-brand-950/60">
          <button type="button" onClick={onClose} className="btn-ghost text-xs">
            キャンセル
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!canSubmit}
            className="btn-primary text-xs"
          >
            {submitting ? (
              <><Loader2 className="h-3.5 w-3.5 animate-spin" /> 追加中...</>
            ) : tab === 'label' ? (
              <><Plus className="h-3.5 w-3.5" /> 選択した {selectedItemIds.size} 件を追加</>
            ) : tab === 'scat_set' ? (
              <><Plus className="h-3.5 w-3.5" /> 未登録セグメントを差分追加</>
            ) : (
              <><Plus className="h-3.5 w-3.5" /> セグメントを追加</>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
