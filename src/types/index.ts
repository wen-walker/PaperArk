// ── Config ──
export interface ConfigEntry {
  key: string;
  value: string;
  updated_at: string;
}

export interface AppSettings {
  library_root: string;
  first_run_completed: boolean;
}

export interface AiProviderConfig {
  id: string;
  display_name: string;
  api_url: string;
  api_key: string;
  model: string;
  thinking_enabled: boolean;
  thinking_adapter: string;
  supports_json_mode: boolean;
  configured: boolean;
  verified: boolean;
  active: boolean;
}

// ── Collections ──
export interface Collection {
  id: number;
  parent_id: number | null;
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  children?: Collection[];
}

// ── Papers ──
export type ExtractionStatus = "pending" | "processing" | "done" | "failed";
export type ReadingStatus = "unread" | "reading" | "read";

export interface PaperFilters {
  readingStatus?: ReadingStatus;
  yearFrom?: number;
  yearTo?: number;
}

export interface Paper {
  id: number;
  title: string;
  title_cn: string;
  authors: string;
  year: number | null;
  journal: string;
  doi: string;
  abstract_text: string;
  abstract_cn: string;
  keywords: string;
  research_field: string;
  file_path: string;
  file_size: number;
  extraction_status: ExtractionStatus;
  reading_status: ReadingStatus;
  deleted: boolean;
  collection_ids: number[];
  created_at: string;
  updated_at: string;
}

export interface PaperUpdate {
  title?: string;
  title_cn?: string;
  authors?: string;
  year?: number;
  journal?: string;
  doi?: string;
  abstract_text?: string;
  abstract_cn?: string;
  keywords?: string;
  research_field?: string;
  reading_status?: ReadingStatus;
}

// ── Paper analysis matrix ──
export type ReadingMethod = "" | "intensive" | "skimming" | "selective";

export interface PaperAnalysis {
  paper_id: number;
  reading_method: ReadingMethod;
  problem_statement: string;
  innovations: string;
  model_figure_path: string;
  learning_points: string;
  limitations: string;
  proposed_ideas: string;
  remarks: string;
  created_at: string;
  updated_at: string;
}

export interface PaperAnalysisUpdate {
  reading_method?: ReadingMethod;
  problem_statement?: string;
  innovations?: string;
  learning_points?: string;
  limitations?: string;
  proposed_ideas?: string;
  remarks?: string;
}

export type PaperViewMode = "list" | "matrix";

// ── Notes ──
export interface Note {
  id: number;
  paper_id: number;
  content: string;
  created_at: string;
  updated_at: string;
}

// ── Segments (for M2) ──
export interface PaperSegment {
  id: number;
  paper_id: number;
  page_no: number;
  block_no: number;
  type: "text" | "title" | "table" | "figure" | "equation";
  level: number;
  text: string;
  bbox_x0: number;
  bbox_y0: number;
  bbox_x1: number;
  bbox_y1: number;
  page_width: number;
  page_height: number;
  /** Structured content JSON (table HTML, equation LaTeX, image path, etc.). */
  content?: string;
}

// ── Translations (for M3) ──
export interface Translation {
  id: number;
  segment_id: number;
  source_text: string;
  target_text: string;
  model: string;
  created_at: string;
}

// ── Reader State ──
export interface ReaderState {
  paper_id: number;
  pdf_page: number;
  pdf_scale: number;
  pdf_page_offset_ratio: number;
  show_pdf: boolean;
  show_text: boolean;
  text_scale: number;
  text_scroll_ratio: number;
  text_anchor_segment_id: number | null;
  text_anchor_offset_ratio: number;
  reference_segment_override_id: number | null;
  right_panel_width: number;
  active_segment_id: number | null;
  updated_at: string;
}

// ── Annotations ──
export interface Annotation {
  id: number;
  paper_id: number;
  segment_id: number;
  start_char: number;
  end_char: number;
  annotation_type: "highlight" | "underline";
  color: string;
  created_at: string;
}

// ── Zotero Import ──
export interface ZoteroItem {
  key: string;
  title: string;
  authors: string;
  year: number | null;
  journal: string;
  doi: string;
  abstract_text: string;
  keywords: string;
  pdf_path: string | null;
  collection_ids: number[];
}

export interface ZoteroCollection {
  id: number;
  name: string;
  parent_id: number | null;
  children?: ZoteroCollection[];
}

export interface ImportSummary {
  imported: number;
  skipped: number;
  failed: number;
  messages: string[];
}

export interface ImportProgressEvent {
  current: number;
  total: number;
  skipped: number;
  failed: number;
  message: string;
}
export interface VocabWord {
  id: number;
  word: string;
  phonetic: string;
  pos: string;
  meaning: string;
  example: string;
  context: string;
  paper_id: number | null;
  segment_id: number | null;
  mastery: number;
  next_review: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
}
