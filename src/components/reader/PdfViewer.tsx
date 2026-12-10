import { useRef, useEffect, useLayoutEffect, useCallback, useState, forwardRef, useImperativeHandle } from "react";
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
const MAX_PAGE_PIXELS = 12_000_000;
const MAX_CANVAS_EDGE = 8192;
const PAGE_CACHE_BUDGET_PIXELS = 24_000_000;

interface PdfPageView {
  element: HTMLDivElement;
  overlay: HTMLDivElement;
  canvas?: HTMLCanvasElement;
  rasterKey?: string;
  width: number;
  height: number;
}

interface PdfZoomAnchor {
  page: number;
  x: number;
  y: number;
  clientX: number;
  clientY: number;
}

function positionRatio(position: number, size: number) {
  return Math.min(1, Math.max(0, position / Math.max(1, size)));
}

function clampScale(scale: number) {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

function pagePixels(size: number, dpr: number) {
  return Math.max(1, Math.round(size * dpr));
}

function rasterSize(width: number, height: number, dpr: number) {
  // Sample glyph edges more densely on standard-density displays.
  const samples = dpr < 2 ? 2 : 1;
  const pixelWidth = pagePixels(width, dpr) * samples;
  const pixelHeight = pagePixels(height, dpr) * samples;
  const limit = Math.min(
    1,
    MAX_CANVAS_EDGE / Math.max(pixelWidth, pixelHeight),
    Math.sqrt(MAX_PAGE_PIXELS / (pixelWidth * pixelHeight)),
  );
  return {
    width: Math.max(1, Math.floor(pixelWidth * limit)),
    height: Math.max(1, Math.floor(pixelHeight * limit)),
  };
}

function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.remove();
  canvas.width = 0;
  canvas.height = 0;
}

function getRenderOrder(container: HTMLElement, pages: Map<number, PdfPageView>) {
  const top = container.getBoundingClientRect().top;
  const bottom = top + container.clientHeight;
  const visible: { page: number; distance: number }[] = [];
  for (const [page, { element }] of pages) {
    const rect = element.getBoundingClientRect();
    if (rect.top >= bottom) break;
    if (rect.bottom <= top) continue;
    visible.push({ page, distance: Math.abs((rect.top + rect.bottom - top - bottom) / 2) });
  }
  const first = visible[0]?.page ?? getZoomAnchor(container, pages)?.page ?? 1;
  const last = visible.at(-1)?.page ?? first;
  const order = visible.length > 0
    ? visible.sort((a, b) => a.distance - b.distance).map(({ page }) => page)
    : [first];
  if (pages.has(first - 1)) order.push(first - 1);
  if (pages.has(last + 1)) order.push(last + 1);
  return order;
}

function trimPageCanvases(pages: Map<number, PdfPageView>, nearby: number[]) {
  let pixels = 0;
  const candidates: { page: number; view: PdfPageView; canvas: HTMLCanvasElement }[] = [];
  for (const [page, view] of pages) {
    const { canvas } = view;
    if (!canvas) continue;
    pixels += canvas.width * canvas.height;
    if (!nearby.includes(page)) candidates.push({ page, view, canvas });
  }
  if (pixels <= PAGE_CACHE_BUDGET_PIXELS) return;
  const center = nearby[0];
  candidates.sort((a, b) => Math.abs(b.page - center) - Math.abs(a.page - center));
  for (const { view, canvas } of candidates) {
    if (pixels <= PAGE_CACHE_BUDGET_PIXELS) break;
    pixels -= canvas.width * canvas.height;
    releaseCanvas(canvas);
    view.canvas = undefined;
    view.rasterKey = undefined;
  }
}

function getZoomAnchor(
  container: HTMLElement,
  pages: Map<number, PdfPageView>,
  point?: { x: number; y: number },
): PdfZoomAnchor | null {
  const bounds = container.getBoundingClientRect();
  const clientX = point?.x ?? bounds.left + container.clientWidth / 2;
  const clientY = point?.y ?? bounds.top + container.clientHeight / 2;
  let nearest = Infinity;
  let anchor: PdfZoomAnchor | null = null;
  for (const [page, { element }] of pages) {
    const rect = element.getBoundingClientRect();
    const distance = Math.max(rect.top - clientY, clientY - rect.bottom, 0);
    if (distance < nearest) {
      nearest = distance;
      const x = positionRatio(clientX - rect.left, rect.width);
      const y = positionRatio(clientY - rect.top, rect.height);
      anchor = { page, x, y, clientX: rect.left + x * rect.width, clientY: rect.top + y * rect.height };
    }
    if (nearest === 0) break;
  }
  return anchor;
}

function drawHighlight(pages: Map<number, PdfPageView>, segment: PaperSegment) {
  for (const { overlay } of pages.values()) overlay.querySelector(".pdf-highlight-el")?.remove();
  const overlay = pages.get(segment.page_no)?.overlay;
  if (!overlay) return;
  const highlight = document.createElement("div");
  highlight.className = "pdf-highlight-el";
  highlight.style.left = `${segment.bbox_x0}px`;
  highlight.style.top = `${segment.bbox_y0}px`;
  highlight.style.width = `${segment.bbox_x1 - segment.bbox_x0}px`;
  highlight.style.height = `${segment.bbox_y1 - segment.bbox_y0}px`;
  overlay.appendChild(highlight);
}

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

function getDpr(): number {
  return window.devicePixelRatio || 1;
}

function isRenderingCancelled(error: unknown): boolean {
  return error instanceof Error && error.name === "RenderingCancelledException";
}

export const PdfViewer = forwardRef<PdfViewerHandle, Props>(
  function PdfViewer({ paperId, segments, initialPage, initialPageOffsetRatio = 0, initialScale, onSegmentClick, onPageChange, onPositionChange, onReady, onHidePdf, onShowText }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [scale, setScale] = useState(1.2);
    const [currentPage, setCurrentPage] = useState(1);
    const [documentPages, setDocumentPages] = useState<pdfjsLib.PDFPageProxy[]>([]);
    const totalPages = documentPages.length;
    const [pageInput, setPageInput] = useState("1");
    const [editingPage, setEditingPage] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [dpr, setDpr] = useState(getDpr);

    const pageViewsRef = useRef(new Map<number, PdfPageView>());
    const zoomAnchorRef = useRef<PdfZoomAnchor | null>(null);
    const visiblePageRatiosRef = useRef(new Map<number, number>());
    const scaleRef = useRef(scale);
    scaleRef.current = scale;
    const [showBboxes, setShowBboxes] = useState(true);
    const segmentsRef = useRef(segments);
    segmentsRef.current = segments;
    const lastWheelRef = useRef(-Infinity);
    const initialRestoreDoneRef = useRef(false);

    const applyInitialPosition = useCallback(() => {
      if (initialRestoreDoneRef.current || !initialPage || !containerRef.current) return false;
      if (typeof initialScale === "number" && Math.abs(scale - clampScale(initialScale)) > 0.001) return false;
      const target = pageViewsRef.current.get(initialPage)?.element;
      if (!target) return false;
      const offsetRatio = Math.min(1, Math.max(0, initialPageOffsetRatio));
      const container = containerRef.current;
      const rect = target.getBoundingClientRect();
      container.scrollTop += rect.top + offsetRatio * rect.height - container.getBoundingClientRect().top;
      setCurrentPage(initialPage);
      initialRestoreDoneRef.current = true;
      return true;
    }, [initialPage, initialPageOffsetRatio, initialScale, scale]);

    useEffect(() => {
      initialRestoreDoneRef.current = false;
    }, [paperId]);

    useEffect(() => {
      if (typeof initialScale === "number") {
        setScale(clampScale(initialScale));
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

    // Load page geometry once. New rasterizations reuse these page elements.
    useEffect(() => {
      let cancelled = false;
      let task: pdfjsLib.PDFDocumentLoadingTask | undefined;
      setLoading(true);
      setError("");
      setDocumentPages([]);

      const loadPdf = async () => {
        try {
          const base64Data = await db.readPaperFile(paperId);
          if (cancelled) return;
          task = pdfjsLib.getDocument({ data: base64ToUint8Array(base64Data) });
          const pdf = await task.promise;
          if (cancelled) return;
          const pages = await Promise.all(Array.from({ length: pdf.numPages }, (_, index) => pdf.getPage(index + 1)));
          if (cancelled) return;
          setDocumentPages(pages);
          setCurrentPage(1);
          setLoading(false);
        } catch (reason) {
          if (cancelled || isRenderingCancelled(reason)) return;
          setError(`无法加载 PDF: ${reason}`);
          setLoading(false);
        }
      };

      void loadPdf();
      return () => {
        cancelled = true;
        void task?.destroy().catch(() => {});
      };
    }, [paperId]);

    useLayoutEffect(() => {
      const container = containerRef.current;
      if (!container || loading || error || documentPages.length === 0) return;
      const pages = new Map<number, PdfPageView>();
      const fragment = document.createDocumentFragment();
      for (const page of documentPages) {
        const { width, height } = page.getViewport({ scale: 1 });
        const element = document.createElement("div");
        const overlay = document.createElement("div");
        element.className = "pdf-page";
        element.dataset.page = String(page.pageNumber);
        overlay.className = "pdf-bbox-container";
        overlay.style.width = `${width}px`;
        overlay.style.height = `${height}px`;
        element.appendChild(overlay);
        element.addEventListener("click", (event) => {
          if (!onSegmentClick) return;
          const bounds = element.getBoundingClientRect();
          const x = (event.clientX - bounds.left) * width / bounds.width;
          const y = (event.clientY - bounds.top) * height / bounds.height;
          let match: PaperSegment | undefined;
          let bestArea = Infinity;
          for (const segment of segmentsRef.current ?? []) {
            if (segment.page_no !== page.pageNumber) continue;
            if (x < segment.bbox_x0 || x > segment.bbox_x1 || y < segment.bbox_y0 || y > segment.bbox_y1) continue;
            const area = (segment.bbox_x1 - segment.bbox_x0) * (segment.bbox_y1 - segment.bbox_y0);
            if (area < bestArea) {
              bestArea = area;
              match = segment;
            }
          }
          if (match) {
            drawHighlight(pages, match);
            onSegmentClick(match);
          }
        });
        pages.set(page.pageNumber, { element, overlay, width, height });
        fragment.appendChild(element);
      }
      pageViewsRef.current = pages;
      container.appendChild(fragment);
      return () => {
        for (const { element, canvas } of pages.values()) {
          if (canvas) releaseCanvas(canvas);
          element.remove();
        }
        pages.clear();
        zoomAnchorRef.current = null;
      };
    }, [documentPages, loading, error, onSegmentClick]);

    useLayoutEffect(() => {
      const container = containerRef.current;
      if (!container || loading || error) return;
      const pages = pageViewsRef.current;
      const anchor = zoomAnchorRef.current ?? getZoomAnchor(container, pages);
      zoomAnchorRef.current = null;
      for (const { element, overlay, width, height } of pages.values()) {
        const displayWidth = pagePixels(width * scale, dpr) / dpr;
        const displayHeight = pagePixels(height * scale, dpr) / dpr;
        element.style.width = `${displayWidth}px`;
        element.style.height = `${displayHeight}px`;
        overlay.style.transform = `scale(${displayWidth / width}, ${displayHeight / height})`;
      }

      if (!applyInitialPosition() && anchor) {
        const page = pages.get(anchor.page);
        if (page) {
          const rect = page.element.getBoundingClientRect();
          container.scrollTop += rect.top + rect.height * anchor.y - anchor.clientY;
          container.scrollLeft += rect.left + rect.width * anchor.x - anchor.clientX;
        }
      }
    }, [scale, dpr, documentPages, loading, error, onSegmentClick, applyInitialPosition]);

    // Render the viewport first and prefetch its neighbors. Keep the old bitmap during zoom.
    useEffect(() => {
      const container = containerRef.current;
      if (!container || loading || error || documentPages.length === 0) return;
      const pages = pageViewsRef.current;
      const rasterKey = `${scale}:${dpr}`;
      let stopped = false;
      let rendering = false;
      let notified = false;
      let order: number[] = [];
      let active: { page: number; task: pdfjsLib.RenderTask } | undefined;
      let frame = 0;

      const render = async () => {
        rendering = true;
        try {
          while (!stopped) {
            const pageNumber = order.find((number) => pages.get(number)?.rasterKey !== rasterKey);
            if (pageNumber === undefined) return;
            const view = pages.get(pageNumber);
            if (!view) return;
            const viewport = documentPages[pageNumber - 1].getViewport({ scale });
            const output = rasterSize(viewport.width, viewport.height, dpr);
            const canvas = document.createElement("canvas");
            canvas.width = output.width;
            canvas.height = output.height;
            const context = canvas.getContext("2d", { alpha: false });
            if (!context) throw new Error("无法创建 PDF 画布");
            const task = documentPages[pageNumber - 1].render({
              canvasContext: context,
              viewport,
              transform: [output.width / viewport.width, 0, 0, output.height / viewport.height, 0, 0],
              background: "rgb(255,255,255)",
            });
            active = { page: pageNumber, task };
            try {
              await task.promise;
            } catch (reason) {
              releaseCanvas(canvas);
              if (isRenderingCancelled(reason)) continue;
              throw reason;
            } finally {
              active = undefined;
            }
            if (stopped || !order.includes(pageNumber)) {
              releaseCanvas(canvas);
              continue;
            }
            const previous = view.canvas;
            view.element.prepend(canvas);
            if (previous) releaseCanvas(previous);
            view.canvas = canvas;
            view.rasterKey = rasterKey;
            trimPageCanvases(pages, order);
            if (!notified && pageNumber === order[0]) {
              notified = true;
              onReady?.();
            }
          }
        } catch (reason) {
          if (!stopped) setError(`无法渲染 PDF: ${reason}`);
        } finally {
          rendering = false;
        }
      };

      const refresh = () => {
        frame = 0;
        order = getRenderOrder(container, pages);
        if (active && !order.includes(active.page)) active.task.cancel();
        trimPageCanvases(pages, order);
        if (!rendering) void render();
      };
      const schedule = () => {
        if (frame === 0) frame = requestAnimationFrame(refresh);
      };
      const resize = new ResizeObserver(schedule);
      resize.observe(container);
      container.addEventListener("scroll", schedule, { passive: true });
      refresh();

      return () => {
        stopped = true;
        resize.disconnect();
        container.removeEventListener("scroll", schedule);
        if (frame) cancelAnimationFrame(frame);
        active?.task.cancel();
      };
    }, [documentPages, loading, error, scale, dpr, onReady, onSegmentClick]);

    useEffect(() => {
      const boxesByPage = new Map<number, PaperSegment[]>();
      if (showBboxes) {
        for (const segment of segments ?? []) {
          const boxes = boxesByPage.get(segment.page_no) ?? [];
          boxes.push(segment);
          boxesByPage.set(segment.page_no, boxes);
        }
      }
      for (const [page, { overlay }] of pageViewsRef.current) {
        overlay.querySelectorAll(".pdf-bbox-el").forEach((box) => box.remove());
        const boxes = document.createDocumentFragment();
        for (const segment of boxesByPage.get(page) ?? []) {
          const colors = BBOX_COLORS[segment.type] ?? BBOX_COLORS.text;
          const box = document.createElement("div");
          box.className = "pdf-bbox-el";
          box.style.left = `${segment.bbox_x0}px`;
          box.style.top = `${segment.bbox_y0}px`;
          box.style.width = `${segment.bbox_x1 - segment.bbox_x0}px`;
          box.style.height = `${segment.bbox_y1 - segment.bbox_y0}px`;
          box.style.background = colors.fill;
          box.style.border = `1px solid ${colors.stroke}`;
          boxes.appendChild(box);
        }
        overlay.prepend(boxes);
      }
    }, [segments, documentPages, loading, error, showBboxes, onSegmentClick]);

    // Intersection observer for page tracking
    useEffect(() => {
      if (!containerRef.current || loading || error || totalPages === 0) return;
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

      pageViewsRef.current.forEach(({ element }) => observer.observe(element));
      return () => {
        observer.disconnect();
        visiblePageRatios.clear();
      };
    }, [totalPages, documentPages, loading, error, onPageChange, onSegmentClick]);

    const scrollToSegment = useCallback((segment: PaperSegment) => {
      const pages = pageViewsRef.current;
      drawHighlight(pages, segment);
      pages.get(segment.page_no)?.element.scrollIntoView({ behavior: "smooth", block: "center" });
    }, []);

    const changeZoom = useCallback((step: number, point?: { x: number; y: number }) => {
      const current = scaleRef.current;
      const next = clampScale(current + step);
      if (next === current) return;
      const container = containerRef.current;
      if (container) {
        zoomAnchorRef.current ??= getZoomAnchor(container, pageViewsRef.current, point);
      }
      setScale(next);
    }, []);
    const zoomIn = useCallback(() => changeZoom(SCALE_STEP), [changeZoom]);
    const zoomOut = useCallback(() => changeZoom(-SCALE_STEP), [changeZoom]);

    useEffect(() => {
      const container = containerRef.current;
      if (!container || loading || error) return;
      const onWheel = (event: WheelEvent) => {
        if (!event.ctrlKey) return;
        event.preventDefault();
        const now = performance.now();
        if (event.deltaY === 0 || now - lastWheelRef.current < 160) return;
        lastWheelRef.current = now;
        changeZoom(event.deltaY < 0 ? SCALE_STEP : -SCALE_STEP, { x: event.clientX, y: event.clientY });
      };
      container.addEventListener("wheel", onWheel, { passive: false });
      return () => container.removeEventListener("wheel", onWheel);
    }, [changeZoom, loading, error]);

    const goToPage = useCallback((page: number) => {
      const clamped = Math.max(1, Math.min(page, totalPages));
      const pageDiv = pageViewsRef.current.get(clamped)?.element;
      const container = containerRef.current;
      if (pageDiv && container) {
        container.scrollTop += pageDiv.getBoundingClientRect().top - container.getBoundingClientRect().top;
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
        if (!container) return { page: currentPage, offsetRatio: 0 };
        const bounds = container.getBoundingClientRect();
        const anchor = getZoomAnchor(container, pageViewsRef.current, { x: bounds.left, y: bounds.top });
        return anchor ? { page: anchor.page, offsetRatio: anchor.y } : { page: currentPage, offsetRatio: 0 };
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
        />
      </div>
    );
  },
);
