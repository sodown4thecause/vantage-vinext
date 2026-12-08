/**
 * Server-side invite gate (OD-2 / #82).
 *
 * Env-driven allowlist with no new tables: SIGNUP_ALLOWLIST is a
 * comma-separated list of invited emails, and INVITE_REQUIRED="true" turns
 * the gate on. Anything other than exactly "true" keeps the gate off, which
 * is current behavior (local dev, existing deployments).
 *
 * Fail closed: when the gate is on, an absent or unparsable allowlist
 * rejects everyone — an empty list never means "allow all".
 */

/** INVITE_REQUIRED="true" turns the gate on; any other value leaves it off. */
export function isInviteRequired(raw: string | undefined): boolean {
  return raw?.trim().toLowerCase() === "true";
}

/** Parse SIGNUP_ALLOWLIST: comma-separated, entries trimmed and lowercased. */
export function parseAllowlist(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0),
  );
}

/**
 * Is this email allowed to sign up? When the gate is off every email passes
 * (byte-identical to current behavior); when it is on only allowlisted
 * emails do. Reads no env of its own so enforcement points stay explicit.
 */
export function isInvitedEmail(
  email: string,
  raw: string | undefined,
  required: boolean,
): boolean {
  if (!required) return true;
  return parseAllowlist(raw).has(email.trim().toLowerCase());
}
