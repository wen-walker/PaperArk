import { useState, useEffect, useCallback } from "react";
import type { AppSettings, Paper } from "../types";
import * as db from "../services/db";

export type ViewState =
  | { kind: "loading" }
  | { kind: "welcome" }
  | { kind: "main" }
  | { kind: "reader"; paper: Paper };

export function useViewState() {
  const [view, setView] = useState<ViewState>({ kind: "loading" });

  // Initialize: check if first run
  useEffect(() => {
    db.getAppSettings()
      .then((settings: AppSettings) => {
        if (settings.first_run_completed && settings.library_root) {
          setView({ kind: "main" });
        } else {
          setView({ kind: "welcome" });
        }
      })
      .catch(() => setView({ kind: "welcome" }));
  }, []);

  const handleInitialized = useCallback(
    async (libraryRoot: string, mineruKey?: string, deepseekKey?: string) => {
      await db.initializeLibrary(libraryRoot, mineruKey, deepseekKey);
      setView({ kind: "main" });
    },
    [],
  );

  const openReader = useCallback((paper: Paper) => {
    setView({ kind: "reader", paper });
  }, []);

  const closeReader = useCallback(() => {
    setView({ kind: "main" });
  }, []);

  const switchReaderPaper = useCallback(async (paperId: number) => {
    try {
      const paper = await db.getPaper(paperId);
      setView({ kind: "reader", paper });
    } catch { /* ignore */ }
  }, []);

  const goToMain = useCallback(() => {
    setView({ kind: "main" });
  }, []);

  return {
    view,
    setView,
    handleInitialized,
    openReader,
    closeReader,
    switchReaderPaper,
    goToMain,
  };
}
