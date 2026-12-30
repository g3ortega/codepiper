import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import {
  emptyReview,
  type Review,
  type ReviewSession,
  reviewIdentity,
  reviewSummaries,
} from "./reviewDraft";

type Change = (current: Review) => Review;

interface Drafts {
  reviews: ReadonlyMap<string, Review>;
  update: (key: string, change: Change) => void;
}

const DraftContext = createContext<Drafts | null>(null);

export function ReviewDraftProvider({ children }: { children: ReactNode }) {
  const { sessions, listRevision } = useSessionNavigation();
  const last = useRef({ revision: 0, identities: new Set<string>() });
  const [reviews, setReviews] = useState(() => new Map<string, Review>());

  useEffect(() => {
    const before = last.current;
    const identities = new Set(sessions.map(reviewIdentity));
    last.current = { revision: listRevision, identities };
    // A stream update can remove a known session. Only a completed list can
    // rule out a direct-link session the navigation feed has never seen.
    setReviews((previous) => {
      if (!previous.size) return previous;
      const current = new Map(
        [...previous].filter(
          ([key]) =>
            identities.has(key) || (before.revision === listRevision && !before.identities.has(key))
        )
      );
      return current.size === previous.size ? previous : current;
    });
  }, [sessions, listRevision]);

  const update = useCallback((key: string, change: Change) => {
    setReviews((previous) => {
      const current = previous.get(key) ?? emptyReview;
      const next = change(current);
      if (next === current) return previous;
      const updated = new Map(previous);
      if (next.draft || next.notes.length || next.reviewed.size) updated.set(key, next);
      else updated.delete(key);
      return updated;
    });
  }, []);
  const value = useMemo(() => ({ reviews, update }), [reviews, update]);
  return <DraftContext.Provider value={value}>{children}</DraftContext.Provider>;
}

function useDrafts() {
  const context = useContext(DraftContext);
  if (!context) throw new Error("Git review requires ReviewDraftProvider");
  return context;
}

export function useReviewSummaries() {
  const { sessions, loading, error } = useSessionNavigation();
  const { reviews } = useDrafts();
  return useMemo(
    () => (loading || error ? [] : reviewSummaries(sessions, reviews)),
    [sessions, reviews, loading, error]
  );
}

export function useReviewDraft(session: ReviewSession) {
  const { reviews, update } = useDrafts();
  const key = reviewIdentity(session);
  const change = useCallback((apply: Change) => update(key, apply), [key, update]);
  return [reviews.get(key) ?? emptyReview, change] as const;
}
