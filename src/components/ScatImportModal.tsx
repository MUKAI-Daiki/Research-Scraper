import { useState, useEffect, useCallback } from 'react';
import { X, Tag, Search as SearchIcon, Palette, Loader2, CheckSquare, Square, Download } from 'lucide-react';
import {
  fetchScatImportCandidates,
  fetchScatImportSources,
  importItemsToScatSet,
} from '@/lib/api';
import { useToast } from '@/contexts/ToastContext';
import ExpandableText from '@/components/ExpandableText';
import type { ScatImportCandidate, ScatImportSources, ScatSegment } from '@/types';

interface ScatImportModalProps {
  setId: string;
  existingSourceItemIds: Set<string>;
  onImported: (segments: ScatSegment[]) => void;
  onClose: () => void;
}

type SourceTab = 'label' | 'search' | 'code';

export default function ScatImportModal({
  setId,
  existingSourceItemIds,
  onImported,
  onClose,
}: ScatImportModalProps) {
  const { addToast } = useToast();
  const [tab, setTab] = useState<SourceTab>('label');
  const [sources, setSources] = useState<ScatImportSources | null>(null);
  const [loadingSources, setLoadingSources] = useState(true);
  const [selectedKey, setSelectedKey] = useState('');
  const [candidates, setCandidates] = useState<ScatImportCandidate[]>([]);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);

  const loadCandidates = useCallback(
    async (sourceTab: SourceTab, key: string) => {
      if (!key) {
        setCandidates([]);
        setSelectedIds(new Set());
        return;
      }
      setLoadingCandidates(true);
      try {
        const list =
          sourceTab === 'label'
            ? await fetchScatImportCandidates({ type: 'label', name: key })
            : sourceTab === 'search'
              ? await fetchScatImportCandidates({ type: 'search', id: key })
              : await fetchScatImportCandidates({ type: 'code', id: key });
        setCandidates(list);
        const autoSelect = new Set(
          list.filter((i) => !existingSourceItemIds.has(i.id)).map((i) => i.id),
        );
        setSelectedIds(autoSelect);
      } catch {
        addToast('取り込み候補の読み込みに失敗しました', 'error');
      } finally {
        setLoadingCandidates(false);
      }
    },
    [addToast, existingSourceItemIds],
  );

  useEffect(() => {
    let mounted = true;
    (async () => {
      setLoadingSources(true);
      try {
        const data = await fetchScatImportSources();
        if (!mounted) return;
        setSources(data);
        if (data.labels.length > 0) {
          setTab('label');
          setSelectedKey(data.labels[0].label_name);
        } else if (data.searches.length > 0) {
          setTab('search');
          setSelectedKey(data.searches[0].id);
        } else if (data.codes.length > 0) {
          setTab('code');
          setSelectedKey(data.codes[0].id);
        }
      } catch {
        if (mounted) addToast('取り込み元の取得に失敗しました', 'error');
      } finally {
        if (mounted) setLoadingSources(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [addToast]);

  useEffect(() => {
    if (selectedKey) {
      loadCandidates(tab, selectedKey);
    } else {
      setCandidates([]);
      setSelectedIds(new Set());
    }
  }, [tab, selectedKey, loadCandidates]);

  const handleTabChange = (nextTab: SourceTab) => {
    setTab(nextTab);
    if (!sources) {
      setSelectedKey('');
      return;
    }
    if (nextTab === 'label') {
      setSelectedKey(sources.labels[0]?.label_name ?? '');
    } else if (nextTab === 'search') {
      setSelectedKey(sources.searches[0]?.id ?? '');
    } else {
      setSelectedKey(sources.codes[0]?.id ?? '');
    }
  };

  const toggleItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (candidates.length === 0) return;
    if (selectedIds.size === candidates.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(candidates.map((c) => c.id)));
    }
  };

  const getSourceLabelText = () => {
    if (tab === 'label') return `ラベル: ${selectedKey}`;
    if (tab === 'search') {
      const s = sources?.searches.find((item) => item.id === selectedKey);
      const q = s ? (s.query_and.join(' ') || s.query_or.join(' ') || '検索結果') : '検索結果';
      return `検索: ${q}`;
    }
    const c = sources?.codes.find((item) => item.id === selectedKey);
    return c ? `コード: ${c.name}` : 'コード';
  };

  const handleImport = async () => {
    if (selectedIds.size === 0 || importing) return;
    setImporting(true);
    try {
      const orderedIds = candidates.filter((c) => selectedIds.has(c.id)).map((c) => c.id);
      const linkedLabelName = tab === 'label' ? selectedKey : undefined;
      const { segments: created, skipped_count: skipped } = await importItemsToScatSet(
        setId,
        orderedIds,
        getSourceLabelText(),
        linkedLabelName,
      );
      onImported(created);
      if (created.length === 0) {
        addToast(
          skipped > 0
            ? `選択した ${skipped} 件はすでに取り込み済みでした`
            : '取り込み可能な新規記述がありませんでした',
          'info',
        );
      } else {
        addToast(
          `${created.length}件の記述を取り込みました${skipped > 0 ? `（重複 ${skipped} 件はスキップ）` : ''}`,
          'success',
        );
      }
      onClose();
    } catch {
      addToast('記述の取り込みに失敗しました', 'error');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="card border border-slate-700 w-full max-w-3xl max-h-[85vh] flex flex-col shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700/50">
          <h3 className="text-sm font-semibold text-white">記述セットへのデータ取り込み</h3>
          <button type="button" onClick={onClose} className="btn-ghost p-1">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-4 pt-3 flex flex-wrap gap-2 border-b border-slate-700/50 pb-3">
          <button
            type="button"
            onClick={() => handleTabChange('label')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors
              ${tab === 'label' ? 'bg-amber-600/20 text-amber-300 border border-amber-500/40' : 'text-slate-400 hover:bg-brand-800'}`}
          >
            <Tag className="h-3.5 w-3.5" /> ラベル別 ({sources?.labels.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => handleTabChange('search')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors
              ${tab === 'search' ? 'bg-accent-600/20 text-accent-300 border border-accent-500/40' : 'text-slate-400 hover:bg-brand-800'}`}
          >
            <SearchIcon className="h-3.5 w-3.5" /> スクレイピング結果 ({sources?.searches.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => handleTabChange('code')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors
              ${tab === 'code' ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/40' : 'text-slate-400 hover:bg-brand-800'}`}
          >
            <Palette className="h-3.5 w-3.5" /> 質的コード ({sources?.codes.length ?? 0})
          </button>
        </div>

        <div className="p-4 flex-1 overflow-y-auto space-y-3">
          {loadingSources ? (
            <div className="flex items-center justify-center py-10 text-slate-400 text-xs gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> 取り込み元を読み込み中...
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  {tab === 'label'
                    ? '教員が付与したラベルを選択'
                    : tab === 'search'
                      ? 'スクレイピング履歴を選択'
                      : '質的コードを選択'}
                </label>
                {tab === 'label' && (
                  sources && sources.labels.length > 0 ? (
                    <select
                      value={selectedKey}
                      onChange={(e) => setSelectedKey(e.target.value)}
                      className="input-field text-xs"
                    >
                      {sources.labels.map((l) => (
                        <option key={l.label_name} value={l.label_name}>
                          {l.label_name} ({l.item_count}件)
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-xs text-slate-500 py-2">ラベルが付与された記述がありません。</p>
                  )
                )}

                {tab === 'search' && (
                  sources && sources.searches.length > 0 ? (
                    <select
                      value={selectedKey}
                      onChange={(e) => setSelectedKey(e.target.value)}
                      className="input-field text-xs"
                    >
                      {sources.searches.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.query_and.join(', ') || s.query_or.join(', ') || '(empty)'} — {new Date(s.created_at).toLocaleDateString('ja-JP')} ({s.total_results}件)
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-xs text-slate-500 py-2">スクレイピング履歴がありません。</p>
                  )
                )}

                {tab === 'code' && (
                  sources && sources.codes.length > 0 ? (
                    <select
                      value={selectedKey}
                      onChange={(e) => setSelectedKey(e.target.value)}
                      className="input-field text-xs"
                    >
                      {sources.codes.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} ({c.item_count}件)
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-xs text-slate-500 py-2">質的コードがありません。</p>
                  )
                )}
              </div>

              {loadingCandidates ? (
                <div className="flex items-center justify-center py-8 text-slate-400 text-xs gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" /> 候補を取得中...
                </div>
              ) : candidates.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={toggleAll}
                      className="btn-ghost text-xs py-1 px-2"
                    >
                      {selectedIds.size === candidates.length ? (
                        <><CheckSquare className="h-3.5 w-3.5 text-accent-400" /> すべて解除</>
                      ) : (
                        <><Square className="h-3.5 w-3.5" /> すべて選択</>
                      )}
                    </button>
                    <span className="text-xs text-slate-400">
                      {selectedIds.size} / {candidates.length} 件選択中
                    </span>
                  </div>

                  <div className="space-y-2">
                    {candidates.map((item) => {
                      const checked = selectedIds.has(item.id);
                      const alreadyImported = existingSourceItemIds.has(item.id);
                      return (
                        <div
                          key={item.id}
                          onClick={() => toggleItem(item.id)}
                          className={`p-3 rounded-lg border cursor-pointer transition-colors ${
                            checked
                              ? 'border-accent-500/50 bg-accent-600/10'
                              : 'border-slate-700/60 bg-brand-900/50 hover:border-slate-600'
                          }`}
                        >
                          <div className="flex items-start gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {}}
                              className="mt-1 accent-indigo-500"
                            />
                            <div className="flex-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-medium text-white truncate">
                                  {item.title || item.author_name || '(無題)'}
                                </span>
                                {alreadyImported && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-700 text-slate-300">
                                    取り込み済み
                                  </span>
                                )}
                                {item.labels.map((lbl) => (
                                  <span
                                    key={lbl}
                                    className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30"
                                  >
                                    {lbl}
                                  </span>
                                ))}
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
              ) : selectedKey ? (
                <p className="text-xs text-slate-500 text-center py-6">該当する記述がありません</p>
              ) : null}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-slate-700/50 bg-brand-950/60">
          <button type="button" onClick={onClose} className="btn-ghost text-xs">
            キャンセル
          </button>
          <button
            type="button"
            onClick={handleImport}
            disabled={selectedIds.size === 0 || importing}
            className="btn-primary text-xs"
          >
            {importing ? (
              <><Loader2 className="h-3.5 w-3.5 animate-spin" /> 取り込み中...</>
            ) : (
              <><Download className="h-3.5 w-3.5" /> 選択した {selectedIds.size} 件を取り込む</>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
