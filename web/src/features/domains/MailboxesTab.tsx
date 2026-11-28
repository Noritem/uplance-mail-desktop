import { useState, type FormEvent } from "react";
import { api, errorMessage, isApiError, type Page } from "@/api";
import { useConfirm, useToast } from "@/components/providers";
import {
  Alert, Button, Chip, Dialog, EmptyState, Field, Input, Meter, PanelHead, Panel, Row, Rows, Spinner, Status,
} from "@/components/ui";
import { NewPasswordField } from "@/features/auth/PasswordStrength";
import { checkPassword, MIN_PASSWORD_LENGTH } from "@/lib/passwordPolicy";
import type { Domain, Limits, Mailbox } from "./types";
import { t, useT } from "./i18n";
import { formatBytes, ofLimit, planOf, useLoad } from "./util";

const GB = 1024 ** 3;

type Edit = { kind: "new" } | { kind: "password"; m: Mailbox } | { kind: "quota"; m: Mailbox };

export function MailboxesTab({ domain, limits, onChange }: { domain: Domain; limits: Limits; onChange: () => void }) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, reload } = useLoad(signal => api.get<Page<Mailbox>>(`/api/domains/${domain.id}/mailboxes`, { signal }), [domain.id]);
  const [edit, setEdit] = useState<Edit | null>(null);
  const full = limits.maxMailboxes >= 0 && limits.mailboxes >= limits.maxMailboxes;
  // Domain administrators cannot change the owner's or other administrators' accounts (nor their own here).
  const locked = (m: Mailbox) => domain.role === "admin" && (m.isOwner || m.isAdmin);

  const changed = () => { void reload(); onChange(); };
  const suspend = async (m: Mailbox) => {
    try {
      await api.patch(`/api/domains/${domain.id}/mailboxes/${m.id}`, { suspended: !m.suspended });
      toast(m.suspended ? t("mb.activeAgain") : t("mb.suspended"));
      changed();
    } catch (e) { toast.error(e); }
  };
  const remove = async (m: Mailbox) => {
    if (!(await confirm({ title: t("mb.deleteConfirm", { email: m.email }), body: t("mb.deleteBody"), ok: t("action.delete") }))) return;
    try {
      await api.delete(`/api/domains/${domain.id}/mailboxes/${m.id}`);
      toast(t("mb.deleted"));
      changed();
    } catch (e) { toast.error(e); }
  };

  return (
    <Panel>
      <PanelHead title={t("tab.mailboxes")} icon="inbox"
        aside={<Button size="sm" variant="primary" icon="plus" disabled={!domain.verified || full} onClick={() => setEdit({ kind: "new" })}>{t("mb.new")}</Button>} />
      <div className="stack">
        <p className="muted">{t("mb.text", { limit: ofLimit(limits.mailboxes, limits.maxMailboxes), plan: planOf(domain) })}</p>
        {full && <Alert tone="info">{t("mb.full", { plan: planOf(domain) })}</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
        {!data ? !error && <Spinner /> : data.items.length === 0 ? (
          <EmptyState icon="inbox" title={t("mb.empty")}>{t("mb.emptyText", { domain: domain.displayName })}</EmptyState>
        ) : (
          <Rows>
            {data.items.map(m => (
              <Row key={m.id} icon="mail" title={m.email}
                sub={<>
                  {m.displayName && <>{m.displayName} · </>}
                  {m.quotaBytes > 0
                    ? t("mb.usedOf", { used: formatBytes(m.usedBytes), quota: formatBytes(m.quotaBytes) })
                    : t("mb.used", { used: formatBytes(m.usedBytes) })}
                  {m.quotaBytes > 0 && <Meter value={m.usedBytes} max={m.quotaBytes} className="mt-sm" />}
                </>}
                aside={(m.suspended || m.isAdmin) ? <span className="btn-row">
                  {m.isAdmin && <Chip tone="admin">{t("role.admin")}</Chip>}
                  {m.suspended && <Status tone="danger">{t("mb.suspendedChip")}</Status>}
                </span> : undefined}
                actions={locked(m) ? undefined : <>
                  <Button square size="sm" icon="key" aria-label={t("mb.resetPassword")} tooltip={t("mb.resetPassword")} onClick={() => setEdit({ kind: "password", m })} />
                  <Button square size="sm" icon="drive" aria-label={t("mb.quota")} tooltip={t("mb.quota")} onClick={() => setEdit({ kind: "quota", m })} />
                  {!m.isOwner && <Button square size="sm" icon={m.suspended ? "play" : "stop"} aria-label={m.suspended ? t("mb.unsuspend") : t("mb.suspend")} tooltip={m.suspended ? t("mb.unsuspend") : t("mb.suspend")} onClick={() => void suspend(m)} />}
                  {!m.isOwner && <Button square size="sm" icon="trash" aria-label={t("action.delete")} tooltip={t("action.delete")} onClick={() => void remove(m)} />}
                </>}
              />
            ))}
          </Rows>
        )}
      </div>
      {edit?.kind === "new" && <NewMailbox domain={domain} limits={limits} onClose={() => setEdit(null)} onDone={changed} />}
      {edit?.kind === "password" && <PasswordDialog domain={domain} m={edit.m} onClose={() => setEdit(null)} />}
      {edit?.kind === "quota" && <QuotaDialog domain={domain} limits={limits} m={edit.m} onClose={() => setEdit(null)} onDone={changed} />}
    </Panel>
  );
}

/** Live t: the dialogs that show it call useT(). */
function quotaHint(limits: Limits, domain: Domain) {
  if (limits.maxQuotaBytes <= 0) return t("mb.quotaUnlimited");
  const max = formatBytes(limits.maxQuotaBytes);
  if (domain.kind === "platform") return t("mb.quotaPlatform", { max });
  return domain.role === "owner" ? t("mb.quotaOwner", { max }) : t("mb.quotaAdmin", { max });
}

function NewMailbox({ domain, limits, onClose, onDone }: { domain: Domain; limits: Limits; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const toast = useToast();
  const [form, setForm] = useState({ localPart: "", displayName: "", password: "", quotaGB: "" });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [k]: e.target.value }));
  // The same rule as the server's (internal/auth/passwordpolicy.go), live.
  const problem = checkPassword(form.password, [form.localPart, form.displayName]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem) return;
    setBusy(true);
    setFields({});
    setError(null);
    try {
      await api.post(`/api/domains/${domain.id}/mailboxes`, {
        localPart: form.localPart, displayName: form.displayName, password: form.password,
        quotaBytes: form.quotaGB ? Math.round(Number(form.quotaGB) * GB) : 0,
      });
      toast(t("mb.created"));
      onDone();
      onClose();
    } catch (err) {
      if (isApiError(err, "validation_failed")) setFields(err.fields);
      else setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={t("mb.new")}>
      <form className="stack" onSubmit={submit}>
        <Field label={t("mb.address")} hint={fields.localPart ?? `@${domain.displayName}`}>
          <Input value={form.localPart} onChange={set("localPart")} placeholder="anna" autoFocus required autoCapitalize="off" spellCheck={false} />
        </Field>
        <Field label={t("mb.name")} hint={fields.displayName}><Input value={form.displayName} onChange={set("displayName")} placeholder="Anna Schmidt" /></Field>
        <NewPasswordField label={t("mb.password")} required other value={form.password} problem={problem} error={fields.password}
          hint={t("mb.passwordHint", { min: MIN_PASSWORD_LENGTH })}
          onChange={v => { setForm(f => ({ ...f, password: v })); if (fields.password) setFields(({ password: _, ...rest }) => rest); }} />
        <Field label={t("mb.quotaGb")} hint={fields.quotaBytes ?? quotaHint(limits, domain)}>
          <Input type="number" min="0.1" step="0.1" value={form.quotaGB} onChange={set("quotaGB")} placeholder={limits.maxQuotaBytes > 0 ? "1" : t("word.unlimited")} />
        </Field>
        {error && <Alert tone="error">{error}</Alert>}
        <div className="btn-row">
          <Button onClick={onClose}>{t("action.cancel")}</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!!problem}>{t("action.create")}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function PasswordDialog({ domain, m, onClose }: { domain: Domain; m: Mailbox; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const [pw, setPw] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The same rule as the server's (internal/auth/passwordpolicy.go), live.
  const problem = checkPassword(pw, [m.email, m.displayName]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (problem) return;
    setBusy(true);
    try {
      await api.post(`/api/domains/${domain.id}/mailboxes/${m.id}/password`, { password: pw });
      toast(t("mb.passwordChanged"));
      onClose();
    } catch (err) {
      setError(isApiError(err, "validation_failed") ? err.fields.password ?? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={t("mb.newPasswordFor", { email: m.email })}>
      <form className="stack" onSubmit={submit}>
        <NewPasswordField label={t("mb.newPassword")} autoFocus required other value={pw} problem={problem} error={error}
          hint={t("mb.newPasswordHint", { min: MIN_PASSWORD_LENGTH })} onChange={v => { setPw(v); setError(null); }} />
        <div className="btn-row"><Button onClick={onClose}>{t("action.cancel")}</Button><Button type="submit" variant="primary" loading={busy} disabled={!!problem}>{t("action.save")}</Button></div>
      </form>
    </Dialog>
  );
}

function QuotaDialog({ domain, limits, m, onClose, onDone }: { domain: Domain; limits: Limits; m: Mailbox; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const toast = useToast();
  const [gb, setGb] = useState(m.quotaBytes > 0 ? String(+(m.quotaBytes / GB).toFixed(2)) : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.patch(`/api/domains/${domain.id}/mailboxes/${m.id}`, { quotaBytes: gb ? Math.round(Number(gb) * GB) : 0 });
      toast(t("mb.quotaSaved"));
      onDone();
      onClose();
    } catch (err) {
      setError(isApiError(err, "validation_failed") ? err.fields.quotaBytes ?? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} title={t("mb.quotaOf", { email: m.email })}>
      <form className="stack" onSubmit={submit}>
        <p className="muted">{t("mb.usedNow", { used: formatBytes(m.usedBytes) })}</p>
        <Field label={t("mb.quotaGb")} hint={error ?? quotaHint(limits, domain)}>
          <Input type="number" min="0.1" step="0.1" value={gb} onChange={e => setGb(e.target.value)} autoFocus />
        </Field>
        <div className="btn-row"><Button onClick={onClose}>{t("action.cancel")}</Button><Button type="submit" variant="primary" loading={busy}>{t("action.save")}</Button></div>
      </form>
    </Dialog>
  );
}
