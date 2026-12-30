/**
 * Shared helpers for consistent API route validation and error responses.
 */

export function jsonError(
  status: number,
  message: string,
  extra?: Record<string, unknown>
): Response {
  return Response.json(extra ? { error: message, ...extra } : { error: message }, { status });
}

/** An error about private history, which no cache may keep. */
export function failure(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function parseJsonBody<T = Record<string, any>>(req: Request): Promise<T | Response> {
  try {
    return (await req.json()) as T;
  } catch {
    return jsonError(400, "Invalid JSON in request body");
  }
}

export function hasAnyDefinedField(
  body: Record<string, unknown>,
  fields: readonly string[]
): boolean {
  return fields.some((field) => body[field] !== undefined);
}
