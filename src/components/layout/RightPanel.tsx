import { useState, useEffect, useCallback, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { NoteToolbar, NotePreview } from "../common/NoteToolbar";
import { handleNoteKeyDown } from "../common/noteEditing";
import { PanelRightIcon } from "../common/PanelRightIcon";
import type { Paper, Note, VocabWord, Collection } from "../../types";
import * as db from "../../services/db";

interface Props {
  paper: Paper | null;
  collections: Collection[];
  onPaperUpdated: () => void;
  vocabMode?: boolean;
  vocabWord?: VocabWord | null;
  onVocabWordUpdated?: () => void;
  onVocabWordChanged?: (word: VocabWord) => void;
  onToggleDetail: () => void;
}

type ViewMode = "info" | "note";
type NoteDisplayMode = "edit" | "preview" | "split";
type PaperField = "title" | "title_cn" | "year" | "journal" | "keywords" | "research_field" | "authors" | "doi" | "abstract_text";

const NOTE_DISPLAY_MODE_KEY = "paperark-note-display-mode";

function loadNoteDisplayMode(): NoteDisplayMode {
  const saved = localStorage.getItem(NOTE_DISPLAY_MODE_KEY);
  return saved === "preview" || saved === "split" ? saved : "edit";
}

function buildCollectionPaths(collections: Collection[]) {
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

const RESEARCH_FIELD_OPTIONS = [
  "自然语言处理",
  "计算机视觉",
  "机器学习",
  "人工智能",
  "多模态学习",
  "生物信息学",
  "医学",
  "材料科学",
  "化学",
  "物理学",
  "经济与管理",
];

interface ResearchFieldEditorProps {
  value: string;
  onChange: (value: string) => void;
  onCommit: (value: string) => void;
  onCancel: () => void;
}

function ResearchFieldEditor({ value, onChange, onCommit, onCancel }: ResearchFieldEditorProps) {
  const [activeIndex, setActiveIndex] = useState(value.trim() ? 1 : 0);
  const query = value.trim();
  const normalizedQuery = query.toLocaleLowerCase("zh-CN");
  const matches = RESEARCH_FIELD_OPTIONS.filter((option) => (
    !normalizedQuery || option.toLocaleLowerCase("zh-CN").includes(normalizedQuery)
  ));
  const hasExactMatch = RESEARCH_FIELD_OPTIONS.some((option) => option === query);
  const items = [
    { value: "", label: "自动判断", description: "根据论文标题理解语境", custom: false },
    ...(!query || hasExactMatch ? [] : [{ value: query, label: `使用“${query}”`, description: "保存为自定义领域", custom: true }]),
    ...matches.map((option) => ({ value: option, label: option, description: "", custom: false })),
  ];
  const currentIndex = Math.min(activeIndex, items.length - 1);

  const commitItem = (index: number) => {
    const item = items[index];
    if (item) onCommit(item.value);
  };

  return (
    <div
      className="detail-inline-editor research-field-editor"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onCommit(value.trim());
      }}
    >
      <div className="research-field-input-wrap">
        <input
          value={value}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls="research-field-listbox"
          aria-activedescendant={`research-field-option-${currentIndex}`}
          autoComplete="off"
          placeholder="搜索或输入研究领域…"
          onChange={(event) => {
            onChange(event.target.value);
            setActiveIndex(event.target.value.trim() ? 1 : 0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActiveIndex((index) => (Math.min(index, items.length - 1) + 1) % items.length);
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActiveIndex((index) => (Math.min(index, items.length - 1) - 1 + items.length) % items.length);
            } else if (event.key === "Enter") {
              event.preventDefault();
              commitItem(currentIndex);
            } else if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
            }
          }}
          autoFocus
        />
        <span className="research-field-chevron" aria-hidden="true">⌄</span>
      </div>
      <div id="research-field-listbox" className="research-field-menu" role="listbox">
        {items.map((item, index) => (
          <button
            id={`research-field-option-${index}`}
            className={`research-field-option${index === currentIndex ? " active" : ""}${item.custom ? " custom" : ""}`}
            type="button"
            role="option"
            aria-selected={item.value === value.trim()}
            key={`${item.value || "auto"}-${index}`}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => commitItem(index)}
          >
            <span className="research-field-check">{item.value === value.trim() ? "✓" : ""}</span>
            <span className="research-field-option-copy">
              <span>{item.label}</span>
              {item.description && <small>{item.description}</small>}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function splitAuthors(value: string): string[] {
  const authors = value.split(/[;；\n]/).map((author) => author.trim()).filter(Boolean);
  return authors.length ? authors : [""];
}

function extractionStatus(status: string) {
  switch (status) {
    case "pending": return { icon: "🕓", label: "等待处理", className: "status-pending" };
    case "processing":
    case "extracting": return { icon: "⏳", label: "处理中", className: "status-processing" };
    case "done":
    case "completed": return { icon: "✅", label: "已完成", className: "status-done" };
    case "failed":
    case "error": return { icon: "❌", label: "失败", className: "status-failed" };
    default: return { icon: "❔", label: "未知状态", className: "" };
  }
}

export function RightPanel({ paper, collections, onPaperUpdated, vocabMode, vocabWord, onVocabWordUpdated, onVocabWordChanged, onToggleDetail }: Props) {
  const paperId = paper?.id;
  const [note, setNote] = useState<Note | null>(null);
  const [noteContent, setNoteContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [noteError, setNoteError] = useState("");
  const [editingField, setEditingField] = useState<PaperField | null>(null);
  const [editValue, setEditValue] = useState("");
  const [fieldSaving, setFieldSaving] = useState(false);
  const [fieldError, setFieldError] = useState("");
  const [authors, setAuthors] = useState<string[]>([""]);
  const [viewMode, setViewMode] = useState<ViewMode>("info");
  const [noteDisplayMode, setNoteDisplayMode] = useState<NoteDisplayMode>(loadNoteDisplayMode);

  const [abstractValue, setAbstractValue] = useState("");
  const [abstractCnValue, setAbstractCnValue] = useState("");
  const [abstractSaving, setAbstractSaving] = useState(false);
  const [abstractTranslating, setAbstractTranslating] = useState(false);
  const [abstractError, setAbstractError] = useState("");
  const [abstractView, setAbstractView] = useState<"cn" | "original">(() => paper?.abstract_cn ? "cn" : "original");
  const abstractBuffer = useRef("");

  const [editingVocabField, setEditingVocabField] = useState<string | null>(null);
  const [vocabEditValue, setVocabEditValue] = useState("");
  const [titleTranslating, setTitleTranslating] = useState(false);
  const [titleTransError, setTitleTransError] = useState("");
  const titleBuffer = useRef("");
  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const noteContentRef = useRef("");
  const noteDirtyRef = useRef(false);
  const noteLoadVersionRef = useRef(0);
  const noteSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingNoteSaveCountRef = useRef(0);
  const noteAutoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentPaperIdRef = useRef(paper?.id);
  const fieldSavingRef = useRef(false);
  const skipBlurSaveRef = useRef(false);

  useEffect(() => {
    localStorage.setItem(NOTE_DISPLAY_MODE_KEY, noteDisplayMode);
  }, [noteDisplayMode]);

  useEffect(() => () => {
    if (noteAutoSaveTimerRef.current) clearTimeout(noteAutoSaveTimerRef.current);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const requestVersion = ++noteLoadVersionRef.current;
    noteDirtyRef.current = false;
    if (paperId !== undefined) {
      db.getNote(paperId).then((savedNote) => {
        if (cancelled || requestVersion !== noteLoadVersionRef.current || noteDirtyRef.current) return;
        const loaded = savedNote?.content ?? "";
        noteContentRef.current = loaded;
        setNote(savedNote);
        setNoteContent(loaded);
        setNoteError("");
      }).catch(() => { if (!cancelled) setNoteError("笔记加载失败，请重试"); });
    }
    return () => { cancelled = true; };
  }, [paperId]);

  useEffect(() => {
    if (!paper) return;
    let disposed = false;
    let unlistenTitle: (() => void) | undefined;
    let unlistenAbstract: (() => void) | undefined;
    const setup = async () => {
      unlistenTitle = await listen<{ paper_id: number; chunk: string; done: boolean; error?: string }>("title-translation-chunk", (event) => {
        const payload = event.payload;
        if (payload.paper_id !== paper.id) return;
        if (payload.error) { setTitleTranslating(false); setTitleTransError(payload.error); return; }
        if (payload.done) {
          const fullText = titleBuffer.current + payload.chunk;
          titleBuffer.current = "";
          db.updatePaper(paper.id, { title_cn: fullText }).then(() => { onPaperUpdated(); setTitleTranslating(false); }).catch(() => setTitleTranslating(false));
        } else {
          titleBuffer.current += payload.chunk;
        }
      });
      unlistenAbstract = await listen<{ paper_id: number; chunk: string; done: boolean; error?: string }>("abstract-translation-chunk", (event) => {
        const payload = event.payload;
        if (payload.paper_id !== paper.id) return;
        if (payload.error) { setAbstractTranslating(false); setAbstractError(payload.error); return; }
        if (!payload.done) {
          abstractBuffer.current += payload.chunk;
          setAbstractCnValue(abstractBuffer.current);
        } else {
          if (payload.chunk) {
            abstractBuffer.current += payload.chunk;
            setAbstractCnValue(abstractBuffer.current);
          }
          setAbstractTranslating(false);
        }
      });
      if (disposed) { unlistenTitle(); unlistenAbstract(); }
    };
    setup();
    return () => {
      disposed = true;
      unlistenTitle?.();
      unlistenAbstract?.();
    };
  }, [paper, onPaperUpdated]);

  const handleTranslateTitle = useCallback(async () => {
    if (!paper || titleTranslating) return;
    setTitleTranslating(true); setTitleTransError(""); titleBuffer.current = "";
    try { await db.translateTitle(paper.id, paper.title); } catch (error) { setTitleTransError(String(error)); setTitleTranslating(false); }
  }, [paper, titleTranslating]);

  const handleSaveNote = () => {
    if (!paper) return Promise.resolve();
    const targetPaperId = paper.id;
    const snapshot = noteContentRef.current;
    pendingNoteSaveCountRef.current += 1;
    setSaving(true);
    setNoteError("");
    const save = noteSaveQueueRef.current.then(async () => {
      try {
        const saved = await db.saveNote(targetPaperId, snapshot);
        if (currentPaperIdRef.current === targetPaperId && noteContentRef.current === snapshot) {
          noteDirtyRef.current = false;
          setNote(saved);
          setNoteError("");
        }
      } catch {
        if (currentPaperIdRef.current === targetPaperId) setNoteError("保存失败，请点击重试");
        throw new Error("note save failed");
      }
    });
    noteSaveQueueRef.current = save.catch(() => {});
    return save.finally(() => {
      pendingNoteSaveCountRef.current -= 1;
      if (pendingNoteSaveCountRef.current === 0) setSaving(false);
    });
  };

  const saveNoteNow = () => {
    if (noteAutoSaveTimerRef.current) {
      clearTimeout(noteAutoSaveTimerRef.current);
      noteAutoSaveTimerRef.current = null;
    }
    return handleSaveNote();
  };

  const handleNoteContentChange = (value: string) => {
    noteDirtyRef.current = true;
    noteContentRef.current = value;
    setNoteContent(value);
    if (noteAutoSaveTimerRef.current) clearTimeout(noteAutoSaveTimerRef.current);
    noteAutoSaveTimerRef.current = setTimeout(() => {
      noteAutoSaveTimerRef.current = null;
      void handleSaveNote();
    }, 800);
  };

  const startFieldEdit = (field: PaperField, value: string) => {
    skipBlurSaveRef.current = false;
    setEditingField(field);
    setEditValue(value);
    setFieldError("");
    if (field === "authors") setAuthors(splitAuthors(value));
    if (field === "abstract_text") {
      setAbstractValue(paper?.abstract_text ?? "");
      setAbstractCnValue(paper?.abstract_cn ?? "");
      setAbstractError("");
    }
  };

  const cancelFieldEdit = () => { skipBlurSaveRef.current = true; setEditingField(null); setFieldError(""); };

  const saveField = async (field: Exclude<PaperField, "authors" | "abstract_text">, valueOverride?: string) => {
    if (!paper || fieldSavingRef.current) return;
    const normalized = (valueOverride ?? editValue).trim();
    const currentValue = field === "year" ? String(paper.year ?? "") : String(paper[field] ?? "").trim();
    if (normalized === currentValue) {
      setEditingField(null);
      setFieldError("");
      return;
    }
    fieldSavingRef.current = true;
    setFieldSaving(true); setFieldError("");
    try {
      if (field === "year") {
        const year = Number.parseInt(normalized, 10);
        if (!Number.isFinite(year)) throw new Error("请输入有效年份");
        await db.updatePaper(paper.id, { year });
      } else {
        await db.updatePaper(paper.id, { [field]: normalized });
      }
      onPaperUpdated();
      setEditingField(null);
    } catch (error) {
      setFieldError(String(error));
    } finally {
      fieldSavingRef.current = false;
      setFieldSaving(false);
    }
  };

  const saveFieldOnBlur = (field: Exclude<PaperField, "authors" | "abstract_text">) => {
    if (skipBlurSaveRef.current) {
      skipBlurSaveRef.current = false;
      return;
    }
    saveField(field);
  };

  const saveAuthors = async () => {
    if (!paper) return;
    setFieldSaving(true); setFieldError("");
    const normalized = authors.map((author) => author.trim()).filter(Boolean).join("; ");
    try {
      await db.updatePaper(paper.id, { authors: normalized });
      onPaperUpdated();
      setEditingField(null);
    } catch (error) {
      setFieldError(String(error));
    } finally {
      setFieldSaving(false);
    }
  };

  const translateAbstract = async () => {
    if (!paper || abstractTranslating || !abstractValue.trim()) return;
    if (abstractCnValue.trim() && !window.confirm("已有中文摘要，重新翻译会覆盖当前中文内容。是否继续？")) return;
    setAbstractTranslating(true); setAbstractError(""); setAbstractCnValue(""); abstractBuffer.current = "";
    try { await db.translateAbstract(paper.id, abstractValue); } catch (error) { setAbstractError(String(error)); setAbstractTranslating(false); }
  };

  const saveAbstract = async () => {
    if (!paper) return;
    setAbstractSaving(true); setAbstractError("");
    try {
      await db.updatePaper(paper.id, { abstract_text: abstractValue.trim(), abstract_cn: abstractCnValue.trim() });
      setAbstractView(abstractCnValue.trim() ? "cn" : "original");
      onPaperUpdated();
      setEditingField(null);
    } catch (error) {
      setAbstractError(String(error));
    } finally {
      setAbstractSaving(false);
    }
  };

  const closeAbstract = () => {
    if (paper && (abstractValue !== paper.abstract_text || abstractCnValue !== paper.abstract_cn) && !window.confirm("摘要有未保存的修改，确定关闭吗？")) return;
    setEditingField(null);
  };

  const handleVocabFieldEdit = (field: string, value: string) => { setEditingVocabField(field); setVocabEditValue(value); };
  const handleVocabFieldSave = async () => {
    if (!vocabWord || !editingVocabField) return;
    try {
      const update: Record<string, unknown> = { [editingVocabField]: vocabEditValue };
      const updated = await db.updateVocabWord(vocabWord.id, update);
      onVocabWordChanged?.(updated); onVocabWordUpdated?.();
    } catch { /* ignore */ }
    setEditingVocabField(null);
  };
  const handleVocabMasteryChange = async (mastery: number) => {
    if (!vocabWord) return;
    const optimistic = { ...vocabWord, mastery }; onVocabWordChanged?.(optimistic);
    try { await db.updateVocabWord(vocabWord.id, { mastery }); onVocabWordUpdated?.(); } catch { onVocabWordChanged?.(vocabWord); }
  };

  if (vocabMode) return <VocabDetail vocabWord={vocabWord} editingVocabField={editingVocabField} vocabEditValue={vocabEditValue} handleVocabFieldEdit={handleVocabFieldEdit} handleVocabFieldSave={handleVocabFieldSave} handleVocabMasteryChange={handleVocabMasteryChange} setEditingVocabField={setEditingVocabField} setVocabEditValue={setVocabEditValue} onToggleDetail={onToggleDetail} />;
  if (!paper) return <div className="right-panel"><DetailPanelHeader onToggleDetail={onToggleDetail} /><div className="empty-detail-container"><div className="empty-detail"><p>📋</p><p>选择一篇文献查看详情</p></div></div></div>;

  const noteCharacterCount = noteContent.replace(/\s/g, "").length;
  const noteLineCount = noteContent ? noteContent.split("\n").length : 0;
  const savedTime = note?.updated_at
    ? new Date(note.updated_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : "";
  const noteIsDirty = noteContent !== (note?.content ?? "");
  const noteStatusText = saving
    ? "保存中…"
    : noteError
      ? "保存失败 · 点击重试"
      : noteIsDirty
        ? "等待自动保存"
        : savedTime
          ? `已保存 ${savedTime}`
          : "尚未保存";

  const openInfoView = () => {
    if (!noteDirtyRef.current) { setViewMode("info"); return; }
    void saveNoteNow().then(() => setViewMode("info")).catch(() => {});
  };

  if (viewMode === "note") {
    return (
      <div className="right-panel right-panel-note">
        <div className="note-mode-header">
          <button className="note-back-button" title="返回论文详情" aria-label="返回论文详情" onMouseDown={(event) => event.preventDefault()} onClick={openInfoView}><svg className="note-back-chevron" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" /></svg><span>返回</span></button>
          <div className="note-view-switch" aria-label="笔记显示模式">
            <button className={noteDisplayMode === "edit" ? "active" : ""} onClick={() => setNoteDisplayMode("edit")}>编辑</button>
            <button className={noteDisplayMode === "preview" ? "active" : ""} onClick={() => setNoteDisplayMode("preview")}>预览</button>
            <button className={noteDisplayMode === "split" ? "active" : ""} onClick={() => setNoteDisplayMode("split")}>分栏</button>
          </div>
          <button className="btn-icon detail-panel-toggle" title="隐藏论文详情" aria-label="隐藏论文详情" onClick={onToggleDetail}><PanelRightIcon open={false} /></button>
        </div>
        <div className="note-context-title" title={paper.title}>{paper.title}</div>
        <div className="note-mode-body" role="tabpanel" aria-label="笔记">
          {noteDisplayMode !== "preview" && <NoteToolbar textareaRef={noteTextareaRef} />}
          <div className={`note-workspace note-workspace-${noteDisplayMode}`}>
            {noteDisplayMode !== "preview" && (
              <textarea ref={noteTextareaRef} className="note-editor note-editor-workspace" value={noteContent} onChange={(event) => handleNoteContentChange(event.target.value)} onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
                  event.preventDefault();
                  void saveNoteNow();
                  return;
                }
                handleNoteKeyDown(event);
              }} onBlur={() => { if (noteDirtyRef.current) void saveNoteNow(); }} placeholder="记录核心结论、实验设计或你的思考……" />
            )}
            {noteDisplayMode !== "edit" && (
              <div className="note-md-live-preview note-preview-workspace"><NotePreview content={noteContent} /></div>
            )}
          </div>
        </div>
        <div className="note-mode-footer">
          <span>{noteCharacterCount} 字 · {noteLineCount} 行</span>
          <span className="note-footer-spacer" />
          <button className={`note-save-status${noteError ? " error" : ""}`} onClick={() => { void saveNoteNow(); }} disabled={saving}>{noteStatusText}</button>
          <span>Markdown · Ctrl+S</span>
        </div>
      </div>
    );
  }

  const hasNote = note && noteContent.trim();
  const status = extractionStatus(paper.extraction_status);
  const collectionPaths = buildCollectionPaths(collections);
  const paperCollectionPaths = paper.collection_ids
    .map((id) => collectionPaths.get(id))
    .filter((path): path is string => Boolean(path));
  const handleReadingStatusChange = async (value: string) => {
    try { await db.updatePaper(paper.id, { reading_status: value as "unread" | "reading" | "read" }); onPaperUpdated(); } catch { /* ignore */ }
  };

  const renderField = (field: "year" | "journal" | "keywords" | "research_field" | "doi", label: string, value: string) => (
    <div className={`detail-row detail-row-editable${editingField === field ? " editing" : ""}`}>
      <span className="detail-label">{label}</span>
      {editingField === field ? (
        field === "research_field" ? (
          <ResearchFieldEditor value={editValue} onChange={setEditValue} onCommit={(value) => saveField(field, value)} onCancel={cancelFieldEdit} />
        ) : (
          <div className="detail-inline-editor">
            <input value={editValue} inputMode={field === "year" ? "numeric" : undefined} onChange={(event) => setEditValue(event.target.value)} onBlur={() => saveFieldOnBlur(field)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); saveField(field); } if (event.key === "Escape") cancelFieldEdit(); }} autoFocus />
          </div>
        )
      ) : (
        <span className="detail-value clickable" title={`点击编辑${label}`} onClick={() => startFieldEdit(field, value)}>{value || (field === "research_field" ? "自动判断" : "—")}</span>
      )}
    </div>
  );

  return (
    <div className="right-panel">
      <div className="right-panel-header">
        <select className="reading-status-dropdown" value={paper.reading_status || "unread"} onChange={(event) => handleReadingStatusChange(event.target.value)}>
          <option value="unread">📌 未读</option><option value="reading">⏳ 在读</option><option value="read">✅ 已读</option>
        </select>
        <button className="btn-icon detail-panel-toggle" title="隐藏论文详情" aria-label="隐藏论文详情" onClick={onToggleDetail}><PanelRightIcon open={false} /></button>
      </div>
      <div className="detail-section">
        <div className="detail-title">
          {editingField === "title" ? (
            <div className="detail-title-editor"><textarea value={editValue} onChange={(event) => setEditValue(event.target.value)} onBlur={() => saveFieldOnBlur("title")} onKeyDown={(event) => { if (event.key === "Escape") cancelFieldEdit(); if (event.key === "Enter") { event.preventDefault(); saveField("title"); } }} autoFocus /></div>
          ) : <span className="detail-click-edit" title="点击编辑英文标题" onClick={() => startFieldEdit("title", paper.title)}>{paper.title}</span>}
        </div>
        <div className="detail-title-cn-row">
          {editingField === "title_cn" ? (
            <div className="detail-inline-editor detail-title-cn-editor"><textarea rows={2} value={editValue} onChange={(event) => setEditValue(event.target.value)} onBlur={() => saveFieldOnBlur("title_cn")} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); saveField("title_cn"); } if (event.key === "Escape") cancelFieldEdit(); }} autoFocus /></div>
          ) : <span className={`${paper.title_cn ? "detail-title-cn-text" : "detail-title-cn-placeholder"} detail-click-edit`} title="点击编辑中文标题" onClick={() => startFieldEdit("title_cn", paper.title_cn)}>{paper.title_cn || "+ 添加中文标题"}</span>}
          <button className={`btn-icon detail-title-cn-btn${titleTranslating ? " translating" : ""}`} title="自动翻译中文标题" onClick={handleTranslateTitle} disabled={titleTranslating}>{titleTranslating ? "⏳" : "🌐"}</button>
        </div>
        {titleTransError && <div className="detail-title-cn-error">⚠️ {titleTransError}<button className="btn-icon btn-small" onClick={() => setTitleTransError("")}>✕</button></div>}
        {fieldError && <div className="detail-field-error">⚠️ {fieldError}</div>}
        <button className="note-entry-btn" onClick={() => setViewMode("note")}>{hasNote ? "📝 查看 / 编辑笔记" : "📝 创建笔记"}</button>
        <div className="detail-fields">
          {renderField("year", "年份", String(paper.year ?? ""))}
          {renderField("journal", "出版物", paper.journal)}
          {renderField("keywords", "标签", paper.keywords)}
          {renderField("research_field", "研究领域", paper.research_field)}
          <div className="detail-row detail-collections-row">
            <span className="detail-label">所属分类</span>
            {paperCollectionPaths.length > 0 ? (
              <div className="detail-collection-tags">
                {paperCollectionPaths.slice(0, 2).map((path) => (
                  <span className="detail-collection-tag" title={path} key={path}>{path.split(" / ").at(-1)}</span>
                ))}
                {paperCollectionPaths.length > 2 && (
                  <span className="detail-collection-tag detail-collection-more" title={paperCollectionPaths.slice(2).join("\n")}>+{paperCollectionPaths.length - 2}</span>
                )}
              </div>
            ) : <span className="detail-value detail-collection-empty">未分类</span>}
          </div>
          <div className={`detail-row detail-row-editable detail-authors-row${editingField === "authors" ? " editing" : ""}`}>
            <span className="detail-label">作者</span>
            {editingField !== "authors" && <span className="detail-value clickable" title="点击编辑作者" onClick={() => startFieldEdit("authors", paper.authors)}>{paper.authors || "—"}</span>}
            {editingField === "authors" && (
              <div className="author-editor">
                {authors.map((author, index) => (
                  <div className="author-editor-row" key={index}>
                    <input value={author} placeholder={`作者 ${index + 1}`} onChange={(event) => setAuthors((current) => current.map((item, itemIndex) => itemIndex === index ? event.target.value : item))} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); setAuthors((current) => [...current.slice(0, index + 1), "", ...current.slice(index + 1)]); } }} autoFocus={index === authors.length - 1} />
                    <button title="删除作者" onClick={() => setAuthors((current) => current.length === 1 ? [""] : current.filter((_, itemIndex) => itemIndex !== index))}>−</button>
                  </div>
                ))}
                <button className="author-add-btn" onClick={() => setAuthors((current) => [...current, ""])}>＋ 添加作者</button>
                <div className="detail-inline-actions"><button onClick={cancelFieldEdit}>取消</button><button className="btn-primary" onClick={saveAuthors} disabled={fieldSaving}>保存</button></div>
              </div>
            )}
          </div>
          {renderField("doi", "DOI", paper.doi)}
          <div className="detail-row"><span className="detail-label">状态</span><span className={`detail-status-badge ${status.className}`}>{status.icon} {status.label}</span></div>
          <div className="detail-row"><span className="detail-label">大小</span><span className="detail-value">{paper.file_size > 1024 * 1024 ? `${(paper.file_size / (1024 * 1024)).toFixed(1)} MB` : `${(paper.file_size / 1024).toFixed(1)} KB`}</span></div>
          <div className="detail-row"><span className="detail-label">导入</span><span className="detail-value">{new Date(paper.created_at).toLocaleString("zh-CN")}</span></div>
        </div>
        <div className="detail-abstract">
          <div className="detail-abstract-label">
            <div className="abstract-view-tabs">
              <button className={abstractView === "cn" ? "active" : ""} onClick={() => setAbstractView("cn")}>中文摘要</button>
              <button className={abstractView === "original" ? "active" : ""} onClick={() => setAbstractView("original")}>原文摘要</button>
            </div>
            <button className="detail-abstract-edit" title="编辑摘要" onClick={() => startFieldEdit("abstract_text", paper.abstract_text)}>✎ 编辑</button>
          </div>
          {abstractView === "cn" && (paper.abstract_cn ? <p className="detail-abstract-text">{paper.abstract_cn}</p> : <p className="detail-abstract-text detail-abstract-empty">{paper.abstract_text ? "暂无中文摘要" : "暂无摘要"}</p>)}
          {abstractView === "original" && (paper.abstract_text ? <p className="detail-abstract-text">{paper.abstract_text}</p> : <p className="detail-abstract-text detail-abstract-empty">暂无原文摘要</p>)}
        </div>
        {hasNote ? (
          <div className="note-preview" onClick={() => setViewMode("note")}>
            <div className="note-preview-header"><span className="note-preview-title">笔记</span><span className="detail-abstract-edit note-preview-edit">✎ 编辑</span></div>
            <div className="note-preview-md"><NotePreview content={noteContent} /></div>
            <div className="note-preview-meta">{noteCharacterCount} 字 · {savedTime ? `更新于 ${savedTime}` : "尚未保存"}</div>
          </div>
        ) : (
          <button className="note-empty-card" onClick={() => setViewMode("note")}>
            <span className="note-preview-header"><span className="note-preview-title">笔记</span><span className="note-preview-edit">添加</span></span>
            <span className="note-empty-card-text">暂无笔记，点击记录核心结论和阅读思考</span>
          </button>
        )}
      </div>

      {editingField === "abstract_text" && (
        <div className="modal-overlay" onClick={closeAbstract}>
          <div className="inline-editor abstract-editor-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="abstract-editor-header"><div><h4>编辑摘要</h4><p>原文与中文翻译将分别保存</p></div><button className="btn-icon" title="关闭" onClick={closeAbstract}>✕</button></div>
            <label className="abstract-editor-label">原文摘要</label>
            <textarea value={abstractValue} onChange={(event) => setAbstractValue(event.target.value)} rows={8} autoFocus />
            <div className="abstract-translation-heading"><label className="abstract-editor-label">中文摘要</label><button className="btn-secondary btn-small" onClick={translateAbstract} disabled={abstractTranslating || !abstractValue.trim()}>{abstractTranslating ? "⏳ 翻译中..." : "🌐 自动翻译"}</button></div>
            <textarea value={abstractCnValue} onChange={(event) => setAbstractCnValue(event.target.value)} rows={8} placeholder="点击“自动翻译”，或在此手动输入中文摘要" />
            {abstractError && <div className="detail-field-error">⚠️ {abstractError}</div>}
            <div className="inline-editor-actions"><button onClick={closeAbstract}>取消</button><button className="btn-primary" onClick={saveAbstract} disabled={abstractSaving || abstractTranslating}>{abstractSaving ? "保存中..." : "保存"}</button></div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Vocabulary detail keeps its existing modal editing behaviour. ──
function DetailPanelHeader({ onToggleDetail }: { onToggleDetail: () => void }) {
  return (
    <div className="right-panel-header right-panel-header-empty">
      <button className="btn-icon detail-panel-toggle" title="隐藏论文详情" aria-label="隐藏论文详情" onClick={onToggleDetail}>
        <PanelRightIcon open={false} />
      </button>
    </div>
  );
}

interface VocabDetailProps {
  vocabWord?: VocabWord | null;
  editingVocabField: string | null;
  vocabEditValue: string;
  handleVocabFieldEdit: (field: string, value: string) => void;
  handleVocabFieldSave: () => void;
  handleVocabMasteryChange: (mastery: number) => void;
  setEditingVocabField: (field: string | null) => void;
  setVocabEditValue: (value: string) => void;
  onToggleDetail: () => void;
}

function VocabDetail({ vocabWord, editingVocabField, vocabEditValue, handleVocabFieldEdit, handleVocabFieldSave, handleVocabMasteryChange, setEditingVocabField, setVocabEditValue, onToggleDetail }: VocabDetailProps) {
  if (!vocabWord) return <div className="right-panel"><DetailPanelHeader onToggleDetail={onToggleDetail} /><div className="empty-detail-container"><div className="empty-detail"><p>📖</p><p>选择一个单词查看详情</p></div></div></div>;
  return (
    <div className="right-panel">
      <DetailPanelHeader onToggleDetail={onToggleDetail} />
      <div className="detail-section">
        <h3 className="detail-title">{editingVocabField === "word" ? <input className="inline-edit" value={vocabEditValue} onChange={(event) => setVocabEditValue(event.target.value)} onBlur={handleVocabFieldSave} onKeyDown={(event) => { if (event.key === "Enter") handleVocabFieldSave(); if (event.key === "Escape") setEditingVocabField(null); }} autoFocus /> : <span onClick={() => handleVocabFieldEdit("word", vocabWord.word)}>{vocabWord.word}</span>}</h3>
        <div className="detail-fields">
          <div className="detail-row vocab-detail-mastery"><span className="detail-label">掌握程度</span><span className="detail-value vocab-stars">{[1,2,3,4,5].map((number) => <span key={number} className={`vocab-star ${number <= vocabWord.mastery ? "active" : ""}`} onClick={() => handleVocabMasteryChange(number)}>★</span>)}</span></div>
          <div className="detail-row"><span className="detail-label">音标</span><span className="detail-value clickable" onClick={() => handleVocabFieldEdit("phonetic", vocabWord.phonetic)}>{vocabWord.phonetic || "—"}</span></div>
          <div className="detail-row"><span className="detail-label">词性</span><span className="detail-value clickable" onClick={() => handleVocabFieldEdit("pos", vocabWord.pos)}>{vocabWord.pos || "—"}</span></div>
          <div className="detail-row"><span className="detail-label">释义</span><span className="detail-value clickable" onClick={() => handleVocabFieldEdit("meaning", vocabWord.meaning)}>{vocabWord.meaning || "—"}</span></div>
          <div className="detail-row"><span className="detail-label">添加时间</span><span className="detail-value">{new Date(vocabWord.created_at).toLocaleString("zh-CN")}</span></div>
        </div>
        <div className="detail-abstract" onClick={() => handleVocabFieldEdit("example", vocabWord.example)}><div className="detail-abstract-label">例句</div>{vocabWord.example ? <p className="detail-abstract-text">{vocabWord.example}</p> : <p className="detail-abstract-text detail-abstract-empty">点击添加例句...</p>}</div>
        <div className="detail-abstract" onClick={() => handleVocabFieldEdit("context", vocabWord.context)}><div className="detail-abstract-label">原文上下文</div>{vocabWord.context ? <p className="detail-abstract-text" style={{fontSize:12,color:"var(--text-muted)"}}>{vocabWord.context.substring(0,300)}{vocabWord.context.length>300?"...":""}</p> : <p className="detail-abstract-text detail-abstract-empty">点击添加上下文...</p>}</div>
        <div className="detail-abstract" onClick={() => handleVocabFieldEdit("notes", vocabWord.notes)}><div className="detail-abstract-label">笔记</div>{vocabWord.notes ? <p className="detail-abstract-text">{vocabWord.notes}</p> : <p className="detail-abstract-text detail-abstract-empty">点击添加笔记...</p>}</div>
      </div>
      {editingVocabField && editingVocabField !== "word" && <div className="modal-overlay" onClick={() => setEditingVocabField(null)}><div className="inline-editor" onClick={(event) => event.stopPropagation()}><h4>编辑 {editingVocabField}</h4>{["notes","example","context"].includes(editingVocabField) ? <textarea value={vocabEditValue} onChange={(event) => setVocabEditValue(event.target.value)} rows={5} /> : <input value={vocabEditValue} onChange={(event) => setVocabEditValue(event.target.value)} />}<div className="inline-editor-actions"><button onClick={() => setEditingVocabField(null)}>取消</button><button className="btn-primary" onClick={handleVocabFieldSave}>保存</button></div></div></div>}
    </div>
  );
}
