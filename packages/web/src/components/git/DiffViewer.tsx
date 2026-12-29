import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  type Anchor,
  type ReviewFile,
  type ReviewNote,
  type Side,
  selectionAnchor,
} from "./review";
import { type FileDiff, readPatch } from "./reviewData";

export interface DiffViewerProps {
  sessionId: string;
  file: ReviewFile;
  diff: FileDiff;
  inline: boolean;
  toggleLayout: () => void;
  hasDraft: boolean;
  notes: ReviewNote[];
  onNote: (anchor: Anchor) => void;
}

export type TextReviewProps = DiffViewerProps & {
  diff: Extract<FileDiff, { kind: "text" }>;
  openEditor: () => void;
};

// React keeps the result of a lazy import, so every retry needs a new one.
function loadEditor() {
  return lazy(() => import("./ReviewEditor").catch(() => ({ default: PlainReview })));
}

let ReviewEditor = loadEditor();
let editorOpened = false;

function PlainReview({ diff, onNote, hasDraft, openEditor }: TextReviewProps) {
  const [side, setSide] = useState<Side>(diff.new ? "new" : "old");
  const source = useRef<HTMLTextAreaElement>(null);
  function annotate() {
    const field = source.current;
    if (field && !hasDraft)
      onNote(selectionAnchor(side, field.value, field.selectionStart, field.selectionEnd));
  }
  return (
    <div className="flex h-full min-w-0 flex-col gap-1 overflow-auto p-2">
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="text-xs text-muted-foreground">
          Diff editor unavailable. Select text to leave a line note.
        </p>
        <Button type="button" variant="outline" size="sm" onClick={openEditor}>
          Try the editor again
        </Button>
      </div>
      <div className="flex flex-wrap gap-1">
        {(["old", "new"] as const).map(
          (value) =>
            diff[value] && (
              <Button
                key={value}
                type="button"
                size="sm"
                variant={value === side ? "secondary" : "ghost"}
                aria-pressed={value === side}
                onClick={() => setSide(value)}
                className="min-h-11 md:min-h-9"
              >
                {value === "old" ? "Old file" : "New file"}
              </Button>
            )
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11 md:min-h-9"
          onClick={annotate}
          disabled={hasDraft}
        >
          Note selection
        </Button>
      </div>
      <textarea
        key={side}
        ref={source}
        readOnly
        spellCheck={false}
        aria-label={side === "old" ? "Old file contents" : "New file contents"}
        className="min-h-24 w-full flex-1 resize-none rounded border bg-background p-2 font-mono text-base md:text-sm"
        value={diff[side]}
        onKeyDown={(event) => {
          if (
            (event.ctrlKey || event.metaKey) &&
            event.key === "Enter" &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            annotate();
          }
        }}
      />
    </div>
  );
}

function ImagePanel({ image, label }: { image: Blob; label: string }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    const source = URL.createObjectURL(image);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [image]);
  return (
    <figure className="flex min-w-0 flex-1 flex-col items-center gap-3 p-4">
      <figcaption className="text-xs text-muted-foreground">{label}</figcaption>
      {error ? (
        <p role="alert">Cannot display this image.</p>
      ) : url ? (
        <img
          src={url}
          alt={label}
          onError={() => setError(true)}
          className="max-h-[50vh] max-w-full rounded border object-contain"
        />
      ) : null}
    </figure>
  );
}

const patchLine = {
  "+": "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300",
  "-": "bg-rose-500/10 text-rose-800 dark:text-rose-300",
};

function Patch({ sessionId, file }: Pick<DiffViewerProps, "sessionId" | "file">) {
  const [patch, setPatch] = useState<{ text: string } | { error: string }>();
  useEffect(() => {
    let cancelled = false;
    void readPatch(sessionId, file).then(
      (text) => !cancelled && setPatch({ text }),
      (error) => !cancelled && setPatch({ error: error.message })
    );
    return () => {
      cancelled = true;
    };
  }, [sessionId, file]);
  if (!patch) return <p className="p-4 text-sm text-muted-foreground">Loading patch…</p>;
  if ("error" in patch)
    return (
      <p role="alert" className="p-4 text-sm">
        {patch.error}
      </p>
    );
  const runs: { sign: string; text: string }[] = [];
  for (const line of patch.text.split("\n")) {
    const last = runs[runs.length - 1];
    const sign = line.startsWith("+") || line.startsWith("-") ? line.slice(0, 1) : " ";
    if (last?.sign === sign) last.text += `\n${line}`;
    else runs.push({ sign, text: line });
  }
  return (
    <pre className="whitespace-pre-wrap p-2 text-start font-mono text-xs [overflow-wrap:anywhere]">
      {runs.map(({ sign, text }, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the lines of a patch keep their order.
        <div key={index} className={patchLine[sign as keyof typeof patchLine]}>
          {text}
        </div>
      ))}
    </pre>
  );
}

export function DiffViewer(props: DiffViewerProps) {
  const { diff, sessionId, file } = props;
  // A phone reads the patch first. The editor is a download of about 1 MB.
  const [Editor, setEditor] = useState(() =>
    editorOpened || !window.matchMedia("(max-width: 767px)").matches ? ReviewEditor : undefined
  );
  const [patch, setPatch] = useState(false);
  const openEditor = () => {
    ReviewEditor = loadEditor();
    editorOpened = true;
    setEditor(() => ReviewEditor);
  };
  if (diff.kind === "image") {
    return (
      <div className="flex h-full flex-col overflow-auto md:flex-row">
        {diff.old && <ImagePanel image={diff.old} label="Old image" />}
        {diff.new && <ImagePanel image={diff.new} label="New image" />}
      </div>
    );
  }
  if (diff.kind === "none") {
    return (
      <div className="h-full overflow-auto text-center text-sm">
        <p className="p-6 text-muted-foreground">{diff.message}</p>
        {patch ? (
          <Patch sessionId={sessionId} file={file} />
        ) : (
          diff.patch && (
            <Button variant="outline" onClick={() => setPatch(true)}>
              Show patch
            </Button>
          )
        )}
      </div>
    );
  }
  if (!(diff.old || diff.new)) {
    return <p className="p-6 text-center text-sm text-muted-foreground">This file is empty.</p>;
  }
  if (!Editor) {
    return (
      <div className="h-full overflow-auto">
        <Button variant="outline" size="sm" className="m-2 min-h-11" onClick={openEditor}>
          Open the diff editor
        </Button>
        {file.originalRef && file.modifiedRef ? (
          <Patch sessionId={sessionId} file={file} />
        ) : (
          <pre className="whitespace-pre-wrap p-2 font-mono text-xs [overflow-wrap:anywhere]">
            {diff.new || diff.old}
          </pre>
        )}
      </div>
    );
  }
  return (
    <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Loading editor…</p>}>
      <Editor {...props} diff={diff} openEditor={openEditor} />
    </Suspense>
  );
}
