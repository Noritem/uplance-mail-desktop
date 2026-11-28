import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, errorMessage, isApiError, useSession, type SessionInfo } from "@/api";
import { useToast } from "@/components/providers";
import { AuthCard, AuthLayout } from "@/components/shell";
import { Alert, Button, Divider, Field, Input, PasswordInput } from "@/components/ui";
import { LegalLinks } from "@/features/legal/LegalLinks";
import { finishSignIn, signIn, type Step } from "@/crypto/unlock";
import { BRAND } from "@/lib/brand";
import { wasmAvailable } from "@/lib/env";
import { normalizeAccountNumber } from "./accountNumber";
import { MfaStep } from "./MfaStep";
import { StepLine } from "./StepLine";
import { isMfaChallenge, type MfaChallenge } from "./types";
import { useT } from "./i18n";
import { authMethods, legacyRpId, legacySignInURL } from "./legacyPasskey";
import { getPasskey, passkeyProblem, passkeysSupported } from "./webauthn";

/**
 * Sign in. On success the session changes and RequireAnonymous (routes.tsx)
 * sends the user on. Accounts with two-factor authentication get a second
 * step (MfaStep) after the password; a passkey can also sign in on its own.
 */
export function LoginPage() {
  const { adopt } = useSession();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"password" | "passkey" | "legacy" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What the browser is doing with the keys right now (derive, unlock, setup).
  const [step, setStep] = useState<Step | null>(null);
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const [passkeys, setPasskeys] = useState(false);
  const [emailLogin, setEmailLogin] = useState(false);
  // Passkeys of the former web address (legacyPasskey.ts): its host and
  // where its sign-in still opens for browsers that cannot use them here.
  const [legacy, setLegacy] = useState<{ host: string; origin: string } | null>(null);
  const toast = useToast();
  const t = useT();
  const noWasm = !wasmAvailable(); // Argon2id needs WebAssembly (lib/env.ts)

  // Offer "Sign in with a passkey" only where it can work: this browser, this address.
  // The same answer says whether email addresses still work here (transition period).
  useEffect(() => {
    authMethods().then(m => {
      setPasskeys(m.passkeys && passkeysSupported());
      setEmailLogin(m.emailLogin);
      const host = m.legacyPasskeys?.[0];
      if (host && m.legacyOrigin) setLegacy({ host, origin: m.legacyOrigin });
    }, () => undefined);
  }, []);

  function fail(err: unknown) {
    if (isApiError(err, "rate_limited")) setError(t("auth.tooManyAttempts"));
    else if (isApiError(err, "mfa_expired")) setError(t("login.tooLong"));
    else setError(errorMessage(err));
    setBusy(null);
    setStep(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy("password");
    setError(null);
    try {
      const r = await signIn<MfaChallenge>(loginValue(login), password, setStep);
      if (isMfaChallenge(r)) {
        setPassword("");
        setChallenge(r);
        setBusy(null);
        setStep(null);
      } else {
        adopt(r);
      }
    } catch (err) {
      fail(err);
    }
  }

  /** rpId: "" for this address's passkeys, the former address for its old ones. */
  async function withPasskey(rpId = "") {
    setBusy(rpId ? "legacy" : "passkey");
    setError(null);
    try {
      const { token, publicKey } = await api.post<{ token: string; publicKey: Record<string, unknown> }>("/api/auth/passkey/begin", rpId ? { rpId } : {});
      const credential = await getPasskey(publicKey);
      const session = await finishSignIn(await api.post<SessionInfo>("/api/auth/passkey/finish", { token, credential }), setStep);
      const old = legacyRpId(publicKey);
      if (old) toast(t("legacy.suggest", { old, host: location.hostname }));
      adopt(session);
    } catch (err) {
      if (err instanceof DOMException) {
        setError(passkeyProblem(err));
        setBusy(null);
      } else {
        fail(err);
      }
    }
  }

  return (
    <AuthLayout>
      <title>{`${t("landing.signIn")} · ${BRAND}`}</title>
      {challenge ? (
        <MfaStep challenge={challenge} onDone={adopt} onRestart={() => { setChallenge(null); setError(null); }} />
      ) : (
        <AuthCard title={t("landing.signIn")} text={emailLogin ? t("login.textEmail") : t("login.text")}>
          <form onSubmit={submit} className="stack">
            {noWasm && <Alert tone="warn" icon="lock">{t("wasm.needed")}</Alert>}
            {error && <Alert tone="error">{error}</Alert>}
            <Field label={emailLogin ? t("login.accountOrEmail") : t("login.accountNumber")}>
              <Input name="username" autoComplete="username" required autoFocus spellCheck={false} autoCapitalize="none" autoCorrect="off"
                className="mono" value={login} onChange={e => setLogin(e.target.value)} />
            </Field>
            <Field label={t("auth.password")} labelAside={<Link to="/forgot">{t("login.forgot")}</Link>}>
              <PasswordInput name="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
            </Field>
            <Button type="submit" variant="primary" block loading={busy === "password"} disabled={busy === "passkey" || busy === "legacy" || noWasm}>{t("landing.signIn")}</Button>
            {busy === "password" && <StepLine step={step} />}
          </form>
          {passkeys && (
            <>
              <Divider>{t("login.or")}</Divider>
              <Button block icon="key" loading={busy === "passkey"} disabled={busy === "password" || busy === "legacy"} onClick={() => void withPasskey()}>{t("login.passkey")}</Button>
              {legacy && (
                <Button block icon="key" loading={busy === "legacy"} disabled={busy === "password" || busy === "passkey"}
                  onClick={() => void withPasskey(legacy.host)}>{t("legacy.button", { host: legacy.host })}</Button>
              )}
              {(busy === "passkey" || busy === "legacy") && <StepLine step={step} />}
              {legacy && (
                <p className="muted">{t.rich("legacy.fallbackLogin", { host: legacy.host, link: s => <a href={legacySignInURL(legacy.origin)}>{s}</a> })}</p>
              )}
            </>
          )}

          <p className="muted">{t.rich("login.noAccount", { link: s => <Link to="/signup">{s}</Link> })}</p>
        </AuthCard>
      )}
      <LegalLinks />
    </AuthLayout>
  );
}

/** Email addresses go as typed; anything else is sent as a canonical account number. */
function loginValue(v: string): string {
  const s = v.trim();
  return s.includes("@") ? s : normalizeAccountNumber(s);
}
