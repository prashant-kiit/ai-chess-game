/** Credential rules, mirrored from `backend/app/services/auth.py`.
 *
 * The server remains the authority — these only save a round trip for a
 * mistake the user can see. When the rules there change, change them here.
 */

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 20;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_BYTES = 72;

const USERNAME_PATTERN = /^[a-zA-Z0-9_-]+$/;

export type Field = "username" | "password";

/** What each field must satisfy before a form will submit. */
export type CredentialRules = Record<Field, (value: string) => string | null>;

/** `/signup`: the server's registration rules, mirrored. */
export const registrationRules: CredentialRules = {
  username: usernameError,
  password: passwordError,
};

/** `/login`: presence, and nothing more.
 *
 * `POST /api/auth/login` enforces no format rules — it only ever answers 401.
 * Mirroring the registration rules here would lock an existing User out of
 * their own form the day those rules tighten.
 */
export const loginRules: CredentialRules = {
  username: (value) => required(value, "Username"),
  password: (value) => required(value, "Password"),
};

/** What is wrong with `username`, or `null` if nothing is. */
export function usernameError(username: string): string | null {
  const missing = required(username, "Username");
  if (missing !== null) return missing;
  if (username.length < USERNAME_MIN_LENGTH || username.length > USERNAME_MAX_LENGTH) {
    return `Username must be ${USERNAME_MIN_LENGTH}–${USERNAME_MAX_LENGTH} characters`;
  }
  if (!USERNAME_PATTERN.test(username)) {
    return "Username may use only letters, digits, underscores and hyphens";
  }
  return null;
}

/** What is wrong with `password`, or `null` if nothing is. */
export function passwordError(password: string): string | null {
  const missing = required(password, "Password");
  if (missing !== null) return missing;
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Password must be at least ${PASSWORD_MIN_LENGTH} characters`;
  }
  // Bytes, not characters: bcrypt truncates past 72 bytes, so the server
  // refuses anything longer, and a non-ASCII character costs more than one.
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) {
    return `Password must be at most ${PASSWORD_MAX_BYTES} bytes`;
  }
  return null;
}

function required(value: string, label: string): string | null {
  return value.length === 0 ? `${label} is required` : null;
}
