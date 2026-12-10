import { useState, useEffect, useRef } from "react";
import * as db from "../../services/db";
import { NoteToolbar, NotePreview } from "../common/NoteToolbar";
import { handleNoteKeyDown } from "../common/noteEditing";

interface Props {
  paperId: number;
  visible: boolean;
  onClose: () => void;
}

const NOTE_PANEL_WIDTH_KEY = "paperark-reader-note-width";
const NOTE_DISPLAY_MODE_KEY = "paperark-note-display-mode";
const DEFAULT_NOTE_PANEL_WIDTH = 420;
const MIN_NOTE_PANEL_WIDTH = 300;
type NoteDisplayMode = "edit" | "preview" | "split";

function loadNotePanelWidth(): number {
  const saved = Number(localStorage.getItem(NOTE_PANEL_WIDTH_KEY));
  return Number.isFinite(saved) && saved >= MIN_NOTE_PANEL_WIDTH ? saved : DEFAULT_NOTE_PANEL_WIDTH;
}

function clampNotePanelWidth(width: number): number {
  const maxWidth = Math.max(MIN_NOTE_PANEL_WIDTH, Math.min(760, window.innerWidth - 240));
  return Math.min(maxWidth, Math.max(MIN_NOTE_PANEL_WIDTH, width));
}

function loadNoteDisplayMode(): NoteDisplayMode {
  const saved = localStorage.getItem(NOTE_DISPLAY_MODE_KEY);
  return saved === "preview" || saved === "split" ? saved : "edit";
}

export function NotePanel({ paperId, visible, onClose }: Props) {
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [panelWidth, setPanelWidth] = useState(() => clampNotePanelWidth(loadNotePanelWidth()));
  const [noteDisplayMode, setNoteDisplayMode] = useState<NoteDisplayMode>(loadNoteDisplayMode);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const contentRef = useRef("");
  const dirtyRef = useRef(false);
  const requestVersionRef = useRef(0);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingSaveCountRef = useRef(0);
  const currentPaperIdRef = useRef(paperId);
  const resizeRef = useRef<{ startX: number; startWidth: number; pointerId: number } | null>(null);

  useEffect(() => () => {
    document.body.classList.remove("resizing-note-panel");
  }, []);

  useEffect(() => {
    localStorage.setItem(NOTE_DISPLAY_MODE_KEY, noteDisplayMode);
  }, [noteDisplayMode]);

  useEffect(() => {
    if (!visible) return;
    const requestVersion = ++requestVersionRef.current;
    void db.getNote(paperId).then((note) => {
      if (requestVersion !== requestVersionRef.current || dirtyRef.current) return;
      const loaded = note?.content ?? "";
      contentRef.current = loaded;
      setContent(loaded);
      setSaveError("");
    }).catch(() => {
      if (requestVersion === requestVersionRef.current) setSaveError("笔记加载失败，请重试");
    });
    return () => { requestVersionRef.current += 1; };
  }, [visible, paperId]);

  const handleSave = () => {
    const snapshot = contentRef.current;
    const targetPaperId = paperId;
    pendingSaveCountRef.current += 1;
    setSaving(true);
    setSaveError("");
    const save = saveQueueRef.current.then(async () => {
      try {
        await db.saveNote(targetPaperId, snapshot);
        if (currentPaperIdRef.current === targetPaperId && contentRef.current === snapshot) {
          dirtyRef.current = false;
          setSaveError("");
        }
      } catch {
        if (currentPaperIdRef.current === targetPaperId) setSaveError("保存失败，请点击重试");
        throw new Error("note save failed");
      }
    });
    saveQueueRef.current = save.catch(() => {});
    return save.finally(() => {
      pendingSaveCountRef.current -= 1;
      if (pendingSaveCountRef.current === 0) setSaving(false);
    });
  };

  if (!visible) return null;

  return (
    <div className="note-float-panel" style={{ width: panelWidth }}>
      <div
        className="note-float-resizer"
        role="separator"
        tabIndex={0}
        aria-label="调整笔记面板宽度"
        aria-orientation="vertical"
        aria-valuemin={MIN_NOTE_PANEL_WIDTH}
        aria-valuemax={clampNotePanelWidth(Number.MAX_SAFE_INTEGER)}
        aria-valuenow={Math.round(panelWidth)}
        title="拖动调整宽度，双击恢复默认宽度"
        onPointerDown={(event) => {
          event.preventDefault();
          resizeRef.current = { startX: event.clientX, startWidth: panelWidth, pointerId: event.pointerId };
          event.currentTarget.setPointerCapture(event.pointerId);
          document.body.classList.add("resizing-note-panel");
        }}
        onPointerMove={(event) => {
          const resize = resizeRef.current;
          if (!resize || resize.pointerId !== event.pointerId) return;
          setPanelWidth(clampNotePanelWidth(resize.startWidth + resize.startX - event.clientX));
        }}
        onPointerUp={(event) => {
          const resize = resizeRef.current;
          if (!resize || resize.pointerId !== event.pointerId) return;
          const finalWidth = clampNotePanelWidth(resize.startWidth + resize.startX - event.clientX);
          resizeRef.current = null;
          event.currentTarget.releasePointerCapture(event.pointerId);
          document.body.classList.remove("resizing-note-panel");
          setPanelWidth(finalWidth);
          localStorage.setItem(NOTE_PANEL_WIDTH_KEY, String(finalWidth));
        }}
        onPointerCancel={() => {
          resizeRef.current = null;
          document.body.classList.remove("resizing-note-panel");
        }}
        onDoubleClick={() => {
          const width = clampNotePanelWidth(DEFAULT_NOTE_PANEL_WIDTH);
          setPanelWidth(width);
          localStorage.setItem(NOTE_PANEL_WIDTH_KEY, String(width));
        }}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const width = event.key === "Home"
            ? MIN_NOTE_PANEL_WIDTH
            : event.key === "End"
              ? clampNotePanelWidth(Number.MAX_SAFE_INTEGER)
              : clampNotePanelWidth(panelWidth + (event.key === "ArrowLeft" ? 20 : -20));
          setPanelWidth(width);
          localStorage.setItem(NOTE_PANEL_WIDTH_KEY, String(width));
        }}
      />
      <div className="note-float-header">
        <span className="note-float-title">📝 笔记</span>
        <div className="note-view-switch" aria-label="笔记显示模式">
          <button className={noteDisplayMode === "edit" ? "active" : ""} onClick={() => setNoteDisplayMode("edit")}>编辑</button>
          <button className={noteDisplayMode === "preview" ? "active" : ""} onClick={() => setNoteDisplayMode("preview")}>预览</button>
          <button className={noteDisplayMode === "split" ? "active" : ""} onClick={() => setNoteDisplayMode("split")}>分栏</button>
        </div>
        <button className="btn-icon" onMouseDown={(event) => event.preventDefault()} onClick={() => {
          if (!dirtyRef.current) { onClose(); return; }
          void handleSave().then(onClose).catch(() => {});
        }}>✕</button>
      </div>
      {noteDisplayMode !== "preview" && <NoteToolbar textareaRef={textareaRef} />}
      <div className={`note-workspace note-workspace-${noteDisplayMode}`}>
        {noteDisplayMode !== "preview" && (
          <textarea
            ref={textareaRef}
            className="note-editor note-editor-workspace"
            value={content}
            onChange={(e) => { dirtyRef.current = true; contentRef.current = e.target.value; setContent(e.target.value); }}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                void handleSave();
                return;
              }
              handleNoteKeyDown(event);
            }}
            onBlur={() => { if (dirtyRef.current) void handleSave(); }}
            placeholder="记录核心结论、实验设计或你的思考……"
          />
        )}
        {noteDisplayMode !== "edit" && (
          <div className="note-md-live-preview note-preview-workspace">
            <NotePreview content={content} />
          </div>
        )}
      </div>
      <div className="note-float-footer">
        <button className="btn-primary btn-small" onClick={() => { void handleSave(); }} disabled={saving}>
          {saving ? "保存中…" : "💾 保存"}
        </button>
        {saveError && <span className="note-save-error">{saveError}</span>}
      </div>
    </div>
  );
}
