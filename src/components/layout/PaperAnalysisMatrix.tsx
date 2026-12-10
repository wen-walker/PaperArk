import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type {
  Collection,
  Paper,
  PaperAnalysis,
  PaperAnalysisUpdate,
  ReadingMethod,
} from "../../types";
import * as db from "../../services/db";

type EditableTextField =
  | "problem_statement"
  | "innovations"
  | "learning_points"
  | "limitations"
  | "proposed_ideas"
  | "remarks";

interface Props {
  papers: Paper[];
  collections: Collection[];
  onOpenReader: (paper: Paper) => void;
}

interface EditorState {
  paper: Paper;
  field: EditableTextField;
  value: string;
}

const FIELD_LABELS: Record<EditableTextField, string> = {
  problem_statement: "解决的问题",
  innovations: "创新点",
  learning_points: "值得学习的地方",
  limitations: "存在的缺陷",
  proposed_ideas: "拟解决思路",
  remarks: "备注",
};

function emptyAnalysis(paperId: number): PaperAnalysis {
  return {
    paper_id: paperId,
    reading_method: "",
    problem_statement: "",
    innovations: "",
    model_figure_path: "",
    learning_points: "",
    limitations: "",
    proposed_ideas: "",
    remarks: "",
    created_at: "",
    updated_at: "",
  };
}

function buildCollectionMap(collections: Collection[]) {
  const result = new Map<number, { name: string; path: string }>();
  const visit = (items: Collection[], parents: string[]) => {
    for (const collection of items) {
      const path = [...parents, collection.name];
      result.set(collection.id, { name: collection.name, path: path.join(" / ") });
      if (collection.children?.length) visit(collection.children, path);
    }
  };
  visit(collections, []);
  return result;
}

function ReadingMethodControl({
  paperTitle,
  value,
  onChange,
}: {
  paperTitle: string;
  value: ReadingMethod;
  onChange: (value: ReadingMethod) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const closeOnViewportChange = () => setOpen(false);
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnKey);
    window.addEventListener("resize", closeOnViewportChange);
    window.addEventListener("scroll", closeOnViewportChange, true);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnKey);
      window.removeEventListener("resize", closeOnViewportChange);
      window.removeEventListener("scroll", closeOnViewportChange, true);
    };
  }, [open]);

  const toggleMenu = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = rootRef.current?.getBoundingClientRect();
    if (rect) {
      const menuHeight = value ? 164 : 124;
      const openAbove = window.innerHeight - rect.bottom < menuHeight + 16;
      setMenuStyle({
        left: Math.min(Math.max(rect.left + rect.width / 2, 82), window.innerWidth - 82),
        top: openAbove ? rect.top - menuHeight - 6 : rect.bottom + 6,
      });
    }
    setOpen(true);
  };

  const choose = (next: ReadingMethod) => {
    setOpen(false);
    void onChange(next);
  };

  const label = value === "intensive" ? "精读" : value === "skimming" ? "略读" : value === "selective" ? "挑读" : "设置";

  return (
    <div className="reading-method-control" ref={rootRef}>
      <button type="button" className={`reading-method-trigger ${value || "unset"}`} aria-label={`${paperTitle}的阅读方式：${label}`} aria-haspopup="menu" aria-expanded={open} onClick={toggleMenu}>
        {value ? <span className="reading-method-dot" aria-hidden="true" /> : <span className="reading-method-plus" aria-hidden="true">＋</span>}
        <span>{label}</span>
      </button>
      {open && (
        <div className="reading-method-menu" role="menu" style={menuStyle}>
          <button type="button" role="menuitemradio" aria-checked={value === "intensive"} className="intensive" onClick={() => choose("intensive")}>
            <span className="reading-method-dot" /><span>精读</span><span className="reading-method-check">{value === "intensive" ? "✓" : ""}</span>
          </button>
          <button type="button" role="menuitemradio" aria-checked={value === "skimming"} className="skimming" onClick={() => choose("skimming")}>
            <span className="reading-method-dot" /><span>略读</span><span className="reading-method-check">{value === "skimming" ? "✓" : ""}</span>
          </button>
          <button type="button" role="menuitemradio" aria-checked={value === "selective"} className="selective" onClick={() => choose("selective")}>
            <span className="reading-method-dot" /><span>挑读</span><span className="reading-method-check">{value === "selective" ? "✓" : ""}</span>
          </button>
          {value && <button type="button" className="clear" role="menuitem" onClick={() => choose("")}><span /><span>清除设置</span><span /></button>}
        </div>
      )}
    </div>
  );
}

function ModelFigureCell({
  paper,
  analysis,
  onChanged,
  onError,
  onPreview,
}: {
  paper: Paper;
  analysis: PaperAnalysis;
  onChanged: (analysis: PaperAnalysis) => void;
  onError: (message: string) => void;
  onPreview: (url: string, title: string) => void;
}) {
  const [imageUrl, setImageUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!analysis.model_figure_path) return () => { cancelled = true; };
    db.getPaperModelFigurePath(paper.id)
      .then((path) => {
        if (!cancelled && path) setImageUrl(`${convertFileSrc(path)}?v=${Date.now()}`);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [analysis, paper.id]);

  const chooseImage = async () => {
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        title: `为“${paper.title}”选择模型图`,
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }],
      });
      if (!selected || Array.isArray(selected)) return;
      setBusy(true);
      onChanged(await db.setPaperModelFigure(paper.id, selected));
    } catch (error) {
      onError(`模型图保存失败：${String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const removeImage = async () => {
    setConfirmingDelete(false);
    setBusy(true);
    try {
      onChanged(await db.removePaperModelFigure(paper.id));
      setImageUrl("");
    } catch (error) {
      onError(`模型图删除失败：${String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  if (!analysis.model_figure_path) {
    return <button type="button" className="matrix-add-figure" onClick={chooseImage} disabled={busy}>{busy ? "保存中…" : "+ 添加模型图"}</button>;
  }

  return (
    <div className="matrix-figure-wrap">
      {imageUrl ? (
        <button type="button" className="matrix-figure-preview" onClick={() => onPreview(imageUrl, paper.title)} title="点击查看大图">
          <img src={imageUrl} alt={`${paper.title} 模型图`} />
        </button>
      ) : <div className="matrix-figure-loading">图片加载中…</div>}
      <div className="matrix-figure-actions">
        <button type="button" onClick={chooseImage} disabled={busy}>替换</button>
        <button type="button" onClick={() => setConfirmingDelete(true)} disabled={busy}>删除</button>
      </div>
      {confirmingDelete && (
        <div className="modal-overlay matrix-delete-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setConfirmingDelete(false); }}>
          <div className="matrix-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby={`delete-model-figure-${paper.id}`}>
            <div className="matrix-delete-icon">🗑️</div>
            <h3 id={`delete-model-figure-${paper.id}`}>删除模型图？</h3>
            <p>将从 PaperArk 文献库中删除“{paper.title}”的模型图副本。</p>
            <div className="matrix-delete-actions">
              <button type="button" onClick={() => setConfirmingDelete(false)} disabled={busy}>取消</button>
              <button type="button" className="matrix-delete-confirm" onClick={() => void removeImage()} disabled={busy}>{busy ? "删除中…" : "删除"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function PaperAnalysisMatrix({ papers, collections, onOpenReader }: Props) {
  const [analyses, setAnalyses] = useState<Record<number, PaperAnalysis>>({});
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState("");
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorError, setEditorError] = useState("");
  const [preview, setPreview] = useState<{ url: string; title: string } | null>(null);
  const [hasHorizontalScroll, setHasHorizontalScroll] = useState(false);
  const paperIdsKey = papers.map((paper) => paper.id).join(",");
  const collectionMap = useMemo(() => buildCollectionMap(collections), [collections]);

  useEffect(() => {
    let cancelled = false;
    const ids = papers.map((paper) => paper.id);
    db.listPaperAnalyses(ids)
      .then((items) => {
        if (cancelled) return;
        const next: Record<number, PaperAnalysis> = {};
        for (const item of items) next[item.paper_id] = item;
        setAnalyses(next);
      })
      .catch((error) => {
        if (!cancelled) setActionError(`分析数据加载失败：${String(error)}`);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
    // The joined id list is the stable identity for the visible matrix rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paperIdsKey]);

  const applyAnalysis = (analysis: PaperAnalysis) => {
    setAnalyses((current) => ({ ...current, [analysis.paper_id]: analysis }));
    setActionError("");
  };

  const saveReadingMethod = async (paperId: number, value: ReadingMethod) => {
    const previous = analyses[paperId] ?? emptyAnalysis(paperId);
    setAnalyses((current) => ({ ...current, [paperId]: { ...previous, reading_method: value } }));
    try {
      applyAnalysis(await db.updatePaperAnalysis(paperId, { reading_method: value }));
    } catch (error) {
      setAnalyses((current) => ({ ...current, [paperId]: previous }));
      setActionError(`阅读方式保存失败：${String(error)}`);
    }
  };

  const openEditor = (paper: Paper, field: EditableTextField, value: string) => {
    setEditor({ paper, field, value });
    setEditorError("");
  };

  const saveEditor = async () => {
    if (!editor || editorSaving) return;
    setEditorSaving(true);
    setEditorError("");
    try {
      const data: PaperAnalysisUpdate = { [editor.field]: editor.value.trim() };
      applyAnalysis(await db.updatePaperAnalysis(editor.paper.id, data));
      setEditor(null);
    } catch (error) {
      setEditorError(`保存失败：${String(error)}`);
    } finally {
      setEditorSaving(false);
    }
  };

  const renderTextCell = (paper: Paper, analysis: PaperAnalysis, field: EditableTextField, className = "") => {
    const value = analysis[field];
    return (
      <td className={`matrix-text-cell matrix-editable-cell${value ? "" : " matrix-empty-cell"} ${className}`} title="双击编辑" onDoubleClick={() => openEditor(paper, field, value)}>
        {value ? <div className="matrix-multiline">{value}</div> : <span className="matrix-empty-value">双击填写</span>}
      </td>
    );
  };

  if (papers.length === 0) {
    return <div className="analysis-matrix-empty">当前范围内没有可分析的文献</div>;
  }

  return (
    <div className={`analysis-matrix-shell${loading ? " is-loading" : ""}${hasHorizontalScroll ? " has-horizontal-scroll" : ""}`}>
      {actionError && <div className="analysis-matrix-error">{actionError}<button type="button" onClick={() => setActionError("")}>×</button></div>}
      {loading && <div className="analysis-matrix-loading">正在加载分析数据…</div>}
      <div className="matrix-frozen-divider" aria-hidden="true" />
      <div className="analysis-matrix-scroll" onScroll={(event) => setHasHorizontalScroll(event.currentTarget.scrollLeft > 1)}>
        <table className="analysis-matrix-table">
          <colgroup>
            <col className="matrix-col-topic" />
            <col className="matrix-col-title" />
            <col className="matrix-col-reading" />
            <col className="matrix-col-title-cn" />
            <col className="matrix-col-journal" />
            <col className="matrix-col-tags" />
            <col className="matrix-col-year" />
            <col className="matrix-col-problem" />
            <col className="matrix-col-innovation" />
            <col className="matrix-col-figure" />
            <col className="matrix-col-learning" />
            <col className="matrix-col-limitations" />
            <col className="matrix-col-ideas" />
            <col className="matrix-col-remarks" />
          </colgroup>
          <thead>
            <tr className="matrix-group-row">
              <th rowSpan={2} className="matrix-sticky-topic matrix-basic-header">主题</th>
              <th rowSpan={2} className="matrix-sticky-title matrix-basic-header">论文标题</th>
              <th colSpan={5} className="matrix-basic-header">基本信息</th>
              <th colSpan={3} className="matrix-detail-header">详细信息</th>
              <th colSpan={3} className="matrix-thought-header">个人思考</th>
              <th className="matrix-other-header">其他</th>
            </tr>
            <tr className="matrix-field-row">
              <th className="matrix-basic-header">阅读方式</th>
              <th className="matrix-basic-header">标题翻译</th>
              <th className="matrix-basic-header">出版物</th>
              <th className="matrix-basic-header">期刊标签</th>
              <th className="matrix-basic-header">发表时间</th>
              <th className="matrix-detail-header">解决的问题</th>
              <th className="matrix-detail-header">创新点</th>
              <th className="matrix-detail-header">模型图</th>
              <th className="matrix-thought-header">值得学习的地方</th>
              <th className="matrix-thought-header">存在的缺陷</th>
              <th className="matrix-thought-header">拟解决思路</th>
              <th className="matrix-other-header">备注</th>
            </tr>
          </thead>
          <tbody>
            {papers.map((paper) => {
              const analysis = analyses[paper.id] ?? emptyAnalysis(paper.id);
              const paperCollections = paper.collection_ids
                .map((id) => collectionMap.get(id))
                .filter((collection): collection is { name: string; path: string } => Boolean(collection));
              const collectionTitle = paperCollections.length ? paperCollections.map((collection) => collection.path).join("\n") : "未分类";
              const keywords = paper.keywords.split(",").map((item) => item.trim()).filter(Boolean);
              return (
                <tr key={paper.id}>
                  <td className="matrix-sticky-topic matrix-topic-cell" title={collectionTitle}>
                    {paperCollections.length
                      ? paperCollections.map((collection) => <span className="matrix-topic-tag" key={collection.path}>{collection.name}</span>)
                      : <span className="matrix-topic-tag">未分类</span>}
                  </td>
                  <td className={`matrix-sticky-title matrix-title-cell${paper.title ? "" : " matrix-empty-cell"}`} title="双击打开阅读器" onDoubleClick={() => onOpenReader(paper)}>
                    {paper.title || "—"}
                  </td>
                  <td className="matrix-reading-cell">
                    <ReadingMethodControl paperTitle={paper.title} value={analysis.reading_method} onChange={(value) => saveReadingMethod(paper.id, value)} />
                  </td>
                  <td className={`matrix-readonly-cell${paper.title_cn ? "" : " matrix-empty-cell"}`}>{paper.title_cn || "—"}</td>
                  <td className={`matrix-readonly-cell${paper.journal ? "" : " matrix-empty-cell"}`}>{paper.journal || "—"}</td>
                  <td className={`matrix-tags-cell${keywords.length ? "" : " matrix-empty-cell"}`}>
                    {keywords.length ? keywords.map((keyword, index) => <span className="matrix-keyword" key={`${keyword}-${index}`}>{keyword}</span>) : "—"}
                  </td>
                  <td className={`matrix-year-cell${paper.year ? "" : " matrix-empty-cell"}`}>{paper.year ?? "—"}</td>
                  {renderTextCell(paper, analysis, "problem_statement", "matrix-detail-cell")}
                  {renderTextCell(paper, analysis, "innovations", "matrix-detail-cell")}
                  <td className="matrix-figure-cell matrix-detail-cell">
                    <ModelFigureCell paper={paper} analysis={analysis} onChanged={applyAnalysis} onError={setActionError} onPreview={(url, title) => setPreview({ url, title })} />
                  </td>
                  {renderTextCell(paper, analysis, "learning_points", "matrix-thought-cell")}
                  {renderTextCell(paper, analysis, "limitations", "matrix-thought-cell")}
                  {renderTextCell(paper, analysis, "proposed_ideas", "matrix-thought-cell")}
                  {renderTextCell(paper, analysis, "remarks", "matrix-other-cell")}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {editor && (
        <div className="modal-overlay analysis-editor-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !editorSaving) setEditor(null); }}>
          <div className="analysis-editor-dialog" role="dialog" aria-modal="true" aria-labelledby="analysis-editor-title">
            <div className="analysis-editor-header">
              <div><h3 id="analysis-editor-title">{FIELD_LABELS[editor.field]}</h3><p>{editor.paper.title}</p></div>
              <button type="button" className="btn-icon" onClick={() => setEditor(null)} disabled={editorSaving} aria-label="关闭">×</button>
            </div>
            <textarea
              value={editor.value}
              onChange={(event) => setEditor({ ...editor, value: event.target.value })}
              onKeyDown={(event) => {
                if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); void saveEditor(); }
                if (event.key === "Escape" && !editorSaving) setEditor(null);
              }}
              placeholder={`填写${FIELD_LABELS[editor.field]}，可使用换行和编号整理多条内容…`}
              autoFocus
            />
            {editorError && <div className="analysis-editor-error">{editorError}</div>}
            <div className="analysis-editor-footer"><span>Ctrl+Enter 保存</span><div><button type="button" onClick={() => setEditor(null)} disabled={editorSaving}>取消</button><button type="button" className="btn-primary" onClick={() => void saveEditor()} disabled={editorSaving}>{editorSaving ? "保存中…" : "保存"}</button></div></div>
          </div>
        </div>
      )}

      {preview && (
        <div className="modal-overlay matrix-image-overlay" onClick={() => setPreview(null)}>
          <div className="matrix-image-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="matrix-image-header"><span>{preview.title}</span><button type="button" className="btn-icon" onClick={() => setPreview(null)} aria-label="关闭">×</button></div>
            <img src={preview.url} alt={`${preview.title} 模型图大图`} />
          </div>
        </div>
      )}
    </div>
  );
}
