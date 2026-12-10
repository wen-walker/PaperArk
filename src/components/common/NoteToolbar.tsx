import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { open as openUrl } from "@tauri-apps/plugin-shell";
import { applyUndoableEdit, insertMD, stripHeading } from "./noteEditing";

// ── MD toolbar shared helpers ──

const HEADINGS = [
  { label: "正文", prefix: "" },
  { label: "H1", prefix: "# " },
  { label: "H2", prefix: "## " },
  { label: "H3", prefix: "### " },
  { label: "H4", prefix: "#### " },
  { label: "H5", prefix: "##### " },
  { label: "H6", prefix: "###### " },
];

const INLINE_TOOLS = [
  { label: "B", prefix: "**", suffix: "**", title: "粗体" },
  { label: "I", prefix: "_", suffix: "_", title: "斜体" },
  { label: "S", prefix: "~~", suffix: "~~", title: "删除线" },
  { label: "</>", prefix: "`", suffix: "`", title: "行内代码" },
];

const BLOCK_TOOLS = [
  { label: "•", prefix: "- ", title: "无序列表" },
  { label: "①", prefix: "1. ", title: "有序列表" },
  { label: "☑", prefix: "- [ ] ", title: "任务列表" },
  { label: "❝", prefix: "> ", title: "引用" },
];

const INLINE_TOOLS2 = [
  { label: "🔗", prefix: "[", suffix: "](url)", title: "链接" },
  { label: "▤", prefix: "```\n", suffix: "\n```", title: "代码块" },
];

export function NoteToolbar({ textareaRef }: { textareaRef: React.RefObject<HTMLTextAreaElement | null> }) {
  return (
    <div className="note-toolbar">
      <select className="note-tool-select" defaultValue="" onChange={(e) => {
        const ta = textareaRef.current;
        if (!ta) return;
        const prefix = e.target.value;
        if (prefix === "") {
          const start = ta.selectionStart;
          const lineStart = ta.value.lastIndexOf("\n", start - 1) + 1;
          const lineEnd = ta.value.indexOf("\n", start);
          const line = ta.value.substring(lineStart, lineEnd === -1 ? undefined : lineEnd);
          const stripped = stripHeading(line);
          const newText = ta.value.substring(0, lineStart) + stripped + (lineEnd === -1 ? "" : ta.value.substring(lineEnd));
          applyUndoableEdit(ta, newText, lineStart);
        } else {
          insertMD(ta, prefix, "", true);
        }
        e.target.value = "";
      }}>
        {HEADINGS.map((h) => <option key={h.label} value={h.prefix}>{h.label}</option>)}
      </select>
      <span className="note-tool-sep" />
      {INLINE_TOOLS.map((t) => (
        <button key={t.label} className="note-tool-btn" title={t.title} aria-label={t.title} onMouseDown={(e) => { e.preventDefault(); insertMD(textareaRef.current!, t.prefix, t.suffix, false); }}>{t.label}</button>
      ))}
      {BLOCK_TOOLS.map((t) => (
        <button key={t.label} className="note-tool-btn" title={t.title} aria-label={t.title} onMouseDown={(e) => { e.preventDefault(); insertMD(textareaRef.current!, t.prefix, "", true); }}>{t.label}</button>
      ))}
      {INLINE_TOOLS2.map((t) => (
        <button key={t.label} className="note-tool-btn" title={t.title} aria-label={t.title} onMouseDown={(e) => { e.preventDefault(); insertMD(textareaRef.current!, t.prefix, t.suffix, false); }}>{t.label}</button>
      ))}
    </div>
  );
}

/** Renders markdown content safely. */
export function NotePreview({ content }: { content: string }) {
  if (!content.trim()) return <span className="note-md-empty">实时预览</span>;
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ href, children, ...props }) => (
          <a
            {...props}
            href={href}
            title={href}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (!href) return;
              try {
                const url = new URL(/^www\./i.test(href) ? `https://${href}` : href);
                if (!["http:", "https:", "mailto:"].includes(url.protocol)) return;
                void openUrl(url.toString()).catch(() => {});
              } catch {
                // Relative and malformed links are not allowed to navigate the app WebView.
              }
            }}
          >
            {children}
          </a>
        ),
      }}
    >
      {content}
    </ReactMarkdown>
  );
}
