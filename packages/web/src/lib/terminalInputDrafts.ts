const inputPrefix = "codepiper:input:";

export function inputDraftKey(sessionId: string) {
  return inputPrefix + sessionId;
}

export function clearInputDrafts() {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(inputPrefix)) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable in private tabs.
  }
}
