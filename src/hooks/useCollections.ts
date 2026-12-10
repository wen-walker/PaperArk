import { useState, useCallback } from "react";
import type { Collection } from "../types";
import * as db from "../services/db";

export function useCollections() {
  const [collections, setCollections] = useState<Collection[]>([]);
  const [selectedCollection, setSelectedCollection] = useState<number | undefined>();
  // Kept above the sidebar so it survives a round trip through the reader.
  // It deliberately starts empty on every application launch.
  const [expandedCollectionIds, setExpandedCollectionIds] = useState<Set<number>>(new Set());
  const [collectionTreeScrollTop, setCollectionTreeScrollTop] = useState(0);

  const loadCollections = useCallback(async () => {
    try {
      const cols = await db.listCollections();
      setCollections(cols);
      const validIds = new Set<number>();
      const collectIds = (items: Collection[]) => {
        for (const item of items) {
          validIds.add(item.id);
          if (item.children) collectIds(item.children);
        }
      };
      collectIds(cols);
      setExpandedCollectionIds((previous) => {
        const next = new Set([...previous].filter((id) => validIds.has(id)));
        return next.size === previous.size ? previous : next;
      });
    } catch { /* ignore */ }
  }, []);

  return {
    collections,
    selectedCollection,
    setSelectedCollection,
    expandedCollectionIds,
    setExpandedCollectionIds,
    collectionTreeScrollTop,
    setCollectionTreeScrollTop,
    loadCollections,
  };
}
