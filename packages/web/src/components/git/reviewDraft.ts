import type { Session } from "@/types/api";
import type { Anchor, ReviewNote } from "./review";

export type ReviewSession = Pick<Session, "id" | "createdAt" | "cwd">;
export type ReviewedFile = Pick<ReviewNote, "file" | "version">;

export interface NoteDraft {
  note: ReviewNote;
  text: string;
  side: Anchor["side"];
  from: string;
  to: string;
}

export interface Review {
  notes: ReviewNote[];
  reviewed: ReadonlyMap<string, ReviewedFile>;
  draft?: NoteDraft;
}

export const emptyReview: Review = { notes: [], reviewed: new Map() };

export function reviewIdentity({ id, createdAt, cwd }: ReviewSession) {
  return JSON.stringify([id, createdAt, cwd]);
}

export function reviewSummaries(
  sessions: readonly ReviewSession[],
  reviews: ReadonlyMap<string, Review>
) {
  return sessions.flatMap((session) => {
    const review = reviews.get(reviewIdentity(session));
    if (!review) return [];
    return [
      {
        sessionId: session.id,
        noteCount: review.notes.length,
        reviewedCount: review.reviewed.size,
        hasDraft: !!review.draft,
      },
    ];
  });
}

export function startDraft(note: ReviewNote): NoteDraft {
  const { anchor } = note;
  return {
    note,
    text: note.text,
    side: anchor.side,
    from: anchor.side === "file" ? "1" : String(anchor.start),
    to: anchor.side === "file" || anchor.start === anchor.end ? "" : String(anchor.end),
  };
}

export function saveNote(review: Review, saved: ReviewNote): Review {
  const note = { ...saved, sent: undefined };
  const notes = review.notes.some((n) => n.id === note.id)
    ? review.notes.map((n) => (n.id === note.id ? note : n))
    : [...review.notes, note];
  return { ...review, notes, draft: undefined };
}

/** Records the outcome of one prompt. A note that was edited meanwhile was not in it. */
export function recordSend(review: Review, ids: number[], sent: ReviewNote["sent"]): Review {
  const notes = review.notes.map((note) =>
    ids.includes(note.id) && (sent === "unconfirmed" || note.sent) ? { ...note, sent } : note
  );
  return { ...review, notes };
}

export function reviewTargets({ notes, reviewed, draft }: Review) {
  return [...notes, ...reviewed.values(), ...(draft ? [draft.note] : [])].map(({ file }) => file);
}

export function dropStaleMarks(review: Review, versions: ReadonlyMap<string, string | null>) {
  const reviewed = new Map(review.reviewed);
  for (const [key, version] of versions) {
    if (reviewed.get(key)?.version !== version) reviewed.delete(key);
  }
  return reviewed.size === review.reviewed.size ? review : { ...review, reviewed };
}
