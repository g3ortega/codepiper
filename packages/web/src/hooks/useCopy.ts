import { useState } from "react";

/** Copies text and keeps the result to show beside the button. */
export function useCopy() {
  const [state, setState] = useState<"pending" | "copied" | "failed">();
  async function copy(text: string) {
    setState("pending");
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  return { state, copy, reset: () => setState(undefined) };
}
