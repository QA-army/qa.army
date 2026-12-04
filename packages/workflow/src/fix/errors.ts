// SPDX-License-Identifier: MIT
// Glue for src/fix/verified-fix.ts (copied verbatim from platform #273 domain/verified-fix.ts): the two
// error classes it needs, from #273 domain/errors.ts. Only change: the constructor parameter properties
// are written as fields, because Node's type stripping runs only erasable TypeScript.
export type ApplicationErrorCode =
  | "validation_error"
  | "conflict"
  | "not_found"
  | "forbidden"
  | "dependency_unavailable"
  | "mail_allocation_exhausted"
  | "plan_upgrade_required";

export class ApplicationError extends Error {
  readonly code: ApplicationErrorCode;
  readonly status: number;
  constructor(code: ApplicationErrorCode, message: string, status: number, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
    this.status = status;
    this.name = "ApplicationError";
  }
}

export class ValidationError extends ApplicationError {
  constructor(message: string) {
    super("validation_error", message, 400);
    this.name = "ValidationError";
  }
}
