import { lazy, Suspense, useEffect, useState } from "react";
import type { Anchor, ReviewNote } from "./review";
import type { FileDiff } from "./reviewData";

export interface DiffViewerProps {
  diff: FileDiff;
  path: string;
  inline: boolean;
  notes: ReviewNote[];
  onNote: (anchor: Anchor) => void;
}

const ReviewEditor = lazy(() => import("./ReviewEditor"));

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
