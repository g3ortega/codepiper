import { useSessionNavigation } from "@/components/layout/SessionNavigation";
import { Button } from "@/components/ui/button";

export function SessionFeedWarning() {
  const { error, sessions, refresh } = useSessionNavigation();
  if (!error) return null;
  return (
    <div
      role="alert"
      className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-3 text-sm"
    >
      Couldn’t update sessions.{sessions.length > 0 && " Showing the last available list."}
      <Button variant="outline" onClick={() => void refresh()}>
        Try again
      </Button>
    </div>
  );
}
