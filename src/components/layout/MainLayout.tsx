import type { Collection, Paper, PaperFilters, PaperViewMode, VocabWord } from "../../types";
import { LeftSidebar } from "./LeftSidebar";
import { MiddlePanel } from "./MiddlePanel";
import { RightPanel } from "./RightPanel";
import { StatusBar } from "./StatusBar";
import { SettingsDialog } from "../dialogs/SettingsDialog";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import * as db from "../../services/db";

const DEFAULT_SIDEBAR_WIDTH = 220;
const DEFAULT_DETAIL_WIDTH = 420;
const LAYOUT_CACHE_KEY = "paperark-main-layout";
const PAPER_VIEW_MODE_KEY = "paperark-paper-view-mode";

function getInitialPaperViewMode(): PaperViewMode {
  return localStorage.getItem(PAPER_VIEW_MODE_KEY) === "matrix" ? "matrix" : "list";
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

interface LayoutPreferences {
  sidebarWidth: number;
  detailWidth: number;
  detailCollapsed: boolean;
}

let layoutPreferencesCache: LayoutPreferences | null = null;

function getInitialLayoutPreferences(): LayoutPreferences {
  if (layoutPreferencesCache) return layoutPreferencesCache;
  try {
    const stored = JSON.parse(localStorage.getItem(LAYOUT_CACHE_KEY) || "null") as Partial<LayoutPreferences> | null;
    layoutPreferencesCache = {
      sidebarWidth: typeof stored?.sidebarWidth === "number"
        ? clamp(stored.sidebarWidth, 180, 360)
        : DEFAULT_SIDEBAR_WIDTH,
      detailWidth: typeof stored?.detailWidth === "number"
        ? clamp(stored.detailWidth, 300, Math.max(300, window.innerWidth * 0.45))
        : DEFAULT_DETAIL_WIDTH,
      detailCollapsed: stored?.detailCollapsed === true,
    };
  } catch {
    layoutPreferencesCache = {
      sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
      detailWidth: DEFAULT_DETAIL_WIDTH,
      detailCollapsed: false,
    };
  }
  return layoutPreferencesCache;
}

function cacheLayoutPreferences(preferences: LayoutPreferences) {
  layoutPreferencesCache = preferences;
  localStorage.setItem(LAYOUT_CACHE_KEY, JSON.stringify(preferences));
}

interface Props {
  collections: Collection[];
  papers: Paper[];
  selectedCollection: number | undefined;
  expandedCollectionIds: Set<number>;
  setExpandedCollectionIds: React.Dispatch<React.SetStateAction<Set<number>>>;
  collectionTreeScrollTop: number;
  setCollectionTreeScrollTop: (scrollTop: number) => void;
  selectedPaper: Paper | null;
  searchQuery: string;
  sortBy: string;
  sortDir: string;
  paperFilters: PaperFilters;
  setSelectedCollection: (id: number | undefined) => void;
  setSelectedPaper: (paper: Paper | null) => void;
  setSearchQuery: (q: string) => void;
  setSortBy: (s: string) => void;
  setSortDir: (d: string) => void;
  setPaperFilters: (filters: PaperFilters) => void;
  loadCollections: () => void;
  loadPapers: () => void;
  openReader: (paper: Paper) => void;
  trashPapers?: Paper[];
  trashMode?: boolean;
  trashCount?: number;
  selectTrash?: () => void;
  loadTrash?: () => void;
  handleMoveToTrash?: (paperId: number) => void;
  handleRestorePaper?: (paperId: number) => void;
  handleEmptyTrash?: () => void;
  exitTrashMode?: () => void;
  handleDeletePermanently?: (paperId: number) => void;
  // Vocabulary
  vocabMode?: boolean;
  vocabWords?: VocabWord[];
  selectedVocabWord?: VocabWord | null;
  vocabSearch?: string;
  vocabSortBy?: string;
  vocabSortDir?: string;
  setSelectedVocabWord?: (w: VocabWord | null) => void;
  setVocabSearch?: (s: string) => void;
  setVocabSortBy?: (s: string) => void;
  setVocabSortDir?: (s: string) => void;
  openVocabMode?: () => void;
  exitVocabMode?: () => void;
  loadVocabWords?: () => void;
  recentMode?: boolean;
  recentPapers?: Paper[];
  selectRecent?: () => void;
  exitRecentMode?: () => void;
  loadRecentPapers?: () => void;
}

export function MainLayout({
  collections,
  papers,
  selectedCollection,
  expandedCollectionIds,
  setExpandedCollectionIds,
  collectionTreeScrollTop,
  setCollectionTreeScrollTop,
  selectedPaper,
  searchQuery,
  sortBy,
  sortDir,
  paperFilters,
  setSelectedCollection,
  setSelectedPaper,
  setSearchQuery,
  setSortBy,
  setSortDir,
  setPaperFilters,
  loadCollections,
  loadPapers,
  openReader,
  trashPapers,
  trashMode,
  trashCount,
  selectTrash,
  loadTrash,
  handleMoveToTrash,
  handleRestorePaper,
  handleEmptyTrash,
  exitTrashMode,
  handleDeletePermanently,
  vocabMode,
  vocabWords,
  selectedVocabWord,
  vocabSearch,
  vocabSortBy,
  vocabSortDir,
  setSelectedVocabWord,
  setVocabSearch,
  setVocabSortBy,
  setVocabSortDir,
  openVocabMode,
  exitVocabMode,
  loadVocabWords,
  recentMode,
  recentPapers,
  selectRecent,
  exitRecentMode,
  loadRecentPapers,
}: Props) {
  const initialLayout = getInitialLayoutPreferences();
  const [showSettings, setShowSettings] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(initialLayout.sidebarWidth);
  const [detailWidth, setDetailWidth] = useState(initialLayout.detailWidth);
  const [detailCollapsed, setDetailCollapsed] = useState(initialLayout.detailCollapsed);
  const [paperViewMode, setPaperViewMode] = useState<PaperViewMode>(getInitialPaperViewMode);
  const [vocabReviewMode, setVocabReviewMode] = useState(false);

  useEffect(() => {
    Promise.all([
      db.getConfig("sidebar_width"),
      db.getConfig("detail_panel_width"),
      db.getConfig("detail_panel_collapsed"),
    ]).then(([savedSidebar, savedDetail, savedCollapsed]) => {
      const sidebar = savedSidebar === null ? initialLayout.sidebarWidth : Number(savedSidebar);
      const detail = savedDetail === null ? initialLayout.detailWidth : Number(savedDetail);
      const preferences = {
        sidebarWidth: Number.isFinite(sidebar) ? clamp(sidebar, 180, 360) : initialLayout.sidebarWidth,
        detailWidth: Number.isFinite(detail) ? clamp(detail, 300, Math.max(300, window.innerWidth * 0.45)) : initialLayout.detailWidth,
        detailCollapsed: savedCollapsed === null ? initialLayout.detailCollapsed : savedCollapsed === "true",
      };
      cacheLayoutPreferences(preferences);
      setSidebarWidth(preferences.sidebarWidth);
      setDetailWidth(preferences.detailWidth);
      setDetailCollapsed(preferences.detailCollapsed);
    }).catch(() => {});
    // The initial snapshot is intentionally fixed for this mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persistWidth = useCallback((key: string, value: number) => {
    const current = getInitialLayoutPreferences();
    cacheLayoutPreferences({
      ...current,
      sidebarWidth: key === "sidebar_width" ? value : current.sidebarWidth,
      detailWidth: key === "detail_panel_width" ? value : current.detailWidth,
    });
    db.setConfig(key, String(Math.round(value))).catch(() => {});
  }, []);

  const startResize = useCallback((side: "left" | "right", event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = side === "left" ? sidebarWidth : detailWidth;
    document.body.classList.add("is-panel-resizing");

    const handleMove = (moveEvent: PointerEvent) => {
      if (side === "left") {
        setSidebarWidth(clamp(startWidth + moveEvent.clientX - startX, 180, 360));
      } else {
        setDetailWidth(clamp(startWidth - moveEvent.clientX + startX, 300, Math.max(300, window.innerWidth * 0.45)));
      }
    };
    const handleUp = (upEvent: PointerEvent) => {
      document.removeEventListener("pointermove", handleMove);
      document.removeEventListener("pointerup", handleUp);
      document.body.classList.remove("is-panel-resizing");
      const value = side === "left"
        ? clamp(startWidth + upEvent.clientX - startX, 180, 360)
        : clamp(startWidth - upEvent.clientX + startX, 300, Math.max(300, window.innerWidth * 0.45));
      persistWidth(side === "left" ? "sidebar_width" : "detail_panel_width", value);
    };
    document.addEventListener("pointermove", handleMove);
    document.addEventListener("pointerup", handleUp);
  }, [detailWidth, persistWidth, sidebarWidth]);

  const toggleDetail = useCallback(() => {
    setDetailCollapsed((current) => {
      const next = !current;
      const cached = getInitialLayoutPreferences();
      cacheLayoutPreferences({ ...cached, detailCollapsed: next });
      db.setConfig("detail_panel_collapsed", String(next)).catch(() => {});
      return next;
    });
  }, []);

  const layoutStyle = {
    "--sidebar-width": `${sidebarWidth}px`,
    "--right-panel-width": `${detailWidth}px`,
  } as CSSProperties;

  const filteredRecentPapers = useMemo(() => {
    if (!recentMode) return recentPapers ?? [];
    const query = searchQuery.trim().toLowerCase();
    if (!query) return recentPapers ?? [];
    return (recentPapers ?? []).filter((paper) =>
      [paper.title, paper.title_cn, paper.authors, paper.journal, paper.keywords]
        .some((value) => value?.toLowerCase().includes(query)),
    );
  }, [recentMode, recentPapers, searchQuery]);

  const displayedPapers = trashMode
    ? (trashPapers ?? [])
    : recentMode
      ? filteredRecentPapers
      : papers;
  const activeViewMode: PaperViewMode = trashMode || vocabMode ? "list" : paperViewMode;
  const changePaperViewMode = useCallback((mode: PaperViewMode) => {
    setPaperViewMode(mode);
    localStorage.setItem(PAPER_VIEW_MODE_KEY, mode);
  }, []);

  return (
    <div className="main-layout">
      <div className="main-content" style={layoutStyle}>
        <LeftSidebar
          collections={collections}
          selectedCollection={selectedCollection}
          expandedCollectionIds={expandedCollectionIds}
          setExpandedCollectionIds={setExpandedCollectionIds}
          treeScrollTop={collectionTreeScrollTop}
          onTreeScrollTopChange={setCollectionTreeScrollTop}
          onSelectCollection={(id) => {
            if (vocabMode && exitVocabMode) exitVocabMode();
            if (trashMode && exitTrashMode) exitTrashMode();
            if (recentMode && exitRecentMode) exitRecentMode();
            setSelectedCollection(id);
          }}
          onCollectionsChanged={loadCollections}
          trashMode={trashMode ?? false}
          onSelectTrash={() => selectTrash?.()}
          trashCount={trashCount ?? 0}
          vocabMode={vocabMode}
          onOpenVocab={() => openVocabMode?.()}
          recentMode={recentMode}
          onSelectRecent={() => selectRecent?.()}
        />
        <div
          className="panel-resizer panel-resizer-left"
          role="separator"
          aria-label="调整文献库宽度"
          aria-orientation="vertical"
          onPointerDown={(event) => startResize("left", event)}
          onDoubleClick={() => { setSidebarWidth(DEFAULT_SIDEBAR_WIDTH); persistWidth("sidebar_width", DEFAULT_SIDEBAR_WIDTH); }}
        />
        <MiddlePanel
          papers={displayedPapers}
          collections={collections}
          searchQuery={searchQuery}
          sortBy={sortBy}
          sortDir={sortDir}
          paperFilters={paperFilters}
          selectedCollection={selectedCollection}
          selectedPaper={selectedPaper}
          onSearchChange={setSearchQuery}
          onSortChange={setSortBy}
          onSortDirChange={setSortDir}
          onFiltersChange={setPaperFilters}
          onSelectPaper={setSelectedPaper}
          onPapersChanged={trashMode ? loadTrash! : recentMode ? loadRecentPapers! : loadPapers}
          onOpenSettings={() => setShowSettings(true)}
          onOpenReader={openReader}
          trashMode={trashMode}
          recentMode={recentMode}
          onMoveToTrash={handleMoveToTrash}
          onRestorePaper={handleRestorePaper}
          onEmptyTrash={handleEmptyTrash}
          onDeletePermanently={handleDeletePermanently}
          vocabMode={vocabMode}
          vocabWords={vocabWords}
          selectedVocabWord={selectedVocabWord}
          vocabSearch={vocabSearch}
          vocabSortBy={vocabSortBy}
          vocabSortDir={vocabSortDir}
          onSelectVocabWord={setSelectedVocabWord}
          onVocabSearchChange={setVocabSearch ?? (() => {})}
          onVocabSortChange={setVocabSortBy ?? (() => {})}
          onVocabSortDirChange={setVocabSortDir ?? (() => {})}
          onExitVocab={exitVocabMode ?? (() => {})}
          onRefreshVocab={loadVocabWords ?? (() => {})}
          vocabReviewMode={vocabReviewMode}
          onVocabReviewModeChange={setVocabReviewMode}
          detailCollapsed={detailCollapsed}
          onToggleDetail={toggleDetail}
          viewMode={activeViewMode}
          onViewModeChange={changePaperViewMode}
        />
        {activeViewMode === "list" && !detailCollapsed && (
          <>
            <div
              className="panel-resizer panel-resizer-right"
              role="separator"
              aria-label="调整论文详情宽度"
              aria-orientation="vertical"
              onPointerDown={(event) => startResize("right", event)}
              onDoubleClick={() => { setDetailWidth(DEFAULT_DETAIL_WIDTH); persistWidth("detail_panel_width", DEFAULT_DETAIL_WIDTH); }}
            />
            <RightPanel
              key={vocabMode ? `vocab-${selectedVocabWord?.id ?? "empty"}` : `paper-${selectedPaper?.id ?? "empty"}`}
              paper={selectedPaper}
              collections={collections}
              onPaperUpdated={() => {
                loadPapers();
                if (recentMode) loadRecentPapers?.();
              }}
              vocabMode={vocabMode}
              vocabWord={selectedVocabWord}
              onVocabWordUpdated={() => loadVocabWords?.()}
              onVocabWordChanged={(w) => setSelectedVocabWord?.(w)}
              onToggleDetail={toggleDetail}
            />
          </>
        )}
      </div>
      <StatusBar
        paperCount={displayedPapers.length}
        selectedCollectionId={selectedCollection}
        collections={collections}
        vocabMode={vocabMode}
        vocabCount={vocabWords?.length}
        trashMode={trashMode}
        trashCount={trashPapers?.length}
        recentMode={recentMode}
      />
      {showSettings && (
        <SettingsDialog onClose={() => setShowSettings(false)} />
      )}
    </div>
  );
}
