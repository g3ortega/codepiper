const VARIABLE = /\\?\$\{([^}]+)\}/g;

export class ContextManager {
  private context: Record<string, any>;

  constructor() {
    this.context = {};
  }

  set(key: string, value: any): void {
    this.context[key] = value;
  }

  get(key: string): any {
    const parts = key.split(".");
    let current = this.context;

    for (const part of parts) {
      if (current === null || current === undefined) {
        return undefined;
      }

      if (typeof current === "object" && part in current) {
        current = current[part];
      } else {
        return undefined;
      }
    }

    return current;
  }

  /** Names used as ${name} in the text that have no value. */
  missing(text: string): string[] {
    const names = Array.from(text.matchAll(VARIABLE), ([match, name]) =>
      match.startsWith("\\") ? "" : (name?.trim() ?? "")
    );
    return [...new Set(names.filter((name) => name && this.get(name) === undefined))];
  }

  /**
   * Replace ${variable} and ${nested.path}. Write \${name} to keep the text as it is.
   */
  substitute(text: string): string {
    return text.replace(VARIABLE, (match, key) => {
      if (match.startsWith("\\")) return match.slice(1);
      const value = this.get(key.trim());

      if (value === undefined) {
        return match;
      }

      if (typeof value === "object" && value !== null) {
        return JSON.stringify(value);
      }

      return String(value);
    });
  }

  getAllContext(): Record<string, any> {
    return { ...this.context };
  }
}
