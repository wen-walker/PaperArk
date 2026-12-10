import { useEffect, useRef, useState } from "react";

interface Props {
  sortBy: string;
  sortDir: string;
  onSortChange: (sortBy: string) => void;
  onSortDirChange: (sortDir: string) => void;
}

const sortOptions = [
  { value: "created_at", label: "导入时间" },
  { value: "title", label: "标题" },
  { value: "authors", label: "作者" },
  { value: "year", label: "年份" },
  { value: "journal", label: "出版物" },
];

function SortIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h11M8 12h8M8 18h5M4 4v16m0 0-3-3m3 3 3-3" /></svg>;
}

function currentSortLabel(sortBy: string, sortDir: string) {
  if (sortBy === "created_at") return sortDir === "ASC" ? "最早" : "最新";
  return sortOptions.find((option) => option.value === sortBy)?.label ?? "排序";
}

export function PaperSortPopover({ sortBy, sortDir, onSortChange, onSortDirChange }: Props) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div className="paper-control-anchor" ref={anchorRef}>
      <button className="paper-control-btn" type="button" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((value) => !value)}>
        <SortIcon />
        <span>{currentSortLabel(sortBy, sortDir)}</span>
      </button>
      {open && (
        <div className="paper-control-popover paper-sort-popover" role="dialog" aria-label="排序文献">
          <div className="paper-control-popover-header"><span>排序方式</span></div>
          <div className="paper-sort-options">
            {sortOptions.map((option) => (
              <button key={option.value} type="button" className={sortBy === option.value ? "active" : ""} onClick={() => onSortChange(option.value)}>
                <span>{sortBy === option.value ? "✓" : ""}</span>{option.label}
              </button>
            ))}
          </div>
          <div className="paper-sort-direction">
            <button type="button" className={sortDir === "ASC" ? "active" : ""} onClick={() => onSortDirChange("ASC")}>↑ 升序</button>
            <button type="button" className={sortDir !== "ASC" ? "active" : ""} onClick={() => onSortDirChange("DESC")}>↓ 降序</button>
          </div>
        </div>
      )}
    </div>
  );
}
