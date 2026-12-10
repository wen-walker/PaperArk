import type { Collection } from "../../types";
import { version } from "../../../src-tauri/tauri.conf.json";

interface Props {
  paperCount: number;
  selectedCollectionId: number | undefined;
  collections: Collection[];
  vocabMode?: boolean;
  vocabCount?: number;
  trashMode?: boolean;
  trashCount?: number;
  recentMode?: boolean;
}

/** Recursively find a collection by id in the tree. */
function findCollection(id: number, tree: Collection[]): Collection | undefined {
  for (const c of tree) {
    if (c.id === id) return c;
    if (c.children) {
      const found = findCollection(id, c.children);
      if (found) return found;
    }
  }
  return undefined;
}

export function StatusBar({
  paperCount,
  selectedCollectionId,
  collections,
  vocabMode,
  vocabCount,
  trashMode,
  trashCount,
  recentMode,
}: Props) {
  const col = selectedCollectionId != null
    ? findCollection(selectedCollectionId, collections)
    : undefined;

  // Left indicator
  let leftIcon: string;
  let leftText: string;
  if (vocabMode) {
    leftIcon = "📖";
    leftText = `${vocabCount ?? 0} 个单词`;
  } else if (trashMode) {
    leftIcon = "🗑️";
    leftText = `${trashCount ?? 0} 篇文献`;
  } else if (recentMode) {
    leftIcon = "🕘";
    leftText = `${paperCount} 篇文献`;
  } else {
    leftIcon = "📄";
    leftText = `${paperCount} 篇文献`;
  }

  // Collection label
  let colLabel: string;
  if (vocabMode) {
    colLabel = "单词本";
  } else if (trashMode) {
    colLabel = "回收站";
  } else if (recentMode) {
    colLabel = "最近阅读";
  } else if (col) {
    colLabel = col.name;
  } else {
    colLabel = "全部文献";
  }

  return (
    <div className="status-bar">
      <span className="status-item">{leftIcon} {leftText}</span>
      <span className="status-item">📁 {colLabel}</span>
      <span className="status-item status-right">PaperArk v{version}</span>
    </div>
  );
}
