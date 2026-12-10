import type { KeyboardEvent } from "react";

/** Apply a textarea edit while keeping it in the native undo/redo history. */
export function applyUndoableEdit(
  textarea: HTMLTextAreaElement,
  newText: string,
  cursor: number,
  selectionEnd = cursor,
) {
  const oldText = textarea.value;
  let prefixLength = 0;
  while (
    prefixLength < oldText.length
    && prefixLength < newText.length
    && oldText[prefixLength] === newText[prefixLength]
  ) prefixLength += 1;

  let suffixLength = 0;
  while (
    suffixLength < oldText.length - prefixLength
    && suffixLength < newText.length - prefixLength
    && oldText[oldText.length - 1 - suffixLength] === newText[newText.length - 1 - suffixLength]
  ) suffixLength += 1;

  const replacementEnd = oldText.length - suffixLength;
  const replacement = newText.slice(prefixLength, newText.length - suffixLength);
  textarea.focus();
  textarea.setSelectionRange(prefixLength, replacementEnd);
  const recordedInHistory = document.execCommand("insertText", false, replacement);

  if (!recordedInHistory) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(textarea, newText);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }
  textarea.setSelectionRange(cursor, selectionEnd);
}

export function insertMD(textarea: HTMLTextAreaElement, prefix: string, suffix: string, block: boolean) {
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const selection = textarea.value.substring(start, end);
  let newText: string;
  let cursor: number;

  if (block) {
    const lineStart = textarea.value.lastIndexOf("\n", start - 1) + 1;
    const effectiveEnd = end > start && textarea.value[end - 1] === "\n" ? end - 1 : end;
    const nextBreak = textarea.value.indexOf("\n", effectiveEnd);
    const lineEnd = nextBreak === -1 ? textarea.value.length : nextBreak;
    const lines = textarea.value.slice(lineStart, lineEnd).split("\n");
    const isOrdered = prefix === "1. ";
    const nonEmptyLines = lines.filter(Boolean);
    const allPrefixed = nonEmptyLines.length > 0 && nonEmptyLines.every((line) => (
      isOrdered ? /^\s*\d+[.)]\s+/.test(line) : line.startsWith(prefix)
    ));
    const replacement = allPrefixed
      ? lines.map((line) => (
        isOrdered ? line.replace(/^(\s*)\d+[.)]\s+/, "$1") : line.replace(prefix, "")
      )).join("\n")
      : lines.map((line, index) => (
        isOrdered ? `${index + 1}. ${line}` : `${prefix}${line}`
      )).join("\n");
    newText = textarea.value.slice(0, lineStart) + replacement + textarea.value.slice(lineEnd);
    cursor = lineStart + replacement.length;
    applyUndoableEdit(textarea, newText, lineStart, cursor);
    return;
  }

  if (suffix) {
    if (selection.length > 0) {
      if (selection.startsWith(prefix) && selection.endsWith(suffix) && selection.length > prefix.length + suffix.length) {
        newText = textarea.value.slice(0, start) + selection.slice(prefix.length, -suffix.length) + textarea.value.slice(end);
        cursor = start + selection.length - prefix.length - suffix.length;
      } else {
        newText = textarea.value.slice(0, start) + prefix + selection + suffix + textarea.value.slice(end);
        cursor = start + prefix.length + selection.length + suffix.length;
      }
    } else {
      newText = textarea.value.slice(0, start) + prefix + suffix + textarea.value.slice(end);
      cursor = start + prefix.length;
    }
  } else {
    newText = textarea.value.slice(0, start) + prefix + selection + textarea.value.slice(end);
    cursor = start + prefix.length + selection.length;
  }
  applyUndoableEdit(textarea, newText, cursor);
}

export function stripHeading(line: string): string {
  return line.replace(/^#{1,6}\s*/, "");
}

const LIST_ITEM_RE = /^(\s*)(?:(\d+)([.)])|([-+*]))\s+(?:\[([ xX])\]\s+)?(.*)$/;

/** Markdown-aware Enter/Tab behavior shared by both note editors. */
export function handleNoteKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.nativeEvent.isComposing) return;
  const textarea = event.currentTarget;
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const lineStart = textarea.value.lastIndexOf("\n", start - 1) + 1;
  const lineEndIndex = textarea.value.indexOf("\n", start);
  const lineEnd = lineEndIndex === -1 ? textarea.value.length : lineEndIndex;
  const match = textarea.value.slice(lineStart, lineEnd).match(LIST_ITEM_RE);

  if (event.key === "Enter" && start === end && match) {
    event.preventDefault();
    const [, indent, number, delimiter, bullet, taskState, body] = match;
    if (!body.trim()) {
      const newText = textarea.value.slice(0, lineStart) + indent + textarea.value.slice(lineEnd);
      applyUndoableEdit(textarea, newText, lineStart + indent.length);
      return;
    }
    const marker = number ? `${Number(number) + 1}${delimiter}` : bullet;
    const task = taskState === undefined ? "" : "[ ] ";
    const continuation = `\n${indent}${marker} ${task}`;
    const newText = textarea.value.slice(0, start) + continuation + textarea.value.slice(end);
    applyUndoableEdit(textarea, newText, start + continuation.length);
    return;
  }

  if (event.key === "Tab") {
    event.preventDefault();
    const selectionLineEndIndex = textarea.value.indexOf("\n", end);
    const selectionLineEnd = selectionLineEndIndex === -1 ? textarea.value.length : selectionLineEndIndex;
    const selectedBlock = textarea.value.slice(lineStart, selectionLineEnd);
    const replacement = selectedBlock.split("\n").map((line) => (
      event.shiftKey ? line.replace(/^ {1,2}/, "") : `  ${line}`
    )).join("\n");
    const newText = textarea.value.slice(0, lineStart) + replacement + textarea.value.slice(selectionLineEnd);
    const lengthDelta = replacement.length - selectedBlock.length;
    const nextStart = Math.max(lineStart, start + (event.shiftKey ? -Math.min(2, start - lineStart) : 2));
    applyUndoableEdit(textarea, newText, nextStart, end + lengthDelta);
  }
}
