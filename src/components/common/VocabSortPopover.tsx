import { useEffect, useRef, useState } from "react";

interface Props {
  sortBy: string;
  sortDir: string;
  onSortChange: (sortBy: string) => void;
  onSortDirChange: (sortDir: string) => void;
}

const sortOptions = [
  { value: "created_at", label: "添加时间" },
  { value: "word", label: "字母顺序" },
  { value: "mastery", label: "掌握程度" },
  { value: "next_review", label: "下次复习" },
];

function SortIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6h11M8 12h8M8 18h5M4 4v16m0 0-3-3m3 3 3-3" /></svg>;
}

function currentSortLabel(sortBy: string, sortDir: string) {
  if (sortBy === "created_at") return sortDir === "ASC" ? "最早" : "最新";
  if (sortBy === "word") return sortDir === "ASC" ? "A–Z" : "Z–A";
  if (sortBy === "mastery") return sortDir === "ASC" ? "生词优先" : "熟词优先";
  if (sortBy === "next_review") return sortDir === "ASC" ? "最早复习" : "最晚复习";
  return "排序";
}

export function VocabSortPopover({ sortBy, sortDir, onSortChange, onSortDirChange }: Props) {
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
    <div className="paper-control-anchor vocab-sort-anchor" ref={anchorRef}>
      <button
        className="paper-control-btn vocab-sort-trigger"
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        <SortIcon />
        <span>{currentSortLabel(sortBy, sortDir)}</span>
      </button>
      {open && (
        <div className="paper-control-popover paper-sort-popover vocab-sort-popover" role="dialog" aria-label="排序单词">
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
