import { useRef, useEffect, useCallback, useState, forwardRef, useImperativeHandle } from "react";
import * as pdfjsLib from "pdfjs-dist";
import type { PaperSegment } from "../../types";
import * as db from "../../services/db";

// Set worker path (copied to public/)
pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

export interface PdfViewerHandle {
  scrollToSegment: (segment: PaperSegment) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  getCurrentPage: () => number;
  getTotalPages: () => number;
  getCurrentScale: () => number;
  getReadingPosition: () => { page: number; offsetRatio: number };
  goToPage: (page: number) => void;
}

interface Props {
  paperId: number;
  segments?: PaperSegment[];
  initialPage?: number;
  initialPageOffsetRatio?: number;
  initialScale?: number;
  onSegmentClick?: (segment: PaperSegment) => void;
  onPageChange?: (page: number, total: number) => void;
  onPositionChange?: () => void;
  onReady?: () => void;
  onHidePdf?: () => void;
  onShowText?: () => void;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 3.0;
const SCALE_STEP = 0.25;

const BBOX_COLORS: Record<string, { fill: string; stroke: string; label: string }> = {
  title:    { fill: "rgba(59,130,246,0.08)", stroke: "rgba(59,130,246,0.30)", label: "标题" },
  text:     { fill: "rgba(107,114,128,0.05)", stroke: "rgba(107,114,128,0.20)", label: "正文" },
  table:    { fill: "rgba(16,185,129,0.08)", stroke: "rgba(16,185,129,0.30)", label: "表格" },
  figure:   { fill: "rgba(245,158,11,0.08)", stroke: "rgba(245,158,11,0.30)", label: "图片" },
  equation: { fill: "rgba(139,92,246,0.08)", stroke: "rgba(139,92,246,0.30)", label: "公式" },
};

function base64ToUint8Array(base64: string): Uint8Array {
  const binaryStr = atob(base64);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return bytes;
}

/** Get the current device pixel ratio. */
function getDpr(): number {
  return Math.max(window.devicePixelRatio || 1, 1);
}

function isRenderingCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === "RenderingCancelledException";
}

export const PdfViewer = forwardRef<PdfViewerHandle, Props>(
  function PdfViewer({ paperId, segments, initialPage, initialPageOffsetRatio = 0, initialScale, onSegmentClick, onPageChange, onPositionChange, onReady, onHidePdf, onShowText }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [scale, setScale] = useState(1.2);
    const [currentPage, setCurrentPage] = useState(1);
    const [totalPages, setTotalPages] = useState(0);
    const [pageInput, setPageInput] = useState("1");
    const [editingPage, setEditingPage] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [dpr, setDpr] = useState(getDpr);

    const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
    const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
    const renderTasksRef = useRef<Set<pdfjsLib.RenderTask>>(new Set());
    const pageCanvasesRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
    const highlightCanvasesRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
    const bboxContainersRef = useRef<Map<number, HTMLDivElement>>(new Map());
    const pageRefsRef = useRef<Map<number, HTMLDivElement>>(new Map());
    const observerRef = useRef<IntersectionObserver | null>(null);
    const visiblePageRatiosRef = useRef<Map<number, number>>(new Map());
    const dprRef = useRef(dpr);
    dprRef.current = dpr;
    const scaleRef = useRef(scale);
    scaleRef.current = scale;
    const [showBboxes, setShowBboxes] = useState(true);
    const showBboxesRef = useRef(showBboxes);
    showBboxesRef.current = showBboxes;
    const segmentsRef = useRef(segments);
    segmentsRef.current = segments;
    const [pagesReady, setPagesReady] = useState(0);
    const renderGenRef = useRef(0);
    const lastWheelRef = useRef(0);
    const initialRestoreDoneRef = useRef(false);

    const applyInitialPosition = useCallback(() => {
      if (initialRestoreDoneRef.current || !initialPage || !containerRef.current) return false;
      if (typeof initialScale === "number" && Math.abs(scale - initialScale) > 0.001) return false;
      const target = pageRefsRef.current.get(initialPage);
      if (!target) return false;
      const offsetRatio = Math.min(1, Math.max(0, initialPageOffsetRatio));
      containerRef.current.scrollTop = target.offsetTop + offsetRatio * target.offsetHeight;
      setCurrentPage(initialPage);
      initialRestoreDoneRef.current = true;
      return true;
    }, [initialPage, initialPageOffsetRatio, initialScale, scale]);

    useEffect(() => {
      initialRestoreDoneRef.current = false;
    }, [paperId]);

    useEffect(() => {
      if (typeof initialScale === "number") {
        setScale(Math.min(MAX_SCALE, Math.max(MIN_SCALE, initialScale)));
      }
    }, [initialScale, paperId]);

    // Sync page input with current page (from scroll)
    useEffect(() => {
      if (!editingPage) setPageInput(String(currentPage));
    }, [currentPage, editingPage]);

    // Listen for DPR changes (e.g. moving window between monitors)
    useEffect(() => {
      let mq: MediaQueryList | null = null;

      const onChange = () => {
        const next = getDpr();
        setDpr(next);
        setup(); // re-register for the new DPR value
      };

      const setup = () => {
        mq?.removeEventListener("change", onChange);
        mq = window.matchMedia(`(resolution: ${getDpr()}dppx)`);
        mq.addEventListener("change", onChange);
      };

      setup();
      window.addEventListener("resize", onChange);

      return () => {
        mq?.removeEventListener("change", onChange);
        window.removeEventListener("resize", onChange);
      };
    }, []);

    // Load PDF document via backend command (bypasses fs scope)
    useEffect(() => {
      if (!paperId) return;
      let cancelled = false;
      const renderTasks = renderTasksRef.current;
      const pageCanvases = pageCanvasesRef.current;
      const highlightCanvases = highlightCanvasesRef.current;
      const bboxContainers = bboxContainersRef.current;
      const pageRefs = pageRefsRef.current;
      setLoading(true);
      setError("");

      const loadPdf = async () => {
        try {
          const base64Data = await db.readPaperFile(paperId);
          if (cancelled) return;
          const bytes = base64ToUint8Array(base64Data);
          const loadingTask = pdfjsLib.getDocument({ data: bytes });
          loadingTaskRef.current = loadingTask;
          const pdf = await loadingTask.promise;
          if (cancelled) {
            await loadingTask.destroy().catch(() => {});
            return;
          }
          pdfDocRef.current = pdf;
          setTotalPages(pdf.numPages);
          setCurrentPage(1);
          setLoading(false);
        } catch (e) {
          if (cancelled || isRenderingCancelled(e)) return;
          setError(`无法加载 PDF: ${e}`);
          setLoading(false);
        }
      };

      void loadPdf();

      return () => {
        cancelled = true;
        renderGenRef.current += 1;
        renderTasks.forEach((task) => task.cancel());
        renderTasks.clear();
        void loadingTaskRef.current?.destroy().catch(() => {});
        loadingTaskRef.current = null;
        pdfDocRef.current = null;
        pageCanvases.clear();
        highlightCanvases.clear();
        bboxContainers.clear();
        pageRefs.clear();
      };
    }, [paperId]);

    // Jump to initial page without full re-render when PDF already loaded
    useEffect(() => {
      if (applyInitialPosition()) return;
      // PDF already rendered — just sync scroll
    }, [applyInitialPosition, pagesReady]);

    // Render all pages (re-renders on scale or DPR change)
    useEffect(() => {
      if (!pdfDocRef.current || loading) return;

      const token = ++renderGenRef.current;
      const renderTasks = renderTasksRef.current;

      const renderAllPages = async () => {
        const pdf = pdfDocRef.current!;
        const container = containerRef.current;
        if (!container) return 0;

        // Save scroll ratio so zoom keeps the same content area in view
        const prevScrollRatio =
          container.scrollHeight > container.clientHeight
            ? container.scrollTop / (container.scrollHeight - container.clientHeight)
            : 0;

        container.innerHTML = "";
        pageCanvasesRef.current.clear();
        highlightCanvasesRef.current.clear();
        bboxContainersRef.current.clear();
        pageRefsRef.current.clear();

        for (let i = 1; i <= pdf.numPages; i++) {
          if (renderGenRef.current !== token) return 0; // aborted by newer render

          const page = await pdf.getPage(i);
          if (renderGenRef.current !== token) return 0; // aborted during fetch
          const baseViewport = page.getViewport({ scale });

          const w = Math.round(baseViewport.width);
          const h = Math.round(baseViewport.height);
          const bw = Math.round(w * dpr);
          const bh = Math.round(h * dpr);

          const pageDiv = document.createElement("div");
          pageDiv.className = "pdf-page";
          pageDiv.style.cssText = `
            position: relative;
            margin: 0 auto 12px;
            width: ${w}px;
            height: ${h}px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.12);
          `;
          pageDiv.dataset.page = String(i);

          // Click handler for reverse segment linking (PDF area → segment)
          pageDiv.addEventListener("click", (e: MouseEvent) => {
            if (!segmentsRef.current || segmentsRef.current.length === 0) return;
            if (!onSegmentClick) return;

            const rect = pageDiv.getBoundingClientRect();
            const cssX = e.clientX - rect.left;
            const cssY = e.clientY - rect.top;
            const currentScale = scaleRef.current;

            // Convert CSS pixel coordinates back to PDF point space
            const pdfX = cssX / currentScale;
            const pdfY = cssY / currentScale;

            // Find segments on this page whose bbox contains the click point
            const pageSegments = (segmentsRef.current ?? []).filter((s) => s.page_no === i);

            // Pick the smallest-area segment containing the point (most specific)
            let bestMatch: PaperSegment | null = null;
            let bestArea = Infinity;

            for (const seg of pageSegments) {
              const sx0 = seg.bbox_x0;
              const sy0 = seg.bbox_y0;
              const sx1 = seg.bbox_x1;
              const sy1 = seg.bbox_y1;

              if (
                pdfX >= sx0 &&
                pdfX <= sx1 &&
                pdfY >= sy0 &&
                pdfY <= sy1
              ) {
                const area = (sx1 - sx0) * (sy1 - sy0);
                if (area < bestArea) {
                  bestArea = area;
                  bestMatch = seg;
                }
              }
            }

            if (bestMatch) {
              // Draw yellow highlight on the clicked area
              bboxContainersRef.current.forEach((container) => {
                container.querySelectorAll(".pdf-highlight-el").forEach((el) => el.remove());
              });
              const container = bboxContainersRef.current.get(i);
              if (container) {
                const s = scaleRef.current;
                const hl = document.createElement("div");
                hl.className = "pdf-highlight-el";
                hl.style.cssText = [
                  "position: absolute",
                  `left: ${bestMatch.bbox_x0 * s}px`,
                  `top: ${bestMatch.bbox_y0 * s}px`,
                  `width: ${(bestMatch.bbox_x1 - bestMatch.bbox_x0) * s}px`,
                  `height: ${(bestMatch.bbox_y1 - bestMatch.bbox_y0) * s}px`,
                  "background: rgba(255, 180, 50, 0.35)",
                  "border: 1.5px solid rgba(255, 150, 30, 0.6)",
                  "pointer-events: none",
                ].join("; ");
                container.appendChild(hl);
              }
              onSegmentClick(bestMatch);
            }
          });

          // Main PDF canvas — buffer at device-pixel resolution, CSS at logical size
          const canvas = document.createElement("canvas");
          canvas.width = bw;
          canvas.height = bh;
          canvas.style.width = `${w}px`;
          canvas.style.height = `${h}px`;
          canvas.style.display = "block";

          // Highlight overlay — sits on top of bbox overlay
          const hCanvas = document.createElement("canvas");
          hCanvas.width = bw;
          hCanvas.height = bh;
          hCanvas.style.cssText = `position: absolute; top: 0; left: 0; width: ${w}px; height: ${h}px; pointer-events: none;`;

          // Bbox overlay container (div-based, sits above PDF canvas)
          const bboxContainer = document.createElement("div");
          bboxContainer.className = "pdf-bbox-container";
          bboxContainer.style.cssText = `position: absolute; top: 0; left: 0; width: ${w}px; height: ${h}px; pointer-events: none;`;

          pageDiv.appendChild(canvas);
          pageDiv.appendChild(bboxContainer);
          pageDiv.appendChild(hCanvas);
          container.appendChild(pageDiv);

          pageCanvasesRef.current.set(i, canvas);
          highlightCanvasesRef.current.set(i, hCanvas);
          bboxContainersRef.current.set(i, bboxContainer);
          pageRefsRef.current.set(i, pageDiv);

          // Render at device-pixel density with opaque canvas (enables subpixel AA)
          const ctx = canvas.getContext("2d", { alpha: false })!;
          const renderTask = page.render({
            canvasContext: ctx,
            viewport: baseViewport,
            transform: [dpr, 0, 0, dpr, 0, 0],
            background: 'rgb(255,255,255)',
          });
          renderTasks.add(renderTask);
          try {
            await renderTask.promise;
          } catch (renderError) {
            if (isRenderingCancelled(renderError) || renderGenRef.current !== token) return 0;
            throw renderError;
          } finally {
            renderTasks.delete(renderTask);
          }

          if (renderGenRef.current !== token) return 0; // aborted during render
        }

        return prevScrollRatio;
      };

      void renderAllPages().then((savedRatio) => {
        if (renderGenRef.current !== token) return; // stale render, discard
        setPagesReady((c) => c + 1);
        // Sync scroll to initial page — zero flicker
        applyInitialPosition();
        // Restore proportional scroll position after zoom-driven re-render
        if (containerRef.current && savedRatio > 0) {
          requestAnimationFrame(() => {
            const c = containerRef.current;
            if (c && c.scrollHeight > c.clientHeight) {
              c.scrollTop = savedRatio * (c.scrollHeight - c.clientHeight);
            }
          });
        }
        onReady?.();
      }).catch((renderError) => {
        if (renderGenRef.current !== token || isRenderingCancelled(renderError)) return;
        setError(`无法渲染 PDF: ${renderError}`);
      });

      return () => {
        renderGenRef.current += 1;
        renderTasks.forEach((task) => task.cancel());
        renderTasks.clear();
      };
    }, [loading, scale, dpr, applyInitialPosition, onReady, onSegmentClick]);

    // Draw bbox overlay using DOM divs (percentage-based positioning)
    useEffect(() => {
      const currentSegments = segmentsRef.current;
      const visible = showBboxesRef.current;

      bboxContainersRef.current.forEach((container, pageNum) => {
        container.innerHTML = "";

        if (!visible) return;
        if (!currentSegments || currentSegments.length === 0) return;

        const s = scaleRef.current;
        const pageSegments = currentSegments.filter((s) => s.page_no === pageNum);

        for (const seg of pageSegments) {
          const colors = BBOX_COLORS[seg.type] || BBOX_COLORS.text;

          const div = document.createElement("div");
          div.className = "pdf-bbox-el";
          div.style.cssText = [
            `position: absolute`,
            `left: ${seg.bbox_x0 * s}px`,
            `top: ${seg.bbox_y0 * s}px`,
            `width: ${(seg.bbox_x1 - seg.bbox_x0) * s}px`,
            `height: ${(seg.bbox_y1 - seg.bbox_y0) * s}px`,
            `background: ${colors.fill}`,
            `border: 1px solid ${colors.stroke}`,
            `pointer-events: none`,
            `box-sizing: border-box`,
          ].join("; ");
          container.appendChild(div);
        }
      });
    }, [segments, loading, showBboxes, pagesReady]);

    // Intersection observer for page tracking
    useEffect(() => {
      if (!containerRef.current || totalPages === 0 || pagesReady === 0) return;
      observerRef.current?.disconnect();
      const visiblePageRatios = visiblePageRatiosRef.current;
      visiblePageRatios.clear();

      const observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const page = parseInt(entry.target.getAttribute("data-page") || "1", 10);
            if (entry.isIntersecting) {
              visiblePageRatios.set(page, entry.intersectionRatio);
            } else {
              visiblePageRatios.delete(page);
            }
          }

          let page: number | null = null;
          let largestRatio = -1;
          visiblePageRatios.forEach((ratio, pageNumber) => {
            if (ratio > largestRatio) {
              largestRatio = ratio;
              page = pageNumber;
            }
          });

          if (page !== null) {
            setCurrentPage(page);
            onPageChange?.(page, totalPages);
          }
        },
        {
          root: containerRef.current,
          threshold: [0, 0.05, 0.1, 0.25, 0.5, 0.75, 1],
        },
      );

      pageRefsRef.current.forEach((div) => observer.observe(div));
      observerRef.current = observer;
      return () => {
        observer.disconnect();
        visiblePageRatios.clear();
      };
    }, [totalPages, pagesReady, onPageChange]);

    const scrollToSegment = useCallback(
      (segment: PaperSegment) => {
        // Remove old highlight divs from all pages
        bboxContainersRef.current.forEach((container) => {
          container.querySelectorAll(".pdf-highlight-el").forEach((el) => el.remove());
        });

        const container = bboxContainersRef.current.get(segment.page_no);
        const pageDiv = pageRefsRef.current.get(segment.page_no);
        if (!container || !pageDiv) return;

        const s = scaleRef.current;
        const x = segment.bbox_x0 * s;
        const y = segment.bbox_y0 * s;
        const w = (segment.bbox_x1 - segment.bbox_x0) * s;
        const h = (segment.bbox_y1 - segment.bbox_y0) * s;

        const hl = document.createElement("div");
        hl.className = "pdf-highlight-el";
        hl.style.cssText = [
          `position: absolute`,
          `left: ${x}px`,
          `top: ${y}px`,
          `width: ${w}px`,
          `height: ${h}px`,
          `background: rgba(255, 180, 50, 0.35)`,
          `border: 1.5px solid rgba(255, 150, 30, 0.6)`,
          `pointer-events: none`,
        ].join("; ");
        container.appendChild(hl);

        pageDiv.scrollIntoView({ behavior: "smooth", block: "center" });
      },
      [],
    );

    const zoomIn = useCallback(() => setScale((s) => Math.min(MAX_SCALE, s + SCALE_STEP)), []);
    const zoomOut = useCallback(() => setScale((s) => Math.max(MIN_SCALE, s - SCALE_STEP)), []);

    const goToPage = useCallback((page: number) => {
      const clamped = Math.max(1, Math.min(page, totalPages));
      const pageDiv = pageRefsRef.current.get(clamped);
      if (pageDiv && containerRef.current) {
        containerRef.current.scrollTop = pageDiv.offsetTop;
      }
      setCurrentPage(clamped);
      setPageInput(String(clamped));
    }, [totalPages]);

    const handlePageDown = () => goToPage(currentPage - 1);
    const handlePageUp = () => goToPage(currentPage + 1);

    const handlePageInputKey = (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        const n = parseInt(pageInput, 10);
        if (!isNaN(n) && n >= 1 && n <= totalPages) {
          goToPage(n);
          setEditingPage(false);
        }
      } else if (e.key === "Escape") {
        setPageInput(String(currentPage));
        setEditingPage(false);
      }
    };

    useImperativeHandle(ref, () => ({
      scrollToSegment,
      zoomIn,
      zoomOut,
      getCurrentPage: () => currentPage,
      getTotalPages: () => totalPages,
      getCurrentScale: () => scale,
      getReadingPosition: () => {
        const container = containerRef.current;
        if (!container || pageRefsRef.current.size === 0) {
          return { page: currentPage, offsetRatio: 0 };
        }
        let anchorPage = 1;
        let anchorElement: HTMLDivElement | undefined;
        pageRefsRef.current.forEach((element, page) => {
          if (element.offsetTop <= container.scrollTop + 1 && page >= anchorPage) {
            anchorPage = page;
            anchorElement = element;
          }
        });
        anchorElement ??= pageRefsRef.current.get(anchorPage);
        const offsetRatio = anchorElement
          ? Math.min(1, Math.max(0, (container.scrollTop - anchorElement.offsetTop) / Math.max(1, anchorElement.offsetHeight)))
          : 0;
        return { page: anchorPage, offsetRatio };
      },
      goToPage,
    }));

    if (loading) {
      return (
        <div className="pdf-loading">
          <div className="loading-spinner" />
          <p>正在加载 PDF...</p>
        </div>
      );
    }

    if (error) {
      return (
        <div className="pdf-error">
          <p>❌ {error}</p>
        </div>
      );
    }

    return (
      <div className="pdf-viewer">
        <div className="pdf-toolbar">
          <button className="btn-icon" onClick={zoomOut} title="缩小" disabled={scale <= MIN_SCALE}>➖</button>
          <span className="pdf-scale-label">{Math.round(scale * 100)}%</span>
          <button className="btn-icon" onClick={zoomIn} title="放大" disabled={scale >= MAX_SCALE}>➕</button>
          {segments && segments.length > 0 && (
            <>
              <span className="pdf-toolbar-separator" />
              <button
                className={`btn-icon${showBboxes ? " active" : ""}`}
                onClick={() => setShowBboxes((v) => !v)}
                title={showBboxes ? "隐藏段落边界框" : "显示段落边界框"}
              >
                ▣
              </button>
              {showBboxes && (
                <span className="bbox-legend">
                  {Object.entries(BBOX_COLORS).map(([type, colors]) => (
                    <span key={type} className="bbox-legend-item">
                      <span
                        className="bbox-legend-dot"
                        style={{ backgroundColor: colors.stroke }}
                      />
                      <span className="bbox-legend-label">{colors.label}</span>
                    </span>
                  ))}
                </span>
              )}
            </>
          )}
          <span className="pdf-page-nav">
            <button className="btn-icon btn-page-arrow" onClick={handlePageDown} disabled={currentPage <= 1} title="上一页">▲</button>
            <button className="btn-icon btn-page-arrow" onClick={handlePageUp} disabled={currentPage >= totalPages} title="下一页">▼</button>
          {editingPage ? (
            <input
              className="pdf-page-number"
              type="text"
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onKeyDown={handlePageInputKey}
              onBlur={() => { setPageInput(String(currentPage)); setEditingPage(false); }}
              autoFocus
            />
          ) : (
            <span className="pdf-page-current" onClick={() => { setPageInput(String(currentPage)); setEditingPage(true); }}>
              {currentPage}
            </span>
          )}
          <span className="pdf-page-total">/ {totalPages}</span>
          </span>
          {onHidePdf && (
            <button className="btn-icon" onClick={onHidePdf} title="隐藏 PDF">👁</button>
          )}
          {onShowText && (
            <button className="btn-icon" onClick={onShowText} title="显示原文">📑</button>
          )}
        </div>
        <div
          className="pdf-pages-container"
          ref={containerRef}
          onScroll={onPositionChange}
          onWheel={(e) => {
            if (!e.ctrlKey) return;
            e.preventDefault();
            // Throttle: max one zoom step per 200ms
            if (Date.now() - lastWheelRef.current < 200) return;
            lastWheelRef.current = Date.now();
            if (e.deltaY < 0) zoomIn();
            else zoomOut();
          }}
        />
      </div>
    );
  },
);
