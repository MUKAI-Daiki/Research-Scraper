import { useState, useMemo } from 'react';
import {
  LayoutGrid, LayoutList, Search, Download, FileJson, FileSpreadsheet,
  ExternalLink, Tag, MessageSquare, Shield, Plus, Send, Trash2, Loader2,
} from 'lucide-react';
import type { ScrapedItemWithCodes, QualitativeCode, SourceType } from '@/types';
import { exportCSV, exportJSON } from '@/utils/export';
import { safeExternalUrl } from '@/utils/url';
import NewsAttribution from '@/components/NewsAttribution';
import ExpandableText from '@/components/ExpandableText';

interface AdminLabel {
  id: string;
  label_name: string;
  color_hex: string;
}

interface AdminComment {
  id: string;
  comment_text: string;
  created_at: string;
}

const ADMIN_LABEL_COLORS = [
  '#F59E0B', '#F97316', '#EF4444', '#EC4899',
  '#8B5CF6', '#3B82F6', '#06B6D4', '#10B981',
];

interface DataListProps {
  items: ScrapedItemWithCodes[];
  codes: QualitativeCode[];
  activeCodeFilter: string | null;
  onClearCodeFilter: () => void;
  onSelectItem: (id: string) => void;
  onTagItem: (id: string) => void;
  onEditMemo: (id: string) => void;
  selectedItemId: string | null;
  adminLabels?: Map<string, AdminLabel[]>;
  adminComments?: Map<string, AdminComment[]>;
  isAdmin?: boolean;
  onAddAdminLabel?: (itemId: string, labelName: string, colorHex: string) => Promise<void>;
  onDeleteAdminLabel?: (labelId: string, itemId: string) => Promise<void>;
  onAddAdminComment?: (itemId: string, commentText: string) => Promise<void>;
  onDeleteAdminComment?: (commentId: string, itemId: string) => Promise<void>;
}

const SOURCE_CONFIG: Record<SourceType, { label: string; color: string; bg: string }> = {
  twitter: { label: 'X', color: 'text-sky-300', bg: 'bg-sky-500/15 border-sky-500/30' },
  news: { label: 'News', color: 'text-emerald-300', bg: 'bg-emerald-500/15 border-emerald-500/30' },
  blog: { label: 'Blog', color: 'text-amber-300', bg: 'bg-amber-500/15 border-amber-500/30' },
  web: { label: 'Web', color: 'text-slate-300', bg: 'bg-slate-500/15 border-slate-500/30' },
};

export default function DataList({
  items, codes, activeCodeFilter, onClearCodeFilter,
  onSelectItem, onTagItem, onEditMemo, selectedItemId,
  adminLabels, adminComments, isAdmin,
  onAddAdminLabel, onDeleteAdminLabel, onAddAdminComment, onDeleteAdminComment,
}: DataListProps) {
  const [viewMode, setViewMode] = useState<'card' | 'table'>('card');
  const [quickSearch, setQuickSearch] = useState('');
  const [exportOpen, setExportOpen] = useState(false);

  const filtered = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    return items.filter(item => {
      if (activeCodeFilter && !item.codings.some(c => c.code_id === activeCodeFilter)) return false;
      if (q) {
        const haystack = `${item.title} ${item.content} ${item.author_name}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [items, activeCodeFilter, quickSearch]);

  const activeCodeName = activeCodeFilter ? codes.find(c => c.id === activeCodeFilter)?.name : null;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 pb-3">
        <div className="relative flex-1 min-w-[140px]">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={quickSearch}
            onChange={e => setQuickSearch(e.target.value)}
            placeholder="クイック検索..."
            className="input-field pl-8 py-1.5 text-xs w-full"
          />
        </div>

        {activeCodeName && (
          <button onClick={onClearCodeFilter} className="btn-ghost text-xs text-accent-300">
            <Tag className="h-3 w-3" /> {activeCodeName} &times;
          </button>
        )}

        <div className="flex items-center gap-1 border border-slate-700 rounded-lg p-0.5">
          <button
            onClick={() => setViewMode('card')}
            className={`p-1.5 rounded-md transition-colors ${viewMode === 'card' ? 'bg-brand-700 text-white' : 'text-slate-500 hover:text-slate-300'}`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => setViewMode('table')}
            className={`p-1.5 rounded-md transition-colors ${viewMode === 'table' ? 'bg-brand-700 text-white' : 'text-slate-500 hover:text-slate-300'}`}
          >
            <LayoutList className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="relative">
          <button onClick={() => setExportOpen(!exportOpen)} className="btn-ghost text-xs">
            <Download className="h-3.5 w-3.5" /> <span className="hidden sm:inline">エクスポート</span>
          </button>
          {exportOpen && (
            <div className="absolute right-0 top-full mt-1 card border border-slate-700 shadow-xl p-1 w-44 z-10">
              <button
                onClick={() => { exportCSV(items); setExportOpen(false); }}
                className="w-full text-left flex items-center gap-2 px-3 py-2 text-xs rounded-lg hover:bg-brand-800 text-slate-300"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" /> CSVダウンロード
              </button>
              <button
                onClick={() => { exportJSON(items, codes); setExportOpen(false); }}
                className="w-full text-left flex items-center gap-2 px-3 py-2 text-xs rounded-lg hover:bg-brand-800 text-slate-300"
              >
                <FileJson className="h-3.5 w-3.5 text-sky-400" /> JSONダウンロード
              </button>
            </div>
          )}
        </div>

        <span className="text-xs text-slate-500">{filtered.length}件</span>
      </div>

      <div className="pb-2 -mt-1">
        <NewsAttribution items={items} />
      </div>

      {filtered.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-sm text-slate-500">
          {items.length === 0 ? '検索を実行してデータを収集してください' : '該当するアイテムがありません'}
        </div>
      ) : viewMode === 'card' ? (
        <div className="flex-1 overflow-y-auto space-y-2 pr-1">
          {filtered.map(item => (
            <CardItem
              key={item.id}
              item={item}
              selected={item.id === selectedItemId}
              onSelect={() => onSelectItem(item.id)}
              onTag={() => onTagItem(item.id)}
              onMemo={() => onEditMemo(item.id)}
              labels={adminLabels?.get(item.id)}
              comments={adminComments?.get(item.id)}
              isAdmin={isAdmin}
              onAddAdminLabel={onAddAdminLabel}
              onDeleteAdminLabel={onDeleteAdminLabel}
              onAddAdminComment={onAddAdminComment}
              onDeleteAdminComment={onDeleteAdminComment}
            />
          ))}
        </div>
      ) : (
        <div className="flex-1 overflow-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-700/50 text-left text-slate-500">
                <th className="pb-2 pr-3 font-medium">ソース</th>
                <th className="pb-2 pr-3 font-medium">タイトル / 投稿者</th>
                <th className="pb-2 pr-3 font-medium hidden lg:table-cell">本文（抜粋）</th>
                <th className="pb-2 pr-3 font-medium">タグ</th>
                <th className="pb-2 font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {filtered.map(item => (
                <TableRow
                  key={item.id}
                  item={item}
                  selected={item.id === selectedItemId}
                  onSelect={() => onSelectItem(item.id)}
                  onTag={() => onTagItem(item.id)}
                  onMemo={() => onEditMemo(item.id)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function CardItem({
  item, selected, onSelect, onTag, onMemo, labels, comments,
  isAdmin, onAddAdminLabel, onDeleteAdminLabel, onAddAdminComment, onDeleteAdminComment,
}: {
  item: ScrapedItemWithCodes; selected: boolean;
  onSelect: () => void; onTag: () => void; onMemo: () => void;
  labels?: AdminLabel[]; comments?: AdminComment[];
  isAdmin?: boolean;
  onAddAdminLabel?: (itemId: string, labelName: string, colorHex: string) => Promise<void>;
  onDeleteAdminLabel?: (labelId: string, itemId: string) => Promise<void>;
  onAddAdminComment?: (itemId: string, commentText: string) => Promise<void>;
  onDeleteAdminComment?: (commentId: string, itemId: string) => Promise<void>;
}) {
  const src = SOURCE_CONFIG[item.source_type];
  const linkUrl = safeExternalUrl(item.url);
  const [showAdminEditor, setShowAdminEditor] = useState(false);
  const [labelInput, setLabelInput] = useState('');
  const [labelColor, setLabelColor] = useState(ADMIN_LABEL_COLORS[0]);
  const [commentInput, setCommentInput] = useState('');
  const [savingLabel, setSavingLabel] = useState(false);
  const [savingComment, setSavingComment] = useState(false);

  const handleAddLabel = async () => {
    if (!labelInput.trim() || !onAddAdminLabel || savingLabel) return;
    setSavingLabel(true);
    try {
      await onAddAdminLabel(item.id, labelInput.trim(), labelColor);
      setLabelInput('');
      setLabelColor(ADMIN_LABEL_COLORS[(ADMIN_LABEL_COLORS.indexOf(labelColor) + 1) % ADMIN_LABEL_COLORS.length]);
    } finally {
      setSavingLabel(false);
    }
  };

  const handleAddComment = async () => {
    if (!commentInput.trim() || !onAddAdminComment || savingComment) return;
    setSavingComment(true);
    try {
      await onAddAdminComment(item.id, commentInput.trim());
      setCommentInput('');
    } finally {
      setSavingComment(false);
    }
  };

  return (
    <div
      onClick={onSelect}
      className={`card p-3 cursor-pointer transition-colors duration-150 overflow-hidden
        ${selected ? 'ring-1 ring-accent-500/50 border-accent-500/30' : 'hover:border-slate-600'}`}
    >
      <div className="flex items-start gap-2 sm:gap-3 min-w-0">
        <span className={`shrink-0 inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-medium ${src.bg} ${src.color}`}>
          {src.label}
        </span>
        <div className="flex-1 min-w-0 overflow-hidden">
          <div className="flex items-center gap-2 min-w-0">
            <h3 className="text-sm font-medium text-slate-200 truncate min-w-0">
              {item.title || item.author_name}
            </h3>
            {linkUrl && (
              <a href={linkUrl} target="_blank" rel="noopener noreferrer"
                 onClick={e => e.stopPropagation()}
                 className="text-slate-500 hover:text-accent-400 transition-colors shrink-0">
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
            {!linkUrl && item.url && (
              <span
                title="安全でない形式のリンクのため無効化されています"
                className="text-[10px] text-amber-500/70 shrink-0 whitespace-nowrap"
              >
                リンク無効
              </span>
            )}
          </div>
          {item.title && item.author_name && (
            <p className="text-[11px] text-slate-500 mt-0.5 truncate">{item.author_name}</p>
          )}
          <div className="mt-1.5">
            <ExpandableText text={item.content} clampLines={3} />
          </div>

          {item.codings.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 mt-2">
              {item.codings.map(c => (
                <span
                  key={c.id}
                  className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium"
                  style={{ backgroundColor: `${c.code.color_hex}20`, color: c.code.color_hex, border: `1px solid ${c.code.color_hex}30` }}
                >
                  {c.code.name}
                </span>
              ))}
            </div>
          )}

          {labels && labels.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
              {labels.map(l => (
                <span
                  key={l.id}
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium border border-dashed group"
                  style={{ backgroundColor: `${l.color_hex}15`, color: l.color_hex, borderColor: `${l.color_hex}50` }}
                >
                  <Shield className="h-2.5 w-2.5" />
                  {l.label_name}
                  {isAdmin && onDeleteAdminLabel && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onDeleteAdminLabel(l.id, item.id); }}
                      className="opacity-0 group-hover:opacity-100 transition-opacity ml-0.5 hover:text-red-400"
                      title="ラベルを削除"
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}

          {comments && comments.length > 0 && (
            <div className="mt-2 space-y-1">
              {comments.map(c => (
                <div key={c.id} className="flex items-start gap-1.5 text-[11px] bg-amber-500/5 border border-amber-500/20 rounded px-2 py-1.5 group">
                  <Shield className="h-3 w-3 text-amber-400 shrink-0 mt-0.5" />
                  <span className="text-amber-200/80 break-words whitespace-pre-wrap min-w-0 flex-1">{c.comment_text}</span>
                  {isAdmin && onDeleteAdminComment && (
                    <button
                      type="button"
                      onClick={(e) => { e.stopPropagation(); onDeleteAdminComment(c.id, item.id); }}
                      className="opacity-0 group-hover:opacity-100 transition-opacity shrink-0 text-slate-500 hover:text-red-400"
                      title="コメントを削除"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {isAdmin && showAdminEditor && (
            <div
              onClick={e => e.stopPropagation()}
              className="mt-2.5 p-2.5 rounded-lg bg-brand-800/40 border border-amber-500/20 space-y-2"
            >
              {onAddAdminLabel && (
                <div className="flex gap-1.5 items-center">
                  <div className="relative flex-1">
                    <input
                      type="text"
                      value={labelInput}
                      onChange={e => setLabelInput(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') handleAddLabel(); }}
                      placeholder="共有用ラベルを追加（例: 課題事例）..."
                      className="input-field text-[11px] py-1 pr-7 w-full"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const idx = ADMIN_LABEL_COLORS.indexOf(labelColor);
                        setLabelColor(ADMIN_LABEL_COLORS[(idx + 1) % ADMIN_LABEL_COLORS.length]);
                      }}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full border border-slate-600"
                      style={{ backgroundColor: labelColor }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddLabel}
                    disabled={!labelInput.trim() || savingLabel}
                    className="btn-ghost text-[11px] py-1 px-2 shrink-0 text-amber-300"
                  >
                    {savingLabel ? <Loader2 className="h-3 w-3 animate-spin" /> : <><Plus className="h-3 w-3" /> ラベル</>}
                  </button>
                </div>
              )}
              {onAddAdminComment && (
                <div className="flex gap-1.5 items-end">
                  <textarea
                    value={commentInput}
                    onChange={e => setCommentInput(e.target.value)}
                    placeholder="教員コメントを追加..."
                    rows={1}
                    className="input-field text-[11px] py-1 flex-1 resize-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddComment}
                    disabled={!commentInput.trim() || savingComment}
                    className="btn-ghost text-[11px] py-1 px-2 shrink-0 text-amber-300"
                  >
                    {savingComment ? <Loader2 className="h-3 w-3 animate-spin" /> : <><Send className="h-3 w-3" /> 送信</>}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center gap-2 sm:gap-3 mt-2 flex-wrap">
            <span className="text-[10px] text-slate-600">
              {item.published_at ? new Date(item.published_at).toLocaleDateString('ja-JP') : ''}
            </span>
            <div className="flex-1" />
            {isAdmin && (onAddAdminLabel || onAddAdminComment) && (
              <button
                type="button"
                onClick={e => { e.stopPropagation(); setShowAdminEditor(v => !v); }}
                className={`btn-ghost text-[11px] py-0.5 px-1.5 ${showAdminEditor ? 'text-amber-300 bg-amber-500/10' : 'text-amber-400/80'}`}
              >
                <Shield className="h-3 w-3" /> <span className="hidden sm:inline">教員ラベル・コメント</span>
              </button>
            )}
            <button onClick={e => { e.stopPropagation(); onTag(); }} className="btn-ghost text-[11px] py-0.5 px-1.5">
              <Tag className="h-3 w-3" /> <span className="hidden sm:inline">コード付与</span>
            </button>
            <button onClick={e => { e.stopPropagation(); onMemo(); }} className="btn-ghost text-[11px] py-0.5 px-1.5">
              <MessageSquare className="h-3 w-3" /> <span className="hidden sm:inline">メモ</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function TableRow({ item, selected, onSelect, onTag, onMemo }: {
  item: ScrapedItemWithCodes; selected: boolean;
  onSelect: () => void; onTag: () => void; onMemo: () => void;
}) {
  const src = SOURCE_CONFIG[item.source_type];
  return (
    <tr
      onClick={onSelect}
      className={`cursor-pointer transition-colors ${selected ? 'bg-accent-600/10' : 'hover:bg-brand-800/50'}`}
    >
      <td className="py-2 pr-3 align-top">
        <span className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-medium ${src.bg} ${src.color}`}>
          {src.label}
        </span>
      </td>
      <td className="py-2 pr-3 align-top">
        <p className="text-slate-200 truncate max-w-[200px]">{item.title || item.author_name}</p>
      </td>
      <td className="py-2 pr-3 hidden lg:table-cell align-top max-w-[360px]">
        <ExpandableText text={item.content} clampLines={2} className="text-slate-400 text-xs" />
      </td>
      <td className="py-2 pr-3">
        <div className="flex flex-wrap gap-1">
          {item.codings.map(c => (
            <span
              key={c.id}
              className="inline-block w-2 h-2 rounded-full"
              style={{ backgroundColor: c.code.color_hex }}
              title={c.code.name}
            />
          ))}
        </div>
      </td>
      <td className="py-2">
        <div className="flex gap-1">
          <button onClick={e => { e.stopPropagation(); onTag(); }} className="btn-ghost text-[10px] py-0.5 px-1">
            <Tag className="h-3 w-3" />
          </button>
          <button onClick={e => { e.stopPropagation(); onMemo(); }} className="btn-ghost text-[10px] py-0.5 px-1">
            <MessageSquare className="h-3 w-3" />
          </button>
        </div>
      </td>
    </tr>
  );
}
