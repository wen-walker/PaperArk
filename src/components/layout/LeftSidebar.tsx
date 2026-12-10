import { useState, useRef, useEffect, useLayoutEffect } from "react";
import type { Collection } from "../../types";
import * as db from "../../services/db";
import { save } from "@tauri-apps/plugin-dialog";

/** CSV 字段转义：含逗号 / 引号 / 换行时用双引号包裹，内部引号翻倍。 */
function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

interface Props {
  collections: Collection[];
  selectedCollection: number | undefined;
  expandedCollectionIds: Set<number>;
  setExpandedCollectionIds: React.Dispatch<React.SetStateAction<Set<number>>>;
  treeScrollTop: number;
  onTreeScrollTopChange: (scrollTop: number) => void;
  onSelectCollection: (id: number | undefined) => void;
  onCollectionsChanged: () => void;
  trashMode: boolean;
  onSelectTrash: () => void;
  trashCount: number;
  vocabMode?: boolean;
  onOpenVocab?: () => void;
  recentMode?: boolean;
  onSelectRecent?: () => void;
}

interface ContextMenu {
  x: number;
  y: number;
  collection: Collection | null;
}

interface MoveDialog {
  id: number;
  name: string;
  currentParentId: number | null;
}

type DropPlacement = "before" | "inside" | "after";

interface DropTarget {
  id: number | null;
  placement: DropPlacement;
  valid: boolean;
}

interface PointerDrag {
  sourceId: number;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
}

export function LeftSidebar({
  collections,
  selectedCollection,
  expandedCollectionIds,
  setExpandedCollectionIds,
  treeScrollTop,
  onTreeScrollTopChange,
  onSelectCollection,
  onCollectionsChanged,
  trashMode,
  onSelectTrash,
  trashCount,
  vocabMode,
  onOpenVocab,
  recentMode,
  onSelectRecent,
}: Props) {
  const expanded = expandedCollectionIds;
  const setExpanded = setExpandedCollectionIds;
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [draggingId, setDraggingId] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [isMoving, setIsMoving] = useState(false);
  const [dragError, setDragError] = useState("");
  const sidebarRef = useRef<HTMLDivElement>(null);
  const treeContainerRef = useRef<HTMLDivElement>(null);
  const draggingIdRef = useRef<number | null>(null);
  const pointerDragRef = useRef<PointerDrag | null>(null);
  const dropTargetRef = useRef<DropTarget | null>(null);
  const suppressClickRef = useRef(false);
  const expandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expandTargetRef = useRef<number | null>(null);

  // Dialog states
  const [newColDialog, setNewColDialog] = useState<{ parentId?: number } | null>(null);
  const [newColName, setNewColName] = useState("");
  const [renameDialog, setRenameDialog] = useState<{ id: number; name: string } | null>(null);
  const [deleteDialog, setDeleteDialog] = useState<{ id: number; name: string } | null>(null);
  const [moveDialog, setMoveDialog] = useState<MoveDialog | null>(null);
  const [moveTargetId, setMoveTargetId] = useState<number | null | undefined>(undefined);
  const [moveError, setMoveError] = useState("");

  useEffect(() => {
    const handler = () => setContextMenu(null);
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, []);

  useLayoutEffect(() => {
    const container = treeContainerRef.current;
    if (container && container.scrollTop !== treeScrollTop) {
      container.scrollTop = treeScrollTop;
    }
  }, [collections, treeScrollTop]);

  useEffect(() => {
    return () => {
      if (expandTimerRef.current) clearTimeout(expandTimerRef.current);
    };
  }, []);

  const toggleExpand = (id: number) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleContextMenu = (
    e: React.MouseEvent,
    collection: Collection | null,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, collection });
  };

  const openNewColDialog = (parentId?: number) => {
    setNewColName("");
    setNewColDialog({ parentId });
    setContextMenu(null);
  };

  const handleCreateCollection = async () => {
    const name = newColName.trim();
    if (!name) return;
    try {
      await db.createCollection(name, newColDialog?.parentId);
      onCollectionsChanged();
    } catch (error) {
      alert(`新建分类失败：${String(error)}`);
      return;
    }
    setNewColDialog(null);
  };

  /** Recursively search the collection tree. */
  const findCollection = (id: number, items: Collection[]): Collection | undefined => {
    for (const c of items) {
      if (c.id === id) return c;
      if (c.children) {
        const found = findCollection(id, c.children);
        if (found) return found;
      }
    }
    return undefined;
  };

  const isDescendant = (ancestorId: number, candidateId: number) => {
    const ancestor = findCollection(ancestorId, collections);
    return ancestor?.children
      ? findCollection(candidateId, ancestor.children) !== undefined
      : false;
  };

  const clearExpandTimer = () => {
    if (expandTimerRef.current) clearTimeout(expandTimerRef.current);
    expandTimerRef.current = null;
    expandTargetRef.current = null;
  };

  const scheduleExpand = (
    targetId: number,
    placement: DropPlacement,
    hasChildren: boolean,
    isExpanded: boolean,
    valid: boolean,
  ) => {
    if (placement !== "inside" || !hasChildren || isExpanded || !valid) {
      clearExpandTimer();
      return;
    }
    if (expandTargetRef.current === targetId) return;
    clearExpandTimer();
    expandTargetRef.current = targetId;
    expandTimerRef.current = setTimeout(() => {
      setExpanded((prev) => new Set(prev).add(targetId));
      expandTimerRef.current = null;
      expandTargetRef.current = null;
    }, 500);
  };

  const scrollTreeNearEdge = (clientY: number) => {
    const container = treeContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const edgeSize = 32;
    if (clientY < rect.top + edgeSize) container.scrollTop -= 12;
    else if (clientY > rect.bottom - edgeSize) container.scrollTop += 12;
  };

  const placementFromPoint = (element: HTMLElement, clientY: number): DropPlacement => {
    const rect = element.getBoundingClientRect();
    const ratio = (clientY - rect.top) / rect.height;
    if (ratio < 0.25) return "before";
    if (ratio > 0.75) return "after";
    return "inside";
  };

  const updateDropTarget = (target: DropTarget | null) => {
    dropTargetRef.current = target;
    setDropTarget(target);
  };

  const resetPointerDrag = () => {
    pointerDragRef.current = null;
    draggingIdRef.current = null;
    setDraggingId(null);
    updateDropTarget(null);
    clearExpandTimer();
  };

  const commitCollectionMove = async (
    sourceId: number,
    targetId: number | null,
    placement: DropPlacement,
  ) => {
    setIsMoving(true);
    try {
      await db.moveCollection(sourceId, targetId, placement);
      if (placement === "inside" && targetId !== null) {
        setExpanded((prev) => new Set(prev).add(targetId));
      }
      onCollectionsChanged();
    } catch (error) {
      setDragError(error instanceof Error ? error.message : String(error));
      onCollectionsChanged();
    } finally {
      setIsMoving(false);
    }
  };

  const handleCollectionPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    sourceId: number,
  ) => {
    if (e.button !== 0 || !e.isPrimary || isMoving || editingId === sourceId) return;
    pointerDragRef.current = {
      sourceId,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleCollectionPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = pointerDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId || isMoving) return;

    if (!drag.active) {
      const distance = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
      if (distance < 4) return;
      drag.active = true;
      draggingIdRef.current = drag.sourceId;
      setDraggingId(drag.sourceId);
      setDragError("");
      suppressClickRef.current = true;
    }

    e.preventDefault();
    e.stopPropagation();
    scrollTreeNearEdge(e.clientY);

    const hovered = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>("[data-collection-drop-id], [data-root-drop]");
    if (!hovered) {
      updateDropTarget(null);
      clearExpandTimer();
      return;
    }

    if (hovered.dataset.rootDrop !== undefined) {
      updateDropTarget({ id: null, placement: "inside", valid: true });
      clearExpandTimer();
      return;
    }

    const targetId = Number(hovered.dataset.collectionDropId);
    if (!Number.isInteger(targetId)) {
      updateDropTarget(null);
      clearExpandTimer();
      return;
    }
    const placement = placementFromPoint(hovered, e.clientY);
    const valid = drag.sourceId !== targetId
      && !isDescendant(drag.sourceId, targetId);
    updateDropTarget({ id: targetId, placement, valid });

    const target = findCollection(targetId, collections);
    const hasChildren = Boolean(target?.children?.length);
    scheduleExpand(
      targetId,
      placement,
      hasChildren,
      expanded.has(targetId),
      valid,
    );
  };

  const handleCollectionPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = pointerDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    const target = dropTargetRef.current;
    const wasActive = drag.active;
    resetPointerDrag();
    if (!wasActive) return;

    e.preventDefault();
    e.stopPropagation();
    suppressClickRef.current = true;
    setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
    if (target?.valid) {
      void commitCollectionMove(drag.sourceId, target.id, target.placement);
    }
  };

  const handleCollectionPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = pointerDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    resetPointerDrag();
  };

  const dropClassName = (targetId: number | null) => {
    if (dropTarget?.id !== targetId) return "";
    if (!dropTarget.valid) return "drop-invalid";
    return `drop-${dropTarget.placement}`;
  };

  const openRenameDialog = (id: number) => {
    const col = findCollection(id, collections);

    if (col) setRenameDialog({ id, name: col.name });
    setContextMenu(null);
  };

  const openMoveDialog = (id: number) => {
    const col = findCollection(id, collections);
    if (col) {
      setMoveDialog({
        id: col.id,
        name: col.name,
        currentParentId: col.parent_id,
      });
      setMoveTargetId(undefined);
      setMoveError("");
    }
    setContextMenu(null);
  };

  /** 导出文献列表为 CSV（仅当前分类，不递归；undefined 表示全部文献）。 */
  const handleExportPapers = async (collectionId?: number, fileName?: string) => {
    setContextMenu(null);
    try {
      const papers = await db.listPapers(collectionId);
      if (papers.length === 0) {
        alert(collectionId === undefined ? "文献库中暂无文献" : "该分类下没有文献");
        return;
      }
      const csv = `\uFEFF标题,DOI\n${papers
        .map((p) => `${csvField(p.title)},${csvField(p.doi)}`)
        .join("\n")}`;
      const safeName = (fileName || "文献列表").replace(/[\\/:*?"<>|]/g, "-");
      const filePath = await save({
        defaultPath: `${safeName}.csv`,
        filters: [{ name: "CSV", extensions: ["csv"] }],
        title: "导出文献列表",
      });
      if (filePath) {
        await db.writeTextFile(filePath, csv);
      }
    } catch (error) {
      alert(`导出分类失败：${String(error)}`);
    }
  };

  const handleMoveSubmit = async () => {
    if (!moveDialog || moveTargetId === undefined
      || moveTargetId === moveDialog.currentParentId) return;
    setIsMoving(true);
    setMoveError("");
    try {
      await db.moveCollection(moveDialog.id, moveTargetId, "inside");
      if (moveTargetId !== null) {
        setExpanded((prev) => new Set(prev).add(moveTargetId));
      }
      onCollectionsChanged();
      setMoveDialog(null);
      setMoveTargetId(undefined);
    } catch (error) {
      setMoveError(error instanceof Error ? error.message : String(error));
      onCollectionsChanged();
    } finally {
      setIsMoving(false);
    }
  };

  const handleRenameSubmit = async () => {

    if (!renameDialog || !renameDialog.name.trim()) return;
    try {
      await db.updateCollection(renameDialog.id, renameDialog.name.trim());
      onCollectionsChanged();
    } catch (error) {
      alert(`重命名分类失败：${String(error)}`);
      return;
    }
    setRenameDialog(null);
  };

  const openDeleteDialog = (id: number) => {
    const col = findCollection(id, collections);

    if (col) setDeleteDialog({ id, name: col.name });
    setContextMenu(null);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteDialog) return;
    try {
      await db.deleteCollection(deleteDialog.id);
      if (selectedCollection === deleteDialog.id) {
        onSelectCollection(undefined);
      }
      onCollectionsChanged();
    } catch (error) {
      alert(`删除分类失败：${String(error)}`);
      return;
    }
    setDeleteDialog(null);
  };

  // Legacy: inline rename (kept for direct click-to-edit on tree items)
  const handleRenameSubmitLegacy = async (id: number) => {
    if (editName.trim()) {
      try {
        await db.updateCollection(id, editName.trim());
        onCollectionsChanged();
      } catch (error) {
        alert(`重命名分类失败：${String(error)}`);
        return;
      }
    }
    setEditingId(null);
  };

  const renderMoveTargets = (items: Collection[], depth: number) => {
    if (!moveDialog) return null;
    return items.map((col) => {
      const illegalTarget = col.id === moveDialog.id
        || isDescendant(moveDialog.id, col.id);
      const currentTarget = col.id === moveDialog.currentParentId;
      const disabled = illegalTarget || currentTarget;
      return (
        <div key={col.id}>
          <button
            type="button"
            className={[
              "move-target-item",
              moveTargetId === col.id ? "selected" : "",
              disabled ? "disabled" : "",
            ].filter(Boolean).join(" ")}
            style={{ paddingLeft: 12 + depth * 18 }}
            disabled={disabled}
            onClick={() => setMoveTargetId(col.id)}
          >
            <span className="move-target-icon">📁</span>
            <span className="move-target-name">{col.name}</span>
            {currentTarget && <span className="move-target-badge">当前位置</span>}
            {illegalTarget && <span className="move-target-badge">不可移动</span>}
          </button>
          {col.children && renderMoveTargets(col.children, depth + 1)}
        </div>
      );
    });
  };

  const renderTree = (items: Collection[], depth: number) => {
    return items.map((col) => {
      const hasChildren = col.children && col.children.length > 0;
      const isExpanded = expanded.has(col.id);
      const isSelected = selectedCollection === col.id;

      return (
        <div key={col.id} className="tree-node" style={{ paddingLeft: depth * 16 }}>
          <div
            className={[
              "tree-item collection-draggable",
              isSelected ? "selected" : "",
              draggingId === col.id ? "dragging" : "",
              dropClassName(col.id),
            ].filter(Boolean).join(" ")}
            data-collection-drop-id={col.id}
            onClick={(e) => {
              e.stopPropagation();
              setContextMenu(null);
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                return;
              }
              onSelectCollection(col.id);
            }}
            onContextMenu={(e) => handleContextMenu(e, col)}
            onPointerDown={(e) => handleCollectionPointerDown(e, col.id)}
            onPointerMove={handleCollectionPointerMove}
            onPointerUp={handleCollectionPointerUp}
            onPointerCancel={handleCollectionPointerCancel}
          >
            <span
              className={`tree-toggle ${hasChildren ? "" : "invisible"}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setContextMenu(null);
                toggleExpand(col.id);
              }}
            >
              {isExpanded ? "▼" : "▶"}
            </span>
            <span className="tree-icon">📁</span>
            {editingId === col.id ? (
              <input
                className="tree-edit-input"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                onBlur={() => handleRenameSubmitLegacy(col.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleRenameSubmitLegacy(col.id);
                  if (e.key === "Escape") setEditingId(null);
                }}
                autoFocus
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              />
            ) : (
              <span className="tree-name">{col.name}</span>
            )}
          </div>
          {hasChildren && isExpanded && renderTree(col.children!, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div
      className={`left-sidebar ${draggingId !== null ? "is-tree-dragging" : ""}`}
      ref={sidebarRef}
    >
      <div
        className="sidebar-header"
        onContextMenu={(e) => handleContextMenu(e, null)}
      >
        <h3>📚 文献分类</h3>
        <button
          className="btn-icon"
          title="新建根级分类"
          onClick={() => openNewColDialog()}
        >
          +
        </button>
      </div>

      {dragError && (
        <div className="tree-drag-error" role="alert">
          分类移动失败：{dragError}
        </div>
      )}

      <div
        className="tree-container"
        ref={treeContainerRef}
        onScroll={(event) => onTreeScrollTopChange(event.currentTarget.scrollTop)}
      >
        <div
          className={[
            "tree-item root-item",
            !selectedCollection && !recentMode && !vocabMode && !trashMode ? "selected" : "",
            dropClassName(null),
          ].filter(Boolean).join(" ")}
          data-root-drop
          onClick={() => onSelectCollection(undefined)}
          onContextMenu={(e) => handleContextMenu(e, null)}
        >
          <span className="tree-icon">🏠</span>
          <span className="tree-name">全部文献</span>
        </div>
        <div
          className={`tree-item recent-item ${recentMode ? "selected" : ""}`}
          onClick={() => onSelectRecent?.()}
        >
          <span className="tree-icon">🕘</span>
          <span className="tree-name">最近阅读</span>
        </div>
        {renderTree(collections, 0)}

        {/* Vocab entry */}
        <div className="tree-trash-separator" />
        <div
          className={`tree-item vocab-item ${vocabMode ? "selected" : ""}`}
          onClick={() => onOpenVocab?.()}
        >
          <span className="tree-icon">📖</span>
          <span className="tree-name">单词本</span>
        </div>

        {/* Trash entry */}
        <div className="tree-trash-separator" />
        <div
          className={`tree-item trash-item ${trashMode ? "selected" : ""}`}
          onClick={() => onSelectTrash()}
        >
          <span className="tree-icon">🗑️</span>
          <span className="tree-name">回收站</span>
          {trashCount > 0 && <span className="trash-count">{trashCount}</span>}
        </div>
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <div
          className="context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y, position: "fixed" }}
        >
          <div
            className="context-menu-item"
            onClick={(e) => { e.stopPropagation(); openNewColDialog(contextMenu.collection?.id); }}
          >
            {contextMenu.collection ? "新建子分类" : "新建根级分类"}
          </div>
          {!contextMenu.collection && (
            <>
              <div className="context-menu-separator" />
              <div
                className="context-menu-item"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleExportPapers(undefined, "全部文献");
                }}
              >
                导出文献列表
              </div>
            </>
          )}
          {contextMenu.collection && (
            <>
              <div
                className="context-menu-item"
                onClick={(e) => { e.stopPropagation(); openRenameDialog(contextMenu.collection!.id); }}
              >
                重命名
              </div>
              <div
                className="context-menu-item"
                onClick={(e) => {
                  e.stopPropagation();
                  openMoveDialog(contextMenu.collection!.id);
                }}
              >
                移动到…
              </div>
              <div className="context-menu-separator" />
              <div
                className="context-menu-item"
                onClick={(e) => {
                  e.stopPropagation();
                  void handleExportPapers(contextMenu.collection!.id, contextMenu.collection!.name);
                }}
              >
                导出文献列表
              </div>
              <div className="context-menu-separator" />
              <div
                className="context-menu-item danger"
                onClick={(e) => { e.stopPropagation(); openDeleteDialog(contextMenu.collection!.id); }}
              >
                删除
              </div>
            </>
          )}
        </div>
      )}

      {/* New Collection Dialog */}
      {newColDialog && (
        <div className="modal-overlay" onClick={() => setNewColDialog(null)}>
          <div className="settings-dialog" style={{ width: 380 }} onClick={(e) => e.stopPropagation()}>
            <div className="settings-header">
              <h2>📁 新建分类</h2>
              <button className="btn-icon" onClick={() => setNewColDialog(null)}>✕</button>
            </div>
            <div className="settings-body">
              <div className="form-group">
                <label>分类名称</label>
                <input
                  type="text"
                  value={newColName}
                  onChange={(e) => setNewColName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") handleCreateCollection(); if (e.key === "Escape") setNewColDialog(null); }}
                  placeholder={newColDialog.parentId ? "输入子分类名称..." : "输入根级分类名称..."}
                  autoFocus
                />
              </div>
            </div>
            <div className="settings-footer">
              <button className="btn-secondary" onClick={() => setNewColDialog(null)}>取消</button>
              <button className="btn-primary" onClick={handleCreateCollection} disabled={!newColName.trim()}>
                创建
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Collection Dialog */}
      {renameDialog && (
        <div className="modal-overlay" onClick={() => setRenameDialog(null)}>
          <div className="settings-dialog" style={{ width: 380 }} onClick={(e) => e.stopPropagation()}>
            <div className="settings-header">
              <h2>✏️ 重命名分类</h2>
              <button className="btn-icon" onClick={() => setRenameDialog(null)}>✕</button>
            </div>
            <div className="settings-body">
              <div className="form-group">
                <label>新名称</label>
                <input
                  type="text"
                  value={renameDialog.name}
                  onChange={(e) => setRenameDialog({ ...renameDialog, name: e.target.value })}
                  onKeyDown={(e) => { if (e.key === "Enter") handleRenameSubmit(); if (e.key === "Escape") setRenameDialog(null); }}
                  autoFocus
                />
              </div>
            </div>
            <div className="settings-footer">
              <button className="btn-secondary" onClick={() => setRenameDialog(null)}>取消</button>
              <button className="btn-primary" onClick={handleRenameSubmit} disabled={!renameDialog.name.trim()}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Move Collection Dialog */}
      {moveDialog && (
        <div
          className="modal-overlay"
          onClick={() => { if (!isMoving) setMoveDialog(null); }}
        >
          <div
            className="settings-dialog move-collection-dialog"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !isMoving) setMoveDialog(null);
              if (e.key === "Enter" && moveTargetId !== undefined && !isMoving) {
                void handleMoveSubmit();
              }
            }}
          >
            <div className="settings-header">
              <h2>📂 移动分类</h2>
              <button
                className="btn-icon"
                disabled={isMoving}
                onClick={() => setMoveDialog(null)}
              >
                ✕
              </button>
            </div>
            <div className="settings-body">
              <p className="move-dialog-description">
                将「<strong>{moveDialog.name}</strong>」移动到：
              </p>
              <div className="move-target-tree">
                <button
                  type="button"
                  className={[
                    "move-target-item move-target-root",
                    moveTargetId === null ? "selected" : "",
                    moveDialog.currentParentId === null ? "disabled" : "",
                  ].filter(Boolean).join(" ")}
                  disabled={moveDialog.currentParentId === null}
                  onClick={() => setMoveTargetId(null)}
                  autoFocus
                >
                  <span className="move-target-icon">🏠</span>
                  <span className="move-target-name">根目录</span>
                  {moveDialog.currentParentId === null && (
                    <span className="move-target-badge">当前位置</span>
                  )}
                </button>
                {renderMoveTargets(collections, 0)}
              </div>
              {moveError && (
                <div className="move-dialog-error" role="alert">
                  移动失败：{moveError}
                </div>
              )}
            </div>
            <div className="settings-footer">
              <button
                className="btn-secondary"
                disabled={isMoving}
                onClick={() => setMoveDialog(null)}
              >
                取消
              </button>
              <button
                className="btn-primary"
                disabled={moveTargetId === undefined || isMoving}
                onClick={() => { void handleMoveSubmit(); }}
              >
                {isMoving ? "移动中…" : "移动"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Collection Dialog */}
      {deleteDialog && (
        <div className="modal-overlay" onClick={() => setDeleteDialog(null)}>
          <div className="settings-dialog" style={{ width: 400 }} onClick={(e) => e.stopPropagation()}>
            <div className="settings-header">
              <h2>🗑️ 删除分类</h2>
              <button className="btn-icon" onClick={() => setDeleteDialog(null)}>✕</button>
            </div>
            <div className="settings-body">
              <p style={{ marginBottom: 12 }}>
                确定要删除分类「<strong>{deleteDialog.name}</strong>」及其所有子分类吗？
              </p>
              <p style={{ color: "var(--text-muted)", fontSize: 12 }}>
                文献及其其他分类归属<b>不会被删除</b>；只会移除被删除分类对应的归属关系。
              </p>
            </div>
            <div className="settings-footer">
              <button className="btn-secondary" onClick={() => setDeleteDialog(null)}>取消</button>
              <button className="btn-primary" style={{ background: "var(--danger)" }} onClick={handleDeleteConfirm}>
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
