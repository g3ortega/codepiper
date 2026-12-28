import { HistoryView } from "./HistoryView";

export function EventsView({ sessionId }: { sessionId: string }) {
  return <HistoryView key={sessionId} sessionId={sessionId} view="events" />;
}
