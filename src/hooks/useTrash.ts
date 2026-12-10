import { useState, useCallback } from "react";
import type { Paper } from "../types";
import * as db from "../services/db";

export function useTrash() {
  const [trashPapers, setTrashPapers] = useState<Paper[]>([]);
  const [trashMode, setTrashMode] = useState(false);

  const loadTrash = useCallback(async () => {
    try {
      const p = await db.listTrash();
      setTrashPapers(p);
    } catch { /* ignore */ }
  }, []);

  const selectTrash = useCallback(async () => {
    setTrashMode(true);
    setTrashPapers([]);
    await loadTrash();
  }, [loadTrash]);

  const exitTrashMode = useCallback(() => {
    setTrashMode(false);
  }, []);

  const handleDeletePermanently = useCallback(async (paperId: number) => {
    await db.deletePaper(paperId);
    loadTrash();
  }, [loadTrash]);

  return {
    trashPapers,
    trashMode,
    setTrashMode,
    trashCount: trashPapers.length,
    selectTrash,
    exitTrashMode,
    loadTrash,
    handleDeletePermanently,
  };
}
