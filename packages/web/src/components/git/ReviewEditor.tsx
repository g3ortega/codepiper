import "@/lib/monacoSetup";
import * as monaco from "monaco-editor/editor";
import { useEffect, useRef, useState } from "react";
import { useTheme } from "@/contexts/ThemeContext";
import type { DiffViewerProps } from "./DiffViewer";
import type { FileDiff } from "./reviewData";

const EXT_TO_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  json: "json",
  md: "markdown",
  css: "css",
  scss: "scss",
  html: "html",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  py: "python",
  rs: "rust",
  go: "go",
  rb: "ruby",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  sql: "sql",
  graphql: "graphql",
  svg: "xml",
};

function detectLanguage(filePath: string): string {
  const ext = filePath.split(".").pop()?.toLowerCase() || "";
  return EXT_TO_LANG[ext] || "plaintext";
}

export default function ReviewEditor({
  path,
  diff,
  inline,
  notes,
  onNote,
}: DiffViewerProps & { diff: Extract<FileDiff, { kind: "text" }> }) {
  const { theme } = useTheme();
  const host = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<monaco.editor.IStandaloneDiffEditor>();
  const noteHandler = useRef(onNote);
  noteHandler.current = onNote;

  useEffect(() => {
    if (!host.current) return;
    const instance = monaco.editor.createDiffEditor(host.current, {
      automaticLayout: true,
      readOnly: true,
      useInlineViewWhenSpaceIsLimited: false,
      renderMarginRevertIcon: false,
      renderGutterMenu: false,
      ignoreTrimWhitespace: false,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 13,
      lineNumbers: "on",
      lineNumbersMinChars: 3,
      folding: true,
      wordWrap: "on",
      diffWordWrap: "on",
      contextmenu: false,
      hideUnchangedRegions: { enabled: true },
      scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
    });
    const language = detectLanguage(path);
    const original = monaco.editor.createModel(diff.old, language);
    const modified = monaco.editor.createModel(diff.new, language);
    instance.setModel({ original, modified });
    setEditor(instance);
    for (const side of ["old", "new"] as const) {
      const pane = side === "old" ? instance.getOriginalEditor() : instance.getModifiedEditor();
      const annotate = (start: number, end: number) => {
        const last = diff.lines[side];
        if (start <= last) noteHandler.current({ side, start, end: Math.min(end, last) });
      };
      pane.onMouseUp(({ target, event }) => {
        if (
          event.leftButton &&
          target.type === monaco.editor.MouseTargetType.GUTTER_LINE_NUMBERS &&
          target.position
        ) {
          annotate(target.position.lineNumber, target.position.lineNumber);
        }
      });
      pane.onKeyDown((event) => {
        if (!(event.ctrlKey || event.metaKey) || event.browserEvent.key !== "Enter") return;
        const range = pane.getSelection();
        if (!range || event.browserEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        const { startLineNumber, endLineNumber, endColumn } = range;
        const excludeLast = endColumn === 1 && endLineNumber > startLineNumber;
        annotate(startLineNumber, excludeLast ? endLineNumber - 1 : endLineNumber);
      });
    }
    return () => {
      // The widget observes both models until detached, even if React unmounts it during setup.
      instance.setModel(null);
      instance.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [diff, path]);

  useEffect(() => {
    monaco.editor.setTheme(theme.monacoTheme);
  }, [theme.monacoTheme]);

  useEffect(() => {
    editor?.updateOptions({ renderSideBySide: !inline });
  }, [editor, inline]);

  useEffect(() => {
    if (!editor) return;
    const marks = (["old", "new"] as const).map((side) => {
      const pane = side === "old" ? editor.getOriginalEditor() : editor.getModifiedEditor();
      return pane.createDecorationsCollection(
        notes.flatMap(({ anchor }) =>
          anchor.side === side
            ? [
                {
                  range: {
                    startLineNumber: anchor.start,
                    startColumn: 1,
                    endLineNumber: anchor.end,
                    endColumn: 1,
                  },
                  options: {
                    linesDecorationsClassName: "border-s-2 border-primary",
                    isWholeLine: true,
                    className: "bg-primary/10",
                  },
                },
              ]
            : []
        )
      );
    });
    return () => {
      for (const mark of marks) mark.clear();
    };
  }, [editor, notes]);

  return <div ref={host} className="h-full min-w-0" />;
}
