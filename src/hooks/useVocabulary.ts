import { useState, useCallback } from "react";
import type { VocabWord } from "../types";
import * as db from "../services/db";

export function useVocabulary() {
  const [vocabWords, setVocabWords] = useState<VocabWord[]>([]);
  const [selectedVocabWord, setSelectedVocabWord] = useState<VocabWord | null>(null);
  const [vocabSearch, setVocabSearch] = useState("");
  const [vocabSortBy, setVocabSortBy] = useState("created_at");
  const [vocabSortDir, setVocabSortDir] = useState("DESC");
  const [vocabMode, setVocabMode] = useState(false);

  const loadVocabWords = useCallback(async () => {
    try {
      let words: VocabWord[];
      if (vocabSearch.trim()) {
        words = await db.searchVocabWords(vocabSearch.trim());
      } else {
        words = await db.listVocabWords();
      }
      // Sort client-side
      words.sort((a, b) => {
        let comparison: number;
        if (vocabSortBy === "word") {
          comparison = a.word.localeCompare(b.word);
        } else if (vocabSortBy === "mastery") {
          comparison = a.mastery - b.mastery;
        } else if (vocabSortBy === "next_review") {
          const aTime = a.next_review ? new Date(a.next_review).getTime() : 0;
          const bTime = b.next_review ? new Date(b.next_review).getTime() : 0;
          comparison = aTime - bTime;
        } else {
          comparison = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        }
        return vocabSortDir === "ASC" ? comparison : -comparison;
      });
      setVocabWords(words);
    } catch { /* ignore */ }
  }, [vocabSearch, vocabSortBy, vocabSortDir]);

  return {
    vocabWords,
    setVocabWords,
    selectedVocabWord,
    setSelectedVocabWord,
    vocabSearch,
    setVocabSearch,
    vocabSortBy,
    setVocabSortBy,
    vocabSortDir,
    setVocabSortDir,
    vocabMode,
    setVocabMode,
    loadVocabWords,
  };
}
