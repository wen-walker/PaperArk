import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import * as db from "../services/db";
import type { ExtractionStatus } from "../types";

interface ExtractionProgress {
  paper_id: number;
  percent: number;
  message: string;
  finished: boolean;
  error?: string;
}

function withTimeout<T>(request: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    request,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function checkStatus(paperId: number) {
  return withTimeout(db.getExtractionStatus(paperId), 8000, "读取全文提取状态超时");
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function usePaperExtraction(paperId: number, initialStatus: ExtractionStatus, onStatusChange?: () => void) {
  const [openedPaper, setOpenedPaper] = useState({ id: paperId, status: initialStatus });
  const [status, setStatus] = useState(initialStatus);
  const [requesting, setRequesting] = useState(false);
  const [progress, setProgress] = useState<ExtractionProgress | null>(null);
  const [error, setError] = useState("");
  const [showProgress, setShowProgress] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const session = useRef<{ starting: boolean; receivedProgress: boolean } | null>(null);

  if (openedPaper.id !== paperId || openedPaper.status !== initialStatus) {
    setOpenedPaper({ id: paperId, status: initialStatus });
    setStatus(initialStatus);
    setRequesting(false);
    setProgress(null);
    setError("");
    setShowProgress(false);
    setCancelling(false);
  }

  useEffect(() => {
    const current = { starting: false, receivedProgress: false };
    session.current = current;
    const stopListening = listen<ExtractionProgress>("extraction-progress", ({ payload }) => {
      if (session.current !== current || payload.paper_id !== paperId) return;
      current.receivedProgress = true;
      if (payload.finished) {
        if (payload.error) setError(payload.error);
      } else {
        setProgress(payload);
        setStatus("processing");
      }
    });
    void checkStatus(paperId).then((next) => {
      if (session.current !== current || current.starting || current.receivedProgress) return;
      setStatus(next);
      if (initialStatus === "processing" && next === "failed") {
        setError("上次全文提取已中断，可以重新提取。");
      }
    }).catch(() => { /* The polling effect handles unavailable status for running tasks. */ });

    return () => {
      session.current = null;
      void stopListening.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [paperId, initialStatus]);

  useEffect(() => {
    if (status !== "processing" || requesting) return;
    const current = session.current;
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    const isCurrent = () => !stopped && session.current === current && !current?.starting;
    const poll = async () => {
      try {
        const next = await checkStatus(paperId);
        if (!isCurrent()) return;
        if (next !== "processing") {
          setStatus(next);
          setProgress(null);
          setShowProgress(false);
          setCancelling(false);
          onStatusChange?.();
          return;
        }
        failures = 0;
      } catch (reason) {
        if (!isCurrent()) return;
        failures += 1;
        if (failures >= 3) {
          setError(`${errorMessage(reason)}，请稍后重试。`);
          setStatus(initialStatus === "done" ? "done" : "failed");
          setProgress(null);
          setShowProgress(false);
          setCancelling(false);
          return;
        }
      }
      timer = setTimeout(poll, 3000);
    };
    timer = setTimeout(poll, 1000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [paperId, status, requesting, initialStatus, onStatusChange]);

  const start = async () => {
    const current = session.current;
    if (!current || current.starting || status === "processing") return;
    current.starting = true;
    setError("");
    setProgress(null);
    setStatus("processing");
    setRequesting(true);
    setShowProgress(true);
    let next: ExtractionStatus = "done";
    try {
      await withTimeout(db.startExtraction(paperId), 16 * 60 * 1000, "全文提取等待超时，请检查任务状态后重试");
    } catch (reason) {
      if (session.current !== current) return;
      setError(errorMessage(reason));
      next = await checkStatus(paperId).catch(() => status === "done" ? "done" : "failed");
    } finally {
      if (session.current === current) {
        current.starting = false;
        setStatus(next);
        setRequesting(false);
        setProgress(null);
        setShowProgress(false);
        setCancelling(false);
        onStatusChange?.();
      }
    }
  };

  const cancel = async () => {
    const current = session.current;
    if (!current || cancelling) return;
    setCancelling(true);
    try {
      await withTimeout(db.cancelExtraction(paperId), 8000, "取消请求超时");
    } catch (reason) {
      if (session.current !== current) return;
      setError(errorMessage(reason));
      setCancelling(false);
    }
  };

  return { status, progress, error, setError, showProgress, setShowProgress, cancelling, start, cancel };
}
