/** Each `...Error` function returns what is wrong with the value, or nothing when it is fine. */

export function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const codePoint = value.charCodeAt(index);
    if ((codePoint >= 0 && codePoint <= 31) || codePoint === 127) {
      return true;
    }
  }
  return false;
}

export function cwdError(cwd: string): string | undefined {
  if (typeof cwd !== "string") return "cwd must be a string";
  if (cwd.length > 4096) return `cwd path too long (${cwd.length} chars, max 4096)`;
  if (!cwd.startsWith("/")) return "cwd must be an absolute path (start with /)";
  if (cwd.includes("\0")) return "cwd contains invalid null byte";
  if (cwd.split("/").includes("..")) return "cwd must not contain '..' path traversal";
}

export function textError(text: string): string | undefined {
  if (text.length > 1024 * 1024) return `text too long (${text.length} chars, max 1MB)`;
}

export function keysError(keys: unknown): string | undefined {
  if (!Array.isArray(keys)) return "keys must be an array";
  if (keys.length === 0) return "keys array cannot be empty";
  if (keys.length > 100) return `too many keys (${keys.length}, max 100)`;
  if (keys.some((key) => typeof key !== "string")) return "all keys must be strings";
}

export function envError(env: unknown): string | undefined {
  if (env === undefined || env === null) return;
  if (typeof env !== "object" || Array.isArray(env)) return "env must be an object";

  const entries = Object.entries(env);
  if (entries.length > 1000) {
    return `too many environment variables (${entries.length}, max 1000)`;
  }

  for (const [key, value] of entries) {
    if (typeof value !== "string") return `env value for key "${key}" must be a string`;
    if (key.length > 256) {
      return `env key too long: "${key.substring(0, 50)}..." (max 256 chars)`;
    }
    // Prevents injection through malformed names.
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
      return `env key "${key.substring(0, 50)}" contains invalid characters (must match [a-zA-Z_][a-zA-Z0-9_]*)`;
    }
    if (value.length > 65536) return `env value for key "${key}" too long (max 64KB)`;
  }
}

export function argsError(args: unknown): string | undefined {
  if (args === undefined || args === null) return;
  if (!Array.isArray(args)) return "args must be an array";
  if (args.length > 100) return `too many arguments (${args.length}, max 100)`;

  for (const [index, arg] of args.entries()) {
    if (typeof arg !== "string") return `args[${index}] must be a string`;
    if (arg.length > 10240) return `args[${index}] too long (max 10KB)`;
  }
}

const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const MAX_IMAGE_SIZE = 10 * 1024 * 1024;

export type ImageValidationResult =
  | { valid: false; error: string; file?: never; sanitizedName?: never }
  | { valid: true; file: File; sanitizedName: string; error?: never };

interface ImageFormDataLike {
  get(name: string): unknown;
}

export function validateImageUpload(formData: ImageFormDataLike): ImageValidationResult {
  const file = formData.get("image");

  if (!(file instanceof File)) {
    return { valid: false, error: "Missing required field: image" };
  }

  if (file.size > MAX_IMAGE_SIZE) {
    return {
      valid: false,
      error: `Image too large (${(file.size / 1024 / 1024).toFixed(1)}MB, max 10MB)`,
    };
  }

  if (file.size === 0) {
    return { valid: false, error: "Image file is empty" };
  }

  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    return {
      valid: false,
      error: `Invalid image type: ${file.type}. Allowed: PNG, JPEG, GIF, WebP`,
    };
  }

  const rawName = file.name || "image";
  const baseName = rawName.split(/[/\\]/).pop() || "image";
  const sanitized = baseName
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/^\.+/, "");

  // Leave space for the generated prefix, preserving the file extension.
  const sanitizedName = sanitized.slice(-180) || "image";

  return { valid: true, file, sanitizedName };
}
