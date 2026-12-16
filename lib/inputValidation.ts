/** Only explicitly authored validation messages may cross an API boundary. */
export class InputValidationError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function clientFailure(error: unknown, fallback: string) {
  if (error instanceof InputValidationError) return { message: error.message, status: error.status };
  if (error instanceof SyntaxError) return { message: "Send valid JSON and try again.", status: 400 };
  if (error instanceof Error && error.message === "BODY_TOO_LARGE") return { message: "This request is too large.", status: 413 };
  return { message: fallback, status: 503 };
}
