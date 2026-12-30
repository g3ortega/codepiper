import { describe, expect, test } from "bun:test";
import { ApiError, mayHaveArrived } from "@/lib/api";
import { type ReviewNote, workingFiles } from "./review";
import {
  dropStaleMarks,
  emptyReview,
  type Review,
  recordSend,
  reviewIdentity,
  reviewSummaries,
  reviewTargets,
  saveNote,
  startDraft,
} from "./reviewDraft";

const [staged, unstaged] = workingFiles({
  branch: "feature",
  head: "b".repeat(40),
  status: [
    {
      path: "src/answer.ts",
      indexStatus: "M",
      workTreeStatus: "M",
      isUntracked: false,
      isRenamed: false,
    },
  ],
});

const note: ReviewNote = {
  id: 1,
  file: unstaged,
  version: "original",
  lines: { old: 10, new: 11 },
  anchor: { side: "new", start: 2, end: 4 },
  text: "Revisit the rounding.",
};

describe("interrupted reviews", () => {
  test("session identity changes on checkout or recreation but survives an ordinary update", () => {
    const session = { id: "one", createdAt: "2026-01-01", cwd: "/a", updatedAt: "yesterday" };
    const changed = { ...session, updatedAt: "today", tags: ["urgent"] };
    const key = reviewIdentity(session);
    expect(reviewIdentity(changed)).toBe(key);
    expect(reviewIdentity({ ...session, id: "two" })).not.toBe(key);
    expect(reviewIdentity({ ...session, cwd: "/b" })).not.toBe(key);
    expect(reviewIdentity({ ...session, createdAt: "2026-02-01" })).not.toBe(key);
  });

  test("dashboard summaries include only counts for the matching checkout", () => {
    const first = { id: "one", createdAt: "2026-01-01", cwd: "/a" };
    const other = { ...first, id: "two" };
    const review: Review = {
      notes: [note],
      draft: startDraft(note),
      reviewed: new Map([[staged.key, { file: staged, version: "private metadata" }]]),
    };
    const reviews = new Map([[reviewIdentity(first), review]]);
    expect(reviewSummaries([first, other], reviews)).toEqual([
      { sessionId: "one", noteCount: 1, reviewedCount: 1, hasDraft: true },
    ]);
    expect(reviewSummaries([{ ...first, cwd: "/b" }, other], reviews)).toEqual([]);
    expect(reviewSummaries([], reviews)).toEqual([]);
  });

  test("a paused edit keeps the saved version and the original side until it is saved", () => {
    const first = saveNote(emptyReview, note);
    const draft = startDraft(note);
    expect(draft).toMatchObject({ side: "new", from: "2", to: "4" });
    const interrupted = { ...first, draft: { ...draft, from: "", text: "Updated" } };
    expect(interrupted.notes[0].text).toBe(note.text);
    expect(interrupted.draft.from).toBe("");
    const saved = saveNote(interrupted, { ...note, text: interrupted.draft.text });
    expect(saved.draft).toBeUndefined();
    expect(saved.notes).toEqual([{ ...note, text: "Updated" }]);
    expect(first.notes).toEqual([note]);
  });

  test("revalidation checks unannotated marks and unfinished notes and only removes stale targets", () => {
    const review: Review = {
      ...emptyReview,
      draft: startDraft(note),
      reviewed: new Map([
        [staged.key, { file: staged, version: "index" }],
        [unstaged.key, { file: unstaged, version: note.version }],
      ]),
    };
    expect(reviewTargets({ ...review, reviewed: new Map() })).toEqual([unstaged]);
    expect(reviewTargets(review)).toContain(staged);
    const changed = dropStaleMarks(
      review,
      new Map([
        [staged.key, "index"],
        [unstaged.key, "changed"],
      ])
    );
    expect([...changed.reviewed.keys()]).toEqual([staged.key]);
    expect(changed.draft?.note.version).toEqual("original");
    expect(review.reviewed.size).toBe(2);
    expect(dropStaleMarks(changed, new Map([[staged.key, null]])).reviewed.size).toBe(0);
  });

  test("a sent note is marked, and a note edited during the send counts as new", () => {
    const other = { ...note, id: 2 };
    const review = saveNote(saveNote(emptyReview, note), other);
    const pending = recordSend(review, [1, 2], "unconfirmed");
    expect(pending.notes.map((n) => n.sent)).toEqual(["unconfirmed", "unconfirmed"]);
    const edited = saveNote(pending, { ...pending.notes[1], text: "Another point." });
    const sent = recordSend(edited, [1, 2], "sent");
    expect(sent.notes.map((n) => n.sent)).toEqual(["sent", undefined]);
    expect(recordSend(pending, [1, 2], undefined).notes.map((n) => n.sent)).toEqual([
      undefined,
      undefined,
    ]);
    expect(sent.notes[1].text).toBe("Another point.");
  });

  test("only a clear refusal says that the notes did not arrive", () => {
    const blocked = (textDelivered: boolean) =>
      new ApiError("Answer the question first.", 409, { textDelivered });
    expect(mayHaveArrived(new ApiError("Blocked by policy", 403, { error: "" }))).toBe(false);
    expect(mayHaveArrived(blocked(false))).toBe(false);
    expect(mayHaveArrived(blocked(true))).toBe(true);
    expect(mayHaveArrived(new ApiError("Failed to fetch", 0))).toBe(true);
    expect(mayHaveArrived(new ApiError("Bad gateway", 502))).toBe(true);
  });
});
