import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type Anchor, type ReviewNote, type Side, selectionAnchor } from "./review";
import type { FileDiff } from "./reviewData";

export interface DiffViewerProps {
  diff: FileDiff;
  path: string;
  inline: boolean;
  toggleLayout: () => void;
  hasDraft: boolean;
  notes: ReviewNote[];
  onNote: (anchor: Anchor) => void;
}

export type TextReviewProps = DiffViewerProps & { diff: Extract<FileDiff, { kind: "text" }> };

const ReviewEditor = lazy(() => import("./ReviewEditor").catch(() => ({ default: PlainReview })));

function PlainReview({ diff, onNote, hasDraft }: TextReviewProps) {
  const [side, setSide] = useState<Side>(diff.new ? "new" : "old");
  const source = useRef<HTMLTextAreaElement>(null);
  function annotate() {
    const field = source.current;
    if (field && !hasDraft)
      onNote(selectionAnchor(side, field.value, field.selectionStart, field.selectionEnd));
  }
  return (
    <div className="flex h-full min-w-0 flex-col gap-1 overflow-auto p-2">
      <p role="status" className="text-xs text-muted-foreground">
        Diff editor unavailable. Select text to leave a line note.
      </p>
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

export function DiffViewer(props: DiffViewerProps) {
  const { diff } = props;
  if (diff.kind === "image") {
    return (
      <div className="flex h-full flex-col overflow-auto md:flex-row">
        {diff.old && <ImagePanel image={diff.old} label="Old image" />}
        {diff.new && <ImagePanel image={diff.new} label="New image" />}
      </div>
    );
  }
  if (diff.kind === "binary" || !(diff.old || diff.new)) {
    return (
      <p className="p-6 text-center text-sm text-muted-foreground">
        {diff.kind === "binary" ? "No preview for binary files." : "This file is empty."}
      </p>
    );
  }
  return (
    <Suspense fallback={<p className="p-4 text-sm text-muted-foreground">Loading editor…</p>}>
      <ReviewEditor {...props} diff={diff} />
    </Suspense>
  );
}
