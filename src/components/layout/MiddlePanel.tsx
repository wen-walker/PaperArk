import { useId, useState } from "react";
import type { Paper, Collection, PaperFilters, PaperViewMode, VocabWord } from "../../types";
import * as db from "../../services/db";
import { save } from "@tauri-apps/plugin-dialog";
import { ImportDialog } from "../dialogs/ImportDialog";
import { ClearableSearchInput } from "../common/ClearableSearchInput";
import { PanelRightIcon } from "../common/PanelRightIcon";
import { PaperFilterPopover } from "../common/PaperFilterPopover";
import { PaperSortPopover } from "../common/PaperSortPopover";
import { ViewModePopover } from "../common/ViewModePopover";
import { VocabSortPopover } from "../common/VocabSortPopover";
import { VocabReviewSession } from "../reader/VocabReviewSession";
import { PaperAnalysisMatrix } from "./PaperAnalysisMatrix";

type VocabFilter = "all" | "due" | "learning" | "mastered";
type VocabMask = "none" | "meaning" | "word";

const VOCAB_MASK_KEY = "paperark-vocab-mask";

function getInitialVocabMask(): VocabMask {
  const stored = localStorage.getItem(VOCAB_MASK_KEY);
  return stored === "none" || stored === "word" || stored === "meaning" ? stored : "meaning";
}

function isVocabDue(word: VocabWord) {
  if (word.mastery >= 4) return false;
  if (!word.next_review) return true;
  return new Date(word.next_review).getTime() <= Date.now();
}

function getVocabStatus(word: VocabWord) {
  if (word.mastery >= 4) return { label: "已掌握", className: "mastered" };
  if (word.mastery > 0) return { label: "学习中", className: "learning" };
  return { label: "新词", className: "new" };
}

interface PaperContextMenu {
  x: number;
  y: number;
  paper: Paper;
}

interface DestructiveDialog {
  kind: "trash" | "delete" | "empty";
  paper?: Paper;
}

type CategoryAction = "copy" | "move";

interface Props {
  papers: Paper[];
  collections: Collection[];
  searchQuery: string;
  sortBy: string;
  sortDir: string;
  paperFilters: PaperFilters;
  selectedCollection: number | undefined;
  selectedPaper: Paper | null;
  onSearchChange: (q: string) => void;
  onSortChange: (s: string) => void;
  onSortDirChange: (d: string) => void;
  onFiltersChange: (filters: PaperFilters) => void;
  onSelectPaper: (paper: Paper | null) => void;
  onPapersChanged: () => void;
  onOpenSettings: () => void;
  onOpenReader: (paper: Paper) => void;
  trashMode?: boolean;
  recentMode?: boolean;
  onMoveToTrash?: (paperId: number) => void | Promise<void>;
  onRestorePaper?: (paperId: number) => void;
  onEmptyTrash?: () => void | Promise<void>;
  onDeletePermanently?: (paperId: number) => void | Promise<void>;
  // Vocabulary
  vocabMode?: boolean;
  vocabWords?: VocabWord[];
  selectedVocabWord?: VocabWord | null;
  vocabSearch?: string;
  vocabSortBy?: string;
  vocabSortDir?: string;
  onSelectVocabWord?: (w: VocabWord | null) => void;
  onVocabSearchChange?: (s: string) => void;
  onVocabSortChange?: (s: string) => void;
  onVocabSortDirChange?: (s: string) => void;
  onExitVocab?: () => void;
  onRefreshVocab?: () => void;
  vocabReviewMode?: boolean;
  onVocabReviewModeChange?: (active: boolean) => void;
  detailCollapsed: boolean;
  onToggleDetail: () => void;
  viewMode: PaperViewMode;
  onViewModeChange: (mode: PaperViewMode) => void;
}

function collectionPathMap(collections: Collection[]) {
  const paths = new Map<number, string>();
  const visit = (items: Collection[], parents: string[]) => {
    items.forEach((collection) => {
      const path = [...parents, collection.name];
      paths.set(collection.id, path.join(" / "));
      visit(collection.children ?? [], path);
    });
  };
  visit(collections, []);
  return paths;
}

interface CategoryTreePanelProps {
  action: CategoryAction;
  paper: Paper;
  collections: Collection[];
  currentCollectionId?: number;
  x: number;
  y: number;
  error: string;
  onChoose: (collectionId: number) => void;
}

function CategoryTreePanel({ action, paper, collections, currentCollectionId, x, y, error, onChoose }: CategoryTreePanelProps) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set(collections.map((c) => c.id)));
  const normalizedQuery = query.trim().toLowerCase();
  const matches = (collection: Collection): boolean =>
    collection.name.toLowerCase().includes(normalizedQuery)
      || (collection.children ?? []).some(matches);

  const renderTree = (items: Collection[], depth = 0): React.ReactNode => items
    .filter((collection) => !normalizedQuery || matches(collection))
    .map((collection) => {
      const children = collection.children ?? [];
      const isExpanded = normalizedQuery.length > 0 || expanded.has(collection.id);
      const alreadyAdded = paper.collection_ids.includes(collection.id);
      const isCurrent = action === "move" && currentCollectionId === collection.id;
      const disabled = action === "copy" ? alreadyAdded : isCurrent;
      const status = isCurrent ? "当前位置" : alreadyAdded ? (action === "copy" ? "已添加" : "已归属") : "";
      return (
        <div key={collection.id}>
          <div className={`category-tree-row${disabled ? " disabled" : ""}`} style={{ paddingLeft: 8 + depth * 18 }}>
            {children.length > 0 ? (
              <button
                className="category-tree-toggle"
                aria-label={isExpanded ? "收起子分类" : "展开子分类"}
                onClick={() => setExpanded((current) => {
                  const next = new Set(current);
                  if (next.has(collection.id)) next.delete(collection.id); else next.add(collection.id);
                  return next;
                })}
              >{isExpanded ? "▾" : "▸"}</button>
            ) : <span className="category-tree-toggle-spacer" />}
            <button
              className="category-tree-target"
              disabled={disabled}
              title={action === "move" && alreadyAdded && !isCurrent ? "选择后仅从当前分类移除" : collection.name}
              onClick={() => onChoose(collection.id)}
            >
              <span>📁</span><span className="category-tree-name">{collection.name}</span>
              {status && <span className="category-tree-status">✓ {status}</span>}
            </button>
          </div>
          {children.length > 0 && isExpanded && renderTree(children, depth + 1)}
        </div>
      );
    });

  return (
    <div className="category-tree-panel" style={{ left: x, top: y }} onClick={(event) => event.stopPropagation()}>
      <div className="category-tree-title">
        {action === "copy" ? "复制到分类" : "移动到分类"}
        {action === "move" && <small>从当前分类移出</small>}
      </div>
      {collections.length > 12 && (
        <ClearableSearchInput autoFocus className="category-tree-search" placeholder="搜索分类…" value={query} onChange={setQuery} />
      )}
      <div className="category-tree-scroll">
        {collections.length > 0 ? renderTree(collections) : <div className="category-tree-empty">暂无分类</div>}
      </div>
      {error && <div className="category-tree-error">{error}</div>}
      {action === "copy" && <div className="category-tree-footer">已属于 {paper.collection_ids.length} 个分类</div>}
    </div>
  );
}

export function MiddlePanel({
  papers,
  collections,
  searchQuery,
  sortBy,
  sortDir,
  paperFilters,
  selectedCollection,
  selectedPaper,
  onSearchChange,
  onSortChange,
  onSortDirChange,
  onFiltersChange,
  onSelectPaper,
  onPapersChanged,
  onOpenSettings,
  onOpenReader,
  trashMode,
  recentMode,
  onMoveToTrash,
  onRestorePaper,
  onEmptyTrash,
  onDeletePermanently,
  vocabMode,
  vocabWords,
  selectedVocabWord,
  vocabSearch,
  vocabSortBy,
  vocabSortDir,
  onSelectVocabWord,
  onVocabSearchChange,
  onVocabSortChange,
  onVocabSortDirChange,
  onExitVocab,
  onRefreshVocab,
  vocabReviewMode,
  onVocabReviewModeChange,
  detailCollapsed,
  onToggleDetail,
  viewMode,
  onViewModeChange,
}: Props) {
  const vocabSearchId = useId();
  const [paperMenu, setPaperMenu] = useState<PaperContextMenu | null>(null);
  const [categoryAction, setCategoryAction] = useState<CategoryAction | null>(null);
  const [categoryError, setCategoryError] = useState("");
  const [destructiveDialog, setDestructiveDialog] = useState<DestructiveDialog | null>(null);
  const [destructiveBusy, setDestructiveBusy] = useState(false);
  const [destructiveError, setDestructiveError] = useState("");
  const [selectedVocabIds, setSelectedVocabIds] = useState<Set<number>>(new Set());
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [vocabFilter, setVocabFilter] = useState<VocabFilter>("all");
  const [vocabMask, setVocabMask] = useState<VocabMask>(getInitialVocabMask);
  const [revealedVocabIds, setRevealedVocabIds] = useState<Set<number>>(new Set());
  const [vocabBatchMode, setVocabBatchMode] = useState(false);
  const [showVocabMaskMenu, setShowVocabMaskMenu] = useState(false);
  const [showVocabMoreMenu, setShowVocabMoreMenu] = useState(false);
  const [vocabReviewWords, setVocabReviewWords] = useState<VocabWord[]>([]);
  const [vocabReviewStarting, setVocabReviewStarting] = useState(false);

  // ── Vocab export handlers ──
  const handleExportCsv = async () => {
    try {
      const csv = await db.exportVocabCsv();
      const filePath = await save({
        filters: [{ name: "CSV", extensions: ["csv"] }],
        title: "导出单词本为 CSV",
      });
      if (filePath) {
        await db.writeTextFile(filePath, csv);
      }
    } catch { /* ignore */ }
  };

  const handleExportMd = async () => {
    try {
      const md = await db.exportVocabMarkdown();
      const filePath = await save({
        filters: [{ name: "Markdown", extensions: ["md"] }],
        title: "导出单词本为 Markdown",
      });
      if (filePath) {
        await db.writeTextFile(filePath, md);
      }
    } catch { /* ignore */ }
  };

  const handleDeleteSelectedVocab = async () => {
    if (selectedVocabIds.size === 0) {
      alert("请先勾选要删除的单词（点击单词左侧的复选框）");
      return;
    }
    if (!confirm(`确定要删除选中的 ${selectedVocabIds.size} 个单词吗？`)) return;
    try {
      await db.deleteVocabWords(Array.from(selectedVocabIds));
      setSelectedVocabIds(new Set());
      setVocabBatchMode(false);
      onRefreshVocab?.();
    } catch { /* ignore */ }
  };

  const handleMarkSelectedMastered = async () => {
    if (selectedVocabIds.size === 0) return;
    try {
      await Promise.all(Array.from(selectedVocabIds).map((id) => db.updateVocabWord(id, { mastery: 5 })));
      setSelectedVocabIds(new Set());
      setVocabBatchMode(false);
      onRefreshVocab?.();
    } catch { /* ignore */ }
  };

  const changeVocabMask = (mask: VocabMask) => {
    setVocabMask(mask);
    setRevealedVocabIds(new Set());
    setShowVocabMaskMenu(false);
    localStorage.setItem(VOCAB_MASK_KEY, mask);
  };

  const toggleVocabReveal = (id: number) => {
    setRevealedVocabIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const speakWord = (word: string) => {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(word);
    utterance.lang = "en-US";
    window.speechSynthesis.speak(utterance);
  };

  const startVocabReview = async () => {
    setVocabReviewStarting(true);
    try {
      const allWords = await db.listVocabWords();
      setVocabReviewWords(allWords.filter(isVocabDue));
      onVocabReviewModeChange?.(true);
    } catch {
      setVocabReviewWords((vocabWords ?? []).filter(isVocabDue));
      onVocabReviewModeChange?.(true);
    } finally {
      setVocabReviewStarting(false);
    }
  };

  const toggleVocabSelect = (id: number) => {
    setSelectedVocabIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const handlePaperContextMenu = (e: React.MouseEvent, paper: Paper) => {
    e.preventDefault();
    e.stopPropagation();

    setPaperMenu({ x: e.clientX, y: e.clientY, paper });
    setCategoryAction(null);
    setCategoryError("");
  };

  const handleCategoryChoice = async (collectionId: number) => {
    if (!paperMenu || !categoryAction) return;
    setCategoryError("");
    try {
      if (categoryAction === "copy") {
        await db.addPaperToCollection(paperMenu.paper.id, collectionId);
        setPaperMenu((current) => current ? {
          ...current,
          paper: { ...current.paper, collection_ids: Array.from(new Set([...current.paper.collection_ids, collectionId])) },
        } : null);
        onPapersChanged();
      } else if (selectedCollection !== undefined) {
        await db.movePaperBetweenCollections(paperMenu.paper.id, selectedCollection, collectionId);
        onPapersChanged();
        setPaperMenu(null);
        setCategoryAction(null);
      }
    } catch (error) {
      setCategoryError(String(error));
    }
  };

  const handleRemoveFromCurrent = async () => {
    if (!paperMenu || selectedCollection === undefined) return;
    try {
      await db.removePaperFromCollection(paperMenu.paper.id, selectedCollection);
      onPapersChanged();
      setPaperMenu(null);
    } catch (error) {
      alert(`从分类移除失败：${String(error)}`);
    }
  };

  const openDestructiveDialog = (dialog: DestructiveDialog) => {
    setPaperMenu(null);
    setCategoryAction(null);
    setDestructiveError("");
    setDestructiveDialog(dialog);
  };

  const confirmDestructiveAction = async () => {
    if (!destructiveDialog) return;
    setDestructiveBusy(true);
    setDestructiveError("");
    try {
      if (destructiveDialog.kind === "trash" && destructiveDialog.paper) {
        await onMoveToTrash?.(destructiveDialog.paper.id);
      } else if (destructiveDialog.kind === "delete" && destructiveDialog.paper) {
        await onDeletePermanently?.(destructiveDialog.paper.id);
      } else if (destructiveDialog.kind === "empty") {
        await onEmptyTrash?.();
      }
      setDestructiveDialog(null);
    } catch (error) {
      setDestructiveError(String(error));
    } finally {
      setDestructiveBusy(false);
    }
  };

  // Close context menu on any click
  const handleClosePaperMenu = () => setPaperMenu(null);

  const hasActiveFilters = Boolean(paperFilters.readingStatus || paperFilters.yearFrom || paperFilters.yearTo);
  const collectionPaths = collectionPathMap(collections);
  const paperMenuLeft = paperMenu ? Math.max(8, Math.min(paperMenu.x, window.innerWidth - 244)) : 0;

  // ── Vocab mode: render word list ──
  if (vocabMode) {
    const words = vocabWords ?? [];
    const dueWords = words.filter(isVocabDue);
    const dueCount = dueWords.length;
    const learningCount = words.filter((word) => word.mastery > 0 && word.mastery < 4).length;
    const masteredCount = words.filter((word) => word.mastery >= 4).length;
    const displayedWords = words.filter((word) => {
      if (vocabFilter === "due") return isVocabDue(word);
      if (vocabFilter === "learning") return word.mastery > 0 && word.mastery < 4;
      if (vocabFilter === "mastered") return word.mastery >= 4;
      return true;
    });
    const filterOptions: Array<{ value: VocabFilter; label: string; count?: number }> = [
      { value: "all", label: "全部", count: words.length },
      { value: "due", label: "待复习", count: dueCount },
      { value: "learning", label: "学习中", count: learningCount },
      { value: "mastered", label: "已掌握", count: masteredCount },
    ];
    const maskLabel = vocabMask === "meaning" ? "遮挡释义" : vocabMask === "word" ? "遮挡单词" : "无遮挡";

    return (
      <div className="middle-panel vocab-page">
        {/* Vocab Toolbar */}
        <div className={`vocab-toolbar ${vocabBatchMode ? "batch" : ""}`}>
          {vocabBatchMode ? (
            <>
              <div className="vocab-batch-summary">已选择 <strong>{selectedVocabIds.size}</strong> 个单词</div>
              <button
                className="vocab-toolbar-button"
                onClick={() => setSelectedVocabIds(new Set(displayedWords.map((word) => word.id)))}
              >
                全选当前结果
              </button>
              <button className="vocab-toolbar-button" disabled={selectedVocabIds.size === 0} onClick={handleMarkSelectedMastered}>
                设为已掌握
              </button>
              <div className="vocab-toolbar-spacer" />
              <button className="vocab-toolbar-button danger" disabled={selectedVocabIds.size === 0} onClick={handleDeleteSelectedVocab}>
                删除
              </button>
              <button className="vocab-toolbar-button" onClick={() => { setSelectedVocabIds(new Set()); setVocabBatchMode(false); }}>
                取消
              </button>
            </>
          ) : (
            <>
              <div className="vocab-filter-segments" role="group" aria-label="单词状态筛选">
                {filterOptions.map((option) => (
                  <button
                    key={option.value}
                    className={vocabFilter === option.value ? "active" : ""}
                    onClick={() => setVocabFilter(option.value)}
                  >
                    {option.label}<span>{option.count}</span>
                  </button>
                ))}
              </div>

              <div className="vocab-toolbar-spacer" />

              <div className="vocab-search">
                <label htmlFor={vocabSearchId} aria-hidden="true">
                  <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></svg>
                </label>
                <ClearableSearchInput
                  id={vocabSearchId}
                  placeholder="搜索单词、释义…"
                  value={vocabSearch ?? ""}
                  onChange={(value) => onVocabSearchChange?.(value)}
                />
              </div>

              <div className="vocab-toolbar-menu-wrap">
                <button
                  className={`vocab-toolbar-button mask ${vocabMask !== "none" ? "active" : ""}`}
                  title={maskLabel}
                  aria-label={maskLabel}
                  aria-expanded={showVocabMaskMenu}
                  onClick={() => { setShowVocabMaskMenu((value) => !value); setShowVocabMoreMenu(false); }}
                >
                  {vocabMask === "none" ? (
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.7 12s3.4-6 9.3-6 9.3 6 9.3 6-3.4 6-9.3 6-9.3-6-9.3-6Z" /><circle cx="12" cy="12" r="2.7" /></svg>
                  ) : (
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 3l18 18" /><path d="M10.6 10.7a2 2 0 0 0 2.7 2.7" /><path d="M9.9 4.2A10.7 10.7 0 0 1 12 4c5.2 0 8.6 4.7 9.3 6-.4.8-1.4 2.3-3 3.6" /><path d="M6.6 6.6C4.5 8 3.2 10.2 2.7 11c.8 1.5 4.2 6 9.3 6 1 0 2-.2 2.8-.5" /></svg>
                  )}
                  <span className="vocab-mask-label">{maskLabel}</span>
                </button>
                {showVocabMaskMenu && (
                  <div className="vocab-popover vocab-mask-popover">
                    <div className="vocab-popover-label">遮挡内容</div>
                    <button className={vocabMask === "meaning" ? "selected" : ""} onClick={() => changeVocabMask("meaning")}><span>释义</span><span className="vocab-popover-check">✓</span></button>
                    <button className={vocabMask === "word" ? "selected" : ""} onClick={() => changeVocabMask("word")}><span>单词</span><span className="vocab-popover-check">✓</span></button>
                    <button className={vocabMask === "none" ? "selected" : ""} onClick={() => changeVocabMask("none")}><span>无遮挡</span><span className="vocab-popover-check">✓</span></button>
                    <div className="vocab-popover-divider" />
                    <button onClick={() => { setRevealedVocabIds(new Set(displayedWords.map((word) => word.id))); setShowVocabMaskMenu(false); }}><span>全部揭示</span></button>
                  </div>
                )}
              </div>

              <div onPointerDown={() => { setShowVocabMaskMenu(false); setShowVocabMoreMenu(false); }}>
                <VocabSortPopover
                  sortBy={vocabSortBy ?? "created_at"}
                  sortDir={vocabSortDir ?? "DESC"}
                  onSortChange={(value) => onVocabSortChange?.(value)}
                  onSortDirChange={(value) => onVocabSortDirChange?.(value)}
                />
              </div>

              <button
                className="vocab-review-button"
                disabled={vocabReviewStarting}
                onClick={() => void startVocabReview()}
              >
                {vocabReviewStarting ? "准备中…" : `开始复习${dueCount > 0 ? ` ${dueCount}` : ""}`}
              </button>

              <div className="vocab-toolbar-menu-wrap">
                <button
                  className="vocab-more-button"
                  title="更多操作"
                  aria-label="更多操作"
                  aria-expanded={showVocabMoreMenu}
                  onClick={() => { setShowVocabMoreMenu((value) => !value); setShowVocabMaskMenu(false); }}
                >
                  •••
                </button>
                {showVocabMoreMenu && (
                  <div className="vocab-popover vocab-more-popover">
                    <button onClick={() => { setVocabBatchMode(true); setShowVocabMoreMenu(false); }}><span>批量管理</span></button>
                    <button onClick={() => { void handleExportCsv(); setShowVocabMoreMenu(false); }}><span>导出 CSV</span></button>
                    <button onClick={() => { void handleExportMd(); setShowVocabMoreMenu(false); }}><span>导出 Markdown</span></button>
                    <div className="vocab-popover-divider" />
                    <button onClick={() => { onExitVocab?.(); setShowVocabMoreMenu(false); }}><span>返回文献库</span></button>
                  </div>
                )}
              </div>

              {detailCollapsed && (
                <button className="btn-icon detail-panel-toggle" title="显示单词详情" aria-label="显示单词详情" onClick={onToggleDetail}>
                  <PanelRightIcon open />
                </button>
              )}
            </>
          )}
        </div>

        {(showVocabMaskMenu || showVocabMoreMenu) && (
          <button className="vocab-menu-backdrop" aria-label="关闭菜单" onClick={() => { setShowVocabMaskMenu(false); setShowVocabMoreMenu(false); }} />
        )}

        {vocabReviewMode && (
          <VocabReviewSession
            words={vocabReviewWords}
            onExit={() => { setVocabReviewWords([]); onVocabReviewModeChange?.(false); onRefreshVocab?.(); }}
            onWordsUpdated={() => onRefreshVocab?.()}
          />
        )}

        {/* Vocab Word List */}
        <div className="vocab-grid" onClick={() => onSelectVocabWord?.(null)}>
          {words.length === 0 && (
            <div className="paper-empty vocab-empty">
              <p>单词本为空</p>
              <p className="paper-empty-hint">在阅读论文时选中英文单词，点击「添加到单词本」</p>
            </div>
          )}
          {words.length > 0 && displayedWords.length === 0 && (
            <div className="paper-empty vocab-empty">
              <p>当前筛选下没有单词</p>
              <button className="paper-empty-reset" onClick={(event) => { event.stopPropagation(); setVocabFilter("all"); }}>查看全部单词</button>
            </div>
          )}
          {displayedWords.map((w) => {
            const isSelected = selectedVocabWord?.id === w.id;
            const isChecked = selectedVocabIds.has(w.id);
            const isRevealed = revealedVocabIds.has(w.id);
            const wordMasked = vocabMask === "word" && !isRevealed;
            const meaningMasked = vocabMask === "meaning" && !isRevealed;
            const status = getVocabStatus(w);
            return (
              <article
                key={w.id}
                className={`vocab-card ${isSelected ? "selected" : ""} ${isChecked ? "checked" : ""}`}
                onClick={(e) => { e.stopPropagation(); onSelectVocabWord?.(w); }}
              >
                {vocabBatchMode && (
                  <input
                    className="vocab-card-checkbox"
                    type="checkbox"
                    checked={isChecked}
                    onChange={(e) => { e.stopPropagation(); toggleVocabSelect(w.id); }}
                    onClick={(e) => e.stopPropagation()}
                  />
                )}

                <div className="vocab-card-header">
                  <button
                    className={`vocab-card-word ${wordMasked ? "masked" : ""}`}
                    onClick={(event) => { event.stopPropagation(); if (wordMasked) toggleVocabReveal(w.id); }}
                    aria-label={wordMasked ? "揭示单词" : w.word}
                  >
                    {wordMasked ? <span className="vocab-mask-bar word" /> : w.word}
                  </button>
                  <button className="vocab-speak-button" title={`朗读 ${w.word}`} aria-label={`朗读 ${w.word}`} onClick={(event) => { event.stopPropagation(); speakWord(w.word); }}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9v6h4l5 4V5L9 9H5Z" /><path d="M17 9.5a4 4 0 0 1 0 5" /><path d="M19 7a7 7 0 0 1 0 10" /></svg>
                  </button>
                </div>

                <div className="vocab-card-meta">
                  <span className="vocab-card-phonetic">{w.phonetic || "暂无音标"}</span>
                  {w.pos && <span className="vocab-card-pos">{w.pos}</span>}
                </div>

                <button
                  className={`vocab-card-meaning ${meaningMasked ? "masked" : ""}`}
                  onClick={(event) => { event.stopPropagation(); if (meaningMasked) toggleVocabReveal(w.id); }}
                  aria-label={meaningMasked ? "揭示释义" : w.meaning || "暂无释义"}
                >
                  {meaningMasked ? <span className="vocab-mask-bar meaning" /> : (w.meaning || "暂无释义")}
                </button>

                {w.example && !wordMasked && (
                  <div className="vocab-card-example">{w.example}</div>
                )}

                <div className="vocab-card-footer">
                  <span className={`vocab-status ${status.className}`}>{status.label}</span>
                  <span className="vocab-mastery-dots" title={`掌握程度 ${w.mastery}/5`}>
                    {[1, 2, 3, 4, 5].map((level) => <span key={level} className={level <= w.mastery ? "filled" : ""} />)}
                  </span>
                  <time dateTime={w.created_at}>{new Date(w.created_at).toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" })}</time>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="middle-panel">
      {/* Toolbar */}
      <div className="panel-toolbar">
        {trashMode ? (
          <button className="btn-action btn-action-delete" onClick={() => {
            if (papers.length === 0) return;
            openDestructiveDialog({ kind: "empty" });
          }}>
            🗑️ 清空回收站
          </button>
        ) : (
          <button className="btn-action btn-action-import" onClick={() => setShowImportDialog(true)}>
            📥 导入文献
          </button>
        )}
        <div className="search-input-wrapper">
          <span className="search-input-icon">🔍</span>
          <ClearableSearchInput
            className="search-input"
            placeholder="搜索标题、出版物…"
            value={searchQuery}
            onChange={onSearchChange}
          />
        </div>
        {recentMode ? <span className="toolbar-mode-label">最近阅读</span> : !trashMode && (
          <>
            <PaperFilterPopover filters={paperFilters} onChange={onFiltersChange} />
            <PaperSortPopover sortBy={sortBy} sortDir={sortDir} onSortChange={onSortChange} onSortDirChange={onSortDirChange} />
          </>
        )}
        {!trashMode && <ViewModePopover value={viewMode} onChange={onViewModeChange} />}
        <button className="btn-icon" title="设置" onClick={onOpenSettings}>
          ⚙️
        </button>
        {viewMode === "list" && detailCollapsed && (
          <>
            <span className="toolbar-divider" />
            <button className="btn-icon detail-panel-toggle" title="显示论文详情" aria-label="显示论文详情" onClick={onToggleDetail}>
              <PanelRightIcon open />
            </button>
          </>
        )}
      </div>

      {/* Paper content */}
      {viewMode === "matrix" && !trashMode ? (
        <PaperAnalysisMatrix papers={papers} collections={collections} onOpenReader={onOpenReader} />
      ) : (
      <div className="paper-list-container" onClick={() => onSelectPaper(null)}>
        {papers.length === 0 && (
          <div className="paper-empty">
            {trashMode ? (
              <>
                <p>🗑️ 回收站为空</p>
                <p className="paper-empty-hint">没有已删除的文献</p>
              </>
            ) : recentMode ? (
              <>
                <p>🕘 暂无最近阅读</p>
                <p className="paper-empty-hint">打开论文阅读后会出现在这里</p>
              </>
            ) : (
              hasActiveFilters ? (
                <>
                  <p>没有符合筛选条件的文献</p>
                  <p className="paper-empty-hint">尝试调整筛选条件，或恢复显示全部文献</p>
                  <button className="paper-empty-reset" onClick={(e) => { e.stopPropagation(); onFiltersChange({}); }}>清除筛选</button>
                </>
              ) : (
                <>
                  <p>📭 还没有导入文献</p>
                  <p className="paper-empty-hint">点击「导入 PDF」或拖拽 PDF 文件到此处</p>
                </>
              )
            )}
          </div>
        )}
        {papers.map((paper) => {
          const statusDot = paper.reading_status === "read" ? "✅" : paper.reading_status === "reading" ? "⏳" : "📌";
          const isSelected = selectedPaper?.id === paper.id;
          const keywords = paper.keywords ? paper.keywords.split(",").map(k => k.trim()).filter(Boolean) : [];

          return (
            <div
              key={paper.id}
              className={`paper-card ${isSelected ? "selected" : ""}`}
              onClick={(e) => { e.stopPropagation(); onSelectPaper(paper); }}
              onDoubleClick={(e) => { e.stopPropagation(); onOpenReader(paper); }}
              onContextMenu={(e) => handlePaperContextMenu(e, paper)}
            >
              <div className="paper-card-left">
                <span className="paper-card-dot">{statusDot}</span>
              </div>
              <div className="paper-card-body">
                <div className="paper-card-title">{paper.title}</div>
                {paper.title_cn && <div className="paper-card-title-cn">{paper.title_cn}</div>}
                <div className="paper-card-meta">
                  {paper.journal && <span className="paper-card-meta-journal">{paper.journal}</span>}
                  {keywords.slice(0, 2).map((kw, i) => <span key={i} className="paper-card-tag">{kw}</span>)}
                  {keywords.length > 2 && <span className="paper-card-tag">+{keywords.length - 2}</span>}
                  {paper.year && <span className="paper-card-meta-year">{paper.year}</span>}
                </div>
              </div>
              <div className="paper-card-right" onClick={(e) => e.stopPropagation()}>
                <select
                  className="paper-card-status"
                  value={paper.reading_status || "unread"}
                  onChange={async (e) => {
                    const newStatus = e.target.value as "unread" | "reading" | "read";
                    try {
                      await db.updatePaper(paper.id, { reading_status: newStatus });
                      onPapersChanged();
                    } catch { /* ignore */ }
                  }}
                >
                  <option value="unread">未读</option>
                  <option value="reading">在读</option>
                  <option value="read">已读</option>
                </select>
              </div>
            </div>
          );
        })}
      </div>
      )}

      {/* Paper Context Menu */}
      {paperMenu && (
        <div
          className="context-menu paper-context-menu"
          style={{
            left: paperMenuLeft,
            top: Math.max(8, Math.min(paperMenu.y, window.innerHeight - 330)),
            position: "fixed",
          }}
          onClick={(e) => e.stopPropagation()}
          onMouseMove={(event) => {
            const overCategoryTrigger = (event.target as HTMLElement).closest(".context-menu-submenu");
            if (!overCategoryTrigger && categoryAction !== null) {
              setCategoryAction(null);
              setCategoryError("");
            }
          }}
        >
          <div className="context-menu-item paper-context-title" style={{ fontWeight: 600, color: "var(--text-muted)", cursor: "default", pointerEvents: "none" }}>
            📄 {paperMenu.paper.title.substring(0, 30)}
          </div>
          {!trashMode && (
            <>
              {selectedCollection !== undefined && !recentMode && (
                <>
                  <div className="context-menu-separator" />
                  <div className="context-menu-item"
                    onClick={() => void handleRemoveFromCurrent()}>
                    🗂️ 从“{collectionPaths.get(selectedCollection)?.split(" / ").at(-1) ?? "当前分类"}”中移除
                  </div>
                </>
              )}
              <div className="context-menu-separator" />
              <div
                className={`context-menu-item context-menu-submenu${categoryAction === "copy" ? " selected" : ""}`}
                onClick={() => { setCategoryAction("copy"); setCategoryError(""); }}
              >
                <span>📑 复制到分类</span><span>›</span>
              </div>
              {selectedCollection !== undefined && !recentMode && (
                <div
                  className={`context-menu-item context-menu-submenu${categoryAction === "move" ? " selected" : ""}`}
                  onClick={() => { setCategoryAction("move"); setCategoryError(""); }}
                >
                  <span>📁 移动到分类</span><span>›</span>
                </div>
              )}
            </>
          )}
          {!trashMode && (
            <>
              <div className="context-menu-separator" />
              <div
                className="context-menu-item"
                onClick={() => { db.openPaperFolder(paperMenu.paper.id); setPaperMenu(null); }}
              >
                📂 打开文件目录
              </div>
              <div className="context-menu-separator" />
              <div
                className="context-menu-item danger"
                onClick={() => {
                  openDestructiveDialog({ kind: "trash", paper: paperMenu.paper });
                }}
              >
                🗑️ 移至回收站
              </div>
            </>
          )}
          {trashMode && (
            <>
              <div className="context-menu-separator" />
              <div
                className="context-menu-item"
                onClick={() => {
                  Promise.resolve(onRestorePaper?.(paperMenu.paper.id)).catch((error) => alert(`恢复文献失败：${String(error)}`));
                  setPaperMenu(null);
                }}
              >
                🔄 恢复文献
              </div>
              <div
                className="context-menu-item danger"
                onClick={() => {
                  openDestructiveDialog({ kind: "delete", paper: paperMenu.paper });
                }}
              >
                ❌ 彻底删除
              </div>
            </>
          )}
        </div>
      )}

      {paperMenu && categoryAction && !trashMode && (
        <CategoryTreePanel
          key={`${paperMenu.paper.id}-${categoryAction}`}
          action={categoryAction}
          paper={paperMenu.paper}
          collections={collections}
          currentCollectionId={selectedCollection}
          x={paperMenuLeft + 236 + 316 <= window.innerWidth ? paperMenuLeft + 238 : Math.max(8, paperMenuLeft - 318)}
          y={Math.max(8, Math.min(paperMenu.y, window.innerHeight - 500))}
          error={categoryError}
          onChoose={(collectionId) => void handleCategoryChoice(collectionId)}
        />
      )}

      {/* Backdrop to close context menu on any click outside */}
      {paperMenu && (
        <div
          style={{ position: "fixed", inset: 0, zIndex: 999 }}
          onClick={handleClosePaperMenu}
          onContextMenu={(e) => { e.preventDefault(); handleClosePaperMenu(); }}
        />
      )}

      {destructiveDialog && (
        <div
          className="modal-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !destructiveBusy) setDestructiveDialog(null);
          }}
        >
          <div className="settings-dialog destructive-paper-dialog" role="dialog" aria-modal="true" aria-labelledby="destructive-paper-title">
            <div className="settings-header">
              <h2 id="destructive-paper-title">
                {destructiveDialog.kind === "trash" ? "移至回收站" : destructiveDialog.kind === "delete" ? "彻底删除文献" : "清空回收站"}
              </h2>
              <button className="btn-icon" disabled={destructiveBusy} onClick={() => setDestructiveDialog(null)} aria-label="关闭">✕</button>
            </div>
            <div className="settings-body destructive-paper-body">
              {destructiveDialog.paper && <p className="destructive-paper-name">《{destructiveDialog.paper.title}》</p>}
              {destructiveDialog.kind === "trash" && destructiveDialog.paper && (
                <>
                  <p>文献将从所有分类、全部文献和最近阅读中隐藏。PDF、笔记、批注及阅读进度会保留，恢复后重新显示。</p>
                  <div className="destructive-paper-memberships">
                    <strong>当前所属分类</strong>
                    {destructiveDialog.paper.collection_ids.length > 0 ? (
                      <ul>
                        {destructiveDialog.paper.collection_ids.map((id) => (
                          <li key={id}>{collectionPaths.get(id) ?? `已删除的分类 #${id}`}</li>
                        ))}
                      </ul>
                    ) : <span>当前文献未分类</span>}
                  </div>
                </>
              )}
              {destructiveDialog.kind === "delete" && (
                <p>该文献、PDF、笔记、批注、阅读进度及其他关联数据都会被清理，且不可恢复。</p>
              )}
              {destructiveDialog.kind === "empty" && (
                <p>回收站中的 {papers.length} 篇文献及其 PDF、笔记、批注、阅读进度和其他关联数据都会被清理，且不可恢复。</p>
              )}
              {destructiveError && <div className="destructive-paper-error">操作失败：{destructiveError}</div>}
            </div>
            <div className="settings-footer">
              <button className="btn-secondary" disabled={destructiveBusy} onClick={() => setDestructiveDialog(null)}>取消</button>
              <button
                className="btn-primary destructive-paper-confirm"
                disabled={destructiveBusy}
                onClick={() => void confirmDestructiveAction()}
              >
                {destructiveBusy ? "处理中…" : destructiveDialog.kind === "trash" ? "移至回收站" : "永久删除"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Dialog */}
      {showImportDialog && (
        <ImportDialog
          collections={collections}
          selectedCollectionId={selectedCollection}
          onClose={() => setShowImportDialog(false)}
          onImported={() => {
            setShowImportDialog(false);
            onPapersChanged();
          }}
        />
      )}
    </div>
  );
}
