import { useState, useEffect, useLayoutEffect, useRef, useMemo, memo, useCallback } from "react";
import type { CSSProperties, Dispatch, SetStateAction } from "react";
import { listen } from "@tauri-apps/api/event";
import { convertFileSrc } from "@tauri-apps/api/core";
import katex from "katex";
import type { PaperSegment, Annotation } from "../../types";
import * as db from "../../services/db";
import "katex/dist/katex.min.css";

// ── types ──

interface Props {
  paperId: number;
  extractionStatus: string;
  onSegmentClick: (segment: PaperSegment) => void;
  activeSegmentId: number | null;
  textScale?: number;
  onTextScaleDown?: () => void;
  onTextScaleUp?: () => void;
  onZoomText: (step: number) => void;
  sourceFont: string;
  translationFont: string;
  translationScale: number;
  textLineHeight: number;
  onSourceFontChange: (font: string) => void;
  onTranslationFontChange: (font: string) => void;
  onTranslationScaleChange: (size: number) => void;
  onTextLineHeightChange: (lineHeight: number) => void;
  readerColors: ReaderColors;
  onReaderColorsChange: (colors: ReaderColors) => void;
  onResetTypography: () => void;
  onHideText?: () => void;
  onShowPdf?: () => void;
  initialTextScrollRatio?: number;
  initialTextAnchorSegmentId?: number | null;
  initialTextAnchorOffsetRatio?: number;
  onTextPositionChange?: (position: TextReadingPosition) => void;
  referenceSegmentOverrideId?: number | null;
  onReferenceSegmentOverrideChange?: (segmentId: number | null) => void;
  translations: Record<number, TransState>;
  setTranslations: Dispatch<SetStateAction<Record<number, TransState>>>;
  /** Non-empty when user is searching; used to highlight match occurrences. */
  searchQuery?: string;
  /** Segment ID of the currently-selected search match (triggers auto-scroll). */
  activeSearchMatchSegmentId?: number | null;
  activeSearchMatchSource?: "original" | "translation" | null;
}

export interface TextReadingPosition {
  ratio: number;
  anchorSegmentId: number | null;
  anchorOffsetRatio: number;
}

interface TextZoomAnchor {
  element: HTMLDivElement;
  ratio: number;
  segmentY: number;
  caret: Range | null;
  caretY: number;
}

export interface ReaderColors {
  readerBackground: string;
  sourceText: string;
  translationBackground: string;
  translationText: string;
}

interface ReaderPalette extends ReaderColors {
  id: string;
  name: string;
}

const READER_PALETTES: ReaderPalette[] = [
  { id: "classic-white", name: "经典纯白", readerBackground: "#FFFFFF", sourceText: "#1A1A2E", translationBackground: "#F8F5FF", translationText: "#4C1D95" },
  { id: "academic-green", name: "学术浅绿", readerBackground: "#F5F7F2", sourceText: "#263128", translationBackground: "#E7F1E4", translationText: "#263128" },
  { id: "warm-paper", name: "暖纸阅读", readerBackground: "#F8F1E3", sourceText: "#2B2924", translationBackground: "#F0E6D6", translationText: "#3A342C" },
  { id: "night-gray", name: "夜间深灰", readerBackground: "#1E2220", sourceText: "#D8DDD9", translationBackground: "#29302C", translationText: "#D5DDD7" },
];

const ANNOTATION_COLORS = [
  "#FFD400", "#FF6666", "#59B83A", "#2EA8DF",
  "#9B83E6", "#D96BEA", "#F39A3C", "#B8B8B8",
];

const REFERENCE_HEADINGS = new Set([
  "references",
  "bibliography",
  "literature cited",
  "works cited",
  "reference list",
  "参考文献",
]);

function normalizeReferenceHeading(text: string): string {
  return text
    .replace(/^\s*#{1,6}\s*/, "")
    .replace(/^\s*(?:\d+(?:\.\d+)*|[ivxlcdm]+)[.)]?\s+/i, "")
    .replace(/[：:]\s*$/, "")
    .trim()
    .toLowerCase();
}

function citationSignalCount(text: string): number {
  const value = text.trim();
  let signals = 0;
  if (/^(?:\[\d+\]|\d+[.)])\s*/.test(value)) signals += 2;
  if (/\b(?:19|20)\d{2}[a-z]?\b/i.test(value)) signals += 1;
  if (/\b(?:doi\s*:|https?:\/\/|www\.)/i.test(value)) signals += 1;
  if (/\bet\s+al\.?\b/i.test(value)) signals += 1;
  if (/\b\d+\s*\([^)]*\)\s*[:,]\s*\d+/i.test(value)) signals += 1;
  return signals;
}

function detectReferenceSegment(segments: PaperSegment[]): PaperSegment | null {
  let best: { segment: PaperSegment; score: number } | null = null;

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!REFERENCE_HEADINGS.has(normalizeReferenceHeading(segment.text))) continue;

    let score = 10;
    if (segment.type === "title") score += 4;
    if (segment.text.trim().length <= 60) score += 2;

    const following = segments.slice(index + 1, index + 13);
    const citationLike = following.filter((item) => citationSignalCount(item.text) >= 2).length;
    const followingTitles = following.slice(0, 6).filter((item) => item.type === "title").length;
    score += Math.min(8, citationLike * 2);
    if (citationLike === 0 && followingTitles >= 3) score -= 10; // likely a table of contents

    if (!best || score > best.score) best = { segment, score };
  }

  return best && best.score >= 12 ? best.segment : null;
}

function normalizeHex(value: string): string | null {
  const normalized = value.trim().toUpperCase();
  return /^#[0-9A-F]{6}$/.test(normalized) ? normalized : null;
}

function mixColors(base: string, overlay: string, amount: number): string {
  const first = normalizeHex(base) ?? "#FFFFFF";
  const second = normalizeHex(overlay) ?? "#000000";
  const channels = [1, 3, 5].map((index) => {
    const a = parseInt(first.slice(index, index + 2), 16);
    const b = parseInt(second.slice(index, index + 2), 16);
    return Math.round(a + (b - a) * amount).toString(16).padStart(2, "0");
  });
  return `#${channels.join("")}`;
}

function relativeLuminance(hex: string): number {
  const normalized = normalizeHex(hex) ?? "#000000";
  const channels = [1, 3, 5].map((index) => {
    const value = parseInt(normalized.slice(index, index + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(foreground: string, background: string): number {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

function ReaderColorField({
  label, value, onChange, contrastWith,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  contrastWith?: string;
}) {
  const [draft, setDraft] = useState(value);
  const ratio = contrastWith ? contrastRatio(value, contrastWith) : null;
  const rating = ratio === null ? null : ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : "不足";

  return (
    <label className="reader-color-field">
      <span>{label}</span>
      <input className="reader-color-picker" type="color" value={value} onChange={(event) => onChange(event.target.value.toUpperCase())} />
      <input
        className="reader-color-hex"
        value={draft}
        maxLength={7}
        spellCheck={false}
        onChange={(event) => {
          const next = event.target.value.toUpperCase();
          setDraft(next);
          const normalized = normalizeHex(next);
          if (normalized) onChange(normalized);
        }}
        onBlur={() => { if (!normalizeHex(draft)) setDraft(value); }}
      />
      {rating && <span className={`reader-contrast-badge${rating === "不足" ? " warning" : ""}`} title={`对比度 ${ratio!.toFixed(1)}:1`}>{rating}</span>}
    </label>
  );
}

const SOURCE_FONT_OPTIONS = [
  { label: "Times New Roman（推荐）", value: '"Times New Roman", Times, serif' },
  { label: "Georgia", value: 'Georgia, "Times New Roman", serif' },
  { label: "Segoe UI", value: '"Segoe UI", system-ui, sans-serif' },
  { label: "Arial", value: 'Arial, Helvetica, sans-serif' },
  { label: "Palatino", value: 'Palatino, "Palatino Linotype", serif' },
];

const TRANSLATION_FONT_OPTIONS = [
  { label: "宋体（推荐）", value: 'SimSun, "Songti SC", serif' },
  { label: "微软雅黑", value: '"Microsoft YaHei", "PingFang SC", sans-serif' },
  { label: "黑体", value: 'SimHei, "Heiti SC", sans-serif' },
  { label: "楷体", value: 'KaiTi, "Kaiti SC", serif' },
  { label: "系统默认", value: '"Segoe UI", system-ui, sans-serif' },
];

interface TransState {
  status: "idle" | "loading" | "streaming" | "done" | "error";
  text: string;
  error?: string;
}

// ── LaTeX helpers ──

const LATEX_CMD_RE = /\\[a-zA-Z]+|_\s*[{a-zA-Z]|\^\s*[{a-zA-Z]|[{]\s*\\[a-zA-Z]+/;

function tryRenderLatex(formula: string, isDisplay: boolean): string | null {
  let cleaned = formula
    .replace(/&#37;/g, "\\%")
    .replace(/(?<!\\)%/g, "\\%")
    .trim();
  // Normalize LaTeX spacing: remove spaces around _ and ^
  // "P _ { 0 }" → "P_{0}"
  cleaned = cleaned
    .replace(/\s*_\s*\{/g, "_{")
    .replace(/\s*\^\s*\{/g, "^{")
    .replace(/\{\s+/g, "{")
    .replace(/\s+\}/g, "}");
  // Normalize unbraced sub/superscripts: T_pre → T_{pre}, T^(b) → T^{(b)}
  cleaned = cleaned
    .replace(/(?<=[a-zA-Z0-9)}\]])\s*_\s*([a-zA-Z]+)/g, "_{$1}")
    .replace(/(?<=[a-zA-Z0-9)}\]])\s*\^\s*\(([^)]+)\)/g, "^{($1)}");
  if (!cleaned || !LATEX_CMD_RE.test(cleaned)) return null;
  try {
    const r = katex.renderToString(cleaned, { displayMode: isDisplay, throwOnError: false });
    if (r.includes("color:#cc0000")) return null;
    return r;
  } catch { return null; }
}

/** Find LaTeX expression boundaries in mixed text. Returns [start, end] or null. */
function findLatexExpr(text: string, startPos: number): [number, number] | null {
  // If starting at ^ or _, look backwards to include the preceding char(s)
  let actualStart = startPos;
  if (text[startPos] === '^' || text[startPos] === '_') {
    // Walk backwards past spaces to find the preceding char
    let prev = startPos - 1;
    while (prev >= 0 && text[prev] === ' ') prev--;
    // Include preceding char or group
    if (prev >= 0) {
      if (text[prev] === '}') {
        // Find matching opening brace
        let depth = 1;
        prev--;
        while (prev >= 0 && depth > 0) {
          if (text[prev] === '}') depth++;
          else if (text[prev] === '{') depth--;
          prev--;
        }
        actualStart = prev + 1;
      } else if (/[a-zA-Z0-9)\]>]/.test(text[prev])) {
        actualStart = prev;
        // If preceded by \, include the command
        if (prev > 0 && text[prev - 1] === '\\') {
          actualStart = prev - 1;
          // Include the full command name
          while (actualStart > 0 && /[a-zA-Z]/.test(text[actualStart - 1])) actualStart--;
          if (actualStart > 0 && text[actualStart - 1] === '\\') actualStart--;
        }
      }
    }
  }

  let pos = startPos;
  let depth = 0;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
    } else if (ch === '\\') {
      // Skip command name
      pos++;
      while (pos < text.length && /[a-zA-Z]/.test(text[pos])) pos++;
      // Skip optional spaces
      while (pos < text.length && text[pos] === ' ') pos++;
      // Absorb following {group} as part of the command
      if (pos < text.length && text[pos] === '{') {
        depth++;
      } else {
        // No brace after command — we've consumed the command
        continue;
      }
      continue;
    } else if (ch === '^' || ch === '_') {
      // Sub/superscript — consume following {group}, (paren) group, or whole word
      pos++;
      // Skip spaces
      while (pos < text.length && text[pos] === ' ') pos++;
      if (pos < text.length && text[pos] === '{') {
        depth++;
      } else if (pos < text.length && text[pos] === '(') {
        // Handle (paren) groups: consume until matching )
        let parenDepth = 1;
        pos++;
        while (pos < text.length && parenDepth > 0) {
          if (text[pos] === '(') parenDepth++;
          else if (text[pos] === ')') parenDepth--;
          pos++;
        }
        continue;
      } else {
        // Consume the whole word (e.g., _pre → pre, not just p)
        while (pos < text.length && /[a-zA-Z0-9]/.test(text[pos])) pos++;
        continue;
      }
      continue;
    }

    // End: depth returns to 0
    if (depth === 0 && pos > startPos) {
      const expr = text.slice(actualStart, pos + 1);
      if (expr.length >= 2 && LATEX_CMD_RE.test(expr)) {
        return [actualStart, pos + 1];
      }
      return null;
    }

    // If we hit normal text characters at depth 0, the expression ended
    if (depth === 0 && pos > startPos && /[a-zA-Z]/.test(ch) && text[pos - 1] === '}') {
      const expr = text.slice(actualStart, pos);
      if (expr.length >= 2 && LATEX_CMD_RE.test(expr)) {
        return [actualStart, pos];
      }
    }

    pos++;
  }
  return null;
}

/**
 * Render text that may contain bare LaTeX commands (without $ delimiters).
 * Scans for \cmd{...} patterns and tries to render them as inline math.
 */
function renderMixedText(text: string): React.ReactNode {
  const parts: React.ReactNode[] = [];

  // Older/model-generated translations may use simple HTML tags for scripts.
  // Convert only these two safe forms to LaTeX; never execute arbitrary model HTML.
  text = text
    .replace(/<sub>\s*([^<>\r\n]+?)\s*<\/sub>/gi, (_match, value: string) => `_{${value.trim()}}`)
    .replace(/<sup>\s*([^<>\r\n]+?)\s*<\/sup>/gi, (_match, value: string) => `^{${value.trim()}}`);

  // First pass: handle $...$ and $$...$$ blocks
  const dollarRegex = /\$\$([^$]+)\$\$|\$(?!\$)([^$\n]+?)(?<!\s)\$(?!\$)/g;
  const segments: Array<{ type: "text" | "math"; content: string; display?: boolean }> = [];
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = dollarRegex.exec(text)) !== null) {
    if (m.index > lastIdx) segments.push({ type: "text", content: text.slice(lastIdx, m.index) });
    const isDisplay = m[1] !== undefined;
    segments.push({ type: "math", content: m[1] || m[2], display: isDisplay });
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < text.length) segments.push({ type: "text", content: text.slice(lastIdx) });

  // Second pass: for text segments, scan for bare LaTeX commands
  for (const seg of segments) {
    if (seg.type === "math") {
      const rendered = tryRenderLatex(seg.content, seg.display ?? false);
      if (rendered) {
        parts.push(<span key={`m${parts.length}`} className="md-inline-katex" dangerouslySetInnerHTML={{ __html: rendered }} />);
      } else {
        parts.push(<span key={`m${parts.length}`}>{seg.content}</span>);
      }
    } else {
      // Text segment: scan for bare LaTeX patterns
      let txt = seg.content;
      let txtIdx = 0;
      const subParts: React.ReactNode[] = [];

      while (txtIdx < txt.length) {
        // Look for potential LaTeX start: \cmd, ^{, _{
        const cmdMatch = txt.slice(txtIdx).match(/\\[a-zA-Z]+|[_\^]\s*\{/);
        if (!cmdMatch || cmdMatch.index === undefined) {
          subParts.push(<span key={`s${subParts.length}`}>{txt.slice(txtIdx)}</span>);
          break;
        }

        const matchStart = txtIdx + cmdMatch.index;
        if (matchStart > txtIdx) {
          subParts.push(<span key={`s${subParts.length}`}>{txt.slice(txtIdx, matchStart)}</span>);
        }

        const expr = findLatexExpr(txt, matchStart);
        if (expr) {
          const latex = txt.slice(expr[0], expr[1]);
          const rendered = tryRenderLatex(latex, false);
          if (rendered) {
            subParts.push(<span key={`k${subParts.length}`} className="md-inline-katex" dangerouslySetInnerHTML={{ __html: rendered }} />);
          } else {
            subParts.push(<span key={`k${subParts.length}`}>{latex}</span>);
          }
          txtIdx = expr[1];
        } else {
          // Not a valid LaTeX expression, just output the backslash
          subParts.push(<span key={`s${subParts.length}`}>{txt[matchStart]}</span>);
          txtIdx = matchStart + 1;
        }
      }

      parts.push(<span key={`t${parts.length}`}>{subParts}</span>);
    }
  }

  if (parts.length === 0) return text;
  return <>{parts}</>;
}

const InlineLatex = memo(function InlineLatex({ text }: { text: string }) {
  const nodes = useMemo((): React.ReactNode => {
    if (!text) return text;
    // Use renderMixedText for full LaTeX detection (both $...$ and bare \cmd{...})
    return renderMixedText(text);
  }, [text]);
  if (Array.isArray(nodes)) return <>{nodes}</>;
  return <span>{nodes}</span>;
});

/** Wrap plain-text nodes with search match highlights. */
function highlightSearchText(text: string, query: string): React.ReactNode {
  if (!query) return text;
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  const parts: React.ReactNode[] = [];
  let lastIdx = 0;
  let idx = 0;
  let key = 0;
  while ((idx = lower.indexOf(q, idx)) !== -1) {
    if (idx > lastIdx) parts.push(<span key={key++}>{text.slice(lastIdx, idx)}</span>);
    parts.push(<mark key={key++} className="search-match">{text.slice(idx, idx + q.length)}</mark>);
    idx += q.length;
    lastIdx = idx;
  }
  if (lastIdx < text.length) parts.push(<span key={key++}>{text.slice(lastIdx)}</span>);
  if (parts.length === 0) return text;
  return <>{parts}</>;
}

// ── Image component ──

const MarkdownImage = memo(function MarkdownImage({
  src, alt, paperId,
}: { src: string; alt: string; paperId: number }) {
  const [resolved, setResolved] = useState<string | null>(
    src.startsWith("data:") || src.startsWith("http") ? src : null,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (src.startsWith("data:") || src.startsWith("http")) return;
    let cancelled = false;
    setResolved(null);
    setFailed(false);
    db.getExtractionImagePath(paperId, src)
      .then((filePath) => { if (!cancelled) setResolved(convertFileSrc(filePath)); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [src, paperId]);

  if (failed) return <span className="markdown-img-placeholder">[{alt || "Image"}]</span>;
  if (!resolved) return <span className="markdown-img-placeholder">⏳ {alt || "Image"}</span>;
  return <img src={resolved} alt={alt} />;
});

// ── Main SegmentPanel ──

export function SegmentPanel({
  paperId, extractionStatus, onSegmentClick, activeSegmentId,
  textScale, onTextScaleDown, onTextScaleUp, onZoomText,
  sourceFont, translationFont, translationScale, textLineHeight,
  onSourceFontChange, onTranslationFontChange, onTranslationScaleChange,
  onTextLineHeightChange, readerColors, onReaderColorsChange,
  onResetTypography, onHideText, onShowPdf,
  initialTextScrollRatio, initialTextAnchorSegmentId, initialTextAnchorOffsetRatio = 0,
  onTextPositionChange,
  referenceSegmentOverrideId, onReferenceSegmentOverrideChange,
  translations, setTranslations, searchQuery, activeSearchMatchSegmentId, activeSearchMatchSource,
}: Props) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [segments, setSegments] = useState<PaperSegment[]>([]);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; segment: PaperSegment } | null>(null);
  const [selPopup, setSelPopup] = useState<{
    x: number;
    y: number;
    placement: "below" | "above";
    word: string;
    context: string;
    segmentId: number;
    startChar: number;
    endChar: number;
  } | null>(null);
  const [vocabDialog, setVocabDialog] = useState<{
    word: string; context: string; segmentId: number | null;
    phonetic: string; pos: string; meaning: string; example: string;
    lookupStatus: "idle" | "loading" | "streaming" | "done" | "error";
    lookupError?: string;
  } | null>(null);

  // ── Annotation state ──

  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [selColor, setSelColor] = useState(ANNOTATION_COLORS[0]); // Zotero-style default yellow
  const [selAnnotationType, setSelAnnotationType] = useState<"highlight" | "underline">("highlight");
  const [editingAnno, setEditingAnno] = useState<Annotation | null>(null);
  const editingAnnoPos = useRef<{ x: number; y: number; placement: "below" | "above" }>({ x: 0, y: 0, placement: "below" });
  const selectionPopupRef = useRef<HTMLDivElement>(null);
  const editingPopupRef = useRef<HTMLDivElement>(null);
  const temporaryAnnotationIdRef = useRef(-1);
  const lastWheelRef = useRef(-Infinity);
  const allDoneTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typographyRef = useRef<HTMLDivElement>(null);
  const [showTypography, setShowTypography] = useState(false);
  const [typographyTab, setTypographyTab] = useState<"type" | "color">("type");
  const [textScrollRatio, setTextScrollRatio] = useState(0);
  const [showProgressSettings, setShowProgressSettings] = useState(false);
  const [calibratingReference, setCalibratingReference] = useState(false);
  const segmentListRef = useRef<HTMLDivElement>(null);
  const markdownContentRef = useRef<HTMLDivElement>(null);
  const progressSettingsRef = useRef<HTMLDivElement>(null);
  const segmentRefs = useRef<Map<number, HTMLElement>>(new Map());
  const segmentAnchorRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const zoomAnchorRef = useRef<TextZoomAnchor | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const restoredScrollPaperRef = useRef<number | null>(null);
  const restoringAnchorRef = useRef(false);

  const detectedReferenceSegment = useMemo(() => detectReferenceSegment(segments), [segments]);
  const manualReferenceSegment = useMemo(
    () => typeof referenceSegmentOverrideId === "number"
      ? segments.find((segment) => segment.id === referenceSegmentOverrideId) ?? null
      : null,
    [referenceSegmentOverrideId, segments],
  );
  const effectiveReferenceSegment = manualReferenceSegment ?? detectedReferenceSegment;
  const referenceIsManual = manualReferenceSegment !== null;

  const readTextAnchor = useCallback(() => {
    const container = segmentListRef.current;
    if (!container || segments.length === 0) {
      return { anchorSegmentId: null, anchorOffsetRatio: 0 };
    }
    const containerTop = container.getBoundingClientRect().top;
    let chosen: { id: number; element: HTMLDivElement } | null = null;
    for (const segment of segments) {
      const element = segmentAnchorRefs.current.get(segment.id);
      if (!element) continue;
      chosen = { id: segment.id, element };
      if (element.getBoundingClientRect().bottom > containerTop) break;
    }
    if (!chosen) return { anchorSegmentId: null, anchorOffsetRatio: 0 };
    const rect = chosen.element.getBoundingClientRect();
    return {
      anchorSegmentId: chosen.id,
      anchorOffsetRatio: Math.min(1, Math.max(0, (containerTop - rect.top) / Math.max(1, rect.height))),
    };
  }, [segments]);

  const applyRestoredTextPosition = useCallback(() => {
    const container = segmentListRef.current;
    if (!container) return false;
    if (typeof initialTextAnchorSegmentId === "number") {
      const element = segmentAnchorRefs.current.get(initialTextAnchorSegmentId);
      if (element) {
        const containerRect = container.getBoundingClientRect();
        const elementRect = element.getBoundingClientRect();
        const offsetRatio = Math.min(1, Math.max(0, initialTextAnchorOffsetRatio));
        container.scrollTop += elementRect.top + offsetRatio * elementRect.height - containerRect.top;
        return true;
      }
    }
    if (typeof initialTextScrollRatio === "number") {
      const ratio = Math.min(1, Math.max(0, initialTextScrollRatio));
      container.scrollTop = ratio * Math.max(0, container.scrollHeight - container.clientHeight);
      return true;
    }
    return false;
  }, [initialTextAnchorOffsetRatio, initialTextAnchorSegmentId, initialTextScrollRatio]);

  const measureTextPosition = useCallback(() => {
    if (restoredScrollPaperRef.current !== paperId) return;
    const container = segmentListRef.current;
    if (!container) return;
    const maxScroll = container.scrollHeight - container.clientHeight;
    const fullRatio = maxScroll <= 1 ? 1 : Math.min(1, Math.max(0, container.scrollTop / maxScroll));

    let displayedRatio = fullRatio;
    if (effectiveReferenceSegment) {
      const referenceElement = segmentRefs.current.get(effectiveReferenceSegment.id);
      if (referenceElement) {
        const containerRect = container.getBoundingClientRect();
        const referenceRect = referenceElement.getBoundingClientRect();
        const referenceTop = container.scrollTop + referenceRect.top - containerRect.top;
        if (referenceTop > 1) {
          displayedRatio = Math.min(1, Math.max(0, container.scrollTop / referenceTop));
        }
      }
    }

    setTextScrollRatio(displayedRatio);
    if (!restoringAnchorRef.current) {
      const anchor = readTextAnchor();
      onTextPositionChange?.({ ratio: fullRatio, ...anchor });
    }
  }, [effectiveReferenceSegment, onTextPositionChange, paperId, readTextAnchor]);

  const scheduleTextPositionMeasure = useCallback(() => {
    if (scrollFrameRef.current !== null) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      measureTextPosition();
    });
  }, [measureTextPosition]);

  const rememberZoomAnchor = useCallback((point?: { x: number; y: number }) => {
    const container = segmentListRef.current;
    if (!container) return;
    restoringAnchorRef.current = false;
    const bounds = container.getBoundingClientRect();
    const x = point?.x ?? bounds.left + container.clientWidth / 2;
    const y = point?.y ?? bounds.top + container.clientHeight / 2;
    let element: HTMLDivElement | undefined;
    for (const segment of segments) {
      const candidate = segmentAnchorRefs.current.get(segment.id);
      if (!candidate) continue;
      element = candidate;
      if (candidate.getBoundingClientRect().bottom >= y) break;
    }
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (y - rect.top) / Math.max(1, rect.height)));
    const caret = document.caretRangeFromPoint?.(x, y);
    const line = caret?.startContainer.nodeType === Node.TEXT_NODE && element.contains(caret.startContainer)
      ? caret.getClientRects()[0]
      : undefined;
    zoomAnchorRef.current = {
      element, ratio, segmentY: rect.top + rect.height * ratio - bounds.top,
      caret: line && line.height > 0 ? caret : null,
      caretY: (line?.top ?? y) - bounds.top,
    };
  }, [segments]);

  const changeTypography = (update: () => void) => {
    rememberZoomAnchor();
    update();
  };

  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    zoomAnchorRef.current = null;
    const container = segmentListRef.current;
    if (!anchor || !container || !container.contains(anchor.element)) return;
    // A caret stays on the same text as lines wrap. Non-text content uses its segment.
    const caret = anchor.caret;
    const line = caret?.startContainer.nodeType === Node.TEXT_NODE && anchor.element.contains(caret.startContainer)
      ? caret.getClientRects()[0]
      : undefined;
    const rect = anchor.element.getBoundingClientRect();
    const delta = line && line.height > 0
      ? line.top - anchor.caretY
      : rect.top + rect.height * anchor.ratio - anchor.segmentY;
    container.scrollTop += delta - container.getBoundingClientRect().top;
    scheduleTextPositionMeasure();
  }, [paperId, textScale, translationScale, sourceFont, translationFont, textLineHeight, scheduleTextPositionMeasure]);

  useEffect(() => {
    const container = segmentListRef.current;
    if (!container || loading || error || extractionStatus !== "done" || segments.length === 0) return;
    const onWheel = (event: WheelEvent) => {
      restoringAnchorRef.current = false;
      if (!event.ctrlKey) return;
      event.preventDefault();
      const now = performance.now();
      if (event.deltaY === 0 || now - lastWheelRef.current < 100) return;
      const step = event.deltaY < 0 ? 1 : -1;
      const limit = step > 0 ? 20 : 12;
      if ((textScale ?? 14) === limit && translationScale === limit) return;
      lastWheelRef.current = now;
      rememberZoomAnchor({ x: event.clientX, y: event.clientY });
      onZoomText(step);
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, [loading, error, extractionStatus, segments.length, onZoomText, rememberZoomAnchor, textScale, translationScale]);

  useEffect(() => {
    restoredScrollPaperRef.current = null;
    restoringAnchorRef.current = false;
    setTextScrollRatio(0);
    setShowProgressSettings(false);
    setCalibratingReference(false);
  }, [paperId]);

  // Restore only after both the persisted state and extracted paragraphs are ready.
  useEffect(() => {
    if (typeof initialTextScrollRatio !== "number" || segments.length === 0) return;
    if (restoredScrollPaperRef.current === paperId) return;
    const frame = requestAnimationFrame(() => {
      const container = segmentListRef.current;
      if (!container) return;
      restoredScrollPaperRef.current = paperId;
      restoringAnchorRef.current = true;
      applyRestoredTextPosition();
      measureTextPosition();
    });
    return () => cancelAnimationFrame(frame);
  }, [applyRestoredTextPosition, initialTextScrollRatio, measureTextPosition, paperId, segments.length]);

  // Translation streaming and typography changes can alter the content height.
  useEffect(() => {
    const content = markdownContentRef.current;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      if (restoringAnchorRef.current) applyRestoredTextPosition();
      scheduleTextPositionMeasure();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [applyRestoredTextPosition, scheduleTextPositionMeasure, segments.length]);

  useEffect(() => () => {
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
  }, []);

  useEffect(() => {
    scheduleTextPositionMeasure();
  }, [effectiveReferenceSegment, scheduleTextPositionMeasure]);

  useEffect(() => {
    if (!showProgressSettings) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!progressSettingsRef.current?.contains(event.target as Node)) setShowProgressSettings(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [showProgressSettings]);

  useEffect(() => {
    if (!showTypography) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!typographyRef.current?.contains(event.target as Node)) setShowTypography(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShowTypography(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [showTypography]);

  // ── Full-paper translation state ──
  const [translatingAll, setTranslatingAll] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [paperProgress, setPaperProgress] = useState<{ current: number; total: number } | null>(null);
  const [allDoneMsg, setAllDoneMsg] = useState<string | null>(null);

  const annosBySeg = useMemo(() => {
    const map: Record<number, Annotation[]> = {};
    for (const a of annotations) {
      if (!map[a.segment_id]) map[a.segment_id] = [];
      map[a.segment_id].push(a);
    }
    return map;
  }, [annotations]);

  // Load annotations
  const loadAnnotations = useCallback(async () => {
    try { setAnnotations(await db.listAnnotations(paperId)); } catch { /* ignore */ }
  }, [paperId]);

  useEffect(() => { loadAnnotations(); }, [loadAnnotations]);

  const streamBufRef = useRef<Map<number, string>>(new Map());
  const lookupBufRef = useRef("");
  const translationsRef = useRef(translations);
  translationsRef.current = translations;
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;

  // ── Load segments ──

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        setLoading(true);
        setError("");
        const segs = await db.listSegments(paperId);
        if (cancelled) return;
        setSegments(segs);
        setLoading(false);
        // Load cached translations
        const transMap: Record<number, TransState> = {};
        await Promise.all(segs.map(async (seg) => {
          try {
            const cached = await db.getTranslation(seg.id);
            if (cached) transMap[seg.id] = { status: "done", text: cached.target_text };
          } catch { /* no cache */ }
        }));
        if (!cancelled) setTranslations(transMap);
      } catch (e) {
        if (!cancelled) { setError(`加载失败: ${e}`); setLoading(false); }
      }
    };
    load();
    return () => { cancelled = true; };
  }, [paperId, setTranslations]);

  // Reload when extraction finishes
  useEffect(() => {
    if (extractionStatus === "done") {
      db.listSegments(paperId).then(setSegments).catch(() => {});
    }
  }, [extractionStatus, paperId]);

  // ── Auto-scroll to active search match ──
  useEffect(() => {
    if (!activeSearchMatchSegmentId) return;
    // Delay slightly so the DOM has rendered
    const timer = setTimeout(() => {
      const el = segmentRefs.current.get(activeSearchMatchSegmentId);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 50);
    return () => clearTimeout(timer);
  }, [activeSearchMatchSegmentId, activeSearchMatchSource]);

  // ── Translation streaming listener ──

  useEffect(() => {
    let cancelled = false;
    const setup = async () => {
      const unlisten = await listen<{ segment_id: number; chunk: string; done: boolean; error?: string }>(
        "translation-chunk", (event) => {
          if (cancelled) return;
          const { segment_id, chunk, done, error: streamErr } = event.payload;
          setTranslations((prev) => {
            if (streamErr) {
              streamBufRef.current.delete(segment_id);
              return { ...prev, [segment_id]: { status: "error", text: "", error: streamErr } };
            }
            if (done) {
              const buf = streamBufRef.current.get(segment_id) || "";
              streamBufRef.current.delete(segment_id);
              return { ...prev, [segment_id]: { status: "done", text: buf + chunk } };
            }
            const buf = streamBufRef.current.get(segment_id) || "";
            streamBufRef.current.set(segment_id, buf + chunk);
            return { ...prev, [segment_id]: { status: "streaming", text: buf + chunk } };
          });
        });
      return unlisten;
    };
    const p = setup();
    return () => { cancelled = true; p.then((unsub) => unsub()); };
  }, [setTranslations]);

  // ── Full-paper translation progress / finished listeners ──

  useEffect(() => {
    let cancelled = false;
    const setup = async () => {
      const unProgress = await listen<{ paper_id: number; current: number; total: number }>(
        "paper-translation-progress", (event) => {
          if (cancelled || event.payload.paper_id !== paperId) return;
          setPaperProgress({ current: event.payload.current, total: event.payload.total });
        });
      const unFinished = await listen<{ paper_id: number; translated: number; skipped: number; failed: number; cancelled: boolean }>(
        "paper-translation-finished", (event) => {
          if (cancelled || event.payload.paper_id !== paperId) return;
          setTranslatingAll(false);
          setCancelling(false);
          setPaperProgress(null);
          const { translated, skipped, failed, cancelled: wasCancelled } = event.payload;
          const parts = wasCancelled
            ? `已取消，已译 ${translated} 段`
            : [`已译 ${translated}`, skipped > 0 ? `跳过 ${skipped}` : null, failed > 0 ? `失败 ${failed}` : null]
              .filter(Boolean)
              .join(" · ");
          setAllDoneMsg(parts);
          if (allDoneTimerRef.current) clearTimeout(allDoneTimerRef.current);
          allDoneTimerRef.current = setTimeout(() => setAllDoneMsg(null), 5000);
        });
      return () => { unProgress(); unFinished(); };
    };
    const p = setup();
    return () => { cancelled = true; p.then((cleanup) => cleanup()); if (allDoneTimerRef.current) clearTimeout(allDoneTimerRef.current); };
  }, [paperId]);

  // ── Auto-save completed translations ──

  useEffect(() => {
    for (const [idStr, state] of Object.entries(translations)) {
      if (state.status === "done" && state.text) {
        const sid = parseInt(idStr);
        const seg = segmentsRef.current.find((s) => s.id === sid);
        if (seg) db.saveTranslation(sid, seg.text, state.text).catch(() => {});
      }
    }
  }, [translations]);

  // ── Text selection → vocab popup ──

  useEffect(() => {
    const closestSourceSegment = (node: Node): HTMLElement | null => {
      const element = node instanceof Element ? node : node.parentElement;
      return element?.closest<HTMLElement>('[data-annotation-root="source"]') ?? null;
    };

    const offsetWithin = (segmentElement: HTMLElement, node: Node, offset: number) => {
      const prefixRange = document.createRange();
      prefixRange.selectNodeContents(segmentElement);
      prefixRange.setEnd(node, offset);
      return prefixRange.toString().length;
    };

    const handleMouseUp = (event: MouseEvent) => {
      if (selectionPopupRef.current?.contains(event.target as Node)
        || editingPopupRef.current?.contains(event.target as Node)) return;

      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) { setSelPopup(null); return; }
      const range = sel.getRangeAt(0);
      const startSegment = closestSourceSegment(range.startContainer);
      const endSegment = closestSourceSegment(range.endContainer);

      // Annotations are source-only and currently constrained to one extracted segment.
      // Translation or cross-segment selections stay selectable/copyable but show no toolbar.
      if (!startSegment || startSegment !== endSegment) { setSelPopup(null); return; }

      const segmentId = Number(startSegment.dataset.segmentId);
      if (!Number.isInteger(segmentId)) { setSelPopup(null); return; }

      const rawText = sel.toString();
      const leadingWhitespace = rawText.length - rawText.trimStart().length;
      const trailingWhitespace = rawText.length - rawText.trimEnd().length;
      const text = rawText.trim();
      if (text.length > 500 || text.length < 1) { setSelPopup(null); return; }

      let startChar: number;
      let endChar: number;
      try {
        startChar = offsetWithin(startSegment, range.startContainer, range.startOffset) + leadingWhitespace;
        endChar = offsetWithin(startSegment, range.endContainer, range.endOffset) - trailingWhitespace;
      } catch {
        setSelPopup(null);
        return;
      }

      const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
      const anchorRect = rects.at(-1) ?? range.getBoundingClientRect();
      const toolbarHalfWidth = 112;
      const x = Math.min(window.innerWidth - toolbarHalfWidth - 8, Math.max(toolbarHalfWidth + 8, anchorRect.left + anchorRect.width / 2));
      const fitsBelow = anchorRect.bottom + 78 <= window.innerHeight;
      setSelPopup({
        x,
        y: fitsBelow ? anchorRect.bottom + 8 : anchorRect.top - 8,
        placement: fitsBelow ? "below" : "above",
        word: text,
        context: (startSegment.textContent || "").trim(),
        segmentId,
        startChar,
        endChar,
      });
    };
    document.addEventListener("mouseup", handleMouseUp);
    return () => document.removeEventListener("mouseup", handleMouseUp);
  }, []);

  // Keep the toolbar tied to the live selection, not to a stale viewport position.
  useEffect(() => {
    if (!selPopup) return;
    const close = () => setSelPopup(null);
    const handlePointerDown = (event: PointerEvent) => {
      if (!selectionPopupRef.current?.contains(event.target as Node)) close();
    };
    const handleSelectionChange = () => {
      if (window.getSelection()?.isCollapsed) close();
    };
    const handleKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    const scrollContainer = segmentListRef.current;
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("selectionchange", handleSelectionChange);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", close);
    scrollContainer?.addEventListener("scroll", close, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("selectionchange", handleSelectionChange);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", close);
      scrollContainer?.removeEventListener("scroll", close);
    };
  }, [selPopup]);

  // Close editing popup on outside click
  useEffect(() => {
    if (!editingAnno) return;
    const close = () => setEditingAnno(null);
    const handlePointerDown = (event: PointerEvent) => {
      if (!editingPopupRef.current?.contains(event.target as Node)) close();
    };
    const handleKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    const scrollContainer = segmentListRef.current;
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", close);
    scrollContainer?.addEventListener("scroll", close, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", close);
      scrollContainer?.removeEventListener("scroll", close);
    };
  }, [editingAnno]);

  // Close context menu on outside click
  useEffect(() => {
    if (!contextMenu) return;
    const h = () => setContextMenu(null);
    window.addEventListener("click", h);
    return () => window.removeEventListener("click", h);
  }, [contextMenu]);

  // ── Word lookup streaming ──

  useEffect(() => {
    let cancelled = false;
    const setup = async () => {
      const unlisten = await listen<{ word: string; chunk: string; done: boolean; error?: string }>(
        "word-lookup-chunk", (event) => {
          if (cancelled) return;
          const { word, chunk, done, error: streamErr } = event.payload;
          setVocabDialog((prev) => {
            if (!prev || prev.word !== word) return prev;
            if (streamErr) return { ...prev, lookupStatus: "error", lookupError: streamErr };
            if (done) {
              const fullText = lookupBufRef.current + chunk;
              lookupBufRef.current = "";
              try {
                const parsed = JSON.parse(fullText);
                return { ...prev, phonetic: parsed.phonetic || "", pos: parsed.pos || "",
                         meaning: parsed.meaning || "", example: parsed.example || "", lookupStatus: "done" };
              } catch {
                return {
                  ...prev,
                  lookupStatus: "error",
                  lookupError: "查词结果格式异常，请重试",
                };
              }
            }
            lookupBufRef.current += chunk;
            return { ...prev, lookupStatus: "streaming" };
          });
        });
      return unlisten;
    };
    const p = setup();
    return () => { cancelled = true; p.then((unsub) => unsub()); };
  }, []);

  // ── Scroll to active segment ──

  useEffect(() => {
    if (activeSegmentId === null) return;
    requestAnimationFrame(() => {
      const el = segmentRefs.current.get(activeSegmentId);
      const container = segmentListRef.current;
      if (el && container) {
        const elementRect = el.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        const isVisible = elementRect.top >= containerRect.top && elementRect.bottom <= containerRect.bottom;
        if (isVisible) return;
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    });
  }, [activeSegmentId]);

  // ── Handlers ──

  const startTranslate = async (seg: PaperSegment) => {
    streamBufRef.current.set(seg.id, "");
    setTranslations((prev) => ({ ...prev, [seg.id]: { status: "loading", text: "" } }));
    try { await db.translateSegment(seg.id); } catch (e) {
      setTranslations((prev) => ({ ...prev, [seg.id]: { status: "error", text: "", error: String(e) } }));
    }
  };

  const startTranslateAll = async () => {
    if (translatingAll) return;
    setTranslatingAll(true);
    setPaperProgress({ current: 0, total: segments.length });
    setAllDoneMsg(null);
    try {
      await db.translatePaper(paperId);
    } catch (e) {
      setTranslatingAll(false);
      setPaperProgress(null);
      setAllDoneMsg(`翻译启动失败：${String(e)}`);
      if (allDoneTimerRef.current) clearTimeout(allDoneTimerRef.current);
      allDoneTimerRef.current = setTimeout(() => setAllDoneMsg(null), 5000);
    }
  };

  const handleCancelAll = async () => {
    if (!translatingAll || cancelling) return;
    setCancelling(true);
    try {
      await db.cancelPaperTranslation(paperId);
    } catch { /* ignore */ }
  };

  const handleContextMenu = (e: React.MouseEvent, seg: PaperSegment) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, segment: seg });
  };

  const addToVocab = async () => {
    if (!selPopup) return;
    const { word, context, segmentId } = selPopup;
    setSelPopup(null);
    window.getSelection()?.removeAllRanges();
    lookupBufRef.current = "";
    setVocabDialog({ word, context, segmentId, phonetic: "", pos: "", meaning: "", example: "", lookupStatus: "loading" });
    try { await db.lookupWord(word, context); } catch (e) {
      setVocabDialog((prev) => prev ? { ...prev, lookupStatus: "error", lookupError: String(e) } : prev);
    }
  };

  // ── Annotation handlers ──

  const handleApplyAnnotation = async (color: string) => {
    if (!selPopup) return;
    const selection = selPopup;
    const temporaryId = temporaryAnnotationIdRef.current--;
    const optimisticAnnotation: Annotation = {
      id: temporaryId,
      paper_id: paperId,
      segment_id: selection.segmentId,
      start_char: selection.startChar,
      end_char: selection.endChar,
      annotation_type: selAnnotationType,
      color,
      created_at: new Date().toISOString(),
    };

    setSelColor(color);
    setAnnotations((current) => [...current, optimisticAnnotation]);
    setSelPopup(null);
    window.getSelection()?.removeAllRanges();

    try {
      const saved = await db.addAnnotation(
        paperId,
        selection.segmentId,
        selection.startChar,
        selection.endChar,
        selAnnotationType,
        color,
      );
      setAnnotations((current) => current.map((annotation) => annotation.id === temporaryId ? saved : annotation));
    } catch {
      setAnnotations((current) => current.filter((annotation) => annotation.id !== temporaryId));
    }
  };

  const handleUpdateColor = async (id: number, color: string) => {
    try { await db.updateAnnotation(id, undefined, color); await loadAnnotations(); } catch { /* ignore */ }
    setEditingAnno(null);
  };

  const handleDeleteAnno = async (id: number) => {
    try { await db.deleteAnnotation(id); await loadAnnotations(); } catch { /* ignore */ }
    setEditingAnno(null);
  };

  const handleSetAnnotationType = async (anno: Annotation, newType: "highlight" | "underline") => {
    if (anno.annotation_type === newType) { setEditingAnno(null); return; }
    try { await db.updateAnnotation(anno.id, newType, undefined); await loadAnnotations(); } catch { /* ignore */ }
    setEditingAnno(null);
  };

  const openAnnotationEditor = (event: React.MouseEvent<HTMLElement>, annotation: Annotation) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const toolbarHalfWidth = 112;
    const x = Math.min(window.innerWidth - toolbarHalfWidth - 8, Math.max(toolbarHalfWidth + 8, rect.left + rect.width / 2));
    const fitsBelow = rect.bottom + 82 <= window.innerHeight;
    editingAnnoPos.current = {
      x,
      y: fitsBelow ? rect.bottom + 7 : rect.top - 7,
      placement: fitsBelow ? "below" : "above",
    };
    setEditingAnno(annotation);
  };

  // Wrap renderSegment with annotations applied
  const renderSegmentWithAnnos = (seg: PaperSegment): React.ReactNode => {
    const content = renderSegment(seg);
    const segAnnos = annosBySeg[seg.id];
    if (!segAnnos || segAnnos.length === 0) return content;

    // For text segments, split the text and wrap annotations
    if (seg.type === "text" || seg.type === "title") {
      const sorted = [...segAnnos].sort((a, b) => a.start_char - b.start_char);
      const markers: Array<{ pos: number; open: boolean; anno: Annotation }> = [];
      for (const a of sorted) {
        markers.push({ pos: a.start_char, open: true, anno: a });
        markers.push({ pos: a.end_char, open: false, anno: a });
      }
      markers.sort((a, b) => a.pos - b.pos || (a.open ? -1 : 1));

      const parts: React.ReactNode[] = [];
      let cursor = 0;
      const stack: Annotation[] = [];

      for (const m of markers) {
        if (m.pos > cursor) {
          parts.push(<span key={`txt${cursor}`}>{seg.text.slice(cursor, m.pos)}</span>);
        }
        if (m.open) {
          stack.push(m.anno);
        } else {
          const idx = stack.findIndex((x) => x.id === m.anno.id);
          if (idx >= 0) stack.splice(idx, 1);
        }
        cursor = m.pos;

        // Render the annotated region (from this pos to next marker or end)
        if (stack.length > 0) {
          const nextMarker = markers
            .filter((n) => n.pos > cursor)
            .sort((a, b) => a.pos - b.pos || (a.open ? -1 : 1))[0];
          const endPos = nextMarker ? nextMarker.pos : seg.text.length;
          if (endPos > cursor) {
            let el: React.ReactNode = <span key={`a${cursor}`}>{seg.text.slice(cursor, endPos)}</span>;
            for (const a of [...stack].reverse()) {
              if (a.annotation_type === "highlight") {
                el = <mark key={`h${a.id}`} style={{ background: a.color, borderRadius: 2, cursor: "pointer" }} onClick={(e) => openAnnotationEditor(e, a)}>{el}</mark>;
              } else {
                el = <span key={`u${a.id}`} style={{ textDecoration: "underline", textDecorationColor: a.color, textUnderlineOffset: "3px", cursor: "pointer" }} onClick={(e) => openAnnotationEditor(e, a)}>{el}</span>;
              }
            }
            parts.push(el);
            cursor = endPos;
          }
        }
      }

      if (cursor < seg.text.length) {
        parts.push(<span key={`txt${cursor}`}>{seg.text.slice(cursor)}</span>);
      }

      return <>{parts.length > 0 ? parts : content}</>;
    }

    return content;
  };

  const confirmAddVocab = async () => {
    if (!vocabDialog) return;
    try {
      await db.addVocabWord(vocabDialog.word, vocabDialog.context, paperId,
        vocabDialog.segmentId ?? undefined,
        { phonetic: vocabDialog.phonetic, pos: vocabDialog.pos, meaning: vocabDialog.meaning, example: vocabDialog.example });
    } catch { /* ignore */ }
    setVocabDialog(null);
  };

  // ── Render a single segment ──

  const renderSegment = (seg: PaperSegment): React.ReactNode => {
    let parsed: Record<string, unknown> | null = null;
    if (seg.content) {
      try { parsed = JSON.parse(seg.content); } catch { /* fallback */ }
    }
    switch (seg.type) {
      case "table": {
        const html = parsed?.html as string | undefined;
        const caption = parsed?.caption as string | undefined;
        const imgPath = parsed?.image_path as string | undefined;
        return (
          <>
            {html && <div className="md-table-wrapper"><div className="md-html-block" dangerouslySetInnerHTML={{ __html: html }} /></div>}
            {caption && <p className="table-caption">{caption}</p>}
            {!html && imgPath && <MarkdownImage src={imgPath} alt={caption || "table"} paperId={paperId} />}
            {!html && !imgPath && <InlineLatex text={seg.text || ""} />}
          </>
        );
      }
      case "equation": {
        const latex = parsed?.latex as string | undefined;
        const imgPath = parsed?.image_path as string | undefined;
        if (latex) {
          const rendered = tryRenderLatex(latex, true);
          if (rendered) return <div className="equation-block" dangerouslySetInnerHTML={{ __html: rendered }} />;
        }
        if (imgPath) return <MarkdownImage src={imgPath} alt="equation" paperId={paperId} />;
        return <InlineLatex text={seg.text || ""} />;
      }
      case "figure": {
        const imgPath = parsed?.image_path as string | undefined;
        if (imgPath) return <MarkdownImage src={imgPath} alt={seg.text || "figure"} paperId={paperId} />;
        return <p className="figure-placeholder">📊 {seg.text || ""}</p>;
      }
      default: {
        const t = seg.text || "";
        // Fallback: if the text is just an image filename, render as image
        if (/\.(jpg|jpeg|png|webp|bmp)$/i.test(t.trim())) {
          const imgPath = t.trim().startsWith("images/") ? t.trim() : `images/${t.trim()}`;
          return <MarkdownImage src={imgPath} alt="image" paperId={paperId} />;
        }
        // If searching, highlight matches in the plain text.
        // NOTE: LaTeX math expressions are shown as raw source during search
        // because highlighting inside rendered KaTeX output is non-trivial.
        if (searchQuery && searchQuery.trim()) {
          return <span>{highlightSearchText(t, searchQuery.trim())}</span>;
        }
        return <InlineLatex text={t} />;
      }
    }
  };

  const activePaletteId = READER_PALETTES.find((palette) =>
    palette.readerBackground === readerColors.readerBackground
    && palette.sourceText === readerColors.sourceText
    && palette.translationBackground === readerColors.translationBackground
    && palette.translationText === readerColors.translationText
  )?.id ?? null;

  const updateReaderColor = (key: keyof ReaderColors, value: string) => {
    onReaderColorsChange({ ...readerColors, [key]: value });
  };

  const readerStyle = {
    "--reader-background": readerColors.readerBackground,
    "--reader-source-text": readerColors.sourceText,
    "--reader-hover-background": mixColors(readerColors.readerBackground, readerColors.sourceText, 0.06),
    "--reader-translation-background": readerColors.translationBackground,
    "--reader-translation-text": readerColors.translationText,
    "--reader-streaming-background": mixColors(readerColors.translationBackground, "#3B82F6", 0.08),
  } as CSSProperties;

  // ── Status states ──

  if (loading) return <div className="segment-panel-loading"><div className="loading-spinner" /><p>加载中...</p></div>;
  if (error) return <div className="segment-panel-error">❌ {error}</div>;
  if (extractionStatus === "pending") return <div className="segment-panel-status"><p>📋 尚未提取全文</p><p className="hint">点击顶部工具栏「🚀 提取全文」按钮开始</p></div>;
  if (extractionStatus === "processing") return <div className="segment-panel-status"><div className="loading-spinner" /><p>🔍 MinerU 正在解析 PDF...</p><div className="progress-bar"><div className="progress-bar-indeterminate" /></div></div>;
  if (extractionStatus === "failed") return <div className="segment-panel-status"><p>❌ 提取失败</p><p className="hint">请点击顶部工具栏「🔄 重试提取」按钮</p></div>;
  if (segments.length === 0) return <div className="segment-panel-status"><p>📋 暂无内容</p></div>;

  const items = segments.map((seg) => {
    const isActive = seg.id === activeSegmentId;
    const isTitle = seg.type === "title";
    const level = Math.min(Math.max(seg.level, 1), 6);
    const trans = translations[seg.id];

    const rendered = renderSegmentWithAnnos(seg);

    const titleClass = isTitle ? ` is-title-h${level}` : "";

    const linkProps = {
      ref: (el: HTMLElement | null) => { if (el) segmentRefs.current.set(seg.id, el); },
      className: `markdown-segment-linked segment-text${titleClass}${isActive ? " segment-active-flash" : ""}${effectiveReferenceSegment?.id === seg.id ? " reference-boundary" : ""}`,
      "data-annotation-root": "source",
      "data-segment-id": seg.id,
      style: { fontFamily: sourceFont, lineHeight: textLineHeight },
      onClick: () => {
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && selection.toString().trim()) return;
        if (calibratingReference) {
          onReferenceSegmentOverrideChange?.(seg.id);
          setCalibratingReference(false);
          scheduleTextPositionMeasure();
          return;
        }
        onSegmentClick(seg);
      },
      onContextMenu: (e: React.MouseEvent) => handleContextMenu(e, seg),
    };

    const renderTranslationText = (text: string) => {
      const query = searchQuery?.trim() || "";
      if (query && text.toLowerCase().includes(query.toLowerCase())) {
        return <span>{highlightSearchText(text, query)}</span>;
      }
      return <InlineLatex text={text} />;
    };
    const transEl = trans && (
      <>
        {trans.status === "streaming" && <div className="segment-translation translation-streaming" style={{ fontSize: `${translationScale}px`, fontFamily: translationFont, lineHeight: textLineHeight }}>{renderTranslationText(trans.text)}<span className="cursor-blink">|</span></div>}
        {trans.status === "done" && trans.text && <div className="segment-translation" style={{ fontSize: `${translationScale}px`, fontFamily: translationFont, lineHeight: textLineHeight }}>{renderTranslationText(trans.text)}</div>}
        {trans.status === "error" && <div className="translation-error" style={{ fontSize: `${translationScale}px`, fontFamily: translationFont }}><p>{trans.error || "翻译失败"}</p></div>}
      </>
    );

    return (
      <div
        key={seg.id}
        ref={(element) => {
          if (element) segmentAnchorRefs.current.set(seg.id, element);
          else segmentAnchorRefs.current.delete(seg.id);
        }}
      >
        <div {...linkProps}>{rendered}</div>
        {transEl}
      </div>
    );
  });

  return (
    <div className="segment-panel" style={readerStyle}>
      <div className="segment-panel-header">
        <span className="segment-panel-title">📑 原文</span>
        <span className="segment-count">{segments.length} 段</span>
        <div className="reading-position-control" ref={progressSettingsRef}>
          <button
            className={`reading-position${showProgressSettings ? " active" : ""}`}
            title="查看或校准阅读进度基准"
            onClick={() => setShowProgressSettings((current) => !current)}
          >
            {effectiveReferenceSegment ? "正文位置" : "全文位置"} {Math.round(textScrollRatio * 100)}%
          </button>
          {showProgressSettings && (
            <div className="reading-progress-popover">
              <strong>阅读进度基准</strong>
              {effectiveReferenceSegment ? (
                <>
                  <span className="reading-progress-reference" title={effectiveReferenceSegment.text}>
                    参考文献起点：{effectiveReferenceSegment.text.trim().slice(0, 40)}
                  </span>
                  <span className="reading-progress-mode">
                    识别方式：{referenceIsManual ? "手动校准" : "自动识别"}
                  </span>
                </>
              ) : (
                <span className="reading-progress-reference missing">未识别参考文献，当前按全文计算</span>
              )}
              <div className="reading-progress-actions">
                <button onClick={() => {
                  setShowProgressSettings(false);
                  setCalibratingReference(true);
                }}>手动校准</button>
                <button onClick={() => {
                  onReferenceSegmentOverrideChange?.(null);
                  setShowProgressSettings(false);
                  scheduleTextPositionMeasure();
                }}>{referenceIsManual ? "恢复自动识别" : "重新识别"}</button>
              </div>
            </div>
          )}
        </div>
        <button
          className="btn-translate-all"
          onClick={startTranslateAll}
          disabled={translatingAll || extractionStatus !== "done" || segments.length === 0}
          title={extractionStatus !== "done" ? "请先完成全文提取" : "翻译本篇全部未译段落"}
        >
          {translatingAll
            ? (cancelling
                ? `取消中 ${paperProgress?.current ?? 0}/${paperProgress?.total ?? segments.length}…`
                : `翻译中 ${paperProgress?.current ?? 0}/${paperProgress?.total ?? segments.length}…`)
            : "🌐 全文翻译"}
        </button>
        {translatingAll && (
          <button
            className="btn-translate-cancel"
            onClick={handleCancelAll}
            disabled={cancelling}
            title="取消全文翻译"
          >
            {cancelling ? "⏹ 取消中…" : "⏹ 取消"}
          </button>
        )}
        {allDoneMsg && <span className="translate-all-msg">{allDoneMsg}</span>}
        <div className="segment-panel-toolbar-right">
          <div className="typography-control" ref={typographyRef}>
            <button
              className={`btn-icon typography-trigger${showTypography ? " active" : ""}`}
              onClick={() => setShowTypography((value) => !value)}
              title="排版设置"
              aria-label="排版设置"
              aria-expanded={showTypography}
            >
              Aa
            </button>
            {showTypography && (
              <div className="typography-popover">
                <div className="typography-popover-header">
                  <div>
                    <strong>排版设置</strong>
                    <span>自动应用到所有论文</span>
                  </div>
                  <button className="typography-reset" onClick={() => changeTypography(onResetTypography)}>恢复默认</button>
                </div>
                <div className="typography-tabs" role="tablist" aria-label="排版设置分类">
                  <button className={typographyTab === "type" ? "active" : ""} onClick={() => setTypographyTab("type")} role="tab" aria-selected={typographyTab === "type"}>字体排版</button>
                  <button className={typographyTab === "color" ? "active" : ""} onClick={() => setTypographyTab("color")} role="tab" aria-selected={typographyTab === "color"}>阅读配色</button>
                </div>
                {typographyTab === "type" ? <div className="typography-tab-panel">
                <label className="typography-field">
                  <span>原文字体</span>
                  <select value={sourceFont} onChange={(event) => changeTypography(() => onSourceFontChange(event.target.value))}>
                    {SOURCE_FONT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
                <label className="typography-field">
                  <span>译文字体</span>
                  <select value={translationFont} onChange={(event) => changeTypography(() => onTranslationFontChange(event.target.value))}>
                    {TRANSLATION_FONT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
                <div className="typography-field typography-size-field">
                  <span>原文字号</span>
                  <div className="typography-stepper">
                    <button onClick={() => onTextScaleDown && changeTypography(onTextScaleDown)} disabled={(textScale ?? 14) <= 12}>−</button>
                    <output>{textScale ?? 14}px</output>
                    <button onClick={() => onTextScaleUp && changeTypography(onTextScaleUp)} disabled={(textScale ?? 14) >= 20}>＋</button>
                  </div>
                </div>
                <div className="typography-field typography-size-field">
                  <span>译文字号</span>
                  <div className="typography-stepper">
                    <button onClick={() => changeTypography(() => onTranslationScaleChange(translationScale - 1))} disabled={translationScale <= 12}>−</button>
                    <output>{translationScale}px</output>
                    <button onClick={() => changeTypography(() => onTranslationScaleChange(translationScale + 1))} disabled={translationScale >= 20}>＋</button>
                  </div>
                </div>
                <label className="typography-field">
                  <span>行距</span>
                  <select value={textLineHeight} onChange={(event) => changeTypography(() => onTextLineHeightChange(Number(event.target.value)))}>
                    <option value={1.5}>紧凑 · 1.5</option>
                    <option value={1.75}>舒适 · 1.75</option>
                    <option value={2}>宽松 · 2.0</option>
                  </select>
                </label>
                <p className="typography-shortcut-hint">Ctrl + 滚轮可同步调整原文与译文字号</p>
                </div> : <div className="typography-tab-panel color-tab-panel">
                  <div className="reader-color-section-title">推荐配色</div>
                  <div className="reader-palette-grid">
                    {READER_PALETTES.map((palette) => (
                      <button
                        key={palette.id}
                        className={`reader-palette-card${activePaletteId === palette.id ? " active" : ""}`}
                        onClick={() => onReaderColorsChange({
                          readerBackground: palette.readerBackground,
                          sourceText: palette.sourceText,
                          translationBackground: palette.translationBackground,
                          translationText: palette.translationText,
                        })}
                      >
                        <span className="reader-palette-name">{activePaletteId === palette.id && <span className="reader-palette-check">✓</span>}{palette.name}</span>
                        <span className="reader-palette-preview" style={{ background: palette.readerBackground, color: palette.sourceText }}>
                          <span>Aa</span>
                          <span style={{ background: palette.translationBackground, color: palette.translationText }}>译</span>
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="reader-color-section-title custom-title">自定义颜色</div>
                  <div className="reader-color-fields">
                    <ReaderColorField key={`reader-bg-${readerColors.readerBackground}`} label="阅读区背景" value={readerColors.readerBackground} onChange={(value) => updateReaderColor("readerBackground", value)} />
                    <ReaderColorField key={`source-${readerColors.sourceText}`} label="原文文字" value={readerColors.sourceText} contrastWith={readerColors.readerBackground} onChange={(value) => updateReaderColor("sourceText", value)} />
                    <ReaderColorField key={`translation-bg-${readerColors.translationBackground}`} label="译文背景" value={readerColors.translationBackground} onChange={(value) => updateReaderColor("translationBackground", value)} />
                    <ReaderColorField key={`translation-${readerColors.translationText}`} label="译文文字" value={readerColors.translationText} contrastWith={readerColors.translationBackground} onChange={(value) => updateReaderColor("translationText", value)} />
                  </div>
                  <div className="reader-color-live-preview" style={{ background: readerColors.readerBackground, color: readerColors.sourceText }}>
                    <p>Original text preview</p>
                    <p style={{ background: readerColors.translationBackground, color: readerColors.translationText }}>这是译文的实时显示效果。</p>
                  </div>
                  <p className="reader-color-auto-note">悬浮、选中与状态颜色将根据当前配色自动生成</p>
                </div>}
              </div>
            )}
          </div>
          {onHideText && <button className="btn-icon" onClick={onHideText} title="隐藏原文">👁</button>}
          {onShowPdf && <button className="btn-icon" onClick={onShowPdf} title="显示 PDF">📑</button>}
        </div>
      </div>
      <div className="reading-position-track" aria-hidden="true">
        <div className="reading-position-fill" style={{ width: `${textScrollRatio * 100}%` }} />
      </div>
      {calibratingReference && (
        <div className="reference-calibration-banner">
          <span>请在全文中单击参考文献标题所在段落</span>
          <button onClick={() => setCalibratingReference(false)}>取消</button>
        </div>
      )}
      <div
        ref={segmentListRef}
        className={`segment-list${calibratingReference ? " calibrating-reference" : ""}`}
        onScroll={scheduleTextPositionMeasure}
        onPointerDown={() => { restoringAnchorRef.current = false; }}
        onKeyDown={() => { restoringAnchorRef.current = false; }}
      >
        <div className="markdown-content" ref={markdownContentRef}>
          <div className="markdown-rendered" style={{ fontSize: (textScale ?? 14) + "px", fontFamily: sourceFont, lineHeight: textLineHeight }}>{items}</div>
        </div>
      </div>

      {/* ── Context menu ── */}
      {contextMenu && (
        <div className="context-menu context-menu-segment" style={{ left: contextMenu.x, top: contextMenu.y, position: "fixed" }}>
          <div className="context-menu-preview">
            {contextMenu.segment.text.substring(0, 40)}{contextMenu.segment.text.length > 40 ? "…" : ""}
          </div>
          <div className="context-menu-separator" />
          <button className="context-menu-item" onClick={() => { startTranslate(contextMenu.segment); setContextMenu(null); }}>
            <span className="context-menu-icon">🌐</span>翻译此段落
          </button>
          <button className="context-menu-item" onClick={() => { navigator.clipboard.writeText(contextMenu.segment.text); setContextMenu(null); }}>
            <span className="context-menu-icon">📋</span>复制原文
          </button>
          {translations[contextMenu.segment.id]?.status === "done" && (
            <>
              <div className="context-menu-separator" />
              <button className="context-menu-item" onClick={() => { navigator.clipboard.writeText(translations[contextMenu.segment.id].text); setContextMenu(null); }}>
                <span className="context-menu-icon">📄</span>复制译文
              </button>
              <button className="context-menu-item" onClick={async () => {
                try { await db.deleteTranslation(contextMenu.segment.id); } catch { /* ignore */ }
                setTranslations((prev) => { const n = { ...prev }; delete n[contextMenu.segment.id]; return n; });
                setContextMenu(null);
              }}>
                <span className="context-menu-icon">🗑️</span>删除译文
              </button>
            </>
          )}
        </div>
      )}

      {/* ── Selection popup ── */}
      {selPopup && (
        <div
          ref={selectionPopupRef}
          className={`annotation-popup annotation-popup-zotero placement-${selPopup.placement}`}
          style={{ position: "fixed", left: selPopup.x, top: selPopup.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="anno-colors">
            {ANNOTATION_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`anno-color-btn${selColor.toUpperCase() === c ? " active" : ""}`}
                style={{ background: c }}
                title={`${c} · 点击立即${selAnnotationType === "highlight" ? "高亮" : "添加下划线"}`}
                aria-label={`使用颜色 ${c}${selAnnotationType === "highlight" ? "高亮" : "添加下划线"}`}
                onClick={() => handleApplyAnnotation(c)}
              />
            ))}
          </div>
          <div className="anno-type-switch" role="group" aria-label="标注类型">
            <button
              type="button"
              className={`anno-type-btn${selAnnotationType === "highlight" ? " active" : ""}`}
              aria-pressed={selAnnotationType === "highlight"}
              onClick={() => setSelAnnotationType("highlight")}
              title="高亮"
              aria-label="高亮"
            >
              <span className="anno-highlight-symbol">A</span>
            </button>
            <button
              type="button"
              className={`anno-type-btn${selAnnotationType === "underline" ? " active" : ""}`}
              aria-pressed={selAnnotationType === "underline"}
              onClick={() => setSelAnnotationType("underline")}
              title="下划线"
              aria-label="下划线"
            >
              <span className="anno-underline-symbol">A</span>
            </button>
            <button type="button" className="anno-more-btn" title="添加到单词本" aria-label="添加到单词本" onClick={addToVocab}>
              词
            </button>
          </div>
        </div>
      )}

      {/* ── Editing annotation popup ── */}
      {editingAnno && (
        <div
          ref={editingPopupRef}
          className={`annotation-popup annotation-popup-zotero annotation-popup-editing placement-${editingAnnoPos.current.placement}`}
          style={{ position: "fixed", left: editingAnnoPos.current.x, top: editingAnnoPos.current.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="anno-colors">
            {ANNOTATION_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`anno-color-btn${editingAnno.color === c ? " active" : ""}`}
                style={{ background: c }}
                title={`改为颜色 ${c}`}
                aria-label={`改为颜色 ${c}`}
                onClick={() => handleUpdateColor(editingAnno.id, c)}
              />
            ))}
          </div>
          <div className="anno-edit-actions">
            <button type="button" className="anno-edit-btn danger" onClick={() => handleDeleteAnno(editingAnno.id)}>
              删除
            </button>
            <button
              type="button"
              className="anno-edit-btn"
              onClick={() => handleSetAnnotationType(editingAnno, editingAnno.annotation_type === "highlight" ? "underline" : "highlight")}
            >
              {editingAnno.annotation_type === "highlight" ? "转为下划线" : "转为高亮"}
            </button>
          </div>
        </div>
      )}

      {/* ── Vocab add dialog ── */}
      {vocabDialog && (
        <div className="modal-overlay" onClick={() => setVocabDialog(null)}>
          <div className="settings-dialog vocab-confirm-dialog" style={{ width: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="settings-header">
              <h2>📖 添加到单词本</h2>
              <button className="btn-icon" onClick={() => setVocabDialog(null)}>✕</button>
            </div>
            <div className="settings-body">
              <div className="vocab-confirm-word">{vocabDialog.word}</div>
              {(vocabDialog.lookupStatus === "loading" || vocabDialog.lookupStatus === "streaming") && (
                <div className="vocab-confirm-loading"><div className="loading-spinner-small" /><span>正在查询释义...</span></div>
              )}
              {vocabDialog.lookupStatus === "error" && (
                <div className="vocab-confirm-error">查询失败: {vocabDialog.lookupError || "未知错误"}</div>
              )}
              <div className="form-group"><label>音标</label>
                <input type="text" value={vocabDialog.phonetic} onChange={(e) => setVocabDialog({ ...vocabDialog, phonetic: e.target.value })} placeholder="/wɜːrd/" />
              </div>
              <div className="form-group"><label>词性</label>
                <input type="text" value={vocabDialog.pos} onChange={(e) => setVocabDialog({ ...vocabDialog, pos: e.target.value })} placeholder="n." />
              </div>
              <div className="form-group"><label>释义</label>
                <textarea value={vocabDialog.meaning} onChange={(e) => setVocabDialog({ ...vocabDialog, meaning: e.target.value })} rows={2} placeholder="中文释义" />
              </div>
              <div className="form-group"><label>例句</label>
                <textarea value={vocabDialog.example} onChange={(e) => setVocabDialog({ ...vocabDialog, example: e.target.value })} rows={2} placeholder="英文例句" />
              </div>
            </div>
            <div className="settings-footer">
              <button className="btn-secondary" onClick={() => setVocabDialog(null)}>取消</button>
              <button className="btn-primary" onClick={confirmAddVocab} disabled={vocabDialog.lookupStatus === "loading"}>
                {vocabDialog.lookupStatus === "loading" ? "查询中..." : "确认添加"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
