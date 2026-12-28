import "@/lib/monacoSetup";
import { ChevronDown, ChevronUp, Space } from "lucide-react";
import * as monaco from "monaco-editor/editor";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useTheme } from "@/contexts/ThemeContext";
import type { TextReviewProps } from "./DiffViewer";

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
  toggleLayout,
  notes,
  onNote,
}: TextReviewProps) {
  const { theme } = useTheme();
  const host = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<monaco.editor.IStandaloneDiffEditor>();
  const [whitespace, setWhitespace] = useState(false);
  const [count, setCount] = useState<number>();
  const noteHandler = useEffectEvent(onNote);

  useEffect(() => {
    if (!host.current) return;
    const instance = monaco.editor.createDiffEditor(host.current, {
      automaticLayout: true,
      readOnly: true,
      links: false,
      tabFocusMode: true,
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
    instance.onDidUpdateDiff(() => setCount(instance.getLineChanges()?.length));
    instance.setModel({ original, modified });
    setEditor(instance);
    for (const side of ["old", "new"] as const) {
      const pane = side === "old" ? instance.getOriginalEditor() : instance.getModifiedEditor();
      const annotate = (start: number, end: number) => {
        const last = diff.lines[side];
        if (start <= last) noteHandler({ side, start, end: Math.min(end, last) });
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
    editor?.updateOptions({
      renderSideBySide: !inline,
      renderWhitespace: whitespace ? "all" : "selection",
    });
  }, [editor, inline, whitespace]);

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

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-2 text-xs">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="min-h-11 px-2 md:min-h-9"
          onClick={toggleLayout}
        >
          {inline ? "Split" : "Unified"}
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-11 aria-pressed:bg-accent aria-pressed:text-primary md:size-9"
          title="Show spaces and tabs"
          aria-label="Show spaces and tabs"
          aria-pressed={whitespace}
          onClick={() => setWhitespace((value) => !value)}
        >
          <Space className="size-4" />
        </Button>
        <span role="status" className="ms-auto tabular-nums text-muted-foreground">
          {count === undefined ? "Comparing…" : `${count} ${count === 1 ? "change" : "changes"}`}
        </span>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-11 md:size-9"
          title="Previous change"
          aria-label="Previous change"
          disabled={!count}
          onClick={() => editor?.goToDiff("previous")}
        >
          <ChevronUp className="size-4" />
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-11 md:size-9"
          title="Next change"
          aria-label="Next change"
          disabled={!count}
          onClick={() => editor?.goToDiff("next")}
        >
          <ChevronDown className="size-4" />
        </Button>
      </div>
      <div ref={host} className="min-h-28 min-w-0 flex-1" />
    </div>
  );
}
