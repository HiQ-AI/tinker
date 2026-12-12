/**
 * Shared error types for the Editor CLI and its optional MCP adapter.
 */

/** Error raised by local validation/transport or relayed from Editor/SSO. */
export class EditorClientError extends Error {
  constructor(
    public readonly kind: "config" | "validation" | "transport" | "upstream",
    message: string,
    /** Server-supplied error code, when kind === "upstream". */
    public readonly code?: string,
    /** Known operation facts retained when a write's response/readback is incomplete. */
    public readonly data?: Record<string, unknown>,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "EditorClientError";
  }
}

export function exitCodeFor(error: unknown): number {
  if (!(error instanceof EditorClientError)) return 1;
  switch (error.kind) {
    case "config": return 2;
    case "validation": return 3;
    case "upstream": return 4;
    case "transport": return 5;
  }
}
