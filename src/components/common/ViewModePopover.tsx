import { useEffect, useRef, useState } from "react";
import type { PaperViewMode } from "../../types";

interface Props {
  value: PaperViewMode;
  onChange: (value: PaperViewMode) => void;
}

function ListViewIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path d="M4 5.5h12M4 10h12M4 14.5h12" />
    </svg>
  );
}

function MatrixViewIcon() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <rect x="3.5" y="4" width="13" height="12" rx="1.5" />
      <path d="M3.5 8h13M8 4v12M12.5 8v8" />
    </svg>
  );
}

export function ViewModePopover({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const choose = (next: PaperViewMode) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <div className="paper-control-anchor view-mode-popover" ref={rootRef}>
      <button
        type="button"
        className="paper-control-btn view-mode-trigger"
        title="切换视图"
        aria-label="切换视图"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <MatrixViewIcon />
        <span>视图</span>
      </button>
      {open && (
        <div className="view-mode-menu" role="menu">
          <div className="view-mode-menu-title">视图方式</div>
          <button type="button" role="menuitemradio" aria-checked={value === "list"} className={value === "list" ? "selected" : ""} onClick={() => choose("list")}>
            <span className="view-mode-check">{value === "list" ? "✓" : ""}</span>
            <span className="view-mode-option-icon"><ListViewIcon /></span>
            <span><strong>文献列表</strong><small>快速浏览和打开论文</small></span>
          </button>
          <button type="button" role="menuitemradio" aria-checked={value === "matrix"} className={value === "matrix" ? "selected" : ""} onClick={() => choose("matrix")}>
            <span className="view-mode-check">{value === "matrix" ? "✓" : ""}</span>
            <span className="view-mode-option-icon"><MatrixViewIcon /></span>
            <span><strong>分析矩阵</strong><small>比较详细信息与个人思考</small></span>
          </button>
        </div>
      )}
    </div>
  );
}
