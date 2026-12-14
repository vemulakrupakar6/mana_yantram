/**
 * PostgreSQL error detection that works across the shapes Prisma produces with the pg driver
 * adapter (known request errors, raw-query errors and unknown request errors). The SQLSTATE and
 * constraint name can sit in different places, so the error's own fields and its serialised form
 * are both searched.
 */
const SQLSTATE = {
  exclusion: "23P01",
  unique: "23505",
  check: "23514",
  foreignKey: "23503",
} as const;

/**
 * Collects the code and message strings of the error and everything it wraps. The driver adapter
 * nests the PostgreSQL error several levels down (`cause.cause`, `meta.driverAdapterError`, ...),
 * so the walk is recursive, bounded and cycle-safe.
 */
function errorText(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<object>();
  const walk = (value: unknown, depth: number) => {
    if (!value || typeof value !== "object" || depth > 6 || seen.has(value)) return;
    seen.add(value);
    const record = value as Record<string, unknown>;
    // `message` and `cause` are non-enumerable on Error instances, so name them explicitly.
    for (const key of new Set(["code", "message", "cause", ...Object.keys(record)])) {
      const field = record[key];
      if (typeof field === "string" && /code|message|constraint|detail/i.test(key))
        parts.push(field);
      else walk(field, depth + 1);
    }
  };
  walk(error, 0);
  return parts.join(" ");
}
function violates(error: unknown, sqlstate: string, name: RegExp, constraint?: string) {
  const text = errorText(error);
  const matched = text.includes(sqlstate) || name.test(text);
  return matched && (!constraint || text.includes(constraint));
}

/** True for an exclusion-constraint violation, optionally of the named constraint. */
export function isExclusionViolation(error: unknown, constraint?: string): boolean {
  return violates(error, SQLSTATE.exclusion, /exclusion constraint/i, constraint);
}
/** True for a CHECK-constraint violation, optionally of the named constraint. */
export function isCheckViolation(error: unknown, constraint?: string): boolean {
  return violates(error, SQLSTATE.check, /check constraint/i, constraint);
}
/** True for a unique violation (Prisma P2002 or raw 23505), optionally of the named index. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  return violates(error, SQLSTATE.unique, /unique constraint|P2002/i, constraint);
}
