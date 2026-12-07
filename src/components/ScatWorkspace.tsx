import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Plus, Layers, Trash2, Save, Loader2, Sparkles, MessageSquare, Send,
  CheckCircle2, ArrowRight, ExternalLink, Download, Table, LayoutList,
  Shield, Edit3, X, BookOpen, HelpCircle, Share2, Tag,
} from 'lucide-react';
import {
  createManualScatSegment,
  createScatComment,
  createScatSet,
  deleteScatComment,
  deleteScatSegment,
  deleteScatSet,
  fetchAdminUserScatSetDetail,
  fetchAdminUserScatSets,
  fetchScatSetDetail,
  fetchScatSets,
  generateScatAiPrototype,
  updateScatCommentStatus,
  updateScatSegment,
  updateScatSet,
} from '@/lib/api';
import { useToast } from '@/contexts/ToastContext';
import { exportScatCSV } from '@/utils/export';
import { safeExternalUrl } from '@/utils/url';
import ExpandableText from '@/components/ExpandableText';
import ScatImportModal from '@/components/ScatImportModal';
import ShareScatSetModal from '@/components/ShareScatSetModal';
import AdminScatAppendModal from '@/components/AdminScatAppendModal';
import type {
  ScatAiDraft,
  ScatComment,
  ScatCommentTarget,
  ScatSegment,
  ScatSet,
  ScatSetSummary,
  ScatStepKey,
} from '@/types';

interface ScatWorkspaceProps {
  mode: 'owner' | 'admin-review';
  targetUserId?: string;
  targetUserName?: string;
  isAdmin: boolean;
  initialSetId?: string | null;
}

interface ScatStepDefinition {
  key: ScatStepKey;
  segmentField:
    | 'step1_notable_words'
    | 'step2_paraphrase'
    | 'step3_external_concept'
    | 'step4_theme'
    | 'questions_issues';
  badge: string;
  title: string;
  description: string;
  placeholder: string;
  rows: number;
}

const SCAT_STEPS: ScatStepDefinition[] = [
  {
    key: 'step1',
    segmentField: 'step1_notable_words',
    badge: '〈1〉',
    title: 'テクスト中の注目すべき語句',
    description: '研究テーマや問いに関わる語、気になる語・疑問のある語をテクストから抽出します。',
    placeholder: '例: 〇〇という表現、△△への戸惑い、□□との対比…',
    rows: 2,
  },
  {
    key: 'step2',
    segmentField: 'step2_paraphrase',
    badge: '〈2〉',
    title: 'テクストの中の語句の言いかえ',
    description: '〈1〉で抽出した語句を、テクスト外の表現も交えて一般化・言いかえを行います。',
    placeholder: '例: 個別の事象をより一般的な概念や行動レベルで言いかえる…',
    rows: 2,
  },
  {
    key: 'step3',
    segmentField: 'step3_external_concept',
    badge: '〈3〉',
    title: '左を説明するようなテクスト外の概念',
    description: '〈2〉を説明できる概念や背景・条件・原因・結果・影響・比較・特性などを言語化します。',
    placeholder: '例: 背景にある制度的要因、心理的メカニズム、促進・阻害条件など…',
    rows: 2,
  },
  {
    key: 'step4',
    segmentField: 'step4_theme',
    badge: '〈4〉',
    title: 'テーマ・構成概念',
    description: '〈3〉や前後の文脈・コード全体を踏まえ、より高次のテーマや構成概念へと抽象化します。',
    placeholder: '例: 研究の理論的核となるテーマ・構成概念（文章・フレーズ）…',
    rows: 2,
  },
  {
    key: 'questions',
    segmentField: 'questions_issues',
    badge: '課題',
    title: '疑問・課題の記述',
    description: '分析を進める中で生じた問い、他データや先行文献で確認すべき点、追加調査の必要性などを記録します。',
    placeholder: '例: 他の年代や事例でも同様か確認する、〇〇の文献と照合する…',
    rows: 2,
  },
];

const COMMENT_TARGET_LABELS: Record<ScatCommentTarget, string> = {
  general: 'セグメント全体',
  step1: '〈1〉注目すべき語句',
  step2: '〈2〉語句の言いかえ',
  step3: '〈3〉テクスト外の概念',
  step4: '〈4〉テーマ・構成概念',
  questions: '疑問・課題',
};

type SegmentDraft = Pick<
  ScatSegment,
  | 'step1_notable_words'
  | 'step2_paraphrase'
  | 'step3_external_concept'
  | 'step4_theme'
  | 'questions_issues'
>;

function extractDraft(seg: ScatSegment): SegmentDraft {
  return {
    step1_notable_words: seg.step1_notable_words,
    step2_paraphrase: seg.step2_paraphrase,
    step3_external_concept: seg.step3_external_concept,
    step4_theme: seg.step4_theme,
    questions_issues: seg.questions_issues,
  };
}

export default function ScatWorkspace({
  mode,
  targetUserId,
  targetUserName,
  isAdmin,
  initialSetId,
}: ScatWorkspaceProps) {
  const { addToast } = useToast();

  const [sets, setSets] = useState<ScatSetSummary[]>([]);
  const [loadingSets, setLoadingSets] = useState(true);
  const [activeSetId, setActiveSetId] = useState<string | null>(initialSetId ?? null);
  const [activeSet, setActiveSet] = useState<ScatSet | null>(null);
  const [segments, setSegments] = useState<ScatSegment[]>([]);
  const [comments, setComments] = useState<ScatComment[]>([]);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'editor' | 'table'>('editor');

  // 新規セット作成フォーム
  const [showCreateSet, setShowCreateSet] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newRq, setNewRq] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newLinkedLabel, setNewLinkedLabel] = useState('');
  const [creatingSet, setCreatingSet] = useState(false);

  // セットメタ編集
  const [editingSetMeta, setEditingSetMeta] = useState(false);
  const [metaTitle, setMetaTitle] = useState('');
  const [metaRq, setMetaRq] = useState('');
  const [metaDesc, setMetaDesc] = useState('');
  const [metaLinkedLabel, setMetaLinkedLabel] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  // 取り込み・共有・教員追記・手動セグメント追加モーダル
  const [showImportModal, setShowImportModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showAdminAppendModal, setShowAdminAppendModal] = useState(false);
  const [showManualAdd, setShowManualAdd] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualAuthor, setManualAuthor] = useState('');
  const [manualText, setManualText] = useState('');
  const [addingManual, setAddingManual] = useState(false);

  // セグメント編集ドラフト
  const [draft, setDraft] = useState<SegmentDraft>({
    step1_notable_words: '',
    step2_paraphrase: '',
    step3_external_concept: '',
    step4_theme: '',
    questions_issues: '',
  });
  const [savingSegment, setSavingSegment] = useState(false);
  const [activeStepKey, setActiveStepKey] = useState<ScatStepKey>('step1');

  // AI サポート (管理者のみ)
  const [aiLoadingTarget, setAiLoadingTarget] = useState<ScatStepKey | 'all' | null>(null);
  const [aiPreview, setAiPreview] = useState<{ model: string; draft: ScatAiDraft } | null>(null);

  // コメント・提案入力（教員とユーザーの共同作業）
  const [commentTarget, setCommentTarget] = useState<ScatCommentTarget>('general');
  const [commentType, setCommentType] = useState<'comment' | 'suggestion'>('comment');
  const [commentText, setCommentText] = useState('');
  const [suggestedText, setSuggestedText] = useState('');
  const [postingComment, setPostingComment] = useState(false);

  const loadSets = useCallback(async () => {
    setLoadingSets(true);
    try {
      const list =
        mode === 'admin-review' && targetUserId
          ? await fetchAdminUserScatSets(targetUserId)
          : await fetchScatSets();
      setSets(list);
      setActiveSetId((prev) => {
        if (prev && list.some((s) => s.id === prev)) return prev;
        if (initialSetId && list.some((s) => s.id === initialSetId)) return initialSetId;
        return list[0]?.id ?? null;
      });
    } catch {
      addToast('記述セット一覧の読み込みに失敗しました', 'error');
    } finally {
      setLoadingSets(false);
    }
  }, [mode, targetUserId, initialSetId, addToast]);

  const loadSetDetail = useCallback(
    async (setId: string) => {
      setLoadingDetail(true);
      try {
        const detail =
          mode === 'admin-review' && targetUserId
            ? await fetchAdminUserScatSetDetail(targetUserId, setId)
            : await fetchScatSetDetail(setId);
        setActiveSet(detail.set);
        setSegments(detail.segments);
        setComments(detail.comments);
        setSelectedSegmentId((prev) => {
          if (prev && detail.segments.some((s) => s.id === prev)) return prev;
          return detail.segments[0]?.id ?? null;
        });
      } catch {
        addToast('記述セットの詳細読み込みに失敗しました', 'error');
      } finally {
        setLoadingDetail(false);
      }
    },
    [mode, targetUserId, addToast],
  );

  useEffect(() => {
    loadSets();
  }, [loadSets]);

  useEffect(() => {
    if (activeSetId) {
      loadSetDetail(activeSetId);
      setAiPreview(null);
    } else {
      setActiveSet(null);
      setSegments([]);
      setComments([]);
      setSelectedSegmentId(null);
    }
  }, [activeSetId, loadSetDetail]);

  const selectedSegment = useMemo(
    () => segments.find((s) => s.id === selectedSegmentId) ?? null,
    [segments, selectedSegmentId],
  );

  useEffect(() => {
    if (selectedSegment) {
      setDraft(extractDraft(selectedSegment));
    }
    setAiPreview(null);
  }, [selectedSegment]);

  const segmentComments = useMemo(
    () => comments.filter((c) => c.segment_id === selectedSegmentId),
    [comments, selectedSegmentId],
  );

  const openCommentCountBySeg = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      if (c.status === 'open') {
        map.set(c.segment_id, (map.get(c.segment_id) ?? 0) + 1);
      }
    }
    return map;
  }, [comments]);

  const existingSourceItemIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of segments) {
      if (s.source_item_id) ids.add(s.source_item_id);
      if (s.origin_item_id) ids.add(s.origin_item_id);
    }
    return ids;
  }, [segments]);

  const codedSegmentCount = useMemo(
    () =>
      segments.filter(
        (s) =>
          s.step1_notable_words.trim() !== '' ||
          s.step2_paraphrase.trim() !== '' ||
          s.step3_external_concept.trim() !== '' ||
          s.step4_theme.trim() !== '' ||
          s.questions_issues.trim() !== '',
      ).length,
    [segments],
  );

  const hasUnsavedChanges = useMemo(() => {
    if (!selectedSegment) return false;
    return (
      draft.step1_notable_words !== selectedSegment.step1_notable_words ||
      draft.step2_paraphrase !== selectedSegment.step2_paraphrase ||
      draft.step3_external_concept !== selectedSegment.step3_external_concept ||
      draft.step4_theme !== selectedSegment.step4_theme ||
      draft.questions_issues !== selectedSegment.questions_issues
    );
  }, [draft, selectedSegment]);

  const handleCreateSet = async () => {
    if (!newTitle.trim() || creatingSet) return;
    setCreatingSet(true);
    try {
      const created = await createScatSet({
        title: newTitle.trim(),
        research_question: newRq.trim(),
        description: newDesc.trim(),
        linked_label_name: newLinkedLabel.trim(),
      });
      setSets((prev) => [created, ...prev]);
      setActiveSetId(created.id);
      setNewTitle('');
      setNewRq('');
      setNewDesc('');
      setNewLinkedLabel('');
      setShowCreateSet(false);
      addToast(`記述セット「${created.title}」を作成しました`, 'success');
    } catch {
      addToast('記述セットの作成に失敗しました', 'error');
    } finally {
      setCreatingSet(false);
    }
  };

  const handleSaveSetMeta = async () => {
    if (!activeSet || !metaTitle.trim() || savingMeta) return;
    setSavingMeta(true);
    try {
      const updated = await updateScatSet(activeSet.id, {
        title: metaTitle.trim(),
        research_question: metaRq.trim(),
        description: metaDesc.trim(),
        linked_label_name: metaLinkedLabel.trim(),
      });
      setActiveSet(updated);
      setSets((prev) => prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s)));
      setEditingSetMeta(false);
      addToast('記述セットを更新しました', 'success');
    } catch {
      addToast('記述セットの更新に失敗しました', 'error');
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeleteSet = async (setId: string) => {
    if (!window.confirm('この記述セットと全セグメントを削除しますか？')) return;
    try {
      await deleteScatSet(setId);
      const remaining = sets.filter((s) => s.id !== setId);
      setSets(remaining);
      if (activeSetId === setId) {
        setActiveSetId(remaining[0]?.id ?? null);
      }
      addToast('記述セットを削除しました', 'success');
    } catch {
      addToast('記述セットの削除に失敗しました', 'error');
    }
  };

  const handleAddManualSegment = async () => {
    if (!activeSet || !manualText.trim() || addingManual) return;
    setAddingManual(true);
    try {
      const created = await createManualScatSegment(activeSet.id, {
        source_label: '手動追加',
        source_title: manualTitle.trim(),
        source_author: manualAuthor.trim(),
        text_content: manualText.trim(),
      });
      setSegments((prev) => [...prev, created]);
      setSelectedSegmentId(created.id);
      setManualTitle('');
      setManualAuthor('');
      setManualText('');
      setShowManualAdd(false);
      addToast('セグメントを追加しました', 'success');
    } catch {
      addToast('セグメントの追加に失敗しました', 'error');
    } finally {
      setAddingManual(false);
    }
  };

  const handleSaveSegment = async () => {
    if (!selectedSegment || savingSegment) return;
    setSavingSegment(true);
    try {
      const updated = await updateScatSegment(selectedSegment.id, draft);
      setSegments((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setSets((prev) =>
        prev.map((s) =>
          s.id === updated.set_id
            ? {
                ...s,
                completed_count: segments
                  .map((seg) => (seg.id === updated.id ? updated : seg))
                  .filter((seg) => seg.step4_theme.trim() !== '').length,
              }
            : s,
        ),
      );
      addToast('4ステップ・コーディングを保存しました', 'success');
    } catch {
      addToast('保存に失敗しました', 'error');
    } finally {
      setSavingSegment(false);
    }
  };

  const handleDeleteSegment = async (segId: string) => {
    if (!window.confirm('このセグメントを削除しますか？')) return;
    try {
      await deleteScatSegment(segId);
      const next = segments.filter((s) => s.id !== segId);
      setSegments(next);
      if (selectedSegmentId === segId) {
        setSelectedSegmentId(next[0]?.id ?? null);
      }
      addToast('セグメントを削除しました', 'success');
    } catch {
      addToast('セグメントの削除に失敗しました', 'error');
    }
  };

  const handleRunAiPrototype = async (target: ScatStepKey | 'all') => {
    if (!isAdmin || !selectedSegment || aiLoadingTarget) return;
    setAiLoadingTarget(target);
    try {
      const res = await generateScatAiPrototype({
        segment_id: selectedSegment.id,
        target_step: target,
        text_content: selectedSegment.text_content,
        step1_notable_words: draft.step1_notable_words,
        step2_paraphrase: draft.step2_paraphrase,
        step3_external_concept: draft.step3_external_concept,
        step4_theme: draft.step4_theme,
        questions_issues: draft.questions_issues,
        research_question: activeSet?.research_question,
      });
      setAiPreview({ model: res.model, draft: res.draft });
      addToast(`${res.model} でプロトタイプ記述を生成しました`, 'success');
    } catch (e) {
      addToast(
        e instanceof Error && e.message ? e.message : 'AIプロトタイプ生成に失敗しました',
        'error',
      );
    } finally {
      setAiLoadingTarget(null);
    }
  };

  const applyAiStepToDraft = (stepKey: ScatStepKey, text: string) => {
    const def = SCAT_STEPS.find((s) => s.key === stepKey);
    if (!def) return;
    if (mode === 'owner') {
      setDraft((prev) => ({ ...prev, [def.segmentField]: text }));
      addToast(`${def.badge}の入力欄へ反映しました（保存ボタンを押して確定してください）`, 'info');
    } else {
      setCommentTarget(stepKey);
      setCommentType('suggestion');
      setSuggestedText(text);
      if (!commentText.trim()) {
        setCommentText(`${def.badge}のプロトタイプ提案案です。参考にしてください。`);
      }
      addToast(`${def.badge}の提案欄へコピーしました`, 'info');
    }
  };

  const applyAllAiToDraft = () => {
    if (!aiPreview) return;
    setDraft((prev) => ({
      step1_notable_words: aiPreview.draft.step1 ?? prev.step1_notable_words,
      step2_paraphrase: aiPreview.draft.step2 ?? prev.step2_paraphrase,
      step3_external_concept: aiPreview.draft.step3 ?? prev.step3_external_concept,
      step4_theme: aiPreview.draft.step4 ?? prev.step4_theme,
      questions_issues: aiPreview.draft.questions ?? prev.questions_issues,
    }));
    addToast('全段階のAI案を入力欄に反映しました（保存ボタンを押して確定してください）', 'info');
  };

  const handlePostComment = async () => {
    if (!selectedSegment || !commentText.trim() || postingComment) return;
    setPostingComment(true);
    try {
      const created = await createScatComment(selectedSegment.id, {
        target_step: commentTarget,
        comment_type: isAdmin ? commentType : 'comment',
        comment_text: commentText.trim(),
        suggested_text: isAdmin && commentType === 'suggestion' ? suggestedText.trim() : '',
      });
      setComments((prev) => [...prev, created]);
      setCommentText('');
      setSuggestedText('');
      addToast(created.comment_type === 'suggestion' ? '提案を送信しました' : 'コメントを送信しました', 'success');
    } catch {
      addToast('送信に失敗しました', 'error');
    } finally {
      setPostingComment(false);
    }
  };

  const handleApplySuggestion = async (comment: ScatComment) => {
    try {
      const res = await updateScatCommentStatus(comment.id, {
        status: 'applied',
        apply_to_segment: true,
      });
      setComments((prev) => prev.map((c) => (c.id === comment.id ? { ...c, status: 'applied' } : c)));
      if (res.updated_segment) {
        setSegments((prev) =>
          prev.map((s) => (s.id === res.updated_segment!.id ? res.updated_segment! : s)),
        );
        setDraft(extractDraft(res.updated_segment));
      }
      addToast('教員の提案を該当ステップに反映しました', 'success');
    } catch {
      addToast('提案の反映に失敗しました', 'error');
    }
  };

  const handleResolveComment = async (commentId: string) => {
    try {
      await updateScatCommentStatus(commentId, { status: 'resolved' });
      setComments((prev) => prev.map((c) => (c.id === commentId ? { ...c, status: 'resolved' } : c)));
    } catch {
      addToast('ステータスの更新に失敗しました', 'error');
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    try {
      await deleteScatComment(commentId);
      setComments((prev) => prev.filter((c) => c.id !== commentId));
    } catch {
      addToast('コメントの削除に失敗しました', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {mode === 'admin-review' && (
        <div className="card border border-indigo-500/30 bg-indigo-500/5 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs text-indigo-200">
            <Shield className="h-4 w-4 text-indigo-400 shrink-0" />
            <span>
              <strong>{targetUserName}</strong> さんの SCAT コーディング過程を閲覧中です。各段階に対してコメントや修正案の提案を行えます。
            </span>
          </div>
          {isAdmin && (
            <span className="text-[11px] text-indigo-300 inline-flex items-center gap-1">
              <Sparkles className="h-3.5 w-3.5" /> 管理者AIサポート（gemini-3.5-flash-lite）有効
            </span>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* 左ペイン: 記述セット一覧 */}
        <aside className="lg:col-span-3 space-y-3">
          <div className="card border border-slate-700/50 p-3 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                <Layers className="h-3.5 w-3.5 text-accent-400" />
                記述セット一覧
              </h2>
              {mode === 'owner' && (
                <button
                  type="button"
                  onClick={() => setShowCreateSet((v) => !v)}
                  className="btn-ghost text-[11px] py-1 px-2"
                >
                  <Plus className="h-3.5 w-3.5" /> 新規セット
                </button>
              )}
            </div>

            {mode === 'owner' && showCreateSet && (
              <div className="p-2.5 rounded-lg bg-brand-800/60 border border-slate-700 space-y-2">
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="セット名（例: 課題事例分析A）"
                  className="input-field text-xs py-1.5"
                />
                <input
                  type="text"
                  value={newRq}
                  onChange={(e) => setNewRq(e.target.value)}
                  placeholder="研究テーマ・問い（任意）"
                  className="input-field text-xs py-1.5"
                />
                <input
                  type="text"
                  value={newLinkedLabel}
                  onChange={(e) => setNewLinkedLabel(e.target.value)}
                  placeholder="連携ラベル名（任意・ラベル取り込み時は自動設定）"
                  className="input-field text-xs py-1.5"
                />
                <textarea
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="メモ・対象範囲（任意）"
                  rows={2}
                  className="input-field text-xs py-1.5 resize-none"
                />
                <div className="flex gap-1.5 justify-end">
                  <button
                    type="button"
                    onClick={() => setShowCreateSet(false)}
                    className="btn-ghost text-xs py-1 px-2"
                  >
                    閉じる
                  </button>
                  <button
                    type="button"
                    onClick={handleCreateSet}
                    disabled={!newTitle.trim() || creatingSet}
                    className="btn-primary text-xs py-1 px-3"
                  >
                    {creatingSet ? <Loader2 className="h-3 w-3 animate-spin" /> : '作成'}
                  </button>
                </div>
              </div>
            )}

            {loadingSets ? (
              <div className="space-y-2">
                <div className="h-12 bg-brand-800/50 rounded animate-pulse" />
                <div className="h-12 bg-brand-800/50 rounded animate-pulse" />
              </div>
            ) : sets.length === 0 ? (
              <p className="text-xs text-slate-500 text-center py-4">
                {mode === 'owner'
                  ? '「新規セット」から記述セットを作成し、ラベルや検索結果を取り込んでください。'
                  : 'まだ SCAT 記述セットが作成されていません。'}
              </p>
            ) : (
              <div className="space-y-1.5 max-h-[360px] overflow-y-auto">
                {sets.map((s) => {
                  const isActive = s.id === activeSetId;
                  return (
                    <div
                      key={s.id}
                      onClick={() => setActiveSetId(s.id)}
                      className={`p-2.5 rounded-lg border cursor-pointer transition-colors group ${
                        isActive
                          ? 'bg-accent-600/15 border-accent-500/40 text-white'
                          : 'bg-brand-900/40 border-slate-800 hover:border-slate-700 text-slate-300'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-medium truncate">{s.title}</p>
                        {mode === 'owner' && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteSet(s.id);
                            }}
                            className="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-red-400 transition-opacity shrink-0"
                            title="セットを削除"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      {(s.shared_from_admin_id || s.linked_label_name) && (
                        <div className="flex flex-wrap items-center gap-1 mt-1">
                          {s.shared_from_admin_id && (
                            <span className="text-[9px] px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                              教員共有
                            </span>
                          )}
                          {s.linked_label_name && (
                            <span className="text-[9px] inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 truncate max-w-[140px]">
                              <Tag className="h-2.5 w-2.5 shrink-0" />
                              {s.linked_label_name}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="flex items-center gap-2 mt-1 text-[10px] text-slate-500">
                        <span>{s.completed_count ?? 0} / {s.segment_count ?? 0} 完了</span>
                        {(s.open_comment_count ?? 0) > 0 && (
                          <span className="text-amber-400">・未対応コメント {s.open_comment_count}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* セグメント一覧 */}
          {activeSet && (
            <div className="card border border-slate-700/50 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-300">
                  セグメント ({segments.length}件)
                </h3>
                {mode === 'owner' ? (
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => setShowManualAdd((v) => !v)}
                      className="btn-ghost text-[11px] py-1 px-1.5"
                      title="手動でテクストを追加"
                    >
                      <Plus className="h-3.5 w-3.5" /> 手動
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowImportModal(true)}
                      className="btn-primary text-[11px] py-1 px-2"
                    >
                      取り込む
                    </button>
                  </div>
                ) : isAdmin && targetUserId ? (
                  <button
                    type="button"
                    onClick={() => setShowAdminAppendModal(true)}
                    className="btn-primary text-[11px] py-1 px-2"
                  >
                    <Plus className="h-3.5 w-3.5" /> 記述を追加
                  </button>
                ) : null}
              </div>

              {mode === 'owner' && showManualAdd && (
                <div className="p-2.5 rounded-lg bg-brand-800/60 border border-slate-700 space-y-2">
                  <input
                    type="text"
                    value={manualTitle}
                    onChange={(e) => setManualTitle(e.target.value)}
                    placeholder="タイトル（任意）"
                    className="input-field text-xs py-1"
                  />
                  <input
                    type="text"
                    value={manualAuthor}
                    onChange={(e) => setManualAuthor(e.target.value)}
                    placeholder="出典・発言者（任意）"
                    className="input-field text-xs py-1"
                  />
                  <textarea
                    value={manualText}
                    onChange={(e) => setManualText(e.target.value)}
                    placeholder="分析対象テクストを入力..."
                    rows={3}
                    className="input-field text-xs py-1.5 resize-none"
                  />
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowManualAdd(false)}
                      className="btn-ghost text-xs py-1 px-2"
                    >
                      閉じる
                    </button>
                    <button
                      type="button"
                      onClick={handleAddManualSegment}
                      disabled={!manualText.trim() || addingManual}
                      className="btn-primary text-xs py-1 px-2.5"
                    >
                      {addingManual ? <Loader2 className="h-3 w-3 animate-spin" /> : '追加'}
                    </button>
                  </div>
                </div>
              )}

              {loadingDetail ? (
                <div className="h-24 bg-brand-800/40 rounded animate-pulse" />
              ) : segments.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-4">
                  {mode === 'owner'
                    ? '「取り込む」からラベル付きデータやスクレイピング結果を追加してください。'
                    : 'セグメントがありません。'}
                </p>
              ) : (
                <div className="space-y-1.5 max-h-[460px] overflow-y-auto pr-0.5">
                  {segments.map((seg, idx) => {
                    const isSel = seg.id === selectedSegmentId;
                    const doneSteps = [
                      seg.step1_notable_words,
                      seg.step2_paraphrase,
                      seg.step3_external_concept,
                      seg.step4_theme,
                    ].filter((v) => v.trim().length > 0).length;
                    const openC = openCommentCountBySeg.get(seg.id) ?? 0;

                    return (
                      <div
                        key={seg.id}
                        onClick={() => {
                          setSelectedSegmentId(seg.id);
                          setViewMode('editor');
                        }}
                        className={`p-2 rounded-lg border cursor-pointer transition-colors group ${
                          isSel
                            ? 'border-accent-500/50 bg-accent-600/15'
                            : 'border-slate-800 bg-brand-900/30 hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[11px] font-semibold text-accent-300">
                              #{idx + 1}
                            </span>
                            {seg.added_by_user_id && seg.added_by_user_id !== activeSet.user_id && (
                              <span className="text-[9px] px-1 rounded bg-indigo-500/20 text-indigo-300">
                                教員追加
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            {[1, 2, 3, 4].map((stepNum) => (
                              <span
                                key={stepNum}
                                className={`w-1.5 h-1.5 rounded-full ${
                                  doneSteps >= stepNum ? 'bg-emerald-400' : 'bg-slate-700'
                                }`}
                              />
                            ))}
                            {openC > 0 && (
                              <span className="ml-1 text-[10px] px-1 rounded bg-amber-500/20 text-amber-300">
                                {openC}
                              </span>
                            )}
                            {mode === 'owner' && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteSegment(seg.id);
                                }}
                                className="opacity-0 group-hover:opacity-100 text-slate-600 hover:text-red-400 ml-1"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="text-xs text-slate-200 truncate mt-0.5">
                          {seg.source_title || seg.source_author || seg.text_content.slice(0, 40)}
                        </p>
                        <p className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">
                          {seg.text_content}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </aside>

        {/* 右ペイン: セットヘッダ + 4ステップ編集 / 一覧表 */}
        <section className="lg:col-span-9 space-y-4">
          {!activeSet ? (
            <div className="card border border-slate-700/50 p-12 text-center space-y-2">
              <BookOpen className="h-8 w-8 text-slate-600 mx-auto" />
              <p className="text-sm text-slate-400">記述セットを選択または作成してください</p>
              <p className="text-xs text-slate-500">
                SCAT（Steps for Coding and Theorization）の4ステップに沿って質的分析を行えます。
              </p>
            </div>
          ) : (
            <>
              {/* セットヘッダ */}
              <div className="card border border-slate-700/50 p-4 space-y-3">
                {editingSetMeta ? (
                  <div className="space-y-2">
                    <input
                      type="text"
                      value={metaTitle}
                      onChange={(e) => setMetaTitle(e.target.value)}
                      className="input-field text-sm"
                      placeholder="記述セット名"
                    />
                    <input
                      type="text"
                      value={metaRq}
                      onChange={(e) => setMetaRq(e.target.value)}
                      className="input-field text-xs"
                      placeholder="研究テーマ・リサーチクエスチョン"
                    />
                    <input
                      type="text"
                      value={metaLinkedLabel}
                      onChange={(e) => setMetaLinkedLabel(e.target.value)}
                      className="input-field text-xs"
                      placeholder="連携ラベル名（例: 課題事例A）"
                    />
                    <textarea
                      value={metaDesc}
                      onChange={(e) => setMetaDesc(e.target.value)}
                      rows={2}
                      className="input-field text-xs resize-none"
                      placeholder="説明・メモ"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingSetMeta(false)}
                        className="btn-ghost text-xs"
                      >
                        キャンセル
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveSetMeta}
                        disabled={!metaTitle.trim() || savingMeta}
                        className="btn-primary text-xs"
                      >
                        {savingMeta ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : '保存'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-semibold text-white truncate">
                          {activeSet.title}
                        </h2>
                        {activeSet.shared_from_admin_id && (
                          <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                            教員共有セット
                          </span>
                        )}
                        {activeSet.linked_label_name && (
                          <span className="text-[10px] inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            <Tag className="h-3 w-3" /> {activeSet.linked_label_name}
                          </span>
                        )}
                        {mode === 'owner' && (
                          <button
                            type="button"
                            onClick={() => {
                              setMetaTitle(activeSet.title);
                              setMetaRq(activeSet.research_question);
                              setMetaDesc(activeSet.description);
                              setMetaLinkedLabel(activeSet.linked_label_name);
                              setEditingSetMeta(true);
                            }}
                            className="btn-ghost p-1 text-slate-400"
                            title="セット情報を編集"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      {activeSet.research_question && (
                        <p className="text-xs text-accent-300 mt-1">
                          研究テーマ / 問い: {activeSet.research_question}
                        </p>
                      )}
                      {activeSet.description && (
                        <p className="text-xs text-slate-400 mt-1">{activeSet.description}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {mode === 'owner' && isAdmin && (
                        <button
                          type="button"
                          onClick={() => setShowShareModal(true)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-amber-600/20 text-amber-200 border border-amber-500/40 hover:bg-amber-600/30 transition-colors"
                        >
                          <Share2 className="h-3.5 w-3.5" /> 学生へ共有
                        </button>
                      )}
                      {mode === 'admin-review' && isAdmin && targetUserId && (
                        <button
                          type="button"
                          onClick={() => setShowAdminAppendModal(true)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-amber-600/20 text-amber-200 border border-amber-500/40 hover:bg-amber-600/30 transition-colors"
                        >
                          <Plus className="h-3.5 w-3.5" /> 記述を追加
                        </button>
                      )}
                      <div className="flex border border-slate-700 rounded-lg p-0.5">
                        <button
                          type="button"
                          onClick={() => setViewMode('editor')}
                          className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                            viewMode === 'editor' ? 'bg-brand-700 text-white' : 'text-slate-400'
                          }`}
                        >
                          <LayoutList className="h-3.5 w-3.5" /> 4ステップ編集
                        </button>
                        <button
                          type="button"
                          onClick={() => setViewMode('table')}
                          className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                            viewMode === 'table' ? 'bg-brand-700 text-white' : 'text-slate-400'
                          }`}
                        >
                          <Table className="h-3.5 w-3.5" /> 一覧表
                        </button>
                      </div>
                      {segments.length > 0 && (
                        <button
                          type="button"
                          onClick={() => exportScatCSV(activeSet, segments)}
                          className="btn-ghost text-xs border border-slate-700/70"
                        >
                          <Download className="h-3.5 w-3.5" /> CSV
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {viewMode === 'table' ? (
                <div className="card border border-slate-700/50 p-4 overflow-x-auto">
                  {segments.length === 0 ? (
                    <p className="text-xs text-slate-500 text-center py-8">セグメントがありません</p>
                  ) : (
                    <table className="w-full text-xs min-w-[960px]">
                      <thead>
                        <tr className="border-b border-slate-700/60 text-left text-slate-400">
                          <th className="py-2 pr-3 w-10">#</th>
                          <th className="py-2 pr-3 w-64">テクスト</th>
                          <th className="py-2 pr-3">〈1〉注目語句</th>
                          <th className="py-2 pr-3">〈2〉言いかえ</th>
                          <th className="py-2 pr-3">〈3〉テクスト外概念</th>
                          <th className="py-2 pr-3">〈4〉テーマ・構成概念</th>
                          <th className="py-2">疑問・課題</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {segments.map((seg, idx) => (
                          <tr
                            key={seg.id}
                            onClick={() => {
                              setSelectedSegmentId(seg.id);
                              setViewMode('editor');
                            }}
                            className="hover:bg-brand-800/40 cursor-pointer align-top"
                          >
                            <td className="py-2.5 pr-3 text-accent-300 font-semibold">{idx + 1}</td>
                            <td className="py-2.5 pr-3">
                              <ExpandableText text={seg.text_content} clampLines={2} />
                            </td>
                            <td className="py-2.5 pr-3 text-slate-300 whitespace-pre-wrap">{seg.step1_notable_words || '—'}</td>
                            <td className="py-2.5 pr-3 text-slate-300 whitespace-pre-wrap">{seg.step2_paraphrase || '—'}</td>
                            <td className="py-2.5 pr-3 text-slate-300 whitespace-pre-wrap">{seg.step3_external_concept || '—'}</td>
                            <td className="py-2.5 pr-3 text-emerald-300 font-medium whitespace-pre-wrap">{seg.step4_theme || '—'}</td>
                            <td className="py-2.5 text-amber-200/80 whitespace-pre-wrap">{seg.questions_issues || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              ) : !selectedSegment ? (
                <div className="card border border-slate-700/50 p-10 text-center text-xs text-slate-500">
                  左の一覧からセグメントを選択するか、データを記述セットに取り込んでください。
                </div>
              ) : (
                <div className="space-y-4">
                  {/* 対象セグメント原文表示 */}
                  <div className="card border border-slate-700/50 p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        {selectedSegment.source_label && (
                          <span className="text-[10px] px-2 py-0.5 rounded bg-brand-800 border border-slate-700 text-slate-300">
                            {selectedSegment.source_label}
                          </span>
                        )}
                        <h3 className="text-sm font-semibold text-white truncate">
                          {selectedSegment.source_title || selectedSegment.source_author || '対象テクスト'}
                        </h3>
                        {safeExternalUrl(selectedSegment.source_url) && (
                          <a
                            href={safeExternalUrl(selectedSegment.source_url)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-slate-400 hover:text-accent-400"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        {isAdmin && (
                          <button
                            type="button"
                            onClick={() => handleRunAiPrototype('all')}
                            disabled={aiLoadingTarget !== null}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-indigo-600/20 text-indigo-300 border border-indigo-500/40 hover:bg-indigo-600/30 transition-colors disabled:opacity-50"
                          >
                            {aiLoadingTarget === 'all' ? (
                              <><Loader2 className="h-3.5 w-3.5 animate-spin" /> AI生成中...</>
                            ) : (
                              <><Sparkles className="h-3.5 w-3.5" /> 全段階AIプロトタイプ生成</>
                            )}
                          </button>
                        )}
                        {mode === 'owner' && (
                          <button
                            type="button"
                            onClick={handleSaveSegment}
                            disabled={savingSegment}
                            className="btn-primary text-xs py-1.5 px-3"
                          >
                            {savingSegment ? (
                              <><Loader2 className="h-3.5 w-3.5 animate-spin" /> 保存中...</>
                            ) : (
                              <><Save className="h-3.5 w-3.5" /> {hasUnsavedChanges ? '保存（未保存あり）' : '保存済み'}</>
                            )}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="p-3 rounded-lg bg-brand-950/70 border border-slate-800">
                      <ExpandableText
                        text={selectedSegment.text_content}
                        clampLines={4}
                        className="text-xs text-slate-200 leading-relaxed"
                      />
                    </div>

                    {/* ステップ順ガイドバー */}
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {SCAT_STEPS.map((step, i) => {
                        const filled = draft[step.segmentField].trim().length > 0;
                        const active = activeStepKey === step.key;
                        return (
                          <div key={step.key} className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setActiveStepKey(step.key)}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium border transition-colors ${
                                active
                                  ? 'bg-accent-600/25 border-accent-500/60 text-accent-200'
                                  : filled
                                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                                    : 'bg-brand-900 border-slate-700 text-slate-400'
                              }`}
                            >
                              {step.badge} {step.key === 'questions' ? '疑問・課題' : `ステップ${i + 1}`}
                            </button>
                            {i < SCAT_STEPS.length - 1 && (
                              <ArrowRight className="h-3 w-3 text-slate-600" />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* AI一括プロトタイププレビュー (管理者のみ) */}
                  {isAdmin && aiPreview && (
                    <div className="card border border-indigo-500/40 bg-indigo-950/30 p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-indigo-300 flex items-center gap-1.5">
                          <Sparkles className="h-4 w-4" />
                          AIプロトタイプ案（{aiPreview.model}）
                        </span>
                        <div className="flex items-center gap-2">
                          {mode === 'owner' && (
                            <button
                              type="button"
                              onClick={applyAllAiToDraft}
                              className="text-xs px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
                            >
                              表示された案をすべて欄に反映
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setAiPreview(null)}
                            className="btn-ghost p-1 text-slate-400"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                      <div className="space-y-2">
                        {SCAT_STEPS.map((st) => {
                          const suggested = aiPreview.draft[st.key];
                          if (!suggested) return null;
                          return (
                            <div
                              key={st.key}
                              className="p-2.5 rounded-lg bg-brand-900/80 border border-indigo-500/30 flex items-start justify-between gap-3"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="text-[11px] font-semibold text-indigo-300">
                                  {st.badge} {st.title}
                                </p>
                                <p className="text-xs text-slate-200 mt-1 whitespace-pre-wrap break-words">
                                  {suggested}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => applyAiStepToDraft(st.key, suggested)}
                                className="shrink-0 text-[11px] px-2 py-1 rounded bg-indigo-600/30 hover:bg-indigo-600/50 text-indigo-200 border border-indigo-500/40"
                              >
                                {mode === 'owner' ? 'この欄に反映' : '提案欄へコピー'}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 4ステップ＋疑問課題 各段階カード */}
                  <div className="space-y-3">
                    {SCAT_STEPS.map((step, index) => {
                      const value = draft[step.segmentField];
                      const isActive = activeStepKey === step.key;
                      const stepComments = segmentComments.filter((c) => c.target_step === step.key);

                      return (
                        <div
                          key={step.key}
                          onClick={() => setActiveStepKey(step.key)}
                          className={`card p-4 transition-colors space-y-2.5 ${
                            isActive
                              ? 'border-accent-500/50 ring-1 ring-accent-500/20'
                              : 'border-slate-700/50'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="space-y-0.5 flex-1 min-w-0">
                              <h4 className="text-xs font-semibold text-white flex items-center gap-1.5">
                                <span className="px-1.5 py-0.5 rounded bg-accent-600/20 text-accent-300">
                                  {step.badge}
                                </span>
                                {step.title}
                              </h4>
                              <p className="text-[11px] text-slate-400 leading-relaxed">
                                {step.description}
                              </p>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {isAdmin && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRunAiPrototype(step.key);
                                  }}
                                  disabled={aiLoadingTarget !== null}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-indigo-600/15 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-600/25 disabled:opacity-50"
                                >
                                  {aiLoadingTarget === step.key ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Sparkles className="h-3 w-3" />
                                  )}
                                  AIプロトタイプ
                                </button>
                              )}
                              {mode === 'admin-review' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setCommentTarget(step.key);
                                  }}
                                  className="btn-ghost text-[11px] py-1 px-2 text-amber-300"
                                >
                                  <MessageSquare className="h-3 w-3" /> コメント/提案
                                </button>
                              )}
                            </div>
                          </div>

                          {mode === 'owner' ? (
                            <div className="space-y-1.5">
                              <textarea
                                value={value}
                                onChange={(e) =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    [step.segmentField]: e.target.value,
                                  }))
                                }
                                placeholder={step.placeholder}
                                rows={step.rows}
                                className="input-field text-xs py-2 leading-relaxed"
                              />
                              <div className="flex items-center justify-between">
                                <span className="text-[10px] text-slate-500">
                                  {value.trim() ? `${value.trim().length}文字` : '未入力'}
                                </span>
                                {index < SCAT_STEPS.length - 1 && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setActiveStepKey(SCAT_STEPS[index + 1].key);
                                    }}
                                    className="text-[11px] text-accent-400 hover:text-accent-300 inline-flex items-center gap-1"
                                  >
                                    次の段階へ（{SCAT_STEPS[index + 1].badge}）
                                    <ArrowRight className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                          ) : (
                            <div className="p-2.5 rounded-lg bg-brand-950/60 border border-slate-800 text-xs text-slate-200 whitespace-pre-wrap break-words min-h-[42px]">
                              {value.trim() ? (
                                value
                              ) : (
                                <span className="text-slate-600 italic">（未入力）</span>
                              )}
                            </div>
                          )}

                          {/* この段階に紐づくコメント・提案 */}
                          {stepComments.length > 0 && (
                            <div className="pt-1 space-y-1.5">
                              {stepComments.map((c) => (
                                <ScatCommentCard
                                  key={c.id}
                                  comment={c}
                                  mode={mode}
                                  isAdmin={isAdmin}
                                  onApply={handleApplySuggestion}
                                  onResolve={handleResolveComment}
                                  onDelete={handleDeleteComment}
                                />
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* 共同作業スレッド（全体コメント＆新規投稿フォーム） */}
                  <div className="card border border-slate-700/50 p-4 space-y-3">
                    <h4 className="text-xs font-semibold text-white flex items-center gap-1.5">
                      <HelpCircle className="h-4 w-4 text-amber-400" />
                      教員・ユーザー 共同作業コメント / 提案
                    </h4>

                    {segmentComments.filter((c) => c.target_step === 'general').length > 0 && (
                      <div className="space-y-1.5">
                        {segmentComments
                          .filter((c) => c.target_step === 'general')
                          .map((c) => (
                            <ScatCommentCard
                              key={c.id}
                              comment={c}
                              mode={mode}
                              isAdmin={isAdmin}
                              onApply={handleApplySuggestion}
                              onResolve={handleResolveComment}
                              onDelete={handleDeleteComment}
                            />
                          ))}
                      </div>
                    )}

                    <div className="p-3 rounded-lg bg-brand-800/40 border border-slate-700/60 space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={commentTarget}
                          onChange={(e) => setCommentTarget(e.target.value as ScatCommentTarget)}
                          className="input-field text-xs py-1 w-auto"
                        >
                          {(Object.keys(COMMENT_TARGET_LABELS) as ScatCommentTarget[]).map((k) => (
                            <option key={k} value={k}>
                              対象: {COMMENT_TARGET_LABELS[k]}
                            </option>
                          ))}
                        </select>

                        {isAdmin && (
                          <div className="flex border border-slate-700 rounded-lg p-0.5">
                            <button
                              type="button"
                              onClick={() => setCommentType('comment')}
                              className={`px-2.5 py-1 rounded text-[11px] font-medium ${
                                commentType === 'comment'
                                  ? 'bg-brand-700 text-white'
                                  : 'text-slate-400'
                              }`}
                            >
                              コメント
                            </button>
                            <button
                              type="button"
                              onClick={() => setCommentType('suggestion')}
                              className={`px-2.5 py-1 rounded text-[11px] font-medium ${
                                commentType === 'suggestion'
                                  ? 'bg-amber-600/30 text-amber-200'
                                  : 'text-slate-400'
                              }`}
                            >
                              修正案を提案
                            </button>
                          </div>
                        )}
                      </div>

                      <textarea
                        value={commentText}
                        onChange={(e) => setCommentText(e.target.value)}
                        rows={2}
                        placeholder={
                          isAdmin && commentType === 'suggestion'
                            ? '提案の意図や指導コメントを入力...'
                            : '質問・フィードバック・メモを入力...'
                        }
                        className="input-field text-xs py-1.5 resize-none"
                      />

                      {isAdmin && commentType === 'suggestion' && commentTarget !== 'general' && (
                        <textarea
                          value={suggestedText}
                          onChange={(e) => setSuggestedText(e.target.value)}
                          rows={2}
                          placeholder={`${COMMENT_TARGET_LABELS[commentTarget]} に反映できる具体的な記述案を入力（ユーザーがワンクリックで採用できます）...`}
                          className="input-field text-xs py-1.5 resize-none border-amber-500/40"
                        />
                      )}

                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={handlePostComment}
                          disabled={!commentText.trim() || postingComment}
                          className="btn-primary text-xs py-1.5 px-3"
                        >
                          {postingComment ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <><Send className="h-3.5 w-3.5" /> 送信</>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      {showImportModal && activeSet && (
        <ScatImportModal
          setId={activeSet.id}
          existingSourceItemIds={existingSourceItemIds}
          onImported={(created) => {
            if (created.length > 0) {
              setSegments((prev) => [...prev, ...created]);
              if (!selectedSegmentId && created[0]) {
                setSelectedSegmentId(created[0].id);
              }
            }
            loadSets();
            loadSetDetail(activeSet.id);
          }}
          onClose={() => setShowImportModal(false)}
        />
      )}

      {showShareModal && activeSet && mode === 'owner' && isAdmin && (
        <ShareScatSetModal
          sourceSet={activeSet}
          segmentCount={segments.length}
          codedCount={codedSegmentCount}
          onClose={() => setShowShareModal(false)}
        />
      )}

      {showAdminAppendModal && activeSet && mode === 'admin-review' && targetUserId && (
        <AdminScatAppendModal
          targetUserId={targetUserId}
          targetSet={activeSet}
          onAppended={(created) => {
            if (created.length > 0) {
              setSelectedSegmentId(created[0].id);
            }
            loadSets();
            loadSetDetail(activeSet.id);
          }}
          onClose={() => setShowAdminAppendModal(false)}
        />
      )}
    </div>
  );
}

function ScatCommentCard({
  comment,
  mode,
  isAdmin,
  onApply,
  onResolve,
  onDelete,
}: {
  comment: ScatComment;
  mode: 'owner' | 'admin-review';
  isAdmin: boolean;
  onApply: (c: ScatComment) => Promise<void>;
  onResolve: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const isSuggestion = comment.comment_type === 'suggestion';
  const authorLabel =
    comment.author_display_name ||
    comment.author_email ||
    (comment.author_role === 'admin' ? '教員' : 'ユーザー');

  const statusBadge =
    comment.status === 'applied'
      ? { label: '適用済み', cls: 'bg-emerald-500/20 text-emerald-300' }
      : comment.status === 'resolved'
        ? { label: '解決済み', cls: 'bg-slate-700 text-slate-300' }
        : { label: '未対応', cls: 'bg-amber-500/20 text-amber-300' };

  return (
    <div
      className={`rounded-lg border p-2.5 space-y-1.5 text-xs ${
        isSuggestion
          ? 'bg-amber-500/5 border-amber-500/30'
          : 'bg-brand-900/70 border-slate-700/60'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px]">
          {comment.author_role === 'admin' && <Shield className="h-3 w-3 text-amber-400" />}
          <span className="font-medium text-slate-200">{authorLabel}</span>
          <span className="text-slate-500">
            ({COMMENT_TARGET_LABELS[comment.target_step]})
          </span>
          <span className={`text-[10px] px-1.5 py-0.5 rounded ${statusBadge.cls}`}>
            {statusBadge.label}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {mode === 'owner' &&
            isSuggestion &&
            comment.status === 'open' &&
            comment.target_step !== 'general' &&
            comment.suggested_text.trim().length > 0 && (
              <button
                type="button"
                onClick={() => onApply(comment)}
                className="text-[11px] px-2 py-0.5 rounded bg-emerald-600/25 hover:bg-emerald-600/40 text-emerald-200 border border-emerald-500/40"
              >
                この提案を反映
              </button>
            )}
          {comment.status === 'open' && (
            <button
              type="button"
              onClick={() => onResolve(comment.id)}
              className="btn-ghost text-[11px] py-0.5 px-1.5 text-slate-400 hover:text-emerald-300"
              title="解決済みにする"
            >
              <CheckCircle2 className="h-3 w-3" /> 解決
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={() => onDelete(comment.id)}
              className="btn-ghost text-[11px] py-0.5 px-1 text-slate-500 hover:text-red-400"
              title="削除"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      <p className="text-slate-200 whitespace-pre-wrap break-words">{comment.comment_text}</p>

      {isSuggestion && comment.suggested_text.trim().length > 0 && (
        <div className="p-2 rounded bg-brand-950/70 border border-amber-500/20">
          <p className="text-[10px] text-amber-300 font-medium mb-0.5">提案記述案:</p>
          <p className="text-xs text-amber-100 whitespace-pre-wrap break-words">
            {comment.suggested_text}
          </p>
        </div>
      )}
    </div>
  );
}
