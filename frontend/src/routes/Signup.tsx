import { Link } from "react-router-dom";

import { CredentialsForm, type ServerMessage } from "../components/CredentialsForm";
import { useAuthStore } from "../store/auth";
import { registrationRules } from "../validation";

export function Signup() {
  const register = useAuthStore((state) => state.register);

  return (
    <CredentialsForm
      heading="Sign up"
      submitLabel="Sign up"
      passwordAutoComplete="new-password"
      rules={registrationRules}
      submit={register}
      messageFor={taken}
      footer={<>Already have an account? <Link to="/login">Log in</Link></>}
    />
  );
}

function taken({ status }: { status: number }): ServerMessage | undefined {
  if (status === 409) return { field: "username", message: "That username is taken" };
  return undefined;
}
