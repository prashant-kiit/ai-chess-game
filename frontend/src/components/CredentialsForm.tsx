/** The username-and-password form behind both `/login` and `/signup`.
 *
 * The two screens differ only in what they call and how they word a rejection,
 * so the markup, the inline validation and the error plumbing live here once.
 */

import { useState, type FormEvent, type ReactNode } from "react";

import { ApiError } from "../api/http";
import type { CredentialRules, Field } from "../validation";

/** A message to show, optionally pinned to the field that caused it. */
export type ServerMessage = {
  field?: Field;
  message: string;
};

type Props = {
  heading: string;
  submitLabel: string;
  /** Tells the password manager whether to offer a saved password or a new one. */
  passwordAutoComplete: "current-password" | "new-password";
  /** What to check before submitting. The two screens do not enforce the same
   *  rules — only `/signup` has registration rules to mirror. */
  rules: CredentialRules;
  submit: (username: string, password: string) => Promise<void>;
  /** Reword a status the screen has better words for, e.g. 409 on signup. */
  messageFor: (error: ApiError) => ServerMessage | undefined;
  /** Why the User is looking at this form, when something other than their own
   *  choice put them here. Standing text, not a reaction to a submit. */
  notice?: ReactNode;
  footer: ReactNode;
};

export function CredentialsForm({
  heading,
  submitLabel,
  passwordAutoComplete,
  rules,
  submit,
  messageFor,
  notice,
  footer,
}: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState<Record<Field, boolean>>({
    username: false,
    password: false,
  });
  const [serverMessage, setServerMessage] = useState<ServerMessage | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const errors: Record<Field, string | null> = {
    username: rules.username(username),
    password: rules.password(password),
  };

  /** Hold back a rule the user has not finished typing their way past yet. */
  function shownError(field: Field): string | null {
    if (serverMessage?.field === field) return serverMessage.message;
    return touched[field] ? errors[field] : null;
  }

  function change(field: Field, value: string) {
    // The old rejection described credentials that no longer exist.
    setServerMessage(null);
    if (field === "username") setUsername(value);
    else setPassword(value);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTouched({ username: true, password: true });
    setServerMessage(null);
    if (errors.username !== null || errors.password !== null) return;

    setSubmitting(true);
    try {
      await submit(username, password);
    } catch (error) {
      setServerMessage(describe(error, messageFor));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={handleSubmit} noValidate>
        <h1 className="auth-heading">{heading}</h1>

        {notice !== undefined && (
          <p className="auth-notice" role="status">
            {notice}
          </p>
        )}

        <TextField
          id="username"
          label="Username"
          type="text"
          autoComplete="username"
          value={username}
          error={shownError("username")}
          onChange={(value) => change("username", value)}
          onBlur={() => setTouched((was) => ({ ...was, username: true }))}
        />

        <TextField
          id="password"
          label="Password"
          type="password"
          autoComplete={passwordAutoComplete}
          value={password}
          error={shownError("password")}
          onChange={(value) => change("password", value)}
          onBlur={() => setTouched((was) => ({ ...was, password: true }))}
        />

        {serverMessage !== null && serverMessage.field === undefined && (
          <p className="auth-error" role="alert">
            {serverMessage.message}
          </p>
        )}

        <button type="submit" className="button-primary" disabled={submitting}>
          {submitting ? "Working…" : submitLabel}
        </button>

        <p className="auth-footer">{footer}</p>
      </form>
    </div>
  );
}

type TextFieldProps = {
  id: Field;
  label: string;
  type: "text" | "password";
  autoComplete: string;
  value: string;
  error: string | null;
  onChange: (value: string) => void;
  onBlur: () => void;
};

function TextField({ id, label, error, onChange, onBlur, ...rest }: TextFieldProps) {
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <input
        {...rest}
        id={id}
        name={id}
        className={error === null ? "field-input" : "field-input field-input-invalid"}
        aria-invalid={error !== null}
        aria-describedby={error === null ? undefined : errorId}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
      {error !== null && (
        <p className="field-error" id={errorId}>
          {error}
        </p>
      )}
    </div>
  );
}

function describe(error: unknown, messageFor: Props["messageFor"]): ServerMessage {
  if (!(error instanceof ApiError)) return { message: "Something went wrong. Please try again." };
  // The server's own message is the fallback: it already explains a 422 from
  // a rule the client does not mirror.
  return messageFor(error) ?? { message: error.message };
}
