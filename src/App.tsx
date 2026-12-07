import { useState, useEffect, useCallback, useMemo, lazy, Suspense, useSyncExternalStore } from 'react';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { ToastProvider, useToast } from '@/contexts/ToastContext';
import LoginScreen from '@/components/LoginScreen';
import Header from '@/components/Header';
import SearchPanel from '@/components/SearchPanel';
import DataList from '@/components/DataList';
import CodingPanel from '@/components/CodingPanel';
import TagModal from '@/components/TagModal';
import {
  addAdminComment,
  addAdminLabel,
  assignCoding,
  createCode,
  deleteAdminComment,
  deleteAdminLabel,
  deleteCode,
  deleteCoding,
  fetchCodes,
  fetchSearchCodings,
  fetchSearches,
  fetchSearchFeedback,
  fetchSearchItems,
  updateCodingMemo,
} from '@/lib/api';
import { executeSearch } from '@/services/searchService';
import { Layers, LayoutList, Tags } from 'lucide-react';
import type {
  Search, ScrapedItem, QualitativeCode, ItemCoding,
  ScrapedItemWithCodes, SearchQuery,
} from '@/types';

const AdminConsole = lazy(() => import('@/components/AdminConsole'));
const ScatWorkspace = lazy(() => import('@/components/ScatWorkspace'));
const PrivacyPolicy = lazy(() => import('@/components/PrivacyPolicy'));
const TermsOfService = lazy(() => import('@/components/TermsOfService'));

const LazyFallback = (
  <div className="min-h-screen flex items-center justify-center">
    <div className="w-6 h-6 border-2 border-accent-500 border-t-transparent rounded-full animate-spin" />
  </div>
);

function useHashRoute() {
  const hash = useSyncExternalStore(
    (cb) => { window.addEventListener('hashchange', cb); return () => window.removeEventListener('hashchange', cb); },
    () => window.location.hash,
  );
  return hash.replace(/^#\/?/, '/') || '/';
}

function AppContent() {
  const { user, loading: authLoading, isAdmin } = useAuth();
  const route = useHashRoute();
  const [showAdmin, setShowAdmin] = useState(false);

  useEffect(() => {
    if (!authLoading && user && isAdmin && route === '/') {
      setShowAdmin(true);
    }
  }, [authLoading, user, isAdmin, route]);

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-accent-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!user) return <LoginScreen />;

  if (showAdmin) {
    return (
      <>
        <Header
          searches={[]}
          activeSearchId={null}
          onSelectSearch={() => {}}
          adminMode
          onToggleAdmin={() => setShowAdmin(false)}
        />
        <Suspense fallback={LazyFallback}>
          <AdminConsole />
        </Suspense>
      </>
    );
  }

  return (
    <ResearchStudioView
      onShowAdmin={isAdmin ? () => setShowAdmin(true) : undefined}
    />
  );
}

function ResearchStudioView({ onShowAdmin }: { onShowAdmin?: () => void }) {
  const { user, isAdmin, updateDailyUsed } = useAuth();
  const { addToast } = useToast();

  const [workspaceMode, setWorkspaceMode] = useState<'scrape' | 'scat'>('scrape');
  const [searches, setSearches] = useState<Search[]>([]);
  const [activeSearchId, setActiveSearchId] = useState<string | null>(null);
  const [items, setItems] = useState<ScrapedItem[]>([]);
  const [codes, setCodes] = useState<QualitativeCode[]>([]);
  const [codings, setCodings] = useState<(ItemCoding & { code: QualitativeCode })[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [activeCodeFilter, setActiveCodeFilter] = useState<string | null>(null);
  const [tagModalItemId, setTagModalItemId] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<'data' | 'coding'>('data');
  const [adminLabelsMap, setAdminLabelsMap] = useState<Map<string, { id: string; label_name: string; color_hex: string }[]>>(new Map());
  const [adminCommentsMap, setAdminCommentsMap] = useState<Map<string, { id: string; comment_text: string; created_at: string }[]>>(new Map());

  const itemsWithCodes = useMemo<ScrapedItemWithCodes[]>(() =>
    items.map(item => ({
      ...item,
      codings: codings.filter(c => c.item_id === item.id),
    })),
    [items, codings],
  );

  const selectedItem = useMemo(
    () => itemsWithCodes.find(i => i.id === selectedItemId) || null,
    [itemsWithCodes, selectedItemId],
  );
  const tagModalItem = useMemo(
    () => itemsWithCodes.find(i => i.id === tagModalItemId),
    [itemsWithCodes, tagModalItemId],
  );

  const loadSearches = useCallback(async () => {
    if (!user) return;
    try {
      const data = await fetchSearches();
      setSearches(data);
    } catch {
      addToast('検索履歴の読み込みに失敗しました', 'error');
    }
  }, [user, addToast]);

  const loadCodes = useCallback(async () => {
    if (!user) return;
    try {
      const data = await fetchCodes();
      setCodes(data);
    } catch {
      addToast('コードの読み込みに失敗しました', 'error');
    }
  }, [user, addToast]);

  const loadItemsForSearch = useCallback(async (searchId: string) => {
    try {
      const data = await fetchSearchItems(searchId);
      setItems(data);
    } catch {
      addToast('データの読み込みに失敗しました', 'error');
    }
  }, [addToast]);

  const loadCodings = useCallback(async (searchId: string | null) => {
    if (!searchId) { setCodings([]); return; }
    try {
      const data = await fetchSearchCodings(searchId);
      setCodings(data);
    } catch {
      addToast('コーディングの読み込みに失敗しました', 'error');
    }
  }, [addToast]);

  useEffect(() => {
    if (user) { loadSearches(); loadCodes(); }
  }, [user, loadSearches, loadCodes]);

  const loadAdminFeedback = useCallback(async (searchId: string | null) => {
    if (!searchId) { setAdminLabelsMap(new Map()); setAdminCommentsMap(new Map()); return; }
    try {
      const { labels, comments } = await fetchSearchFeedback(searchId);
      const lm = new Map<string, { id: string; label_name: string; color_hex: string }[]>();
      for (const l of labels) {
        const arr = lm.get(l.item_id) || [];
        arr.push({ id: l.id, label_name: l.label_name, color_hex: l.color_hex });
        lm.set(l.item_id, arr);
      }
      setAdminLabelsMap(lm);
      const cm = new Map<string, { id: string; comment_text: string; created_at: string }[]>();
      for (const c of comments) {
        const arr = cm.get(c.item_id) || [];
        arr.push({ id: c.id, comment_text: c.comment_text, created_at: c.created_at });
        cm.set(c.item_id, arr);
      }
      setAdminCommentsMap(cm);
    } catch {
      setAdminLabelsMap(new Map());
      setAdminCommentsMap(new Map());
    }
  }, []);

  useEffect(() => {
    if (activeSearchId) {
      loadItemsForSearch(activeSearchId);
      loadCodings(activeSearchId);
      loadAdminFeedback(activeSearchId);
    } else {
      setItems([]);
      setCodings([]);
      setAdminLabelsMap(new Map());
      setAdminCommentsMap(new Map());
    }
  }, [activeSearchId, loadItemsForSearch, loadCodings, loadAdminFeedback]);

  const handleSearch = async (query: SearchQuery) => {
    setSearching(true);
    try {
      const { search, items: collectedItems, quota, warnings } = await executeSearch(query);
      warnings.forEach(w => addToast(w, 'error'));
      if (!search) return;

      if (quota) updateDailyUsed(quota.daily_used);
      setSearches(prev => [search, ...prev.filter(s => s.id !== search.id)]);
      setActiveSearchId(search.id);
      setSelectedItemId(null);

      const remaining = quota
        ? `（本日の残り ${Math.max(quota.daily_limit - quota.daily_used, 0)} 件）`
        : '';
      addToast(`${collectedItems.length}件のデータを収集しました${remaining}`, 'success');
    } catch (e) {
      addToast(e instanceof Error && e.message ? e.message : '検索中にエラーが発生しました', 'error');
    } finally {
      setSearching(false);
    }
  };

  const handleCreateCode = async (name: string, colorHex: string, description: string) => {
    try {
      const data = await createCode(name, colorHex, description);
      setCodes(prev => [...prev, data]);
      addToast(`コード「${name}」を作成しました`, 'success');
    } catch {
      addToast('コードの作成に失敗しました', 'error');
    }
  };

  const handleDeleteCode = async (id: string) => {
    try {
      await deleteCode(id);
      setCodes(prev => prev.filter(c => c.id !== id));
      setCodings(prev => prev.filter(c => c.code_id !== id));
      if (activeCodeFilter === id) setActiveCodeFilter(null);
    } catch {
      addToast('コードの削除に失敗しました', 'error');
    }
  };

  const handleToggleCode = async (itemId: string, codeId: string) => {
    const existing = codings.find(c => c.item_id === itemId && c.code_id === codeId);
    if (existing) {
      setCodings(prev => prev.filter(c => c.id !== existing.id));
      try {
        await deleteCoding(existing.id);
      } catch {
        addToast('コードの解除に失敗しました', 'error');
        await loadCodings(activeSearchId);
      }
    } else {
      try {
        const created = await assignCoding(itemId, codeId);
        setCodings(prev => [...prev, created]);
      } catch {
        addToast('コードの付与に失敗しました', 'error');
      }
    }
  };

  const handleSaveMemo = async (codingId: string, memo: string) => {
    setCodings(prev => prev.map(c => c.id === codingId ? { ...c, memo } : c));
    try {
      await updateCodingMemo(codingId, memo);
      addToast('メモを保存しました', 'success');
    } catch {
      addToast('メモの保存に失敗しました', 'error');
      await loadCodings(activeSearchId);
    }
  };

  const handleAddAdminLabel = async (itemId: string, labelName: string, colorHex: string) => {
    try {
      const label = await addAdminLabel(itemId, labelName, colorHex);
      setAdminLabelsMap(prev => {
        const next = new Map(prev);
        const list = next.get(itemId) ?? [];
        next.set(itemId, [...list, { id: label.id, label_name: label.label_name, color_hex: label.color_hex }]);
        return next;
      });
      addToast('共有用ラベルを追加しました', 'success');
    } catch {
      addToast('ラベルの追加に失敗しました', 'error');
    }
  };

  const handleDeleteAdminLabel = async (labelId: string, itemId: string) => {
    try {
      await deleteAdminLabel(labelId);
      setAdminLabelsMap(prev => {
        const next = new Map(prev);
        next.set(itemId, (next.get(itemId) ?? []).filter(l => l.id !== labelId));
        return next;
      });
    } catch {
      addToast('ラベルの削除に失敗しました', 'error');
    }
  };

  const handleAddAdminComment = async (itemId: string, commentText: string) => {
    try {
      const comment = await addAdminComment(itemId, commentText);
      setAdminCommentsMap(prev => {
        const next = new Map(prev);
        const list = next.get(itemId) ?? [];
        next.set(itemId, [...list, { id: comment.id, comment_text: comment.comment_text, created_at: comment.created_at }]);
        return next;
      });
      addToast('コメントを追加しました', 'success');
    } catch {
      addToast('コメントの追加に失敗しました', 'error');
    }
  };

  const handleDeleteAdminComment = async (commentId: string, itemId: string) => {
    try {
      await deleteAdminComment(commentId);
      setAdminCommentsMap(prev => {
        const next = new Map(prev);
        next.set(itemId, (next.get(itemId) ?? []).filter(c => c.id !== commentId));
        return next;
      });
    } catch {
      addToast('コメントの削除に失敗しました', 'error');
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      <Header
        searches={searches}
        activeSearchId={activeSearchId}
        onSelectSearch={(id) => { setActiveSearchId(id); setWorkspaceMode('scrape'); }}
        onToggleAdmin={onShowAdmin}
      />

      <main className="flex-1 mx-auto w-full max-w-[1600px] px-4 py-4 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex border border-slate-700/60 rounded-lg p-0.5 bg-brand-900/60">
            <button
              type="button"
              onClick={() => setWorkspaceMode('scrape')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors
                ${workspaceMode === 'scrape' ? 'bg-accent-600 text-white' : 'text-slate-400 hover:text-slate-200'}`}
            >
              <LayoutList className="h-3.5 w-3.5" /> データ収集・コード整理
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceMode('scat')}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors
                ${workspaceMode === 'scat' ? 'bg-accent-600 text-white' : 'text-slate-400 hover:text-slate-200'}`}
            >
              <Layers className="h-3.5 w-3.5" /> SCATコーディング（4ステップ）
            </button>
          </div>
        </div>

        {workspaceMode === 'scat' ? (
          <Suspense fallback={LazyFallback}>
            <ScatWorkspace mode="owner" isAdmin={isAdmin} />
          </Suspense>
        ) : (
          <>
            <SearchPanel onSearch={handleSearch} searching={searching} />

            <div className="flex lg:hidden border border-slate-700/50 rounded-lg p-0.5 self-start">
              <button
                onClick={() => setMobileTab('data')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors
                  ${mobileTab === 'data' ? 'bg-brand-700 text-white' : 'text-slate-500'}`}
              >
                <LayoutList className="h-3.5 w-3.5" /> データ一覧
              </button>
              <button
                onClick={() => setMobileTab('coding')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors
                  ${mobileTab === 'coding' ? 'bg-brand-700 text-white' : 'text-slate-500'}`}
              >
                <Tags className="h-3.5 w-3.5" /> コーディング
              </button>
            </div>

            <div className="flex-1 flex gap-4 min-h-0">
              <div className={`lg:w-[70%] flex-1 min-h-[400px] ${mobileTab !== 'data' ? 'hidden lg:flex lg:flex-col' : 'flex flex-col'}`}>
                <DataList
                  items={itemsWithCodes}
                  codes={codes}
                  activeCodeFilter={activeCodeFilter}
                  onClearCodeFilter={() => setActiveCodeFilter(null)}
                  onSelectItem={setSelectedItemId}
                  onTagItem={setTagModalItemId}
                  onEditMemo={(id) => { setSelectedItemId(id); setMobileTab('coding'); }}
                  selectedItemId={selectedItemId}
                  adminLabels={adminLabelsMap}
                  adminComments={adminCommentsMap}
                  isAdmin={isAdmin}
                  onAddAdminLabel={handleAddAdminLabel}
                  onDeleteAdminLabel={handleDeleteAdminLabel}
                  onAddAdminComment={handleAddAdminComment}
                  onDeleteAdminComment={handleDeleteAdminComment}
                />
              </div>

              <div className={`lg:w-[30%] min-w-[280px] ${mobileTab !== 'coding' ? 'hidden lg:flex lg:flex-col' : 'flex flex-col'}`}>
                <CodingPanel
                  codes={codes}
                  items={itemsWithCodes}
                  selectedItem={selectedItem}
                  activeCodeFilter={activeCodeFilter}
                  onFilterByCode={setActiveCodeFilter}
                  onCreateCode={handleCreateCode}
                  onDeleteCode={handleDeleteCode}
                  onToggleCode={handleToggleCode}
                  onSaveMemo={handleSaveMemo}
                />
              </div>
            </div>
          </>
        )}
      </main>

      {tagModalItem && (
        <TagModal
          codes={codes}
          assignedCodeIds={new Set(tagModalItem.codings.map(c => c.code_id))}
          onToggle={codeId => handleToggleCode(tagModalItem.id, codeId)}
          onCreateCode={handleCreateCode}
          onClose={() => setTagModalItemId(null)}
        />
      )}
    </div>
  );
}

export default function App() {
  const route = useHashRoute();

  if (route === '/privacy') return <Suspense fallback={LazyFallback}><PrivacyPolicy /></Suspense>;
  if (route === '/terms') return <Suspense fallback={LazyFallback}><TermsOfService /></Suspense>;

  return (
    <AuthProvider>
      <ToastProvider>
        <AppContent />
      </ToastProvider>
    </AuthProvider>
  );
}
