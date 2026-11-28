import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { api, errorMessage, isApiError, useUser, type Page } from "@/api";
import { useConfirm, useToast } from "@/components/providers";
import {
  Alert, Button, EmptyState, Field, Input, Panel, PanelHead, Row, Rows, Spinner,
} from "@/components/ui";
import type { Domain, DomainAdmin } from "./types";
import { useT } from "./i18n";
import { formatDate, useLoad } from "./util";

/**
 * The "Administrators" tab: people besides the owner who manage this
 * domain's mailboxes and aliases. The owner (and server admins) add and
 * remove them; an administrator sees the list and may step down.
 */
export function AdminsTab({ domain }: { domain: Domain }) {
  const t = useT();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const me = useUser();
  const canGrant = domain.role !== "admin";
  const { data, error, reload } = useLoad(signal => api.get<Page<DomainAdmin>>(`/api/domains/${domain.id}/admins`, { signal }), [domain.id]);
  const [email, setEmail] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFieldError(null);
    try {
      const a = await api.post<DomainAdmin>(`/api/domains/${domain.id}/admins`, { email: email.trim() });
      toast(t("adm.granted", { email: a.email, domain: domain.displayName }));
      setEmail("");
      void reload();
    } catch (err) {
      setFieldError(isApiError(err, "validation_failed") ? err.fields.email ?? err.message : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (a: DomainAdmin) => {
    const self = a.userId === me.id;
    const ok = await confirm(self
      ? { title: t("adm.stepDownTitle", { domain: domain.displayName }), body: t("adm.stepDownBody"), ok: t("adm.stepDown") }
      : { title: t("adm.removeTitle", { email: a.email }), body: t("adm.removeBody"), ok: t("action.remove") });
    if (!ok) return;
    try {
      await api.delete(`/api/domains/${domain.id}/admins/${a.userId}`);
      if (self && !canGrant) {
        toast(t("adm.steppedDown", { domain: domain.displayName }));
        navigate("/domains");
        return;
      }
      toast(t("adm.removed"));
      void reload();
    } catch (err) { toast.error(err); }
  };

  return (
    <Panel>
      <PanelHead title={t("tab.admins")} icon="users" />
      <div className="stack">
        <p className="muted">
          {t("adm.text", { domain: domain.displayName })}
          {domain.kind === "user" && ` ${t("adm.textPlan")}`}
        </p>
        {error && <Alert tone="error">{error}</Alert>}
        {!data ? !error && <Spinner /> : data.items.length === 0 ? (
          <EmptyState icon="users" title={t("adm.empty")}>
            {canGrant ? t("adm.emptyGrant") : t("adm.emptyOwnerOnly")}
          </EmptyState>
        ) : (
          <Rows>
            {data.items.map(a => (
              <Row key={a.userId} icon="user-check" title={a.email}
                sub={<>
                  {a.displayName && <>{a.displayName} · </>}
                  {a.addedBy ? t("adm.addedBy", { date: formatDate(a.createdAt), by: a.addedBy }) : t("adm.added", { date: formatDate(a.createdAt) })}
                </>}
                actions={(canGrant || a.userId === me.id)
                  ? <Button square size="sm" icon="trash" aria-label={t("action.remove")} tooltip={a.userId === me.id ? t("adm.stepDown") : t("action.remove")} onClick={() => void remove(a)} />
                  : undefined}
              />
            ))}
          </Rows>
        )}
        {canGrant && (
          <form className="stack" onSubmit={add}>
            <Field label={t("adm.add")} hint={fieldError ?? t("adm.addHint")}>
              <Input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" required />
            </Field>
            <div className="btn-row"><Button type="submit" variant="primary" icon="plus" loading={busy} disabled={!email.trim()}>{t("action.add")}</Button></div>
          </form>
        )}
      </div>
    </Panel>
  );
}
