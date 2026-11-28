import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { api, errorMessage, isApiError, query, useSession } from "@/api";
import { AuthCard, AuthLayout } from "@/components/shell";
import { Alert, Button, ButtonLink, Field, Input, PasswordInput, Spinner } from "@/components/ui";
import { LegalLinks } from "@/features/legal/LegalLinks";
import { resetPassword, type Step } from "@/crypto/unlock";
import { BRAND } from "@/lib/brand";
import { wasmAvailable } from "@/lib/env";
import { checkPassword } from "@/lib/passwordPolicy";
import { formatAccountNumber } from "./accountNumber";
import { AccountNumberSecret } from "./AccountNumberSecret";
import { t as tLive, useT } from "./i18n";
import { MfaStep } from "./MfaStep";
import { NewPasswordField } from "./PasswordStrength";
import { StepLine } from "./StepLine";
import { isMfaChallenge, type MfaChallenge } from "./types";

/** The page behind the mailed reset link: choose a new password, then you're signed in. */
export function ResetPage() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const { adopt } = useSession();
  const navigate = useNavigate();
  const [email, setEmail] = useState<string | null>(null);
  // The account's number: who forgot it learns it here (the link already grants access).
  const [number, setNumber] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server's refusal of the new password, shown under its field.
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  // Optional: keeps the encrypted mail readable (docs/E2EE.md). Without it
  // the account gets a new key, and the answer carries the new recovery key.
  const [recoveryKey, setRecoveryKey] = useState("");
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  // Two-factor authentication survives a password reset: the new password is only the first step.
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const t = useT();
  const noWasm = !wasmAvailable(); // Argon2id needs WebAssembly (lib/env.ts)

  useEffect(() => {
    if (!token) { setInvalid(tLive("reset.incomplete")); return; }
    api.get<{ email: string; accountNumber?: string }>("/api/auth/recover/token" + query({ token }))
      .then(r => { setEmail(r.email); setNumber(r.accountNumber ?? ""); })
      .catch(e => setInvalid(errorMessage(e)));
  }, [token]);

  // The server never sees the new password (docs/E2EE.md): its rule is checked here.
  const problem = checkPassword(password, [email ?? "", number]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (problem) return;
    if (password !== again) { setError(t("reset.mismatch")); return; }
    setBusy(true);
    setError(null);
    setPasswordError(null);
    setRecoveryError(null);
    try {
      const info = await resetPassword<MfaChallenge>(token, password, recoveryKey.trim(), setStep);
      setStep(null);
      if (isMfaChallenge(info)) setChallenge(info);
      else adopt(info, "reset");
    } catch (err) {
      setStep(null);
      if (isApiError(err, "invalid_token")) setInvalid(err.message);
      else if (isApiError(err) && err.fields?.recoveryKey) setRecoveryError(err.fields.recoveryKey);
      else if (isApiError(err) && err.fields?.password) setPasswordError(err.fields.password);
      else setError(errorMessage(err));
      setBusy(false);
    }
  }

  let content;
  if (challenge) {
    content = <MfaStep challenge={challenge} notice={t("reset.saved")} onDone={info => adopt(info, "reset")} onRestart={() => navigate("/login", { replace: true })} />;
  } else if (invalid) {
    content = (
      <AuthCard title={t("reset.invalidTitle")} text={invalid}>
        <ButtonLink to="/forgot" variant="primary" block>{t("reset.requestNew")}</ButtonLink>
      </AuthCard>
    );
  } else if (email === null) {
    content = <Spinner large />;
  } else {
    content = (
      <AuthCard title={t("reset.title")} text={t.rich("reset.text", { b: s => <b>{s}</b>, email })}>
        <form onSubmit={submit} className="stack">
          {noWasm && <Alert tone="warn" icon="lock">{t("wasm.needed")}</Alert>}
          {error && <Alert tone="error">{error}</Alert>}
          {number && (
            <Field label={t("acctNo.title")} hint={t("reset.numberHint")}>
              <AccountNumberSecret number={number} />
            </Field>
          )}
          <input type="text" name="username" autoComplete="username" value={number ? formatAccountNumber(number) : email} readOnly hidden />
          <NewPasswordField label={t("reset.newPassword")} name="new-password" required autoFocus value={password} problem={problem} error={passwordError}
            onChange={v => { setPassword(v); setPasswordError(null); }} />
          <Field label={t("reset.repeat")}>
            <PasswordInput name="new-password-2" autoComplete="new-password" required value={again} onChange={e => setAgain(e.target.value)} />
          </Field>
          <Field label={t("reset.recoveryKey")} hint={recoveryError ?? t("reset.recoveryHint")}>
            <Input className="mono" name="recovery-key" autoComplete="off" autoCapitalize="characters" spellCheck={false}
              value={recoveryKey} onChange={e => { setRecoveryKey(e.target.value); setRecoveryError(null); }} placeholder="ABCD EFGH IJKL MNOP …" />
          </Field>
          <Button type="submit" variant="primary" block loading={busy} disabled={!!problem || !again || noWasm}>{t("reset.submit")}</Button>
          {busy && <StepLine step={step} />}
        </form>
      </AuthCard>
    );
  }

  return (
    <AuthLayout>
      <title>{`${t("reset.newPassword")} · ${BRAND}`}</title>
      {content}
      <LegalLinks />
    </AuthLayout>
  );
}
