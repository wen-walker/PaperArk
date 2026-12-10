import { useState, useEffect, useCallback } from "react";
import * as db from "../services/db";
import { invoke } from "@tauri-apps/api/core";

type Theme = "light" | "dark";

export function useTheme() {
  const [theme, setThemeState] = useState<Theme>("light");

  const applyTheme = useCallback((t: Theme) => {
    setThemeState(t);
    document.documentElement.dataset.theme = t;
    // Tell the Rust backend to update the native title bar
    invoke("set_window_theme", { theme: t }).catch(() => {});
  }, []);

  // Load theme from DB on mount
  useEffect(() => {
    db.getConfig("theme")
      .then((val) => {
        const t: Theme = val === "dark" ? "dark" : "light";
        applyTheme(t);
      })
      .catch(() => {
        document.documentElement.dataset.theme = "light";
      });
  }, [applyTheme]);

  const setTheme = useCallback(async (t: Theme) => {
    applyTheme(t);
    await db.setConfig("theme", t);
  }, [applyTheme]);

  const toggleTheme = useCallback(() => {
    void setTheme(theme === "light" ? "dark" : "light");
  }, [theme, setTheme]);

  return { theme, setTheme, toggleTheme };
}
