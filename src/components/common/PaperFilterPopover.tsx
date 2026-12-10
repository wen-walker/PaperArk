import { useEffect, useRef, useState } from "react";
import type { PaperFilters, ReadingStatus } from "../../types";

interface Props {
  filters: PaperFilters;
  onChange: (filters: PaperFilters) => void;
}

const readingOptions: { value?: ReadingStatus; label: string }[] = [
  { label: "全部" },
  { value: "unread", label: "未读" },
  { value: "reading", label: "在读" },
  { value: "read", label: "已读" },
];

function FilterIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 12h10m-7 6h4" /></svg>;
}

function presetRanges(currentYear: number) {
  return [
    { label: "不限", from: undefined, to: undefined },
    { label: "近3年", from: currentYear - 2, to: currentYear },
    { label: "近5年", from: currentYear - 4, to: currentYear },
    { label: "近10年", from: currentYear - 9, to: currentYear },
  ];
}

function yearFilterLabel(filters: PaperFilters, currentYear: number) {
  if (!filters.yearFrom && !filters.yearTo) return undefined;
  const preset = presetRanges(currentYear).find((item) => item.from === filters.yearFrom && item.to === filters.yearTo);
  if (preset && preset.from) return preset.label;
  if (filters.yearFrom && filters.yearTo) return `${filters.yearFrom}–${filters.yearTo}`;
  return filters.yearFrom ? `${filters.yearFrom}年后` : `${filters.yearTo}年前`;
}

function filterLabel(filters: PaperFilters, currentYear: number) {
  const readingLabels: Record<ReadingStatus, string> = { unread: "未读", reading: "在读", read: "已读" };
  const active = [filters.readingStatus ? readingLabels[filters.readingStatus] : undefined, yearFilterLabel(filters, currentYear)].filter(Boolean);
  if (active.length === 0) return "筛选";
  if (active.length === 1) return active[0];
  return `筛选 · ${active.length}`;
}

function hasCustomYearRange(filters: PaperFilters, currentYear: number) {
  return Boolean(filters.yearFrom || filters.yearTo) && !presetRanges(currentYear).some(
    (item) => item.from === filters.yearFrom && item.to === filters.yearTo,
  );
}

export function PaperFilterPopover({ filters, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [showCustomRange, setShowCustomRange] = useState(false);
  const [draftYearFrom, setDraftYearFrom] = useState("");
  const [draftYearTo, setDraftYearTo] = useState("");
  const [yearError, setYearError] = useState("");
  const anchorRef = useRef<HTMLDivElement>(null);
  const currentYear = new Date().getFullYear();
  const activeCount = Number(Boolean(filters.readingStatus)) + Number(Boolean(filters.yearFrom || filters.yearTo));

  const syncYearDraft = () => {
    setDraftYearFrom(filters.yearFrom?.toString() ?? "");
    setDraftYearTo(filters.yearTo?.toString() ?? "");
    setYearError("");
  };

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

  const setReadingStatus = (readingStatus?: ReadingStatus) => onChange({ ...filters, readingStatus });
  const setPresetRange = (yearFrom?: number, yearTo?: number) => {
    onChange({ ...filters, yearFrom, yearTo });
    setShowCustomRange(false);
    setYearError("");
  };
  const openCustomRange = () => {
    syncYearDraft();
    setShowCustomRange(true);
  };
  const cancelCustomRange = () => {
    syncYearDraft();
    setShowCustomRange(false);
  };
  const applyCustomRange = () => {
    const yearFrom = draftYearFrom.trim() ? Number(draftYearFrom) : undefined;
    const yearTo = draftYearTo.trim() ? Number(draftYearTo) : undefined;
    if ((yearFrom !== undefined && (!Number.isInteger(yearFrom) || yearFrom < 1000 || yearFrom > 9999))
      || (yearTo !== undefined && (!Number.isInteger(yearTo) || yearTo < 1000 || yearTo > 9999))) {
      setYearError("请输入四位发表年份");
      return;
    }
    if (yearFrom !== undefined && yearTo !== undefined && yearFrom > yearTo) {
      setYearError("起始年份不能晚于结束年份");
      return;
    }
    onChange({ ...filters, yearFrom, yearTo });
    setYearError("");
    setShowCustomRange(false);
  };
  const resetFilters = () => {
    onChange({});
    setShowCustomRange(false);
    setYearError("");
  };

  return (
    <div className="paper-control-anchor" ref={anchorRef}>
      <button
        className={`paper-control-btn paper-filter-btn${activeCount > 0 ? " active" : ""}`}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        <FilterIcon />
        <span>{filterLabel(filters, currentYear)}</span>
      </button>
      {open && (
        <div className="paper-control-popover paper-filter-popover" role="dialog" aria-label="筛选文献">
          <div className="paper-control-popover-header">
            <span>筛选文献</span>
            {activeCount > 0 && <button type="button" onClick={resetFilters}>重置</button>}
          </div>

          <section className="paper-filter-group">
            <div className="paper-filter-group-title">阅读状态</div>
            <div className="paper-filter-segmented" role="group" aria-label="阅读状态">
              {readingOptions.map((option) => (
                <button key={option.label} type="button" className={filters.readingStatus === option.value ? "active" : ""} onClick={() => setReadingStatus(option.value)}>
                  {option.label}
                </button>
              ))}
            </div>
          </section>

          <section className="paper-filter-group paper-year-filter-group">
            <div className="paper-filter-group-title">发表年份</div>
            <div className="paper-year-presets">
              {presetRanges(currentYear).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className={filters.yearFrom === preset.from && filters.yearTo === preset.to ? "active" : ""}
                  onClick={() => setPresetRange(preset.from, preset.to)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <button type="button" className={`paper-custom-range-toggle${hasCustomYearRange(filters, currentYear) ? " active" : ""}`} onClick={openCustomRange}>
              自定义范围
              {hasCustomYearRange(filters, currentYear) && <span>{yearFilterLabel(filters, currentYear)}</span>}
            </button>

            {showCustomRange && (
              <div className="paper-custom-range">
                <div className="paper-year-inputs">
                  <input value={draftYearFrom} onChange={(event) => setDraftYearFrom(event.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" maxLength={4} placeholder="起始年份" aria-label="起始发表年份" />
                  <span>—</span>
                  <input value={draftYearTo} onChange={(event) => setDraftYearTo(event.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" maxLength={4} placeholder="结束年份" aria-label="结束发表年份" />
                </div>
                {yearError && <p className="paper-year-error">{yearError}</p>}
                <div className="paper-custom-range-actions">
                  <button type="button" onClick={cancelCustomRange}>取消</button>
                  <button type="button" onClick={applyCustomRange}>应用</button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
