import { useState, useRef, useCallback, useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Paper, PaperSegment, ExtractionStatus } from "../../types";
import * as db from "../../services/db";
import { PdfViewer, type PdfViewerHandle } from "./PdfViewer";
import { SegmentPanel, type ReaderColors } from "./SegmentPanel";
import { VocabPanel } from "./VocabPanel";
import { NotePanel } from "./NotePanel";

interface Props {
  paper: Paper;
  onClose: () => void;
  onStatusChange?: () => void;
  onSwitchPaper?: (paperId: number) => void;
}

interface SearchMatch {
  segment: PaperSegment;
  source: "original" | "translation";
  matchedText: string;
}

interface TransState {
  status: "idle" | "loading" | "streaming" | "done" | "error";
  text: string;
  error?: string;
}

interface ReaderTypography extends ReaderColors {
  sourceFont: string;
  translationFont: string;
  sourceScale: number;
  translationScale: number;
  lineHeight: number;
}

const TYPOGRAPHY_STORAGE_KEY = "paperark-reader-typography";
const DEFAULT_TYPOGRAPHY: ReaderTypography = {
  sourceFont: '"Times New Roman", Times, serif',
  translationFont: 'SimSun, "Songti SC", serif',
  sourceScale: 14,
  translationScale: 13,
  lineHeight: 1.75,
  readerBackground: "#FFFFFF",
  sourceText: "#1A1A2E",
  translationBackground: "#F8F5FF",
  translationText: "#4C1D95",
};

function readSavedColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toUpperCase() : fallback;
}

function loadTypography(): ReaderTypography {
  try {
    const saved = JSON.parse(localStorage.getItem(TYPOGRAPHY_STORAGE_KEY) || "null") as Partial<ReaderTypography> | null;
    if (!saved) return DEFAULT_TYPOGRAPHY;
    return {
      sourceFont: typeof saved.sourceFont === "string" ? saved.sourceFont : DEFAULT_TYPOGRAPHY.sourceFont,
      translationFont: typeof saved.translationFont === "string" ? saved.translationFont : DEFAULT_TYPOGRAPHY.translationFont,
      sourceScale: typeof saved.sourceScale === "number" ? Math.min(20, Math.max(12, saved.sourceScale)) : DEFAULT_TYPOGRAPHY.sourceScale,
      translationScale: typeof saved.translationScale === "number" ? Math.min(20, Math.max(12, saved.translationScale)) : DEFAULT_TYPOGRAPHY.translationScale,
      lineHeight: [1.5, 1.75, 2].includes(saved.lineHeight ?? 0) ? saved.lineHeight! : DEFAULT_TYPOGRAPHY.lineHeight,
      readerBackground: readSavedColor(saved.readerBackground, DEFAULT_TYPOGRAPHY.readerBackground),
      sourceText: readSavedColor(saved.sourceText, DEFAULT_TYPOGRAPHY.sourceText),
      translationBackground: readSavedColor(saved.translationBackground, DEFAULT_TYPOGRAPHY.translationBackground),
      translationText: readSavedColor(saved.translationText, DEFAULT_TYPOGRAPHY.translationText),
    };
  } catch {
    return DEFAULT_TYPOGRAPHY;
  }
}

export function ReaderView({ paper, onClose, onStatusChange, onSwitchPaper }: Props) {
  const [activeSegmentId, setActiveSegmentId] = useState<number | null>(null);
  const [extractionStatus, setExtractionStatus] = useState<ExtractionStatus>(paper.extraction_status);
  const [segments, setSegments] = useState<PaperSegment[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [showPdf, setShowPdf] = useState(true);
  const [showText, setShowText] = useState(true);
  const [layoutSwapped, setLayoutSwapped] = useState(false);
  const [typography, setTypography] = useState<ReaderTypography>(loadTypography);
  const rightPanelRef = useRef<HTMLDivElement>(null);
  const panesRef = useRef<HTMLDivElement>(null);
  const initialWidthRef = useRef(380);
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);
  const pdfViewerRef = useRef<PdfViewerHandle>(null);
  const segmentsRef = useRef<PaperSegment[]>([]);
  const [showVocabPanel, setShowVocabPanel] = useState(false);
  const [showNotePanel, setShowNotePanel] = useState(false);
  const [extractProgress, setExtractProgress] = useState<{ percent: number; message: string } | null>(null);
  const [recentPapers, setRecentPapers] = useState<Paper[]>([]);
  const [showRecent, setShowRecent] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [showProgress, setShowProgress] = useState(false);
  const [initialTextScrollRatio, setInitialTextScrollRatio] = useState<number | undefined>(undefined);
  const [initialTextAnchorSegmentId, setInitialTextAnchorSegmentId] = useState<number | null | undefined>(undefined);
  const [initialTextAnchorOffsetRatio, setInitialTextAnchorOffsetRatio] = useState(0);
  const [referenceSegmentOverrideId, setReferenceSegmentOverrideId] = useState<number | null | undefined>(undefined);
  const textScrollRatioRef = useRef(0);
  const textAnchorSegmentIdRef = useRef<number | null>(null);
  const textAnchorOffsetRatioRef = useRef(0);
  const referenceSegmentOverrideRef = useRef<number | null>(null);
  const textPositionSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    localStorage.setItem(TYPOGRAPHY_STORAGE_KEY, JSON.stringify(typography));
  }, [typography]);

  // ── Search state ──
  const [searchQuery, setSearchQuery] = useState("");
  const [searchMatches, setSearchMatches] = useState<SearchMatch[]>([]);
  const [currentMatchIndex, setCurrentMatchIndex] = useState(-1);
  const [showSearch, setShowSearch] = useState(false);
  const [translations, setTranslations] = useState<Record<number, TransState>>({});
  const searchInputRef = useRef<HTMLInputElement>(null);
  const isSearching = showSearch && searchQuery.trim().length > 0;

  // Reset state + load segments when paper changes
  useEffect(() => {
    const s = paper.extraction_status;
    setExtractionStatus(s);
    setSegments([]);
    setActiveSegmentId(null);
    setExtracting(false);
    setShowProgress(false);
    setExtractProgress(null);
    setTranslations({});
    segmentsRef.current = [];
    // Immediately load segments if already extracted
    if (s === "done") {
      db.listSegments(paper.id).then((segs) => { setSegments(segs); segmentsRef.current = segs; }).catch(() => {});
    }
  }, [paper.id]);

  // Load recent papers for dropdown
  useEffect(() => { db.listRecentPapers().then(setRecentPapers).catch(() => {}); }, [paper.id]);

  // Close recent dropdown on outside click
  useEffect(() => {
    if (!showRecent) return;
    const h = () => setShowRecent(false);
    const timer = setTimeout(() => document.addEventListener("click", h), 100);
    return () => { clearTimeout(timer); document.removeEventListener("click", h); };
  }, [showRecent]);

  // Listen for extraction progress events
  useEffect(() => {
    let cancelled = false;
    const setup = async () => {
      const unlisten = await listen<{ percent: number; message: string; stage: string; elapsed_secs: number }>(
        "extraction-progress", (event) => {
          if (cancelled) return;
          setExtractProgress({ percent: event.payload.percent, message: event.payload.message });
          if (event.payload.stage === "done") {
            setExtractProgress(null);
            setShowProgress(false);
          }
        });
      return unlisten;
    };
    const p = setup();
    return () => { cancelled = true; p.then((u) => u()); };
  }, []);

  // Reload segments when extraction finishes
  useEffect(() => {
    if (extractionStatus === "done") {
      db.listSegments(paper.id).then((s) => { setSegments(s); segmentsRef.current = s; }).catch(() => {});
    }
  }, [extractionStatus, paper.id]);

  // Use refs for restore values so they survive across effects
  const restorePageRef = useRef<number | null>(null);
  const restoreSegRef = useRef<number | null>(null);
  const [initialPage, setInitialPage] = useState<number | undefined>(undefined);
  const [initialPageOffsetRatio, setInitialPageOffsetRatio] = useState(0);
  const [initialPdfScale, setInitialPdfScale] = useState<number | undefined>(undefined);

  // Load reader state on mount
  useEffect(() => {
    let cancelled = false;
    restorePageRef.current = null;
    restoreSegRef.current = null;
    setInitialPage(undefined);
    setInitialPageOffsetRatio(0);
    setInitialPdfScale(undefined);
    setInitialTextScrollRatio(undefined);
    setInitialTextAnchorSegmentId(undefined);
    setInitialTextAnchorOffsetRatio(0);
    setReferenceSegmentOverrideId(undefined);
    textScrollRatioRef.current = 0;
    textAnchorSegmentIdRef.current = null;
    textAnchorOffsetRatioRef.current = 0;
    referenceSegmentOverrideRef.current = null;
    db.loadReaderState(paper.id).then((s) => {
      if (cancelled) return;
      setInitialTextScrollRatio(s?.text_scroll_ratio ?? 0);
      textScrollRatioRef.current = s?.text_scroll_ratio ?? 0;
      setInitialTextAnchorSegmentId(s?.text_anchor_segment_id ?? null);
      setInitialTextAnchorOffsetRatio(s?.text_anchor_offset_ratio ?? 0);
      textAnchorSegmentIdRef.current = s?.text_anchor_segment_id ?? null;
      textAnchorOffsetRatioRef.current = s?.text_anchor_offset_ratio ?? 0;
      setReferenceSegmentOverrideId(s?.reference_segment_override_id ?? null);
      referenceSegmentOverrideRef.current = s?.reference_segment_override_id ?? null;
      if (!s) return;
      setInitialPdfScale(s.pdf_scale || 1.2);
      setInitialPageOffsetRatio(s.pdf_page_offset_ratio ?? 0);
      setShowPdf(s.show_pdf !== false);
      setShowText(s.show_text !== false);
      if (s.right_panel_width && s.right_panel_width > 100) {
        initialWidthRef.current = s.right_panel_width;
        if (rightPanelRef.current) rightPanelRef.current.style.width = `${s.right_panel_width}px`;
      }
      if (s.pdf_page && s.pdf_page >= 1) {
        restorePageRef.current = s.pdf_page;
        setInitialPage(s.pdf_page);
      }
      // For legacy states without a saved text position, retain the previous
      // segment-based restore. Once a position exists, the scroll ratio is the
      // canonical text location and must not be overwritten by segment centering.
      if (s.active_segment_id && (s.text_scroll_ratio ?? 0) === 0) {
        restoreSegRef.current = s.active_segment_id;
      }
    }).catch(() => {
      if (!cancelled) {
        setInitialTextScrollRatio(0);
        setInitialTextAnchorSegmentId(null);
        setReferenceSegmentOverrideId(null);
      }
    });
    return () => { cancelled = true; };
  }, [paper.id]);

  // After segments + PDF are both ready, restore the segment highlight
  const handlePdfReady = useCallback(() => {
    const segId = restoreSegRef.current;
    if (segId !== null) {
      const seg = segmentsRef.current.find((s) => s.id === segId);
      if (seg) {
        setActiveSegmentId(segId);
        requestAnimationFrame(() => {
          pdfViewerRef.current?.scrollToSegment(seg);
        });
      }
      restoreSegRef.current = null;
    }
  }, []);

  const saveCurrentReaderState = useCallback(() => {
    const pdfPosition = pdfViewerRef.current?.getReadingPosition() ?? { page: 1, offsetRatio: 0 };
    const s = pdfViewerRef.current?.getCurrentScale() ?? 1.2;
    return db.saveReaderState({
      paper_id: paper.id,
      pdf_page: pdfPosition.page,
      pdf_scale: s,
      pdf_page_offset_ratio: pdfPosition.offsetRatio,
      show_pdf: showPdf,
      show_text: showText,
      text_scale: typography.sourceScale,
      text_scroll_ratio: textScrollRatioRef.current,
      text_anchor_segment_id: textAnchorSegmentIdRef.current,
      text_anchor_offset_ratio: textAnchorOffsetRatioRef.current,
      reference_segment_override_id: referenceSegmentOverrideRef.current,
      right_panel_width: initialWidthRef.current,
      active_segment_id: activeSegmentId,
      updated_at: "",
    });
  }, [paper.id, showPdf, showText, typography.sourceScale, activeSegmentId]);

  const handleTextPositionChange = useCallback((position: { ratio: number; anchorSegmentId: number | null; anchorOffsetRatio: number }) => {
    textScrollRatioRef.current = position.ratio;
    textAnchorSegmentIdRef.current = position.anchorSegmentId;
    textAnchorOffsetRatioRef.current = position.anchorOffsetRatio;
    if (textPositionSaveTimerRef.current) clearTimeout(textPositionSaveTimerRef.current);
    textPositionSaveTimerRef.current = setTimeout(() => {
      textPositionSaveTimerRef.current = null;
      saveCurrentReaderState().catch(() => {});
    }, 900);
  }, [saveCurrentReaderState]);

  const handlePdfPositionChange = useCallback(() => {
    if (textPositionSaveTimerRef.current) clearTimeout(textPositionSaveTimerRef.current);
    textPositionSaveTimerRef.current = setTimeout(() => {
      textPositionSaveTimerRef.current = null;
      saveCurrentReaderState().catch(() => {});
    }, 900);
  }, [saveCurrentReaderState]);

  const handleReferenceSegmentOverrideChange = useCallback((segmentId: number | null) => {
    referenceSegmentOverrideRef.current = segmentId;
    setReferenceSegmentOverrideId(segmentId);
    if (textPositionSaveTimerRef.current) clearTimeout(textPositionSaveTimerRef.current);
    textPositionSaveTimerRef.current = setTimeout(() => {
      textPositionSaveTimerRef.current = null;
      saveCurrentReaderState().catch(() => {});
    }, 300);
  }, [saveCurrentReaderState]);

  useEffect(() => () => {
    if (textPositionSaveTimerRef.current) clearTimeout(textPositionSaveTimerRef.current);
  }, [paper.id]);

  // Handle close with state save
  const handleClose = useCallback(async () => {
    if (textPositionSaveTimerRef.current) clearTimeout(textPositionSaveTimerRef.current);
    await saveCurrentReaderState().catch(() => {});
    onClose();
  }, [onClose, saveCurrentReaderState]);

  // Poll extraction
  useEffect(() => {
    if (extractionStatus !== "processing") return;
    const interval = setInterval(async () => {
      try {
        const status = await db.getExtractionStatus(paper.id) as ExtractionStatus;
        if (status === "done" || status === "failed") {
          clearInterval(interval);
          setExtractionStatus(status);
          onStatusChange?.();
        }
      } catch { /* ignore */ }
    }, 3000);
    return () => clearInterval(interval);
  }, [extractionStatus, paper.id, onStatusChange]);

  const handleStartExtraction = useCallback(() => {
    setShowConfirm(true);
  }, []);

  const handleConfirmExtract = useCallback(async () => {
    setShowConfirm(false);
    setShowProgress(true);
    setExtracting(true);
    try {
      await db.startExtraction(paper.id);
      setExtractionStatus("processing");
    } catch { /* ignore */ }
    setExtracting(false);
  }, [paper.id]);

  const handleSegmentClick = useCallback((segment: PaperSegment) => {
    setActiveSegmentId(segment.id);
    requestAnimationFrame(() => { pdfViewerRef.current?.scrollToSegment(segment); });
  }, []);

  const handlePdfAreaClick = useCallback((segment: PaperSegment) => {
    setActiveSegmentId(segment.id);
  }, []);

  const handleTextScaleDown = useCallback(() => setTypography((current) => ({ ...current, sourceScale: Math.max(12, current.sourceScale - 1) })), []);
  const handleTextScaleUp = useCallback(() => setTypography((current) => ({ ...current, sourceScale: Math.min(20, current.sourceScale + 1) })), []);
  const handleResetTypography = useCallback(() => {
    setTypography(DEFAULT_TYPOGRAPHY);
  }, []);
  const handleHideText = useCallback(() => setShowText(false), []);
  const handleShowPdf = useCallback(() => setShowPdf(true), []);
  const handleHidePdf = useCallback(() => setShowPdf(false), []);
  const handleShowText = useCallback(() => setShowText(true), []);
  const handleCloseVocab = useCallback(() => setShowVocabPanel(false), []);

  // ── Search: compute matches in segments ──
  const computeSearchMatches = useCallback((q: string): SearchMatch[] => {
    if (!q.trim()) return [];
    const lowerQ = q.toLowerCase();
    const matches: SearchMatch[] = [];
    for (const seg of segments) {
      const originalText = seg.text || "";
      if (originalText.toLowerCase().includes(lowerQ)) {
        matches.push({ segment: seg, source: "original", matchedText: originalText });
      }

      const trans = translations[seg.id];
      const translatedText = trans?.text || "";
      const searchableTranslation =
        translatedText && (trans.status === "streaming" || trans.status === "done");
      if (searchableTranslation && translatedText.toLowerCase().includes(lowerQ)) {
        matches.push({ segment: seg, source: "translation", matchedText: translatedText });
      }
    }
    return matches;
  }, [segments, translations]);

  // Recompute matches when query or segments change
  useEffect(() => {
    const matches = isSearching ? computeSearchMatches(searchQuery) : [];
    setSearchMatches(matches);
    setCurrentMatchIndex((prev) => {
      if (matches.length === 0) return -1;
      return prev >= matches.length ? matches.length - 1 : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, segments, translations]);

  const searchGoToMatch = useCallback(
    (index: number) => {
      if (searchMatches.length === 0) return;
      const clamped = Math.max(0, Math.min(index, searchMatches.length - 1));
      setCurrentMatchIndex(clamped);
      const match = searchMatches[clamped];
      // Jump PDF to corresponding page
      pdfViewerRef.current?.scrollToSegment(match.segment);
      // Also set active segment to scroll in text panel
      setActiveSegmentId(match.segment.id);
    },
    [searchMatches],
  );

  const searchNext = useCallback(() => {
    const next = currentMatchIndex + 1 >= searchMatches.length ? 0 : currentMatchIndex + 1;
    searchGoToMatch(next);
  }, [currentMatchIndex, searchMatches.length, searchGoToMatch]);

  const searchPrev = useCallback(() => {
    const prev = currentMatchIndex - 1 < 0 ? searchMatches.length - 1 : currentMatchIndex - 1;
    searchGoToMatch(prev);
  }, [currentMatchIndex, searchMatches.length, searchGoToMatch]);

  const closeSearch = useCallback(() => {
    setSearchQuery("");
    setSearchMatches([]);
    setCurrentMatchIndex(-1);
    setShowSearch(false);
  }, []);

  const toggleSearch = useCallback(() => {
    if (showSearch) {
      closeSearch();
    } else {
      setSearchQuery("");
      setSearchMatches([]);
      setCurrentMatchIndex(-1);
      setShowSearch(true);
      setTimeout(() => searchInputRef.current?.focus(), 0);
    }
  }, [showSearch, closeSearch]);

  // ── Keyboard shortcut: Ctrl+F toggle search ──
  const showSearchRef = useRef(showSearch);
  showSearchRef.current = showSearch;
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === "f") {
        e.preventDefault();
        if (!showSearchRef.current) {
          setSearchQuery("");
          setSearchMatches([]);
          setCurrentMatchIndex(-1);
          setShowSearch(true);
        }
        setTimeout(() => searchInputRef.current?.focus(), 0);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const bothVisible = showPdf && showText;

  return (
    <div className="reader-view">
      {/* Reader Toolbar */}
      <div className="reader-toolbar">
        <button className="btn-text" onClick={handleClose}>🏠 返回</button>
        <span className="reader-toolbar-sep" />
        <div className="recent-dropdown-wrap">
          <button
            className={`btn-text${showRecent ? " active" : ""}`}
            onClick={(e) => { e.stopPropagation(); setShowRecent(!showRecent); }}
          >
            📄 切换论文 ▾
          </button>
          {showRecent && (
            <div className="recent-dropdown">
              <div className="recent-dropdown-title">📖 最近阅读</div>
              {recentPapers.length === 0 && (
                <div className="recent-dropdown-empty">暂无最近阅读记录</div>
              )}
              {recentPapers.map((rp) => (
                <div
                  key={rp.id}
                  className={`recent-dropdown-item${rp.id === paper.id ? " current" : ""}`}
                  onClick={async () => {
                    setShowRecent(false);
                    if (rp.id !== paper.id && onSwitchPaper) {
                      // Save both PDF and extracted-text positions before switching.
                      if (textPositionSaveTimerRef.current) clearTimeout(textPositionSaveTimerRef.current);
                      await saveCurrentReaderState().catch(() => {});
                      onSwitchPaper(rp.id);
                    }
                  }}
                >
                  <span className="recent-dot">{rp.id === paper.id ? "●" : "○"}</span>
                  <span className="recent-item-title">{rp.title}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <span className="reader-toolbar-sep" />
        <span className="reader-title" title={paper.title}>{paper.title}</span>
        <span className="reader-toolbar-sep" />
        {extractionStatus === "pending" && (
          <button className="btn-text" onClick={handleStartExtraction} disabled={extracting}>🚀 提取全文</button>
        )}
        {extractionStatus === "processing" && !showProgress && (
          <button className="btn-text" onClick={handleStartExtraction} disabled={extracting}>🔄 重新提取</button>
        )}
        {extractionStatus === "processing" && showProgress && (
          <span className="extraction-processing-badge">
            <span className="loading-spinner-small" /> 解析中...
          </span>
        )}
        {extractionStatus === "failed" && (
          <button className="btn-text" onClick={handleStartExtraction} disabled={extracting}>🔄 重试提取</button>
        )}
        {extractionStatus === "done" && (
          <button className="btn-text" onClick={handleStartExtraction} disabled={extracting}>🔄 重新提取</button>
        )}
        <span className="reader-toolbar-sep" />
        <div className="reader-search-anchor">
          <button className="btn-text" onClick={() => toggleSearch()}>🔍 搜索</button>
          {showSearch && (
            <div className="reader-search-popover">
              <input
                ref={searchInputRef}
                type="text"
                className="search-popover-input"
                placeholder="搜索原文/译文"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.shiftKey ? searchPrev() : searchNext();
                  } else if (e.key === "Escape") {
                    closeSearch();
                  }
                }}
              />
              <span className="search-match-count">
                {searchMatches.length > 0
                  ? `${currentMatchIndex + 1}/${searchMatches.length}`
                  : "0/0"}
              </span>
              <button
                className="btn-icon btn-search-nav"
                onClick={searchPrev}
                disabled={!isSearching}
                title="上一个 (Shift+Enter)"
              >
                ▲
              </button>
              <button
                className="btn-icon btn-search-nav"
                onClick={searchNext}
                disabled={!isSearching}
                title="下一个 (Enter)"
              >
                ▼
              </button>
              <button
                className="btn-icon btn-search-close"
                onClick={closeSearch}
                title="关闭搜索 (Esc)"
              >
                ✕
              </button>
            </div>
          )}
        </div>
        <span className="reader-toolbar-sep" />
        <button className="btn-text" onClick={() => setLayoutSwapped((v) => !v)}>↔️ 交换布局</button>
        <span className="reader-toolbar-sep" />
        <button className="btn-text" onClick={() => setShowVocabPanel(!showVocabPanel)}>📖 单词本</button>
        <span className="reader-toolbar-sep" />
        <button className="btn-text" onClick={() => setShowNotePanel(!showNotePanel)}>📝 笔记</button>
      </div>

      {/* Dual Pane */}
      <div
        ref={panesRef}
        className="reader-panes"
        style={{ flexDirection: layoutSwapped ? "row-reverse" : "row" }}
        onMouseMove={(e) => {
          if (!dragRef.current || !bothVisible) return;
          const rawDx = dragRef.current.startX - e.clientX;
          // Invert direction when swapped so drag feels natural
          const dx = layoutSwapped ? -rawDx : rawDx;
          const containerW = panesRef.current?.clientWidth ?? window.innerWidth;
          const maxW = containerW - 300; // leave ≥300px for the other panel
          const newW = Math.min(maxW, Math.max(200, dragRef.current.startW + dx));
          initialWidthRef.current = newW;
          if (rightPanelRef.current) rightPanelRef.current.style.width = `${newW}px`;
        }}
        onMouseUp={() => { dragRef.current = null; }}
        onMouseLeave={() => { dragRef.current = null; }}
      >
        {showPdf && (
          <div className="reader-pane-left">
            <PdfViewer
              ref={pdfViewerRef}
              paperId={paper.id}
              segments={segments}
              initialPage={initialPage}
              initialPageOffsetRatio={initialPageOffsetRatio}
              initialScale={initialPdfScale}
              onSegmentClick={handlePdfAreaClick}
              onPositionChange={handlePdfPositionChange}
              onReady={handlePdfReady}
              onHidePdf={showText ? handleHidePdf : undefined}
              onShowText={!showText ? handleShowText : undefined}
            />
          </div>
        )}

        {bothVisible && (
          <div
            className="reader-pane-divider"
            onMouseDown={(e) => {
              e.preventDefault();
              dragRef.current = { startX: e.clientX, startW: initialWidthRef.current };
            }}
          />
        )}

        {showText && (
          <div ref={rightPanelRef} className="reader-pane-right" style={bothVisible ? { width: initialWidthRef.current } : { flex: 1 }}>
            <SegmentPanel
              paperId={paper.id}
              extractionStatus={extractionStatus}
              onSegmentClick={handleSegmentClick}
              activeSegmentId={activeSegmentId}
              textScale={typography.sourceScale}
              onTextScaleDown={handleTextScaleDown}
              onTextScaleUp={handleTextScaleUp}
              sourceFont={typography.sourceFont}
              translationFont={typography.translationFont}
              translationScale={typography.translationScale}
              textLineHeight={typography.lineHeight}
              onSourceFontChange={(sourceFont) => setTypography((current) => ({ ...current, sourceFont }))}
              onTranslationFontChange={(translationFont) => setTypography((current) => ({ ...current, translationFont }))}
              onTranslationScaleChange={(translationScale) => setTypography((current) => ({ ...current, translationScale }))}
              onTextLineHeightChange={(lineHeight) => setTypography((current) => ({ ...current, lineHeight }))}
              readerColors={{
                readerBackground: typography.readerBackground,
                sourceText: typography.sourceText,
                translationBackground: typography.translationBackground,
                translationText: typography.translationText,
              }}
              onReaderColorsChange={(colors) => setTypography((current) => ({ ...current, ...colors }))}
              onResetTypography={handleResetTypography}
              onHideText={showPdf ? handleHideText : undefined}
              onShowPdf={!showPdf ? handleShowPdf : undefined}
              initialTextScrollRatio={initialTextScrollRatio}
              initialTextAnchorSegmentId={initialTextAnchorSegmentId}
              initialTextAnchorOffsetRatio={initialTextAnchorOffsetRatio}
              onTextPositionChange={handleTextPositionChange}
              referenceSegmentOverrideId={referenceSegmentOverrideId}
              onReferenceSegmentOverrideChange={handleReferenceSegmentOverrideChange}
              translations={translations}
              setTranslations={setTranslations}
              searchQuery={isSearching ? searchQuery : ""}
              activeSearchMatchSegmentId={
                isSearching && currentMatchIndex >= 0
                  ? searchMatches[currentMatchIndex]?.segment.id ?? null
                  : null
              }
              activeSearchMatchSource={
                isSearching && currentMatchIndex >= 0
                  ? searchMatches[currentMatchIndex]?.source ?? null
                  : null
              }
            />
          </div>
        )}
      </div>

      {/* Vocabulary floating panel */}
      {showVocabPanel && (
        <div
          style={{ position: "absolute", inset: 0, zIndex: 49 }}
          onClick={() => setShowVocabPanel(false)}
        />
      )}
      <NotePanel
        key={paper.id}
        paperId={paper.id}
        visible={showNotePanel}
        onClose={() => setShowNotePanel(false)}
      />
      <VocabPanel
        paperId={paper.id}
        visible={showVocabPanel}
        onClose={handleCloseVocab}
        onSegmentClick={handleSegmentClick}
      />
      {/* ── Confirm extraction dialog ── */}
      {showConfirm && (
        <div className="modal-overlay" onClick={() => setShowConfirm(false)}>
          <div className="modal-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="modal-icon">⚠️</div>
            <p className="modal-message">
              提取需访问 MinerU 云端服务。如已开启系统代理或 VPN，请先关闭，否则可能导致提取失败。
            </p>
            <div className="modal-actions">
              <button className="btn-secondary" onClick={() => setShowConfirm(false)}>取消</button>
              <button className="btn-primary" onClick={handleConfirmExtract}>确定</button>
            </div>
          </div>
        </div>
      )}

      {/* ── Progress overlay ── */}
      {showProgress && extractProgress && (
        <div className="modal-overlay">
          <div className="modal-dialog modal-progress" onClick={(e) => e.stopPropagation()}>
            <div className="modal-icon">🔍</div>
            <p className="modal-message">{extractProgress.message}</p>
            <div className="extract-progress-bar modal-bar">
              <div className="extract-progress-fill" style={{ width: `${extractProgress.percent}%` }} />
            </div>
            {extractProgress.percent >= 100 && (
              <button className="btn-primary btn-small" onClick={() => setShowProgress(false)} style={{ marginTop: 12 }}>完成</button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
