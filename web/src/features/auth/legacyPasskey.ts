// Passkeys of the former web address (internal/auth/passkey.go, "Moved web
// app"). The app moved from mail.uplance.cloud to uplance.email; passkeys
// made on the old address keep working here in browsers with WebAuthn
// Related Origin Requests (Chrome/Edge 128+, Safari 18+). Where a browser
// cannot, the old address still serves the sign-in once (/login?legacy=1).
// After a sign-in with such a passkey the app suggests adding a new one.

import { useEffect, useState } from "react";
import { api } from "@/api";

/** GET /api/auth/methods */
export type AuthMethods = {
  passkeys: boolean;
  emailLogin: boolean;
  /** Relying party IDs of the former web address whose passkeys work here. */
  legacyPasskeys?: string[];
  /** https://<former address>: where its sign-in still opens with ?legacy=1. */
  legacyOrigin?: string;
};

let methods: Promise<AuthMethods> | null = null;

/** The sign-in methods of this address (fetched once per page load). */
export function authMethods(): Promise<AuthMethods> {
  methods ??= api.get<AuthMethods>("/api/auth/methods").catch(e => { methods = null; throw e; });
  return methods;
}

/** The former web address's sign-in, for browsers that cannot use its passkeys here. */
export function legacySignInURL(origin: string): string {
  return origin.replace(/\/+$/, "") + "/login?legacy=1";
}

/** The former address whose passkeys work here, and where its sign-in is; nulls while loading or if none. */
export function useLegacyPasskeys(): { host: string | null; origin: string | null } {
  const [state, setState] = useState<{ host: string | null; origin: string | null }>({ host: null, origin: null });
  useEffect(() => {
    let live = true;
    authMethods().then(m => {
      if (live) setState({ host: m.legacyPasskeys?.[0] ?? null, origin: m.legacyOrigin ?? null });
    }, () => undefined);
    return () => { live = false; };
  }, []);
  return state;
}

/**
 * The relying party a passkey prompt used, when it is not this address
 * itself: a passkey of the former web address. null otherwise.
 */
export function legacyRpId(publicKey: Record<string, unknown>): string | null {
  const rpId = typeof publicKey.rpId === "string" ? publicKey.rpId.toLowerCase() : "";
  return rpId && rpId !== location.hostname.toLowerCase() ? rpId : null;
}
