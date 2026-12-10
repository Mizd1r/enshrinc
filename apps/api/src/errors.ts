// One error shape for the whole API: { error: <code>, message, ...details }.
export class ApiError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const bad = (msg: string, details: Record<string, unknown> = {}) => new ApiError(400, "bad_request", msg, details);
export const notFound = (msg = "Not found") => new ApiError(404, "not_found", msg);
export const forbidden = (msg = "Forbidden") => new ApiError(403, "forbidden", msg);
export const limited = (msg: string, details: Record<string, unknown> = {}) => new ApiError(429, "limit", msg, details);
/** A session-key rule the trade would break; `rule` tells the UI which one. */
export const ruleViolation = (rule: string, msg: string, details: Record<string, unknown> = {}) =>
  new ApiError(422, "rule_violation", msg, { rule, ...details });
export const paused = (msg: string) => new ApiError(503, "paused", msg);
