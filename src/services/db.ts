import { invoke } from "@tauri-apps/api/core";
import type {
  AppSettings,
  Collection,
  Paper,
  PaperFilters,
  PaperUpdate,
  PaperSegment,
  Translation,
  Note,
  ConfigEntry,
  ExtractionStatus,
  VocabWord,
  Annotation,
  ReaderState,
  ZoteroItem,
  ZoteroCollection,
  ImportSummary,
  PaperAnalysis,
  PaperAnalysisUpdate,
  AiProviderConfig,
} from "../types";

// ── App Settings ──
export async function getAppSettings(): Promise<AppSettings> {
  return invoke("get_app_settings");
}

export async function changeLibraryRoot(newRoot: string, deleteOld: boolean): Promise<string> {
  return invoke("change_library_root", { newRoot, deleteOld });
}

export async function initializeLibrary(
  libraryRoot: string,
  mineruKey?: string,
  deepseekKey?: string,
): Promise<void> {
  return invoke("initialize_library", {
    libraryRoot,
    mineruKey: mineruKey || null,
    aiProviderId: deepseekKey ? "deepseek" : null,
    aiApiKey: deepseekKey || null,
  });
}

// ── Config ──
export async function getConfig(key: string): Promise<string | null> {
  return invoke("get_config", { key });
}

export async function setConfig(key: string, value: string): Promise<void> {
  return invoke("set_config", { key, value });
}

export async function getAllConfig(): Promise<ConfigEntry[]> {
  return invoke("get_all_config");
}

export async function testMineruApi(): Promise<string> {
  return invoke("test_mineru_api");
}

export async function testDeepseekApi(): Promise<string> {
  return invoke("test_deepseek_api");
}

export async function getAiProviders(): Promise<AiProviderConfig[]> {
  return invoke("get_ai_providers");
}

export async function saveAiProvider(provider: AiProviderConfig): Promise<AiProviderConfig[]> {
  return invoke("save_ai_provider", { provider });
}

export async function testAiProvider(provider: AiProviderConfig): Promise<string> {
  return invoke("test_ai_provider", { provider });
}

export async function setActiveAiProvider(providerId: string): Promise<AiProviderConfig[]> {
  return invoke("set_active_ai_provider", { providerId });
}

// ── Collections ──
export async function listCollections(): Promise<Collection[]> {
  return invoke("list_collections");
}

export async function createCollection(
  name: string,
  parentId?: number,
): Promise<Collection> {
  return invoke("create_collection", { name, parentId: parentId ?? null });
}

export async function updateCollection(
  id: number,
  name: string,
): Promise<void> {
  return invoke("update_collection", { id, name });
}

export async function deleteCollection(id: number): Promise<void> {
  return invoke("delete_collection", { id });
}

export async function moveCollection(
  id: number,
  targetId: number | null,
  placement: "before" | "inside" | "after",
): Promise<void> {
  return invoke("move_collection", { id, targetId, placement });
}

// ── Papers ──
export async function importPapers(
  filePaths: string[],
  collectionId?: number,
): Promise<Paper[]> {
  return invoke("import_papers", {
    filePaths,
    collectionId: collectionId ?? null,
  });
}

export async function listPapers(
  collectionId?: number,
  search?: string,
  sortBy?: string,
  sortDir?: string,
  filters?: PaperFilters,
): Promise<Paper[]> {
  return invoke("list_papers", {
    collectionId: collectionId ?? null,
    search: search ?? null,
    sortBy: sortBy ?? null,
    sortDir: sortDir ?? null,
    filters: filters ?? null,
  });
}

export async function getPaper(id: number): Promise<Paper> {
  return invoke("get_paper", { id });
}

export async function updatePaper(
  id: number,
  data: PaperUpdate,
): Promise<void> {
  return invoke("update_paper", { id, data });
}

// ── Paper Analysis Matrix ──

export async function listPaperAnalyses(paperIds: number[]): Promise<PaperAnalysis[]> {
  return invoke("list_paper_analyses", { paperIds });
}

export async function updatePaperAnalysis(
  paperId: number,
  data: PaperAnalysisUpdate,
): Promise<PaperAnalysis> {
  return invoke("update_paper_analysis", { paperId, data });
}

export async function setPaperModelFigure(
  paperId: number,
  sourcePath: string,
): Promise<PaperAnalysis> {
  return invoke("set_paper_model_figure", { paperId, sourcePath });
}

export async function removePaperModelFigure(paperId: number): Promise<PaperAnalysis> {
  return invoke("remove_paper_model_figure", { paperId });
}

export async function getPaperModelFigurePath(paperId: number): Promise<string | null> {
  return invoke("get_paper_model_figure_path", { paperId });
}

// ── Trash ──

export async function moveToTrash(paperId: number): Promise<void> {
  return invoke("move_to_trash", { id: paperId });
}

export async function restorePaper(paperId: number): Promise<void> {
  return invoke("restore_paper", { id: paperId });
}

export async function listTrash(): Promise<Paper[]> {
  return invoke("list_trash");
}

export async function emptyTrash(): Promise<number> {
  return invoke("empty_trash");
}

export async function addPaperToCollection(
  paperId: number,
  collectionId: number,
): Promise<void> {
  return invoke("add_paper_to_collection", { paperId, collectionId });
}

export async function removePaperFromCollection(
  paperId: number,
  collectionId: number,
): Promise<void> {
  return invoke("remove_paper_from_collection", { paperId, collectionId });
}

export async function movePaperBetweenCollections(
  paperId: number,
  sourceCollectionId: number,
  targetCollectionId: number,
): Promise<void> {
  return invoke("move_paper_between_collections", {
    paperId,
    sourceCollectionId,
    targetCollectionId,
  });
}

export async function deletePaper(id: number): Promise<void> {
  return invoke("delete_paper", { id });
}

export async function getPaperFilePath(id: number): Promise<string> {
  return invoke("get_paper_file_path", { id });
}

export async function openPaperFolder(paperId: number): Promise<void> {
  return invoke("open_paper_folder", { paperId });
}

// ── Segments & Extraction ──

export async function startExtraction(paperId: number): Promise<void> {
  return invoke("start_extraction", { paperId });
}

export async function cancelExtraction(paperId: number): Promise<void> {
  return invoke("cancel_extraction", { paperId });
}

export async function listSegments(paperId: number): Promise<PaperSegment[]> {
  return invoke("list_segments", { paperId });
}

export async function getExtractionStatus(paperId: number): Promise<ExtractionStatus> {
  return invoke("get_extraction_status", { paperId });
}

export async function getPaperMarkdown(paperId: number): Promise<string | null> {
  return invoke("get_paper_markdown", { paperId });
}

export async function getExtractionImageBase64(
  paperId: number,
  relativePath: string,
): Promise<string> {
  return invoke("get_extraction_image_base64", {
    paperId,
    relativePath,
  });
}

export async function getExtractionImagePath(
  paperId: number,
  relativePath: string,
): Promise<string> {
  return invoke("get_extraction_image_path", {
    paperId,
    relativePath,
  });
}

// ── Translation ──

export async function translateSegment(segmentId: number): Promise<void> {
  return invoke("translate_segment", { segmentId });
}

export async function translatePaper(paperId: number): Promise<void> {
  return invoke("translate_paper", { paperId });
}

export async function cancelPaperTranslation(paperId: number): Promise<void> {
  return invoke("cancel_paper_translation", { paperId });
}

export async function saveTranslation(
  segmentId: number,
  sourceText: string,
  targetText: string,
): Promise<Translation> {
  return invoke("save_translation", { segmentId, sourceText, targetText });
}

export async function getTranslation(
  segmentId: number,
): Promise<Translation | null> {
  return invoke("get_translation", { segmentId });
}

export async function deleteTranslation(segmentId: number): Promise<void> {
  return invoke("delete_translation", { segmentId });
}

export async function translateTitle(paperId: number, title: string): Promise<void> {
  return invoke("translate_title", { paperId, title });
}

export async function translateAbstract(paperId: number, abstractText: string): Promise<void> {
  return invoke("translate_abstract", { paperId, abstractText });
}

// ── File Operations ──

/** Read a paper's PDF file as base64 (bypasses fs scope restrictions). */
export async function readPaperFile(paperId: number): Promise<string> {
  return invoke("read_paper_file", { paperId });
}

/** Write text to an arbitrary file path (bypasses fs scope restrictions for save dialogs). */
export async function writeTextFile(path: string, content: string): Promise<void> {
  return invoke("write_text_file", { path, content });
}

// ── Notes ──
export async function getNote(paperId: number): Promise<Note | null> {
  return invoke("get_note", { paperId });
}

export async function saveNote(
  paperId: number,
  content: string,
): Promise<Note> {
  return invoke("save_note", { paperId, content });
}

export async function deleteNote(paperId: number): Promise<void> {
  return invoke("delete_note", { paperId });
}

// ── Recent Papers ──

export async function listRecentPapers(): Promise<Paper[]> {
  return invoke("list_recent_papers");
}

// ── Reader State ──

export async function loadReaderState(paperId: number): Promise<ReaderState | null> {
  return invoke("load_reader_state", { paperId });
}

export async function saveReaderState(state: ReaderState): Promise<void> {
  return invoke("save_reader_state", { paperState: state });
}

// ── Annotations ──

export async function addAnnotation(
  paperId: number,
  segmentId: number,
  startChar: number,
  endChar: number,
  annotationType: string,
  color: string,
): Promise<Annotation> {
  return invoke("add_annotation", {
    paperId,
    segmentId,
    startChar,
    endChar,
    annotationType,
    color,
  });
}

export async function updateAnnotation(
  id: number,
  annotationType?: string,
  color?: string,
): Promise<Annotation> {
  return invoke("update_annotation", { id, annotationType: annotationType ?? null, color: color ?? null });
}

export async function deleteAnnotation(id: number): Promise<void> {
  return invoke("delete_annotation", { id });
}

export async function listAnnotations(paperId: number): Promise<Annotation[]> {
  return invoke("list_annotations", { paperId });
}

// ── Vocabulary ──

export async function addVocabWord(
  word: string,
  context: string,
  paperId?: number,
  segmentId?: number,
  extra?: { phonetic?: string; pos?: string; meaning?: string; example?: string },
): Promise<VocabWord> {
  return invoke("add_vocab_word", {
    word,
    context,
    paperId: paperId ?? null,
    segmentId: segmentId ?? null,
    phonetic: extra?.phonetic ?? null,
    pos: extra?.pos ?? null,
    meaning: extra?.meaning ?? null,
    example: extra?.example ?? null,
  });
}

export async function getVocabWord(id: number): Promise<VocabWord | null> {
  return invoke("get_vocab_word", { id });
}

export async function updateVocabWord(
  id: number,
  fields: {
    phonetic?: string;
    pos?: string;
    meaning?: string;
    example?: string;
    context?: string;
    notes?: string;
    mastery?: number;
    next_review?: string | null;
  },
): Promise<VocabWord> {
  // Only send non-undefined fields; backend merge preserves everything else
  const params: Record<string, unknown> = { id };
  if (fields.phonetic !== undefined) params.phonetic = fields.phonetic;
  if (fields.pos !== undefined) params.pos = fields.pos;
  if (fields.meaning !== undefined) params.meaning = fields.meaning;
  if (fields.example !== undefined) params.example = fields.example;
  if (fields.context !== undefined) params.context = fields.context;
  if (fields.notes !== undefined) params.notes = fields.notes;
  if (fields.mastery !== undefined) params.mastery = fields.mastery;
  if (fields.next_review !== undefined) params.nextReview = fields.next_review;
  return invoke("update_vocab_word", params);
}

export async function deleteVocabWord(id: number): Promise<void> {
  return invoke("delete_vocab_word", { id });
}

export async function deleteVocabWords(ids: number[]): Promise<void> {
  return invoke("delete_vocab_words", { ids });
}

export async function listVocabWords(): Promise<VocabWord[]> {
  return invoke("list_vocab_words");
}

export async function listVocabByPaper(paperId: number): Promise<VocabWord[]> {
  return invoke("list_vocab_by_paper", { paperId });
}

export async function searchVocabWords(keyword: string): Promise<VocabWord[]> {
  return invoke("search_vocab_words", { keyword });
}

export async function lookupWord(word: string, context: string): Promise<void> {
  return invoke("lookup_word", { word, context });
}

export async function exportVocabCsv(): Promise<string> {
  return invoke("export_vocab_csv");
}

export async function exportVocabMarkdown(): Promise<string> {
  return invoke("export_vocab_markdown");
}

// ── Zotero Import ──

export async function detectZoteroDir(): Promise<string | null> {
  return invoke("detect_zotero_dir");
}

export async function listZoteroCollections(
  dataDir: string,
): Promise<ZoteroCollection[]> {
  return invoke("list_zotero_collections", { dataDir });
}

export async function listZoteroItems(
  dataDir: string,
  collectionId?: number,
  search?: string,
): Promise<ZoteroItem[]> {
  return invoke("list_zotero_items", {
    dataDir,
    collectionId: collectionId ?? null,
    search: search ?? null,
  });
}

export async function importZoteroItems(
  dataDir: string,
  itemKeys: string[],
  targetCollectionId?: number,
  preserveStructure?: boolean,
): Promise<ImportSummary> {
  return invoke("import_zotero_items", {
    dataDir,
    itemKeys,
    targetCollectionId: targetCollectionId ?? null,
    preserveStructure: preserveStructure ?? false,
  });
}
