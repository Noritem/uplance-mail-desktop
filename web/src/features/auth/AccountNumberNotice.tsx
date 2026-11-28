import { useEffect, useRef, useState } from "react";
import { api, useSession } from "@/api";
import { useToast } from "@/components/providers";
import { Button, ButtonRow } from "@/components/ui";
import { useT } from "@/i18n";
import { AccountNumberSecret } from "./AccountNumberSecret";

const LATER_KEY = "uplance.accountNumberLater";

function laterChosen(): boolean {
  try { return sessionStorage.getItem(LATER_KEY) === "1"; } catch { return false; }
}

/**
 * A calm reminder at the bottom of every signed-in page until the user says
 * they saved their account number. "Later" hides it for this browser session.
 * Rendered once by AppPage. It never covers the page: while it shows, its
 * height (--acct-notice-h on the root) becomes room at the bottom of the
 * frame (account-number.css), so the last rows and buttons stay reachable.
 */
export function AccountNumberNotice() {
  const s = useSession();
  const toast = useToast();
  const [hidden, setHidden] = useState(laterChosen);
  const [busy, setBusy] = useState(false);
  const t = useT();
  const ref = useRef<HTMLElement>(null);
  const shown = s.status === "authenticated" && s.user.accountNumberConfirmed === false && !!s.user.accountNumber && !hidden;

  useEffect(() => {
    const el = ref.current;
    const root = document.documentElement;
    if (!shown || !el) return;
    const set = () => root.style.setProperty("--acct-notice-h", `${Math.ceil(el.getBoundingClientRect().height)}px`);
    set();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(set) : null;
    ro?.observe(el);
    window.addEventListener("resize", set);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", set);
      root.style.removeProperty("--acct-notice-h");
    };
  }, [shown]);

  if (s.status !== "authenticated" || s.user.accountNumberConfirmed !== false || !s.user.accountNumber || hidden) return null;

  async function confirm() {
    setBusy(true);
    try {
      await api.post("/api/account/account-number/confirm");
      await s.refresh();
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  }

  function later() {
    try { sessionStorage.setItem(LATER_KEY, "1"); } catch { /* private mode: hide just for now */ }
    setHidden(true);
  }

  return (
    <section ref={ref} className="acct-notice" role="region" aria-label={t("acctNo.title")}>
      <h2>{t("acctNo.title")}</h2>
      <AccountNumberSecret number={s.user.accountNumber} />
      <p>{t("acctNo.text")}</p>
      <ButtonRow>
        <Button onClick={later} disabled={busy}>{t("acctNo.later")}</Button>
        <Button variant="primary" loading={busy} onClick={() => void confirm()}>{t("acctNo.saved")}</Button>
      </ButtonRow>
    </section>
  );
}
