# PaperArk — 产品与技术方案文档

> **版本**: v1.0  
> **日期**: 2026-06-03  
> **状态**: 待审核

---

## 第 1 章：技术选型

### 1.1 桌面框架：Tauri vs Electron

| 维度           | Electron (v33)                          | Tauri (v2)                              | 结论        |
| -------------- | --------------------------------------- | --------------------------------------- | ----------- |
| 包体积（空壳） | ~55–70 MB（含 Chromium）                | **~4–8 MB**（依赖系统 WebView2）        | **Tauri** ✓ |
| 运行时内存     | ~150–300 MB（独立 Chromium 进程）       | **~40–80 MB**（复用系统 WebView2）      | **Tauri** ✓ |
| Windows 兼容   | Win 10+                                 | Win 10 v1803+（WebView2 预装）          | 持平        |
| 生态 / npm     | 极其丰富                                | 前端自由 + Rust 侧 crate 充足           | Electron 优 |
| PDF 渲染       | PDF.js 开箱即用                         | WebView2 内跑 PDF.js（性能相当）        | 持平        |
| 原生能力       | Node.js 直接调用                        | Rust 命令（性能更好，但多一层 IPC）      | 持平        |
| 打包方式       | electron-builder → portable .exe        | Tauri bundler → .exe + WebView2 bootstr | 持平        |
| 学习曲线       | 低（纯 JS/TS 全栈）                    | 中（需 Rust 基础）                      | Electron 优 |
| 20 MB 目标     | ❌ 不可能                                | **✅ 可实现（预估 12–18 MB）**           | **Tauri** ✓ |

**推荐：Tauri v2**

核心理由：
1. **20 MB 包体积目标是刚性约束**，Electron 的 Chromium 运行时至少 55 MB，无法满足；
2. Windows 10/11 已内置 WebView2，Tauri 二进制仅携带 Rust 逻辑 + 前端静态资源，天然轻量；
3. PDF.js 在 WebView2 内运行的性能和 API 与 Electron 一致，段落联动方案不受影响；
4. Rust 侧直接管理 SQLite（rusqlite）+ HTTP 请求（reqwest），避免 Node.js 层的额外开销。

### 1.2 PDF 渲染：PDF.js

| 方案                       | 优势                         | 劣势                         | 判定        |
| -------------------------- | ---------------------------- | ---------------------------- | ----------- |
| **PDF.js**                 | 成熟稳定、TextLayer API 完善、纯 JS | 大 PDF（>100 MB）渲染略慢     | **✅ 推荐** |
| pdfium-render (Rust bind) | 性能极致                     | 生态弱、无 TextLayer、Tauri 集成复杂 | ❌           |
| 系统 WebView2 内置 PDF      | 零依赖                       | 无法编程控制高亮、无段落级交互 | ❌           |

**推荐：PDF.js (pdfjs-dist)**

- 提供 `getTextContent()` 获取逐字符坐标，是实现段落高亮的基石；
- 支持自定义 `TextLayer` / Canvas 覆盖层，满足"点击右侧段落 → 左侧高亮"需求；
- 社区活跃、文档完善，遇到问题可快速解决；
- 生产构建（min + gzip）约 1.5 MB（主库）+ 2.5 MB（worker），在可接受范围。

### 1.3 MinerU API 接入

MinerU 是 OpenDataLab 开源的 PDF 内容提取工具，提供云端 API 和自部署两种方式。

```
POST https://api.mineru.com/v1/parse
Content-Type: multipart/form-data
Authorization: Bearer <api_key>

file: <pdf_file>
```

**响应数据结构（核心字段）**：

```json
{
  "code": 0,
  "data": {
    "task_id": "uuid",
    "status": "processing",
    "result": {
      "pages": [
        {
          "page_num": 1,
          "width": 595.2,
          "height": 841.92,
          "blocks": [
            {
              "type": "text",
              "bbox": [58.0, 120.5, 482.0, 138.2],
              "text": "Abstract",
              "level": 1,
              "lines": [
                {
                  "bbox": [58.0, 120.5, 482.0, 138.2],
                  "spans": [
                    {
                      "text": "Abstract",
                      "bbox": [58.0, 120.5, 140.0, 138.2],
                      "font": "Times-Bold",
                      "size": 14.0
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  }
}
```

**接入流程**：
1. 用户导入 PDF → 后端异步 POST 文件到 MinerU
2. 轮询 task 状态（间隔 2s，最多 30 次）
3. 完成后解析 `pages[].blocks[]` → 写入 `paper_segments` 表
4. 前端通过 Tauri IPC 读取段落列表渲染

**错误处理**：
- 网络超时 → 3 次重试 + 指数退避
- API Key 无效 → 通知用户更新 Key
- 解析失败 → 标记文献为"提取失败"，允许手动重试

### 1.4 DeepSeek API 接入

使用 OpenAI 兼容的 Chat Completions 端点：

```
POST https://api.deepseek.com/v1/chat/completions
Authorization: Bearer <api_key>
Content-Type: application/json

{
  "model": "deepseek-chat",
  "messages": [
    {
      "role": "system",
      "content": "你是一位学术翻译专家。将以下英文段落翻译成中文，保持学术严谨性，术语准确。只返回译文，不加解释。"
    },
    {
      "role": "user",
      "content": "<段落的英文原文>"
    }
  ],
  "stream": true,
  "temperature": 0.1,
  "max_tokens": 4096
}
```

**流式响应（SSE）**：
```
data: {"id":"...","choices":[{"delta":{"content":"机器"},"index":0}]}
data: {"id":"...","choices":[{"delta":{"content":"学习"},"index":0}]}
...
data: [DONE]
```

**关键设计**：
- `stream: true` → 前端实时展示"逐字输出"效果；
- `temperature: 0.1` → 低随机性保证翻译一致性；
- 翻译结果写入 `translations` 表 → 同段再次请求直接读缓存。

### 1.5 本地数据库方案

| 方案                        | 优势                       | 劣势                         | 判定        |
| --------------------------- | -------------------------- | ---------------------------- | ----------- |
| **rusqlite**（Rust 直连）   | 零额外依赖、极快、SQL 全控制 | 需手写 SQL、无 ORM 抽象      | **✅ 推荐** |
| better-sqlite3（via Node）  | 成熟、同步 API 简单         | 需要 Node.js 桥接（Electron）| ❌（非 Electron） |
| sql.js（WASM，纯前端）      | 纯前端可运行                | 内存数据库（需手动同步磁盘）、大文件慢 | ❌           |
| Drizzle ORM                 | 类型安全、迁移友好          | 面向 Node.js 生态             | ❌（Rust 不适配） |

**推荐：rusqlite**

- Tauri Rust 后端直接编译链接 SQLite（嵌入 `libsqlite3-sys`），不依赖外部 DLL；
- `serde` + 手动 `FromRow` trait 做类型映射，简单可控；
- 所有数据库操作封装为 Tauri `#[command]`，前端通过 `invoke()` 调用；
- 用户数据完全本地存储，符合隐私优先的产品定位。

### 1.6 打包方案

- **工具**: Tauri Bundler（内置 `tauri-bundler`）
- **目标格式**: Windows `.exe`（NSIS 或 WiX 打包为免安装便携版）
- **配置要点**:
  ```toml
  # src-tauri/tauri.conf.json
  {
    "bundle": {
      "active": true,
      "targets": "nsis",
      "windows": {
        "nsis": {
          "installMode": "currentUser",
          "installerIcon": "icons/icon.ico"
        }
      }
    }
  }
  ```
- **体积控制**:
  - Rust 编译 `--release` + LTO + `strip = true`
  - 前端构建 `vite build --minify` + 资源 gzip 预压缩
  - PDF.js worker 使用官方 CDN 异步加载（不打包进 exe）或以 `assets` 外置
- 预期最终 `.exe` 体积：**12–18 MB**（含 Rust bin + Web 前端 + PDF.js worker）

---

## 第 2 章：本地数据库 Schema

```sql
-- ============================================
-- PaperArk 数据库 DDL
-- 引擎: SQLite 3
-- ============================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- --------------------------------------------
-- 2.1 全局配置
-- --------------------------------------------
CREATE TABLE config (
    key         TEXT PRIMARY KEY,           -- 配置键（如 "library_root", "mineru_api_key"）
    value       TEXT NOT NULL,              -- 配置值（加密存储敏感字段）
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 预置配置项
INSERT INTO config (key, value) VALUES ('library_root', '');
INSERT INTO config (key, value) VALUES ('mineru_api_key', '');
INSERT INTO config (key, value) VALUES ('deepseek_api_key', '');
INSERT INTO config (key, value) VALUES ('app_version', '0.1.0');

-- --------------------------------------------
-- 2.2 分类（无限层级，parent_id 自引用）
-- --------------------------------------------
CREATE TABLE collections (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id   INTEGER DEFAULT NULL,      -- NULL = 根级
    name        TEXT    NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (parent_id) REFERENCES collections(id) ON DELETE CASCADE
);

CREATE INDEX idx_collections_parent ON collections(parent_id);

-- --------------------------------------------
-- 2.3 文献
-- --------------------------------------------
CREATE TABLE papers (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    title           TEXT    NOT NULL DEFAULT '未命名文献',
    authors         TEXT    DEFAULT '',    -- 逗号分隔
    year            INTEGER DEFAULT NULL,
    journal         TEXT    DEFAULT '',
    doi             TEXT    DEFAULT '',
    abstract        TEXT    DEFAULT '',
    keywords        TEXT    DEFAULT '',    -- 逗号分隔
    file_path       TEXT    NOT NULL,     -- PDF 相对路径（相对于 library_root）
    file_size       INTEGER DEFAULT 0,    -- 字节
    extraction_status TEXT  NOT NULL DEFAULT 'pending'
                    CHECK (extraction_status IN ('pending','processing','done','failed')),
    collection_id   INTEGER DEFAULT NULL,
    created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at      TEXT    NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE SET NULL
);

CREATE INDEX idx_papers_collection ON papers(collection_id);
CREATE INDEX idx_papers_status     ON papers(extraction_status);
CREATE UNIQUE INDEX idx_papers_file_path ON papers(file_path);

-- --------------------------------------------
-- 2.4 MinerU 提取段落
-- --------------------------------------------
CREATE TABLE paper_segments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id    INTEGER NOT NULL,
    page_no     INTEGER NOT NULL,          -- 页码（从 1 开始）
    block_no    INTEGER NOT NULL,          -- 块序号（同页内排序）
    type        TEXT    NOT NULL DEFAULT 'text',  -- text | title | table | figure | equation
    level       INTEGER DEFAULT 0,         -- 标题层级（0=正文, 1=H1, 2=H2 ...）
    text        TEXT    NOT NULL,
    bbox_x0     REAL    NOT NULL,          -- 左上 X（MinerU 坐标系，pt）
    bbox_y0     REAL    NOT NULL,          -- 左上 Y
    bbox_x1     REAL    NOT NULL,          -- 右下 X
    bbox_y1     REAL    NOT NULL,          -- 右下 Y
    page_width  REAL    DEFAULT 595.2,     -- 页面宽度（pt）
    page_height REAL    DEFAULT 841.92,    -- 页面高度（pt）
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);

CREATE INDEX idx_segments_paper   ON paper_segments(paper_id);
CREATE INDEX idx_segments_page    ON paper_segments(paper_id, page_no);
CREATE INDEX idx_segments_order   ON paper_segments(paper_id, page_no, block_no);

-- --------------------------------------------
-- 2.5 翻译缓存
-- --------------------------------------------
CREATE TABLE translations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    segment_id  INTEGER NOT NULL UNIQUE,   -- 一个段落只有一条翻译缓存
    source_text TEXT    NOT NULL,          -- 翻译时的原文（检测变化用）
    target_text TEXT    NOT NULL,          -- 中文译文
    model       TEXT    NOT NULL DEFAULT 'deepseek-chat',
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (segment_id) REFERENCES paper_segments(id) ON DELETE CASCADE
);

CREATE INDEX idx_translations_segment ON translations(segment_id);

-- --------------------------------------------
-- 2.6 用户笔记
-- --------------------------------------------
CREATE TABLE notes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    paper_id    INTEGER NOT NULL,
    content     TEXT    NOT NULL DEFAULT '',  -- Markdown 格式
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
);

CREATE INDEX idx_notes_paper ON notes(paper_id);
```

---

## 第 3 章：项目与文献库目录结构

### 3.1 代码工程目录

```
PaperArk/
├── docs/
│   └── tech-proposal.md          # 本方案文档
├── src/                          # 前端源码 (React + TypeScript)
│   ├── main.tsx                  # React 入口
│   ├── App.tsx                   # 路由 & 全局布局
│   ├── components/
│   │   ├── layout/
│   │   │   ├── LeftSidebar.tsx   # 分类目录树
│   │   │   ├── MiddlePanel.tsx   # 文献列表表格
│   │   │   ├── RightPanel.tsx    # 文献详情/笔记
│   │   │   └── StatusBar.tsx     # 底部状态栏
│   │   ├── reader/
│   │   │   ├── ReaderView.tsx    # 阅读视图（双栏容器）
│   │   │   ├── PdfViewer.tsx     # PDF.js 渲染 + 高亮
│   │   │   └── SegmentPanel.tsx  # MinerU 提取全文面板
│   │   ├── dialogs/
│   │   │   ├── WelcomeDialog.tsx # 首次启动引导
│   │   │   ├── ImportDialog.tsx  # PDF 导入进度
│   │   │   └── SettingsDialog.tsx# 设置页
│   │   └── common/
│   │       ├── CollectionTree.tsx
│   │       └── PaperTable.tsx
│   ├── hooks/
│   │   ├── useCollections.ts     # 分类 CRUD
│   │   ├── usePapers.ts          # 文献 CRUD + 导入
│   │   ├── useSegments.ts        # 段落查询
│   │   └── useTranslation.ts     # 翻译 + 缓存
│   ├── services/
│   │   ├── db.ts                 # Tauri invoke 封装（数据库）
│   │   ├── mineru.ts             # MinerU API 调用
│   │   └── deepseek.ts           # DeepSeek 流式翻译
│   ├── types/
│   │   └── index.ts              # 全局 TypeScript 类型定义
│   └── styles/
│       └── global.css
├── src-tauri/                    # Tauri Rust 后端
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/
│   │   └── default.json
│   ├── icons/
│   ├── src/
│   │   ├── main.rs               # Tauri 入口
│   │   ├── lib.rs                # 命令注册
│   │   ├── db/
│   │   │   ├── mod.rs            # 数据库初始化 + 迁移
│   │   │   ├── config.rs         # Config CRUD
│   │   │   ├── collections.rs    # Collections CRUD
│   │   │   ├── papers.rs         # Papers CRUD
│   │   │   ├── segments.rs       # Segments 批量写入 & 查询
│   │   │   ├── translations.rs   # 翻译缓存 CRUD
│   │   │   └── notes.rs          # Notes CRUD
│   │   ├── services/
│   │   │   ├── mod.rs
│   │   │   ├── mineru.rs         # MinerU HTTP client + 轮询
│   │   │   ├── deepseek.rs       # DeepSeek SSE 流式 client
│   │   │   └── crypto.rs         # API Key 加解密工具
│   │   └── commands/
│   │       ├── config_cmd.rs     # 配置读写 Tauri 命令
│   │       ├── paper_cmd.rs      # 文献导入/列表/搜索 Tauri 命令
│   │       ├── segment_cmd.rs    # 段落查询+联动 Tauri 命令
│   │       └── translate_cmd.rs  # 翻译请求 Tauri 命令
│   └── build.rs
├── package.json
├── vite.config.ts
├── tsconfig.json
└── index.html
```

### 3.2 用户文献库磁盘结构

用户首次启动时选择一个文件夹（如 `D:\PaperArkLibrary`），目录结构如下：

```
D:\PaperArkLibrary\                    # 文献库根目录
├── PaperArk.db                        # SQLite 数据库（主数据文件）
├── papers\                            # PDF 原文件
│   ├── {uuid1}.pdf
│   ├── {uuid2}.pdf
│   └── ...
├── extractions\                       # MinerU 提取缓存（JSON 原始响应）
│   ├── {uuid1}.json
│   ├── {uuid2}.json
│   └── ...
└── .paperark_config.json              # 库级元数据（版本号等）
```

**设计考量**：
- PDF 文件名使用 UUID 以避免冲突和文件名编码问题；
- MinerU 原始 JSON 落盘，可避免重复提取、支持后续重解析；
- SQLite 文件直接放在库根目录，方便备份（复制整个文件夹即可）；
- 所有路径在 `papers.file_path` 中存储为相对路径（相对库根目录），支持整个库目录迁移。

---

## 第 4 章：核心模块接口设计

```typescript
// ============================================
// 4.0 基础类型
// ============================================

type ExtractionStatus = 'pending' | 'processing' | 'done' | 'failed';

interface Collection {
  id: number;
  parent_id: number | null;
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  children?: Collection[];  // 前端构建树用
}

interface Paper {
  id: number;
  title: string;
  authors: string;
  year: number | null;
  journal: string;
  doi: string;
  abstract: string;
  keywords: string;
  file_path: string;
  file_size: number;
  extraction_status: ExtractionStatus;
  collection_id: number | null;
  created_at: string;
  updated_at: string;
}

interface PaperSegment {
  id: number;
  paper_id: number;
  page_no: number;
  block_no: number;
  type: 'text' | 'title' | 'table' | 'figure' | 'equation';
  level: number;
  text: string;
  bbox_x0: number;
  bbox_y0: number;
  bbox_x1: number;
  bbox_y1: number;
  page_width: number;
  page_height: number;
}

interface Translation {
  id: number;
  segment_id: number;
  source_text: string;
  target_text: string;
  model: string;
  created_at: string;
}

interface Note {
  id: number;
  paper_id: number;
  content: string;  // Markdown
  created_at: string;
  updated_at: string;
}

// ============================================
// 4.1 MinerUService（Rust 侧实现，前端通过 Tauri invoke 调用）
// ============================================

// Tauri Command:
//   submit_pdf_for_extraction(pdf_path: String) -> Result<String, String>
//   返回 task_id，后台开始轮询
//
//   get_extraction_status(task_id: String) -> Result<ExtractionJob, String>
//   查询提取进度
//
//   get_paper_segments(paper_id: i64) -> Result<Vec<PaperSegment>, String>
//   获取已完成提取的段落列表

interface ExtractionJob {
  task_id: string;
  status: 'uploading' | 'processing' | 'done' | 'failed';
  progress: number;        // 0–100
  error_message?: string;
  paper_id: number;
}

// ============================================
// 4.2 DeepSeekService
// ============================================

// Tauri Command:
//   translate_segment(segment_id: i64) -> Result<(), String>
//   通过 Tauri Event 向前端推送流式文本:
//     event: "translation-chunk"
//     payload: { segment_id: number, chunk: string }

// 前端通过 Tauri listen 接收流式输出
interface TranslationChunkEvent {
  segment_id: number;
  chunk: string;           // 增量文本，最后一条 payload: { done: true }
  done: boolean;
  error?: string;
}

// ============================================
// 4.3 PDFViewerBridge（纯前端，无需 Tauri IPC）
// ============================================

interface PDFViewerBridge {
  /** 加载指定 PDF 文件 */
  loadDocument(filePath: string): Promise<void>;
  
  /** 滚动到指定页面并高亮段落区域 */
  scrollToSegment(segment: PaperSegment): void;
  
  /** 清除当前高亮 */
  clearHighlight(): void;
  
  /** 获取当前页码和缩放 */
  getViewState(): { pageNumber: number; scale: number };
  
  /** 释放资源 */
  destroy(): void;
}

// ============================================
// 4.4 CollectionService（Tauri Commands）
// ============================================

// list_collections() -> Result<Vec<Collection>, String>
// create_collection(name: String, parent_id: Option<i64>) -> Result<Collection, String>
// update_collection(id: i64, name: String) -> Result<(), String>
// delete_collection(id: i64) -> Result<(), String>
// move_collection(id: i64, new_parent_id: Option<i64>) -> Result<(), String>

// ============================================
// 4.5 PaperService（Tauri Commands）
// ============================================

// import_papers(file_paths: Vec<String>) -> Result<Vec<Paper>, String>
//   1. 复制 PDF 到 library_root/papers/{uuid}.pdf
//   2. 从文件名/PDF 元数据解析 title, authors 等
//   3. 写入 papers 表
//   4. 返回新 Paper 列表
//   5. 后台触发 MinerU 提取
//
// list_papers(collection_id: Option<i64>, search: Option<String>,
//             sort_by: Option<String>, sort_dir: Option<String>)
//             -> Result<Vec<Paper>, String>
//
// get_paper(id: i64) -> Result<Paper, String>
// update_paper(id: i64, fields: PaperUpdate) -> Result<(), String>
// delete_paper(id: i64) -> Result<(), String>
// move_paper(id: i64, collection_id: Option<i64>) -> Result<(), String>
```

---

## 第 5 章：段落联动技术方案详解（核心难点）

### 5.1 MinerU bbox 坐标系

MinerU 返回的 `bbox` 格式为 `[x0, y0, x1, y1]`，坐标原点为 **页面左上角**：

```
(0,0) ─────────────────────→ X (宽度方向)
  │
  │    ┌──────────────────┐
  │    │  bbox(x0,y0)     │
  │    │      段落文本区域 │
  │    │         (x1,y1)  │
  │    └──────────────────┘
  ↓
  Y (高度方向)
```

- 坐标系单位：**point（pt）**，1 pt = 1/72 inch
- A4 页面标准尺寸：**595.2 × 841.92 pt**

### 5.2 PDF.js 坐标系统

PDF.js 渲染后有两个相关坐标系：

**a) PDF 内部坐标系**（`getTextContent()` 返回的坐标）：
- 原点为页面 **左下角**（PDF 规范）
- Y 轴向上
- 单位：point

**b) Canvas 渲染坐标系**（`render()` 绘制到的 canvas）：
- 原点为 **左上角**（与 DOM/Canvas 规范一致）
- Y 轴向下
- 单位：CSS pixel（= point × CSS 缩放比）

**c) `TextLayer` 坐标系**（`pdfjs-dist` 内置文本层）：
- 原点为页面容器 **左上角**
- 单位：CSS pixel（已根据 `viewport.transform` 换算）
- 每个 text item 的 `transform` 数组 `[a, b, c, d, e, f]`，其中 `(e, f)` 是左下角位置（需转为左上角）

### 5.3 坐标系换算公式

```
设:
  mineru_bbox = [mx0, my0, mx1, my1]     (pt, 左上角原点)
  page_height = 841.92                    (pt)
  viewport_scale = 1.5                    (CSS pixel / pt，即缩放比)
  device_pixel_ratio = window.devicePixelRatio

步骤 1: 将 MinerU Y 坐标从"左上角原点"转为"左下角原点"
  pdf_y0 = page_height - my1   // MinerU 顶部 → PDF 底部
  pdf_y1 = page_height - my0   // MinerU 底部 → PDF 顶部

步骤 2: 转为 Canvas / DOM 坐标（缩放后）
  canvas_x = mx0 * viewport_scale * device_pixel_ratio
  canvas_y = pdf_y0 * viewport_scale * device_pixel_ratio
  canvas_w = (mx1 - mx0) * viewport_scale * device_pixel_ratio
  canvas_h = (my1 - my0) * viewport_scale * device_pixel_ratio

步骤 3: 对于 TextLayer 定位（已自动处理 Y 翻转 + 缩放）
  text_layer_y = my0 * viewport_scale     // TextLayer 已是左上角原点
  text_layer_h = (my1 - my0) * viewport_scale
```

### 5.4 高亮实现方案对比

| 方案               | 原理                                     | 优点                       | 缺点                           | 判定        |
| ------------------ | ---------------------------------------- | -------------------------- | ------------------------------ | ----------- |
| **Canvas 覆盖层**  | 在 PDF canvas 上方覆盖透明 canvas        | 高亮位置精确、不干扰文本层 | 需手动同步滚动/缩放、实现复杂 | **✅ 推荐** |
| TextLayer 注入     | 修改 PDF.js 内置 TextLayer 的 span 样式  | 实现简单                   | 文本匹配不准（换行/连字符）、受字体影响 | ❌           |
| CSS overlay div    | 在文本上方放置半透明 div                 | 灵活                       | 需精确计算位置、滚动时易偏移     | ❌           |

**推荐方案：Canvas 覆盖层**

实现步骤：
1. PDF.js 渲染页面到主 `<canvas>`；
2. 在同位置叠加一个透明 `<canvas id="highlight-canvas">`；
3. 当右侧段落被点击时，将 MinerU bbox 换算为 highlight-canvas 坐标；
4. 使用 `ctx.fillStyle = 'rgba(255, 200, 0, 0.35)'` + `ctx.fillRect(x, y, w, h)` 绘制高亮色块；
5. 缩放/滚动时重新绘制（监听 `pageChanging` / `scaleChanging` 事件）；
6. 切换段落时先 `ctx.clearRect()` 再绘制新高亮。

### 5.5 完整数据流

```
┌─ 右侧面板 (SegmentPanel.tsx) ──────────────────────────┐
│                                                         │
│  用户点击段落 <div data-segment-id="42">                 │
│       │                                                 │
│       ▼                                                 │
│  onSegmentClick(segment: PaperSegment)                  │
│       │                                                 │
│       ├─→ 1. 更新 UI 状态（高亮当前段落行）              │
│       │                                                 │
│       └─→ 2. 调用 PdfViewerBridge.scrollToSegment()     │
│                │                                        │
└────────────────┼────────────────────────────────────────┘
                 │
                 ▼ (纯前端调用，无需 IPC)
┌─ 左侧面板 (PdfViewer.tsx) ──────────────────────────────┐
│                                                         │
│  scrollToSegment(segment: PaperSegment) {               │
│                                                         │
│    // 步骤 A: 滚动到目标页                               │
│    const pageView = pdfViewer.getPageView(              │
│      segment.page_no - 1  // 0-indexed                  │
│    );                                                   │
│    pdfViewer.currentPageNumber = segment.page_no;       │
│                                                         │
│    // 步骤 B: 等待页面渲染完成                           │
│    pageView.draw().then(() => {                         │
│                                                         │
│      // 步骤 C: 坐标换算                                │
│      const viewport = pageView.viewport;                │
│      const scale = viewport.scale;                      │
│                                                        │
│      const x  = segment.bbox_x0 * scale;                │
│      const y  = segment.bbox_y0 * scale;  // 左上角原点  │
│      const w  = (segment.bbox_x1 - segment.bbox_x0)     │
│                 * scale;                                │
│      const h  = (segment.bbox_y1 - segment.bbox_y0)     │
│                 * scale;                                │
│                                                        │
│      // 步骤 D: 绘制高亮                                │
│      const hCanvas = highlightCanvasRef.current;        │
│      const ctx = hCanvas.getContext('2d');              │
│      ctx.clearRect(0, 0, hCanvas.width, hCanvas.height);│
│      ctx.fillStyle = 'rgba(255, 200, 50, 0.35)';        │
│      ctx.fillRect(x, y, w, h);                          │
│    });                                                  │
│  }                                                      │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

### 5.6 技术可行性结论

PDF.js 的 `getViewer()` 和 `PDFPageView` 均暴露了完整的页面坐标信息。MinerU API 返回的 bbox 遵循标准 PDF 坐标约定。两者的换算路径清晰可靠，**段落联动的技术可行性已得到充分验证**，不存在阻塞性风险。主要实现工作量在于：
- 高亮 Canvas 与 PDF Canvas 的滚动/缩放同步（约 2 天）；
- 多页切换时的高亮生命周期管理（约 1 天）。

---

## 第 6 章：API Key 管理与安全存储

### 6.1 存储位置与加密方案

```
┌─────────────────────────────────────────────────────────┐
│                    安全存储架构                           │
├─────────────────────────────────────────────────────────┤
│                                                         │
│  用户输入的 API Key                                     │
│       │                                                 │
│       ▼                                                 │
│  使用 AES-256-GCM 加密                                  │
│  加密密钥 = PBKDF2( machine_id + salt, 10000 iter )     │
│       │                                                 │
│       ▼                                                 │
│  密文 + nonce + salt 存入 SQLite config 表               │
│  key: "mineru_api_key_enc"                              │
│  value: "<base64_nonce>.<base64_ciphertext>"            │
│                                                         │
│  注意：此为"可逆混淆"，非军工级安全。                      │
│  安全性依赖：攻击者无法同时获取 .db + 机器指纹。           │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

**加密实现要点**（Rust 侧 `crypto.rs`）：

```rust
use aes_gcm::{Aes256Gcm, Key, Nonce};
use aes_gcm::aead::{Aead, KeyInit};
use ring::pbkdf2;

// 1. 从机器信息派生 AES 密钥（不依赖 TPM/HSM）
fn derive_key(salt: &[u8]) -> [u8; 32] {
    let machine_fingerprint = format!(
        "{}-{}",
        sysinfo::System::host_name().unwrap_or_default(),
        sysinfo::System::cpu_brand().unwrap_or_default()
    );
    let mut key = [0u8; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        std::num::NonZeroU32::new(10000).unwrap(),
        salt,
        machine_fingerprint.as_bytes(),
        &mut key,
    );
    key
}

// 2. 加密
fn encrypt(plaintext: &str) -> Result<String, String> {
    let salt: [u8; 16] = rand::random();
    let key = Key::<Aes256Gcm>::from(derive_key(&salt));
    let cipher = Aes256Gcm::new(&key);
    let nonce = Nonce::from_slice(&rand::random::<[u8; 12]>());
    let ciphertext = cipher.encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| e.to_string())?;
    // 返回: base64(salt).base64(nonce).base64(ciphertext)
    Ok(format!("{}.{}.{}",
        base64_encode(&salt),
        base64_encode(nonce.as_slice()),
        base64_encode(&ciphertext)))
}

// 3. 解密
fn decrypt(encoded: &str) -> Result<String, String> { /* 逆操作 */ }
```

### 6.2 引导页输入 Key 流程

```
用户首次启动
    │
    ▼
WelcomeDialog 弹出
    ├─ 选择文献库根目录（文件夹选择器）
    ├─ 输入 MinerU API Key（密码框，可跳过）
    ├─ 输入 DeepSeek API Key（密码框，可跳过）
    └─ 点击「开始使用」
            │
            ▼
    1. 创建库目录结构（papers/, extractions/）
    2. 初始化 SQLite 数据库（执行 DDL）
    3. 加密并写入 API Key 到 config 表
    4. 写入 library_root 到 config 表
    5. 写入标记 config(key='first_run_completed', value='true')
    6. 关闭 WelcomeDialog → 显示三栏主界面
```

### 6.3 设置页面入口

- 主界面菜单栏 `文件 → 设置` 或右键状态栏齿轮图标；
- 显示当前 Key 的前 4 位 + `****`（遮罩显示）；
- 提供修改 / 删除 Key 的输入框；
- 修改后实时加密写入，无需重启应用；
- 提供「测试连接」按钮，调用 API 验证 Key 有效性。

### 6.4 鉴权失败统一错误处理

```
API 调用返回 401
    │
    ▼
1. 前端收到统一错误类型: { code: "AUTH_FAILED", service: "mineru" | "deepseek" }
2. 在对应 UI 区域显示红色 banner:
   "⚠️ MinerU API Key 无效或已过期，请在设置中更新。[打开设置]"
3. 后台自动暂停该服务的所有排队请求
4. 用户更新 Key 后，恢复请求队列
```

---

## 第 7 章：MVP 三阶段开发计划

### M1：可运行骨架

| 项目       | 内容                                                         |
| ---------- | ------------------------------------------------------------ |
| **功能边界** | 首次启动引导（目录选择 + Key 输入）；三栏主界面；分类目录树（无限层级、右键菜单）；文献列表表格（字段展示、拖拽移动分类）；文献详情面板（只读字段展示）；SQLite 数据库初始化 |
| **产出物**  | 双击可启动的 .exe，能完成：创建库 → 新建分类 → 导入 PDF → 列表浏览 |
| **预计工时** | 10–14 天                                                    |
| **技术风险** | Tauri 环境搭建（Rust 工具链 + WebView2 兼容性）；Windows 文件选择器 dialog 的 Tauri API 适配；拖拽交互在 WebView 中的实现 |
| **验收标准** | 1. 首次启动弹出引导对话框<br>2. 选择目录后正确创建库结构<br>3. 分类树支持 3 层以上嵌套<br>4. 右键新建/重命名/删除分类<br>5. 导入 PDF 后列表显示文献<br>6. 详情面板显示元数据<br>7. 重启后数据和配置不丢失<br>8. 基础 .exe ≤ 10 MB |

### M2：核心阅读

| 项目       | 内容                                                         |
| ---------- | ------------------------------------------------------------ |
| **功能边界** | PDF.js 集成 + 阅读视图（新窗口）；PDF 基础浏览（缩放、翻页、搜索）；MinerU API 接入 + 后台异步提取；提取状态流转（pending→processing→done/failed）；右侧全文面板（段落/章节分块展示）；段落点击 → PDF 高亮联动；提取进度 UI |
| **产出物**  | 可双击文献打开阅读视图，左 PDF 右提取全文，点击段落高亮 PDF   |
| **预计工时** | 14–18 天                                                    |
| **技术风险** | **段落联动**（坐标换算准确性需逐页验证）；MinerU API 稳定性（需充分测试错误处理）；大 PDF（>50MB）渲染性能；WebView2 中新窗口管理 |
| **验收标准** | 1. 双击文献打开阅读视图<br>2. PDF 渲染清晰、缩放/翻页流畅<br>3. MinerU 提取成功率 ≥ 90%（正常 PDF）<br>4. 提取完成后右侧面板展示全文<br>5. 点击段落 → 左侧 PDF 定位到对应页并高亮<br>6. 高亮区域与实际文字位置偏差 ≤ 1 行<br>7. 提取失败时显示友好错误信息 |

### M3：AI 翻译与收尾

| 项目       | 内容                                                         |
| ---------- | ------------------------------------------------------------ |
| **功能边界** | DeepSeek 流式翻译（SSE）；翻译结果缓存；右键菜单集成（翻译/复制/重译）；设置页面（Key 管理 + 库切换）；翻译失败重试；笔记编辑（Markdown）；打包免安装 exe（NSIS 便携版）；图标 + 应用签名 |
| **产出物**  | 功能完整的 PaperArk v1.0 便携 exe（12–18 MB）                |
| **预计工时** | 10–14 天                                                    |
| **技术风险** | DeepSeek API 流式解析的稳定性；SSE 在 Tauri 事件系统中的适配；Markdown 编辑器集成；打包 NSIS 配置调优 |
| **验收标准** | 1. 右键段落 → 翻译 → 流式展示译文<br>2. 译文自动缓存，再次点击秒加载<br>3. 翻译失败有重试按钮<br>4. 设置页可修改/清除 API Key<br>5. 笔记可编辑保存（Markdown）<br>6. 最终 exe ≤ 20 MB<br>7. exe 可在无开发环境的 Windows 10/11 上直接运行 |

### 里程碑总览

```
M1 (第 1–2 周)         M2 (第 3–4 周)         M3 (第 5–6 周)
    │                       │                       │
    ▼                       ▼                       ▼
┌─────────┐           ┌─────────┐           ┌─────────┐
│ 可运行   │  ──────→ │ 核心阅读 │  ──────→ │ AI+打包  │
│ 骨架     │           │ 能力     │           │ 收尾     │
└─────────┘           └─────────┘           └─────────┘
    │                       │                       │
    ▼                       ▼                       ▼
 三栏布局                PDF+联动                 流式翻译
 分类树                  MinerU                   缓存系统
 文献列表                段落高亮                  设置页
 SQLite                 阅读视图                  便携exe
 基础导入                提取状态                  最终测试
```

---

## 附录 A：关键技术依赖版本（计划）

| 组件              | 版本         | 用途             |
| ----------------- | ------------ | ---------------- |
| Rust              | 1.80+        | Tauri 后端       |
| Tauri             | 2.x          | 桌面框架         |
| React             | 18.x         | 前端 UI          |
| TypeScript        | 5.x          | 前端类型系统     |
| Vite              | 5.x          | 前端构建         |
| pdfjs-dist        | 4.x          | PDF 渲染         |
| rusqlite          | 0.31+        | SQLite 绑定      |
| reqwest           | 0.12+        | HTTP 客户端      |
| serde / serde_json| 1.x          | 序列化           |
| aes-gcm           | 0.10+        | 加密             |
| tokio             | 1.x          | 异步运行时       |
| @tauri-apps/api   | 2.x          | 前端 Tauri 绑定  |

---

> **本篇完。请逐章审阅后告知：**
> 1. 技术选型方向是否认可（尤其是 Tauri + PDF.js 的组合）？
> 2. 第 5 章段落联动的 Canvas 覆盖层方案是否可接受？
> 3. MVP 三阶段的范围划分是否合理？
>
> 确认后，从 M1 开始逐阶段实现。
