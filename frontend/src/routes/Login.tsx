import { Link } from "react-router-dom";

import { CredentialsForm, type ServerMessage } from "../components/CredentialsForm";
import { useAuthStore } from "../store/auth";
import { loginRules } from "../validation";

export function Login() {
  const login = useAuthStore((state) => state.login);
  const disowned = useAuthStore((state) => state.disowned);

  return (
    <CredentialsForm
      heading="Log in"
      submitLabel="Log in"
      passwordAutoComplete="current-password"
      rules={loginRules}
      submit={login}
      messageFor={unauthorized}
      // Nothing the User did put them back here, so say so. Without this the
      // server dropping a credential mid-visit is indistinguishable from
      // having logged out on purpose.
      notice={disowned ? "The server no longer accepts your credential." : undefined}
      footer={<>No account yet? <Link to="/signup">Sign up</Link></>}
    />
  );
}

function unauthorized({ status }: { status: number }): ServerMessage | undefined {
  // Form-level, not pinned to a field: the server will not say which half was
  // wrong, because that would tell an attacker which usernames exist.
  if (status === 401) return { message: "Incorrect username or password" };
  return undefined;
}
