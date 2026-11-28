// What only the desktop app (VITE_DESKTOP build) does in the page, started
// from main.tsx: system notifications for new mail and opening the paths the
// Rust side asks for (mailto: links, the tray). Loaded as its own chunk,
// never in the web app.

import { api, subscribeEvents, type ServerEvent } from "@/api";
import { invoke, listen } from "./bridge";

type Prefs = { privacy: "full" | "private"; mail: boolean };

let prefs: { value: Prefs | null; at: number } = { value: null, at: 0 };

/** The user's notification settings (Settings -> Notifications), read at most every five minutes. */
async function notifyPrefs(): Promise<Prefs | null> {
  if (Date.now() - prefs.at < 5 * 60_000) return prefs.value;
  try {
    const info = await api.get<{ prefs: Prefs }>("/api/notifications/push");
    prefs = { value: info.prefs, at: Date.now() };
  } catch {
    prefs = { value: null, at: Date.now() };
  }
  return prefs.value;
}

const newMessage = () => (document.documentElement.lang === "en" ? "New message" : "Neue Nachricht");

/**
 * New unseen mail in the inbox while the window is not in front: a system
 * notification. Sender and subject only with the "full" privacy setting
 * (like Web Push, internal/notify); the subject of sealed mail is decrypted
 * here, with the keys of this window, never by the server.
 */
async function onEvent(ev: ServerEvent): Promise<void> {
  if (ev.type !== "message.added" || !ev.messageId) return;
  if (document.visibilityState === "visible" && document.hasFocus()) return;
  const p = await notifyPrefs();
  if (!p?.mail) return;
  const [{ mailApi }, sealed] = await Promise.all([import("@/features/mail/api"), import("@/features/mail/sealed")]);
  const page = await mailApi.list("inbox", null, 20).catch(() => null);
  const m = page?.items.find(x => x.id === ev.messageId);
  if (!m || m.seen) return;
  let title = newMessage();
  let body = "";
  if (p.privacy === "full") {
    const from = m.from[0];
    title = from ? (from.name?.trim() || from.email) : title;
    if (m.sealed) {
      await sealed.requestMetas([m]).catch(() => {});
      if (sealed.sealedState(m) === "plain") body = sealed.withMeta(m).subject;
    } else {
      body = m.subject;
    }
    if (!body.trim()) body = newMessage();
  }
  await invoke("notify", { title, body, path: `/mail/inbox/${m.id}` }).catch(() => {});
}

/** Goes to an in-app path the Rust side asks for (BrowserRouter follows popstate). */
function go(path: string): void {
  if (!path.startsWith("/") || path.startsWith("//")) return;
  window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

export function startDesktop(): void {
  subscribeEvents(ev => { void onEvent(ev).catch(() => {}); }, ["message.added"]);
  void listen<string>("uplance:open", go);
}
