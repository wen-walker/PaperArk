import { useState, useEffect, useCallback } from "react";
import type { PaperSegment, VocabWord } from "../../types";
import * as db from "../../services/db";
import { ClearableSearchInput } from "../common/ClearableSearchInput";

interface Props {
  paperId: number;
  visible: boolean;
  onClose: () => void;
  onSegmentClick?: (segment: PaperSegment) => void;
}

export function VocabPanel({ paperId, visible, onClose, onSegmentClick }: Props) {
  const [words, setWords] = useState<VocabWord[]>([]);
  const [search, setSearch] = useState("");
  const [selectedWord, setSelectedWord] = useState<VocabWord | null>(null);

  const loadWords = useCallback(async () => {
    try {
      let result: VocabWord[];
      if (search.trim()) {
        // Search globally but filter to this paper's words
        const all = await db.searchVocabWords(search.trim());
        result = all.filter((w) => w.paper_id === paperId);
      } else {
        result = await db.listVocabByPaper(paperId);
      }
      setWords(result);
    } catch { /* ignore */ }
  }, [paperId, search]);

  useEffect(() => {
    if (visible) loadWords();
  }, [visible, loadWords]);

  // Refresh when a word is added (listen for storage changes)
  useEffect(() => {
    if (!visible) return;
    const interval = setInterval(loadWords, 5000);
    return () => clearInterval(interval);
  }, [visible, loadWords]);

  const handleDelete = async (id: number) => {
    try {
      await db.deleteVocabWord(id);
      setSelectedWord(null);
      loadWords();
    } catch { /* ignore */ }
  };

  const handleJumpToContext = async (word: VocabWord) => {
    if (!word.segment_id || !onSegmentClick) return;
    try {
      const segments = await db.listSegments(paperId);
      const seg = segments.find((s) => s.id === word.segment_id);
      if (seg) onSegmentClick(seg);
    } catch { /* ignore */ }
  };

  if (!visible) return null;

  return (
    <div className="vocab-float-panel">
      <div className="vocab-float-header">
        <span className="vocab-float-title">📖 单词本</span>
        <button className="btn-icon" onClick={onClose}>✕</button>
      </div>
      <div className="vocab-float-search">
        <ClearableSearchInput
          placeholder="搜索单词…"
          value={search}
          onChange={setSearch}
        />
      </div>
      <div className="vocab-float-list">
        {words.length === 0 && (
          <div className="vocab-float-empty">
            {search ? "无匹配结果" : "本论文暂无收藏单词"}
          </div>
        )}
        {words.map((w) => (
          <div
            key={w.id}
            className={`vocab-float-item ${selectedWord?.id === w.id ? "selected" : ""}`}
            onClick={() => setSelectedWord(selectedWord?.id === w.id ? null : w)}
          >
            <div className="vocab-float-item-word">{w.word}</div>
            {w.meaning && (
              <div className="vocab-float-item-meaning">{w.meaning}</div>
            )}
            {selectedWord?.id === w.id && (
              <div className="vocab-float-item-detail">
                {w.phonetic && <div className="vocab-float-phonetic">{w.phonetic}</div>}
                {w.pos && <div className="vocab-float-pos">{w.pos}</div>}
                {w.example && <div className="vocab-float-example">{w.example}</div>}
                <div className="vocab-float-item-actions">
                  {w.segment_id && (
                    <button
                      className="btn-icon btn-small"
                      title="跳转到上下文"
                      onClick={(e) => { e.stopPropagation(); handleJumpToContext(w); }}
                    >
                      📍
                    </button>
                  )}
                  <button
                    className="btn-icon btn-small"
                    title="删除"
                    style={{ color: "var(--danger)" }}
                    onClick={(e) => { e.stopPropagation(); handleDelete(w.id); }}
                  >
                    🗑️
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="vocab-float-footer">
        <span className="vocab-float-count">{words.length} 个单词</span>
      </div>
    </div>
  );
}
