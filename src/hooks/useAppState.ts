import { useEffect, useCallback, useState } from "react";
import { useViewState } from "./useViewState";
import { useCollections } from "./useCollections";
import { usePapers } from "./usePapers";
import { useTrash } from "./useTrash";
import { useVocabulary } from "./useVocabulary";
import * as db from "../services/db";

/**
 * Thin composition layer that combines all domain hooks and
 * handles cross-domain coordination (mode switching, refresh cascading).
 *
 * Returns the same shape as the original monolithic useAppState,
 * so no consumer component needs to change.
 */
export function useAppState() {
  // ── Domain hooks (each owns its slice of state) ──
  const viewState = useViewState();
  const collectionsState = useCollections();
  const papersState = usePapers();
  const trashState = useTrash();
  const vocabState = useVocabulary();
  const [recentMode, setRecentMode] = useState(false);
  const [recentPapers, setRecentPapers] = useState<Awaited<ReturnType<typeof db.listRecentPapers>>>([]);

  const loadRecentPapers = useCallback(async () => {
    try {
      setRecentPapers(await db.listRecentPapers());
    } catch { /* ignore */ }
  }, []);

  // ── Load data when entering main view ──
  useEffect(() => {
    if (viewState.view.kind === "main") {
      collectionsState.loadCollections();
    }
    // Only depend on view.kind — not on individual filter values
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewState.view.kind]);

  // ── Refresh papers on filter change ──
  useEffect(() => {
    if (viewState.view.kind === "main") {
      if (recentMode) loadRecentPapers();
      else if (trashState.trashMode) trashState.loadTrash();
      else loadPapers();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    collectionsState.selectedCollection,
    papersState.searchQuery,
    papersState.sortBy,
    papersState.sortDir,
    papersState.paperFilters,
    viewState.view.kind,
  ]);

  // ── Load vocab when entering vocab mode or search/sort changes ──
  useEffect(() => {
    if (vocabState.vocabMode) {
      vocabState.loadVocabWords();
    }
  }, [
    vocabState.vocabMode,
    vocabState.vocabSearch,
    vocabState.vocabSortBy,
    vocabState.vocabSortDir,
    vocabState.loadVocabWords,
  ]);

  // ── Coordinated loadPapers (reads current filter values) ──
  const loadPapers = useCallback(() => {
    papersState.loadPapers(
      collectionsState.selectedCollection,
      papersState.searchQuery,
      papersState.sortBy,
      papersState.sortDir,
      papersState.paperFilters,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    collectionsState.selectedCollection,
    papersState.searchQuery,
    papersState.sortBy,
    papersState.sortDir,
    papersState.paperFilters,
    papersState.loadPapers,
  ]);

  // ── Coordinated closeReader ──
  const closeReader = useCallback(() => {
    viewState.closeReader();
  }, [viewState.closeReader]);

  // ── Coordinated recent-reading mode switching ──
  const selectRecent = useCallback(async () => {
    setRecentMode(true);
    trashState.setTrashMode(false);
    vocabState.setVocabMode(false);
    collectionsState.setSelectedCollection(undefined);
    papersState.setSelectedPaper(null);
    vocabState.setSelectedVocabWord(null);
    await loadRecentPapers();
  }, [
    loadRecentPapers,
    trashState.setTrashMode,
    vocabState.setVocabMode,
    collectionsState.setSelectedCollection,
    papersState.setSelectedPaper,
    vocabState.setSelectedVocabWord,
  ]);

  const exitRecentMode = useCallback(() => {
    setRecentMode(false);
    setRecentPapers([]);
    papersState.setSelectedPaper(null);
    loadPapers();
  }, [loadPapers, papersState.setSelectedPaper]);

  // ── Coordinated trash mode switching ──
  const selectTrash = useCallback(async () => {
    setRecentMode(false);
    vocabState.setVocabMode(false);
    collectionsState.setSelectedCollection(undefined);
    papersState.setSelectedPaper(null);
    vocabState.setSelectedVocabWord(null);
    await trashState.selectTrash();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    trashState.selectTrash,
    vocabState.setVocabMode,
    collectionsState.setSelectedCollection,
    papersState.setSelectedPaper,
    vocabState.setSelectedVocabWord,
  ]);

  const handleMoveToTrash = useCallback(
    async (paperId: number) => {
      await db.moveToTrash(paperId);
      loadPapers();
      loadRecentPapers();
      trashState.loadTrash();
    },
    [loadPapers, loadRecentPapers, trashState.loadTrash],
  );

  const handleRestorePaper = useCallback(
    async (paperId: number) => {
      await db.restorePaper(paperId);
      trashState.loadTrash();
      loadPapers();
    },
    [loadPapers, trashState.loadTrash],
  );

  // ── Coordinated trash actions ──
  const handleEmptyTrash = useCallback(async () => {
    await db.emptyTrash();
    trashState.loadTrash();
  }, [trashState.loadTrash]);

  const handleDeletePermanently = useCallback(
    async (paperId: number) => {
      await db.deletePaper(paperId);
      trashState.loadTrash();
    },
    [trashState.loadTrash],
  );

  const exitTrashMode = useCallback(() => {
    trashState.exitTrashMode();
    loadPapers();
  }, [trashState.exitTrashMode, loadPapers]);

  // ── Coordinated vocab mode switching ──
  const openVocabMode = useCallback(() => {
    setRecentMode(false);
    vocabState.setVocabMode(true);
    trashState.setTrashMode(false);
    collectionsState.setSelectedCollection(undefined);
    vocabState.setSelectedVocabWord(null);
    papersState.setSelectedPaper(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    vocabState.setVocabMode,
    trashState.setTrashMode,
    collectionsState.setSelectedCollection,
    vocabState.setSelectedVocabWord,
    papersState.setSelectedPaper,
  ]);

  const exitVocabMode = useCallback(() => {
    vocabState.setVocabMode(false);
    vocabState.setSelectedVocabWord(null);
    loadPapers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    vocabState.setVocabMode,
    vocabState.setSelectedVocabWord,
    loadPapers,
  ]);

  // ── Return the exact same shape as the original monolithic hook ──
  return {
    // View
    view: viewState.view,
    // Collections
    collections: collectionsState.collections,
    selectedCollection: collectionsState.selectedCollection,
    setSelectedCollection: collectionsState.setSelectedCollection,
    expandedCollectionIds: collectionsState.expandedCollectionIds,
    setExpandedCollectionIds: collectionsState.setExpandedCollectionIds,
    collectionTreeScrollTop: collectionsState.collectionTreeScrollTop,
    setCollectionTreeScrollTop: collectionsState.setCollectionTreeScrollTop,
    loadCollections: collectionsState.loadCollections,
    // Papers
    papers: papersState.papers,
    selectedPaper: papersState.selectedPaper,
    searchQuery: papersState.searchQuery,
    sortBy: papersState.sortBy,
    sortDir: papersState.sortDir,
    paperFilters: papersState.paperFilters,
    setSelectedPaper: papersState.setSelectedPaper,
    setSearchQuery: papersState.setSearchQuery,
    setSortBy: papersState.setSortBy,
    setSortDir: papersState.setSortDir,
    setPaperFilters: papersState.setPaperFilters,
    handleSelectPaper: papersState.handleSelectPaper,
    loadPapers,
    // Trash
    trashPapers: trashState.trashPapers,
    trashMode: trashState.trashMode,
    trashCount: trashState.trashCount,
    selectTrash,
    loadTrash: trashState.loadTrash,
    handleMoveToTrash,
    handleRestorePaper,
    handleEmptyTrash,
    exitTrashMode,
    handleDeletePermanently,
    // View actions
    handleInitialized: viewState.handleInitialized,
    openReader: viewState.openReader,
    closeReader,
    switchReaderPaper: viewState.switchReaderPaper,
    // Vocabulary
    vocabMode: vocabState.vocabMode,
    vocabWords: vocabState.vocabWords,
    selectedVocabWord: vocabState.selectedVocabWord,
    vocabSearch: vocabState.vocabSearch,
    vocabSortBy: vocabState.vocabSortBy,
    vocabSortDir: vocabState.vocabSortDir,
    setSelectedVocabWord: vocabState.setSelectedVocabWord,
    setVocabSearch: vocabState.setVocabSearch,
    setVocabSortBy: vocabState.setVocabSortBy,
    setVocabSortDir: vocabState.setVocabSortDir,
    openVocabMode,
    exitVocabMode,
    loadVocabWords: vocabState.loadVocabWords,
    // Recent reading
    recentMode,
    recentPapers,
    selectRecent,
    exitRecentMode,
    loadRecentPapers,
  };
}
