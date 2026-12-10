import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { VocabWord } from "../../types";
import * as db from "../../services/db";

type ReviewRating = "recognized" | "fuzzy" | "forgotten";
type ReviewPhase = "review" | "summary" | "complete";

interface Props {
  words: VocabWord[];
  onExit: () => void;
  onWordsUpdated: () => void;
}

interface ReviewHistoryEntry {
  word: VocabWord;
  queueIndex: number;
  rating: ReviewRating;
  previousLatest?: ReviewRating;
  previousFirstPass?: ReviewRating;
  didPersist: boolean;
}

const GROUP_SIZE = 10;

function addDays(days: number) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

function reviewUpdate(word: VocabWord, rating: ReviewRating) {
  if (rating === "forgotten") {
    return { mastery: Math.max(0, word.mastery - 1), next_review: addDays(1) };
  }
  if (rating === "fuzzy") {
    return { mastery: word.mastery, next_review: addDays(2) };
  }
  const mastery = Math.min(5, word.mastery + 1);
  const intervals = [1, 3, 7, 14, 30];
  return { mastery, next_review: addDays(intervals[Math.max(0, mastery - 1)]) };
}

function ratingLabel(rating?: ReviewRating) {
  if (rating === "recognized") return "认识";
  if (rating === "fuzzy") return "模糊";
  if (rating === "forgotten") return "忘记";
  return "待复习";
}

export function VocabReviewSession({ words, onExit, onWordsUpdated }: Props) {
  const [groupIndex, setGroupIndex] = useState(0);
  const [phase, setPhase] = useState<ReviewPhase>(words.length > 0 ? "review" : "complete");
  const [reviewQueue, setReviewQueue] = useState<VocabWord[]>(() => words.slice(0, GROUP_SIZE));
  const [queueIndex, setQueueIndex] = useState(0);
  const [selectedRating, setSelectedRating] = useState<ReviewRating | null>(null);
  const [reinforcing, setReinforcing] = useState(false);
  const [latestResults, setLatestResults] = useState<Record<number, ReviewRating>>({});
  const [firstPassResults, setFirstPassResults] = useState<Record<number, ReviewRating>>({});
  const [history, setHistory] = useState<ReviewHistoryEntry[]>([]);
  const [saveError, setSaveError] = useState("");
  const [ratingBusy, setRatingBusy] = useState(false);
  const persistedIdsRef = useRef(new Set<number>());

  const totalGroups = Math.max(1, Math.ceil(words.length / GROUP_SIZE));
  const groupWords = useMemo(
    () => words.slice(groupIndex * GROUP_SIZE, groupIndex * GROUP_SIZE + GROUP_SIZE),
    [groupIndex, words],
  );
  const currentWord = reviewQueue[queueIndex] ?? null;
  const completedFirstPass = Object.keys(firstPassResults).length;
  const overallCompleted = Math.min(words.length, groupIndex * GROUP_SIZE + completedFirstPass);
  const remainingToday = Math.max(0, words.length - overallCompleted);
  const weakWords = groupWords.filter((word) => latestResults[word.id] && latestResults[word.id] !== "recognized");

  const firstPassCounts = useMemo(() => {
    const ratings = Object.values(firstPassResults);
    return {
      recognized: ratings.filter((rating) => rating === "recognized").length,
      fuzzy: ratings.filter((rating) => rating === "fuzzy").length,
      forgotten: ratings.filter((rating) => rating === "forgotten").length,
    };
  }, [firstPassResults]);

  const commitAndContinue = useCallback(async () => {
    if (!currentWord || !selectedRating || ratingBusy) return;
    setRatingBusy(true);
    setSaveError("");

    const alreadyPersisted = persistedIdsRef.current.has(currentWord.id);
    setHistory((current) => [...current, {
      word: currentWord,
      queueIndex,
      rating: selectedRating,
      previousLatest: latestResults[currentWord.id],
      previousFirstPass: firstPassResults[currentWord.id],
      didPersist: !alreadyPersisted,
    }]);
    setLatestResults((current) => ({ ...current, [currentWord.id]: selectedRating }));
    if (!firstPassResults[currentWord.id]) {
      setFirstPassResults((current) => ({ ...current, [currentWord.id]: selectedRating }));
    }

    if (!alreadyPersisted) {
      persistedIdsRef.current.add(currentWord.id);
      try {
        await db.updateVocabWord(currentWord.id, reviewUpdate(currentWord, selectedRating));
      } catch {
        setSaveError("复习结果保存失败，请稍后重试");
      }
    }

    if (queueIndex >= reviewQueue.length - 1) {
      setPhase("summary");
    } else {
      setQueueIndex((index) => index + 1);
      setSelectedRating(null);
    }
    setRatingBusy(false);
  }, [currentWord, firstPassResults, latestResults, queueIndex, ratingBusy, reviewQueue.length, selectedRating]);

  const undoLast = useCallback(async () => {
    const action = history[history.length - 1];
    if (!action || ratingBusy) return;
    setHistory((current) => current.slice(0, -1));
    setLatestResults((current) => {
      const next = { ...current };
      if (action.previousLatest) next[action.word.id] = action.previousLatest;
      else delete next[action.word.id];
      return next;
    });
    setFirstPassResults((current) => {
      const next = { ...current };
      if (action.previousFirstPass) next[action.word.id] = action.previousFirstPass;
      else delete next[action.word.id];
      return next;
    });
    setQueueIndex(action.queueIndex);
    setPhase("review");
    setSelectedRating(action.rating);
    if (action.didPersist) {
      persistedIdsRef.current.delete(action.word.id);
      try {
        await db.updateVocabWord(action.word.id, {
          mastery: action.word.mastery,
          next_review: action.word.next_review,
        });
      } catch {
        setSaveError("撤销结果保存失败");
      }
    }
  }, [history, ratingBusy]);

  const beginReinforcement = () => {
    if (weakWords.length === 0) return;
    setReviewQueue(weakWords);
    setQueueIndex(0);
    setSelectedRating(null);
    setReinforcing(true);
    setPhase("review");
    setHistory([]);
  };

  const goToNextGroup = () => {
    const nextGroupIndex = groupIndex + 1;
    if (nextGroupIndex >= totalGroups) {
      setPhase("complete");
      onWordsUpdated();
      return;
    }
    const nextWords = words.slice(nextGroupIndex * GROUP_SIZE, nextGroupIndex * GROUP_SIZE + GROUP_SIZE);
    setGroupIndex(nextGroupIndex);
    setReviewQueue(nextWords);
    setQueueIndex(0);
    setSelectedRating(null);
    setReinforcing(false);
    setLatestResults({});
    setFirstPassResults({});
    setHistory([]);
    setPhase("review");
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        void undoLast();
        return;
      }
      if (event.key === "Escape") {
        onExit();
        return;
      }
      if (phase !== "review") return;
      if (selectedRating && (event.code === "Space" || event.key === "Enter")) {
        event.preventDefault();
        void commitAndContinue();
        return;
      }
      if (selectedRating) return;
      if (event.key === "1") setSelectedRating("recognized");
      if (event.key === "2") setSelectedRating("fuzzy");
      if (event.key === "3") setSelectedRating("forgotten");
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [commitAndContinue, onExit, phase, selectedRating, undoLast]);

  const speakCurrentWord = () => {
    if (!currentWord || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(currentWord.word);
    utterance.lang = "en-US";
    window.speechSynthesis.speak(utterance);
  };

  return (
    <div className="vocab-review-overlay" role="presentation">
      <div className="vocab-review-dialog" role="dialog" aria-modal="true" aria-label="单词复习">
      <div className="vocab-review-session">
      <aside className="vocab-review-queue">
        <div className="vocab-review-queue-header">
          <div>
            <span className="vocab-review-eyebrow">{reinforcing ? "薄弱词巩固" : `第 ${groupIndex + 1} 组`}</span>
            <h2>本组复习</h2>
          </div>
          <strong>{reinforcing ? `${Math.min(queueIndex + 1, reviewQueue.length)}/${reviewQueue.length}` : `${completedFirstPass}/${groupWords.length}`}</strong>
        </div>

        <div className="vocab-review-segments" aria-label="本组进度">
          {groupWords.map((word) => {
            const rating = latestResults[word.id];
            const isCurrent = phase === "review" && currentWord?.id === word.id;
            return <span key={word.id} className={`${rating ?? "pending"} ${isCurrent ? "current" : ""}`} />;
          })}
        </div>

        <div className="vocab-review-word-list">
          {groupWords.map((word, index) => {
            const rating = latestResults[word.id];
            const isCurrent = phase === "review" && currentWord?.id === word.id;
            return (
              <div key={word.id} className={`vocab-review-word-row ${rating ?? "pending"} ${isCurrent ? "current" : ""}`}>
                <span className="vocab-review-word-state" aria-label={ratingLabel(rating)}>
                  {rating === "recognized" ? "✓" : rating === "fuzzy" ? "~" : rating === "forgotten" ? "!" : String(index + 1).padStart(2, "0")}
                </span>
                <span className="vocab-review-word-name">{word.word}</span>
                {isCurrent && <span className="vocab-review-current-mark">当前</span>}
              </div>
            );
          })}
        </div>

        <div className="vocab-review-queue-summary">
          <span><i className="recognized" />认识 {firstPassCounts.recognized}</span>
          <span><i className="fuzzy" />模糊 {firstPassCounts.fuzzy}</span>
          <span><i className="forgotten" />忘记 {firstPassCounts.forgotten}</span>
        </div>
      </aside>

      <main className="vocab-review-stage">
        <header className="vocab-review-topbar">
          <div className="vocab-review-overall">第 {groupIndex + 1}/{totalGroups} 组 · 今日剩余 {remainingToday}</div>
          <div className="vocab-review-topbar-actions">
            <button className="vocab-review-undo" disabled={history.length === 0 || ratingBusy} onClick={() => void undoLast()} title="撤销上一次评价（Ctrl+Z）">↶ 撤销</button>
            <button className="vocab-review-exit" onClick={onExit} aria-label="关闭复习" title="关闭复习">×</button>
          </div>
        </header>

        {phase === "review" && currentWord && (
          <section className="vocab-review-card">
            <div className="vocab-review-prompt-head">
              <div>
                <h1>{currentWord.word}</h1>
                <div className="vocab-review-phonetic">
                  {currentWord.phonetic || "暂无音标"}
                  {currentWord.pos && <span>{currentWord.pos}</span>}
                </div>
              </div>
              <button className="vocab-review-speak" onClick={speakCurrentWord} title="朗读单词" aria-label="朗读单词">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 9v6h4l5 4V5L9 9H5Z" /><path d="M17 9.5a4 4 0 0 1 0 5" /><path d="M19 7a7 7 0 0 1 0 10" /></svg>
              </button>
            </div>

            {currentWord.context && (
              <div className="vocab-review-context-cue">
                <span>论文语境</span>
                <p>{currentWord.context}</p>
              </div>
            )}

            {!selectedRating ? (
              <div className="vocab-review-decision">
                <div className="vocab-review-rating-hint">先判断熟悉程度，选择后自动查看释义</div>
                <div className="vocab-review-rating-actions">
                  <button className="recognized" onClick={() => setSelectedRating("recognized")}><span>认识</span><kbd>1</kbd></button>
                  <button className="fuzzy" onClick={() => setSelectedRating("fuzzy")}><span>模糊</span><kbd>2</kbd></button>
                  <button className="forgotten" onClick={() => setSelectedRating("forgotten")}><span>忘记</span><kbd>3</kbd></button>
                </div>
              </div>
            ) : (
              <div className="vocab-review-revealed">
                <div className={`vocab-review-choice-chip ${selectedRating}`}>你选择了：{ratingLabel(selectedRating)}</div>
                <div className="vocab-review-answer">
                  <div className="vocab-review-answer-block">
                    <span>释义</span>
                    <p>{currentWord.meaning || "暂无释义"}</p>
                  </div>
                  {currentWord.example && (
                    <div className="vocab-review-answer-block example">
                      <span>例句</span>
                      <p>{currentWord.example}</p>
                    </div>
                  )}
                  {currentWord.notes && (
                    <div className="vocab-review-answer-block note">
                      <span>笔记</span>
                      <p>{currentWord.notes}</p>
                    </div>
                  )}
                </div>
                <div className="vocab-review-confirm-actions">
                  {selectedRating !== "forgotten" && (
                    <button className="vocab-review-mark-wrong" onClick={() => setSelectedRating("forgotten")}>记错了</button>
                  )}
                  <button className="vocab-review-next" disabled={ratingBusy} onClick={() => void commitAndContinue()}>
                    {ratingBusy ? "保存中…" : "下一词 →"}
                  </button>
                </div>
                <div className="vocab-review-next-hint">按空格或 Enter 进入下一词</div>
              </div>
            )}
            {saveError && <div className="vocab-review-save-error">{saveError}</div>}
          </section>
        )}

        {phase === "summary" && (
          <section className="vocab-review-summary-card">
            <div className="vocab-review-summary-icon">✓</div>
            <span className="vocab-review-eyebrow">第 {groupIndex + 1} 组完成</span>
            <h1>{weakWords.length === 0 ? "这一组已经掌握" : "先看看本组表现"}</h1>
            <div className="vocab-review-summary-stats">
              <div className="recognized"><strong>{firstPassCounts.recognized}</strong><span>认识</span></div>
              <div className="fuzzy"><strong>{firstPassCounts.fuzzy}</strong><span>模糊</span></div>
              <div className="forgotten"><strong>{firstPassCounts.forgotten}</strong><span>忘记</span></div>
            </div>
            <p className="vocab-review-summary-copy">
              {weakWords.length > 0 ? `还有 ${weakWords.length} 个词需要再巩固一次。` : "薄弱词已全部重新答对，可以进入下一组。"}
            </p>
            <div className="vocab-review-summary-actions">
              {weakWords.length > 0 && <button className="primary" onClick={beginReinforcement}>巩固薄弱词 {weakWords.length}</button>}
              <button className={weakWords.length === 0 ? "primary" : "secondary"} onClick={goToNextGroup}>
                {groupIndex + 1 >= totalGroups ? "完成今日复习" : "进入下一组"}
              </button>
            </div>
          </section>
        )}

        {phase === "complete" && (
          <section className="vocab-review-summary-card complete">
            <div className="vocab-review-summary-icon">✓</div>
            <span className="vocab-review-eyebrow">今日复习完成</span>
            <h1>{words.length > 0 ? `完成了 ${words.length} 个单词` : "今天没有待复习单词"}</h1>
            <p className="vocab-review-summary-copy">复习结果和下次复习日期已经保存。</p>
            <div className="vocab-review-summary-actions">
              <button className="primary" onClick={() => { onWordsUpdated(); onExit(); }}>返回单词本</button>
            </div>
          </section>
        )}
      </main>
      </div>
      </div>
    </div>
  );
}
