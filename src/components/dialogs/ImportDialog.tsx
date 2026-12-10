import { useState, useEffect, useCallback } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import type { Collection, ZoteroItem, ZoteroCollection, ImportProgressEvent } from "../../types";
import * as db from "../../services/db";
import { ClearableSearchInput } from "../common/ClearableSearchInput";

interface Props {
  collections: Collection[];
  selectedCollectionId?: number;
  onClose: () => void;
  onImported: () => void;
}

type TabKey = "local" | "zotero";

function flattenCollections(cols: Collection[], depth = 0): { col: Collection; depth: number }[] {
  const out: { col: Collection; depth: number }[] = [];
  for (const c of cols) {
    out.push({ col: c, depth });
    if (c.children) out.push(...flattenCollections(c.children, depth + 1));
  }
  return out;
}

export function ImportDialog({ collections, selectedCollectionId, onClose, onImported }: Props) {
  const [tab, setTab] = useState<TabKey>("local");

  // ── Local PDF ──
  const [localCollId, setLocalCollId] = useState<number | undefined>(selectedCollectionId);
  const [localImporting, setLocalImporting] = useState(false);

  const handleLocalImport = async () => {
    try {
      const files = await open({
        multiple: true,
        filters: [{ name: "PDF Files", extensions: ["pdf"] }],
        title: "选择要导入的 PDF 文件",
      });
      if (!files) return;
      const paths = Array.isArray(files) ? files : [files];
      if (paths.length === 0) return;
      setLocalImporting(true);
      await db.importPapers(paths, localCollId);
      onImported();
      onClose();
    } catch { /* ignore */ }
    setLocalImporting(false);
  };

  // ── Zotero ──
  const [zoteroDir, setZoteroDir] = useState("");
  const [detecting, setDetecting] = useState(true);
  const [zoteroError, setZoteroError] = useState("");
  const [zoteroCollections, setZoteroCollections] = useState<ZoteroCollection[]>([]);
  const [zoteroItems, setZoteroItems] = useState<ZoteroItem[]>([]);
  const [selectedZoteroCol, setSelectedZoteroCol] = useState<number | undefined>();
  const [zoteroSearch, setZoteroSearch] = useState("");
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());
  const [preserveStructure, setPreserveStructure] = useState(false);
  const [zoteroTargetColl, setZoteroTargetColl] = useState<number | undefined>(selectedCollectionId);
  const [zoteroImporting, setZoteroImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const [progress, setProgress] = useState<ImportProgressEvent | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (tab !== "zotero") return;
    setDetecting(true);
    setZoteroError("");
    db.detectZoteroDir()
      .then((dir) => {
        if (dir) { setZoteroDir(dir); loadZoteroData(dir, undefined); }
        else setZoteroError("未自动检测到 Zotero 数据目录。请手动浏览选择包含 zotero.sqlite 的文件夹。");
      })
      .catch((e) => setZoteroError(String(e)))
      .finally(() => setDetecting(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const loadZoteroData = useCallback(async (dir: string, colId?: number, search?: string) => {
    setZoteroError("");
    try {
      const [cols, items] = await Promise.all([
        db.listZoteroCollections(dir),
        db.listZoteroItems(dir, colId, search || undefined),
      ]);
      setZoteroCollections(cols);
      setZoteroItems(items);
    } catch (e) {
      setZoteroError(String(e));
      setZoteroCollections([]);
      setZoteroItems([]);
    }
  }, []);

  useEffect(() => {
    if (tab !== "zotero" || !zoteroDir) return;
    const t = setTimeout(() => loadZoteroData(zoteroDir, selectedZoteroCol, zoteroSearch), 300);
    return () => clearTimeout(t);
  }, [tab, zoteroDir, selectedZoteroCol, zoteroSearch, loadZoteroData]);

  const toggleKey = (key: string) => setCheckedKeys((prev) => {
    const next = new Set(prev);
    next.has(key) ? next.delete(key) : next.add(key);
    return next;
  });

  const selectAllVisible = () => {
    setCheckedKeys(new Set(zoteroItems.map((it) => it.key)));
    setCtxMenu(null);
  };

  const handleTreeContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setCtxMenu({ x: e.clientX, y: e.clientY });
  };

  // Dismiss context menu on any click outside
  useEffect(() => {
    if (!ctxMenu) return;
    const h = () => setCtxMenu(null);
    document.addEventListener("click", h);
    return () => document.removeEventListener("click", h);
  }, [ctxMenu]);

  const handleBrowseZoteroDir = async () => {
    const dir = await open({ directory: true, multiple: false, title: "选择 Zotero 数据目录" });
    if (dir && typeof dir === "string") { setZoteroDir(dir); setSelectedZoteroCol(undefined); loadZoteroData(dir); }
  };

  const handleZoteroImport = async () => {
    if (checkedKeys.size === 0 || !zoteroDir) return;
    setZoteroImporting(true);
    setImportError("");
    setProgress(null);
    const unlisten = await listen<ImportProgressEvent>("import-progress", (e) => setProgress(e.payload));
    try {
      const s = await db.importZoteroItems(zoteroDir, Array.from(checkedKeys), preserveStructure ? undefined : zoteroTargetColl, preserveStructure);
      setProgress({ current: s.imported + s.skipped + s.failed, total: checkedKeys.size, skipped: s.skipped, failed: s.failed, message: `完成：导入 ${s.imported} 篇，跳过 ${s.skipped} 篇，失败 ${s.failed} 篇` });
      if (s.imported > 0) onImported();
      else if (s.messages.length > 0) setImportError(s.messages.join("；"));
      else setImportError("导入失败：未知错误");
    } catch (e) {
      /* ignore */
      setImportError(String(e));
    }
    unlisten();
    setZoteroImporting(false);
  };

  const flatCols = flattenCollections(collections);
  const checkedCount = checkedKeys.size;

  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="settings-dialog import-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="settings-header">
          <div className="import-tabs">
            <button className={`import-tab ${tab === "local" ? "active" : ""}`} onClick={() => setTab("local")}>📄 本地 PDF</button>
            <button className={`import-tab ${tab === "zotero" ? "active" : ""}`} onClick={() => setTab("zotero")}>📚 Zotero</button>
          </div>
          <button className="btn-icon" onClick={onClose}>✕</button>
        </div>

        <div className="settings-body">

          {/* ─── Local PDF ─── */}
          {tab === "local" && (
            <div className="settings-card" style={{ flex: 1 }}>
              <div className="settings-card-title">📄 导入本地 PDF</div>
              <div className="form-group" style={{ marginBottom: 12 }}>
                <label>目标分类</label>
                <select className="settings-select" value={localCollId ?? ""} onChange={(e) => setLocalCollId(e.target.value ? Number(e.target.value) : undefined)}>
                  <option value="">全部文献（无分类）</option>
                  {flatCols.map(({ col, depth }) => (
                    <option key={col.id} value={col.id}>{"\u00A0\u00A0".repeat(depth)}{col.name}</option>
                  ))}
                </select>
              </div>
              <button className="btn-primary" onClick={handleLocalImport} disabled={localImporting}>
                {localImporting ? "导入中…" : "📄 选择 PDF 文件"}
              </button>
            </div>
          )}

          {/* ─── Zotero ─── */}
          {tab === "zotero" && (
            <>
              {/* Directory card */}
              <div className="settings-card" style={{ marginBottom: 10 }}>
                <div className="settings-card-title">📂 Zotero 数据目录</div>
                <div className="folder-picker">
                  <input type="text" value={zoteroDir} readOnly placeholder={detecting ? "正在检测…" : "未检测到"} />
                  <button className="btn-secondary" onClick={handleBrowseZoteroDir}>浏览</button>
                </div>
                {detecting && !zoteroDir && <span className="field-hint">正在自动检测 Zotero 安装位置…</span>}
                {zoteroError && <div className="zotero-error">{zoteroError}</div>}
              </div>

              {/* Selection card */}
              {zoteroDir && !zoteroError && !detecting && (
                <div className="settings-card" style={{ padding: 0, overflow: "hidden", flex: 1, display: "flex", flexDirection: "column", minHeight: 0, marginBottom: 0 }}>
                  <div className="settings-card-title" style={{ padding: "12px 18px 0" }}>📁 选择文献</div>
                  <div className="import-zotero-body">
                    {/* Tree */}
                    <div className="import-zotero-tree" onContextMenu={handleTreeContextMenu}>
                      <div
                        className={`import-tree-item import-tree-root${!selectedZoteroCol ? " active" : ""}`}
                        onClick={() => setSelectedZoteroCol(undefined)}
                      >
                        <span>📚</span><span>全部</span>
                        <span className="import-tree-count">{zoteroItems.length}</span>
                      </div>
                      <ZoteroTree nodes={zoteroCollections} selectedId={selectedZoteroCol} onSelect={setSelectedZoteroCol} />
                      {zoteroCollections.length === 0 && <div className="field-hint" style={{ padding: "8px 12px" }}>暂无分类</div>}
                    </div>
                    {/* List */}
                    <div className="import-zotero-list">
                      <div className="import-zotero-search">
                        <span className="import-zotero-search-icon">🔍</span>
                        <ClearableSearchInput placeholder="搜索标题、作者…" value={zoteroSearch} onChange={setZoteroSearch} />
                      </div>
                      <div className="import-zotero-items">
                        {zoteroItems.length === 0 && <div className="paper-empty"><p>📭 此分类下无文献</p></div>}
                        {zoteroItems.map((item) => {
                          const c = checkedKeys.has(item.key);
                          return (
                            <div key={item.key} className={`import-item-row${c ? " checked" : ""}`} onClick={() => toggleKey(item.key)}>
                              <input type="checkbox" checked={c} onChange={() => toggleKey(item.key)} onClick={(e) => e.stopPropagation()} />
                              <span className="import-item-title">{item.title}</span>
                              <span className="import-item-meta">{[item.authors, item.year, item.journal].filter(Boolean).join(" · ")}</span>
                              <span className="import-item-pdf">{item.pdf_path ? "📄" : "⚠️"}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Bottom bar */}
              {zoteroDir && !zoteroError && !detecting && (
                <div className="import-zotero-footer">
                  <label className="checkbox-row" style={{ margin: 0, paddingTop: 0 }}>
                    <input type="checkbox" checked={preserveStructure} onChange={(e) => setPreserveStructure(e.target.checked)} />
                    保留 Zotero 分类结构
                  </label>
                  {!preserveStructure && (
                    <select className="sort-select" value={zoteroTargetColl ?? ""} onChange={(e) => setZoteroTargetColl(e.target.value ? Number(e.target.value) : undefined)}>
                      <option value="">全部文献</option>
                      {flatCols.map(({ col, depth }) => (
                        <option key={col.id} value={col.id}>{"\u00A0\u00A0".repeat(depth)}{col.name}</option>
                      ))}
                    </select>
                  )}
                  <span className="import-count">已选 <strong>{checkedCount}</strong> / {zoteroItems.length} 篇</span>
                  <button className="btn-primary" disabled={checkedCount === 0 || zoteroImporting} onClick={handleZoteroImport}>
                    {zoteroImporting ? "导入中…" : "📥 导入选中文献"}
                  </button>
                </div>
              )}
              {importError && (
                <div className="zotero-error" style={{ marginTop: 0 }}>
                  ⚠️ {importError}
                  <button className="btn-icon btn-small" onClick={() => setImportError("")} style={{ marginLeft: 8 }}>✕</button>
                </div>
              )}

              {/* Context menu */}
              {ctxMenu && (
                <div className="context-menu" style={{ left: ctxMenu.x, top: ctxMenu.y, position: "fixed" }} onClick={(e) => e.stopPropagation()}>
                  <div className="context-menu-item" onClick={selectAllVisible}>✅ 全选</div>
                  <div className="context-menu-item" onClick={() => { setCheckedKeys(new Set()); setCtxMenu(null); }}>⬜ 取消全选</div>
                </div>
              )}

              {/* Progress overlay */}
              {zoteroImporting && progress && (
                <div className="modal-overlay" style={{ position: "absolute", borderRadius: 12 }}>
                  <div className="modal-dialog modal-progress" onClick={(e) => e.stopPropagation()}>
                    <div className="modal-icon">📥</div>
                    <p className="modal-message">{progress.message}</p>
                    <div className="extract-progress-bar modal-bar">
                      <div className="extract-progress-fill" style={{ width: `${progress.total > 0 ? (progress.current / progress.total * 100) : 0}%` }} />
                    </div>
                    <span style={{ fontSize: 12, color: "var(--text-muted)" }}>{progress.current}/{progress.total} | 跳过 {progress.skipped} | 失败 {progress.failed}</span>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Tree ──

function ZoteroTree({ nodes, selectedId, onSelect, depth = 0 }: {
  nodes: ZoteroCollection[]; selectedId?: number; onSelect: (id: number) => void; depth?: number;
}) {
  const [expanded, setExpanded] = useState<Set<number>>(() => depth <= 1 ? new Set(nodes.map((c) => c.id)) : new Set<number>());

  return (
    <>
      {nodes.map((col) => {
        const hasKids = col.children && col.children.length > 0;
        const open = expanded.has(col.id);
        const sel = selectedId === col.id;
        return (
          <div key={col.id}>
            <div className={`import-tree-item${sel ? " active" : ""}`} style={{ paddingLeft: 8 + depth * 14 }} onClick={() => onSelect(col.id)}>
              <span className={`tree-toggle${hasKids ? "" : " invisible"}`} onClick={(e) => { e.stopPropagation(); setExpanded((p) => { const n = new Set(p); n.has(col.id) ? n.delete(col.id) : n.add(col.id); return n; }); }}>{open ? "▼" : "▶"}</span>
              <span>📁</span><span>{col.name}</span>
            </div>
            {hasKids && open && col.children && <ZoteroTree nodes={col.children} selectedId={selectedId} onSelect={onSelect} depth={depth + 1} />}
          </div>
        );
      })}
    </>
  );
}
