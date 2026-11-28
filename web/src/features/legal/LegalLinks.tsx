import { Fragment } from "react";
import { Link } from "react-router";
import { useToast } from "@/components/providers";
import { LANGUAGE_NAMES, LOCALES, useLocale } from "@/i18n";
import { useChangeLanguage } from "@/i18n/sync";
import { ClearnetLink } from "./clearnet";
import { ServiceLinks } from "./ServiceLinks";
import { useT } from "./i18n";
import "./legal.css";

export const LEGAL_PAGES = [
  { path: "/impressum", en: "/imprint", de: "Impressum", label: "Imprint", key: "legal.imprint" },
  { path: "/datenschutz", en: "/privacy", de: "Datenschutz", label: "Privacy", key: "legal.privacy" },
  { path: "/nutzungsbedingungen", en: "/terms", de: "Nutzungsbedingungen", label: "Terms", key: "legal.terms" },
  // One path for both languages: the word is the same in German.
  { path: "/whitepaper", en: "/whitepaper", de: "Whitepaper", label: "Whitepaper", key: "legal.whitepaper" },
] as const;

/**
 * Impressum · Datenschutz · Nutzungsbedingungen · Whitepaper · Melden · Lizenzen · DE EN — small and quiet,
 * under a card on the landing, auth and legal pages. The links follow the
 * language; the switch changes it (this device, and the account when signed in).
 * On the Tor onion host all but the whitepaper (which names no operator) go
 * to the clearnet site (clearnet.tsx).
 */
export function LegalLinks() {
  const t = useT();
  const en = useLocale() === "en";
  return (
    <nav className="legal-links" aria-label={t("legal.nav")}>
      {LEGAL_PAGES.map((p, i) => (
        <Fragment key={p.path}>
          {i > 0 && <span aria-hidden>·</span>}
          {p.path === "/whitepaper"
            ? <Link to={p.path}>{t(p.key)}</Link>
            : <ClearnetLink to={en ? p.en : p.path}>{t(p.key)}</ClearnetLink>}
        </Fragment>
      ))}
      <ServiceLinks />
      <span aria-hidden className="lang-sep">·</span>
      <LanguageSwitch />
    </nav>
  );
}

/** DE EN: the current one bright. Signed out it is remembered on this device; signed in, with the account. */
export function LanguageSwitch() {
  const t = useT();
  const locale = useLocale();
  const change = useChangeLanguage();
  const toast = useToast();
  return (
    <span className="lang-switch" role="group" aria-label={t("lang.switch")}>
      {LOCALES.map(l => (
        <button key={l} type="button" lang={l} title={LANGUAGE_NAMES[l]} aria-label={LANGUAGE_NAMES[l]} aria-pressed={l === locale}
          onClick={() => { if (l !== locale) change(l).catch(e => toast.error(e)); }}>
          {l.toUpperCase()}
        </button>
      ))}
    </span>
  );
}
