import { useState, useCallback } from "react";
import type { Paper, PaperFilters } from "../types";
import * as db from "../services/db";

export function usePapers() {
  const [papers, setPapers] = useState<Paper[]>([]);
  const [selectedPaper, setSelectedPaper] = useState<Paper | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState("created_at");
  const [sortDir, setSortDir] = useState("DESC");
  const [paperFilters, setPaperFilters] = useState<PaperFilters>({});

  const loadPapers = useCallback(
    async (
      collectionId: number | undefined,
      query: string,
      sortField: string,
      sortDirVal: string,
      filters: PaperFilters,
    ) => {
      try {
        const p = await db.listPapers(
          collectionId,
          query || undefined,
          sortField,
          sortDirVal,
          filters,
        );
        setPapers(p);
        // Refresh selectedPaper so the right panel stays up-to-date
        setSelectedPaper((prev) => {
          if (!prev) return null;
          return p.find((pp) => pp.id === prev.id) ?? null;
        });
      } catch { /* ignore */ }
    },
    [],
  );

  const handleSelectPaper = useCallback(async (paper: Paper) => {
    setSelectedPaper(paper);
  }, []);

  return {
    papers,
    selectedPaper,
    searchQuery,
    sortBy,
    sortDir,
    paperFilters,
    setPapers,
    setSelectedPaper,
    setSearchQuery,
    setSortBy,
    setSortDir,
    setPaperFilters,
    loadPapers,
    handleSelectPaper,
  };
}
