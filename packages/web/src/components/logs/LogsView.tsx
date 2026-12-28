import { HistoryView } from "../events/HistoryView";

export function LogsView({ sessionId }: { sessionId: string }) {
  return <HistoryView key={sessionId} sessionId={sessionId} view="logs" />;
}
