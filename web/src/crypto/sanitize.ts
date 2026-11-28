// The browser's sanitizer for mail HTML (docs/E2EE.md, stage B): a strict
// DOMPurify allow-list. No scripts, frames, objects, forms or event
// handlers; CSS without @import, @font-face, positioning or anything that
// loads (url(), image-set(), cross-fade() …: cleanCss); remote images never
// reach the message frame: each one is held back as a placeholder that
// names its index in remoteUrls (data-remote="<i>"), and only when the
// reader allows images does the app page fetch them through the image proxy
// with its own session and put them in as data: URLs (withRemoteImages,
// clientmsg.ts loadRemoteImages); tracking pixels dropped; tracking
// parameters removed from links; links open in a new tab without referrer;
// cid: references resolved to the message's own parts. The result is still
// shown in a sandboxed iframe without scripts, whose own CSP allows images
// from data: only (util.ts frameDocument). Mirrors internal/webmail/sanitize.go.
//
// HTML from outside that lands in the app's own document (quoted replies and
// forwards, signatures, pasted HTML) goes through sanitizeQuoteHtml, a
// stricter profile: there CSS would restyle the whole app, and its requests
// carry the session cookie. So no <style>, no class or id, and inline styles
// only from a short list of properties with plain values.
//
// Trusted Types (lib/tt.ts): this module owns the policies uplance-quote
// (sanitizeQuoteHtml's output for the app's own document: trustedQuoteHtml)
// and uplance-parse (DOMParser input; the document is inert: parseInert).
// Only imports dompurify and lib/tt.ts, so web/scripts/mail-check.mjs can
// run it in Node.

import DOMPurify, { type Config, type DOMPurify as Purifier } from "dompurify";
import { htmlPolicy, type SafeHTML } from "../lib/tt.ts";

const quotePolicy = htmlPolicy("uplance-quote");
const parsePolicy = htmlPolicy("uplance-parse");

/**
 * An inert document of html (DOMParser): nothing in it runs or loads. Use it
 * to read or rewrite HTML; what goes back into the page goes through the
 * sanitizer. parser: jsdom's in mail-check.mjs.
 */
export function parseInert(html: string, parser?: DOMParser): Document {
  if (parser) return parser.parseFromString(html, "text/html");
  return new DOMParser().parseFromString(parsePolicy(html) as unknown as string, "text/html");
}

export type SanitizeOptions = {
  /** Content-ID (without brackets, any case) → URL of the inline part (data: or blob:). */
  cid?: (id: string) => string | undefined;
};

/**
 * remoteUrls: the remote images held back, each once, in order; an <img
 * data-remote="i"> placeholder stands for remoteUrls[i].
 */
export type Sanitized = { html: string; blockedImages: number; remoteUrls: string[] };

/** At most this many distinct remote images get an index (mirrors the server). */
export const MAX_REMOTE_URLS = 500;

const TAGS = [
  "a", "abbr", "address", "b", "bdi", "bdo", "big", "blockquote", "br", "caption", "center", "cite", "code", "col",
  "colgroup", "dd", "del", "dfn", "div", "dl", "dt", "em", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img",
  "ins", "kbd", "li", "mark", "ol", "p", "pre", "q", "s", "samp", "small", "span", "strike", "strong", "style", "sub",
  "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "tt", "u", "ul", "var", "wbr",
];

const ATTRS = [
  "href", "src", "alt", "title", "width", "height", "align", "valign", "bgcolor", "color", "border", "cellpadding",
  "cellspacing", "colspan", "rowspan", "style", "dir", "lang", "face", "size", "start", "type", "class", "span", "nowrap",
];

const CONFIG: Config = {
  ALLOWED_TAGS: TAGS,
  ALLOWED_ATTR: ATTRS,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  // DOMPurify's own URI check stays; the hook below narrows links to
  // http(s), mailto and fragments, and images to cid:, data: and http(s).
  ALLOW_UNKNOWN_PROTOCOLS: false,
  FORBID_TAGS: ["script", "iframe", "frame", "frameset", "object", "embed", "applet", "form", "input", "button", "textarea",
    "select", "option", "link", "meta", "base", "svg", "math", "audio", "video", "source", "template", "noscript"],
  FORCE_BODY: true,
  WHOLE_DOCUMENT: false,
  RETURN_TRUSTED_TYPE: false,
};

/** Elements nested deeper than this lose their tags (their content stays). */
export const MAX_HTML_DEPTH = 100;

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "keygen", "link", "meta", "param", "source", "track", "wbr"]);
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);

/**
 * Flattens HTML nested deeper than max: the tags of elements beyond it are
 * dropped, their text kept. One pass over the string, before DOMPurify (which
 * takes seconds on 50,000 nested elements); it only ever removes tags, and
 * DOMPurify still sanitizes what is left.
 */
export function flattenDeepHtml(html: string, max = MAX_HTML_DEPTH): string {
  const tag = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/g;
  // Cheap test first: mail that is not deep comes back as it was.
  let opens = 0;
  for (let i = html.indexOf("<"); i >= 0 && opens <= max; i = html.indexOf("<", i + 1)) if (/[a-zA-Z]/.test(html[i + 1] ?? "")) opens++;
  if (opens <= max) return html;
  const stack: { name: string; kept: boolean }[] = [];
  let depth = 0;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(html))) {
    const [whole, close, rawName] = m;
    if (!rawName) continue; // a comment
    const name = rawName.toLowerCase();
    let keep = true;
    if (close) {
      // The nearest open element of that name (a stray end tag stays for DOMPurify).
      let at = stack.length - 1;
      while (at >= 0 && at >= stack.length - 256 && stack[at].name !== name) at--;
      if (at >= 0 && stack[at].name === name) {
        keep = stack[at].kept;
        for (const s of stack.splice(at)) if (s.kept) depth--;
      }
    } else if (!VOID_TAGS.has(name) && !whole.endsWith("/>")) {
      keep = depth < max;
      stack.push({ name, kept: keep });
      if (keep) depth++;
      if (RAW_TEXT.has(name)) {
        // Their content is text, not tags: skip to the end tag.
        const end = html.toLowerCase().indexOf("</" + name, tag.lastIndex);
        if (end >= 0) {
          out += html.slice(last, keep ? tag.lastIndex : m.index);
          last = keep ? tag.lastIndex : end;
          tag.lastIndex = end;
          continue;
        }
      }
    }
    if (!keep) {
      out += html.slice(last, m.index);
      last = m.index + whole.length;
    }
  }
  return out + html.slice(last);
}

/**
 * Sanitizes mail HTML. purify: a DOMPurify instance bound to a window (the
 * page's by default; mail-check.mjs passes one on jsdom). HTML nested
 * deeper than MAX_HTML_DEPTH is flattened first.
 */
export function sanitizeMailHtml(html: string, opts: SanitizeOptions = {}, purify: Purifier = DOMPurify): Sanitized {
  html = flattenDeepHtml(html);
  let blocked = 0;
  const remoteUrls = new Map<string, number>();
  const elementHook = (node: Node, data: { tagName: string }) => {
    if (data.tagName === "style" && node.textContent !== null) node.textContent = cleanCss(node.textContent, true);
  };
  const attrHook = (node: Element) => {
    if (node.hasAttribute("style")) {
      const css = cleanCss(node.getAttribute("style") ?? "", false);
      if (css) node.setAttribute("style", css);
      else node.removeAttribute("style");
    }
    const tag = node.tagName.toLowerCase();
    if (tag === "a") {
      const href = (node.getAttribute("href") ?? "").trim();
      if (/^https?:/i.test(href)) node.setAttribute("href", stripTracking(href));
      else if (!/^(mailto:|#)/i.test(href)) node.removeAttribute("href");
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
      return;
    }
    if (tag !== "img") return;
    node.removeAttribute("srcset");
    const src = (node.getAttribute("src") ?? "").trim();
    if (/^cid:/i.test(src)) {
      const url = opts.cid?.(cidOf(src));
      if (url) node.setAttribute("src", url);
      else node.removeAttribute("src");
      return;
    }
    if (/^(data:image\/|blob:)/i.test(src)) return;
    if (!/^https?:/i.test(src)) {
      node.removeAttribute("src");
      return;
    }
    if (isTrackingPixel(node, src)) {
      node.parentNode?.removeChild(node);
      return;
    }
    // Never a remote URL in the frame: a placeholder that names its index.
    blocked++;
    let i = remoteUrls.get(src);
    if (i === undefined && remoteUrls.size < MAX_REMOTE_URLS) remoteUrls.set(src, (i = remoteUrls.size));
    node.removeAttribute("src");
    node.setAttribute("data-remote", i === undefined ? "x" : String(i));
  };
  purify.addHook("uponSanitizeElement", elementHook as never);
  purify.addHook("afterSanitizeAttributes", attrHook as never);
  try {
    const out = purify.sanitize(html, CONFIG) as unknown as string;
    return { html: out, blockedImages: blocked, remoteUrls: [...remoteUrls.keys()] };
  } finally {
    purify.removeHook("afterSanitizeAttributes", attrHook as never);
    purify.removeHook("uponSanitizeElement", elementHook as never);
  }
}

function cidOf(src: string): string {
  let id = src.slice(4).trim();
  try {
    id = decodeURIComponent(id);
  } catch {
    // keep as is
  }
  return id.replace(/^<|>$/g, "").toLowerCase();
}

/**
 * The sanitized HTML (sanitizeMailHtml, or the server's: the same
 * placeholders) with the remote images the app page loaded: every <img
 * data-remote="i"> whose remoteUrls[i] has a data:image/ URL in loaded gets
 * it as src; the others stay placeholders. Nothing else changes. parser: a
 * DOMParser (the page's by default; mail-check.mjs passes jsdom's). The
 * document it parses is inert: nothing loads.
 */
export function withRemoteImages(html: string, urls: string[], loaded: (url: string) => string | undefined, parser?: DOMParser): string {
  if (!html.includes("data-remote")) return html;
  const doc = parseInert("<!doctype html><html><head></head><body>" + html, parser);
  let changed = false;
  for (const img of doc.body.querySelectorAll("img[data-remote]")) {
    const i = img.getAttribute("data-remote") ?? "";
    const url = /^\d+$/.test(i) ? urls[Number(i)] : undefined;
    const data = url ? loaded(url) : undefined;
    if (!data || !/^data:image\//i.test(data)) continue;
    img.removeAttribute("data-remote");
    img.setAttribute("src", data);
    changed = true;
  }
  return changed ? doc.body.innerHTML : html;
}

// ── CSS ────────────────────────────────────────────────────────────────────

const BAD_PROP = /^(position|behavior|-moz-binding|content|cursor|pointer-events|z-index)$/i;

/**
 * Properties that take an image (or another resource): a quoted string in
 * them goes with the declaration (content keeps only "").
 */
const IMAGE_PROP = /^(-webkit-|-moz-)?(background(-image)?|list-style(-image)?|border-image(-source)?|content|cursor|mask(-image|-border(-source)?)?|shape-outside|filter|clip-path|offset-path|box-reflect)$/i;

/**
 * CSS functions that load or reference something: url(), src(), image(),
 * image-set() and -webkit-image-set(), cross-fade(), element(), paint(),
 * with any prefix. Their name is spoiled, so the declaration is invalid and
 * the browser drops it.
 */
const LOADING_FN = /[a-z0-9_-]*(url|src|image|image-set|cross-fade|element|paint)\s*\(/gi;

/**
 * CSS of a style element (sheet) or attribute: comments, escapes, @import,
 * @font-face, every function that loads something (LOADING_FN),
 * expression() and -moz-binding go, and so do quoted strings in properties
 * that take images; for attributes, positioning and the like too.
 */
export function cleanCss(css: string, sheet: boolean): string {
  let s = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\\/g, "");
  s = s.replace(/@import[^;]*;?/gi, "").replace(/@font-face\s*{[^}]*}/gi, "");
  s = s.replace(/url\s*\([^)]*\)/gi, "none").replace(LOADING_FN, "x-blocked(").replace(/expression\s*\(/gi, "x(").replace(/javascript:/gi, "");
  if (sheet) {
    s = s.replace(/position\s*:\s*(fixed|sticky)/gi, "position:static");
    return s.replace(/{([^{}]*)}/g, (_, body: string) => "{" + declarations(body, true) + "}");
  }
  return declarations(s, false);
}

/** The declarations of a rule (sheet) or a style attribute that may stay. */
function declarations(css: string, sheet: boolean): string {
  return css.split(";").map(d => d.trim()).filter(d => {
    const i = d.indexOf(":");
    if (i < 0) return false;
    const prop = d.slice(0, i).trim();
    const value = d.slice(i + 1).trim();
    if (!sheet && BAD_PROP.test(prop)) return false;
    if (IMAGE_PROP.test(prop) && /["']/.test(value)) return /^content$/i.test(prop) && /^(""|'')$/.test(value);
    return true;
  }).join("; ");
}

// ── the strict profile: HTML in the app's own document ─────────────────────

/** Inline styles the strict profile keeps (sanitizeQuoteHtml). */
const QUOTE_PROPS = new Set([
  "color", "background-color", "font-weight", "font-style",
  "text-decoration", "text-decoration-line", "text-decoration-color", "text-decoration-style", "text-align",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "border", "border-top", "border-right", "border-bottom", "border-left", "border-color", "border-style", "border-width",
]);

/**
 * A style attribute in the strict profile: only QUOTE_PROPS, with plain
 * values (words, numbers, colours, rgb()/hsl()): no quotes, no other
 * functions, no !important, and no negative margins (nothing overlaps).
 */
export function quoteCss(css: string): string {
  const out: string[] = [];
  for (const d of css.replace(/\/\*[\s\S]*?\*\//g, "").split(";")) {
    const i = d.indexOf(":");
    if (i < 0) continue;
    const prop = d.slice(0, i).trim().toLowerCase();
    const value = d.slice(i + 1).trim();
    if (!QUOTE_PROPS.has(prop) || !value || value.length > 200) continue;
    if (!/^[#a-z0-9\s.,%()+-]*$/i.test(value)) continue;
    if ([...value.matchAll(/([a-z-]*)\s*\(/gi)].some(m => !/^(rgba?|hsla?)$/i.test(m[1]))) continue;
    if (prop.startsWith("margin") && /(^|[\s(,])-/.test(value)) continue;
    out.push(`${prop}: ${value}`);
  }
  return out.join("; ");
}

const QUOTE_CONFIG: Config = {
  ...CONFIG,
  ALLOWED_TAGS: TAGS.filter(t => t !== "style"),
  ALLOWED_ATTR: ATTRS.filter(a => a !== "class"),
  FORBID_TAGS: [...(CONFIG.FORBID_TAGS ?? []), "style"],
};

/** The class of the compose editor's signature slot (composeInit, signature.ts). */
export const SIG_SLOT = "mc-sig";

export type QuoteOptions = {
  /** Keep class="mc-sig" (the editor's own signature slot), and no other class. */
  sigSlot?: boolean;
};

/**
 * Sanitizes HTML from outside for the app's own document (quoted replies
 * and forwards in the compose editor, signatures, pasted HTML): what
 * sanitizeMailHtml allows, but no <style>, no class (with sigSlot, but the
 * editor's signature slot), inline styles only through quoteCss, and images
 * only from data: or blob: (never an image proxy link, nor a held-back
 * remote image). purify as in sanitizeMailHtml.
 */
export function sanitizeQuoteHtml(html: string, opts: QuoteOptions = {}, purify: Purifier = DOMPurify): string {
  const attrHook = (node: Element) => {
    if (node.hasAttribute("class") && node.getAttribute("class") !== SIG_SLOT) node.removeAttribute("class");
    if (node.hasAttribute("style")) {
      const css = quoteCss(node.getAttribute("style") ?? "");
      if (css) node.setAttribute("style", css);
      else node.removeAttribute("style");
    }
    const tag = node.tagName.toLowerCase();
    if (/^(table|thead|tbody|tfoot|tr|td|th|col|colgroup)$/.test(tag)) {
      // A newsletter's fixed widths would not fit the editor on a phone.
      node.removeAttribute("width");
      node.removeAttribute("nowrap");
      return;
    }
    if (tag === "a") {
      const href = (node.getAttribute("href") ?? "").trim();
      if (/^https?:/i.test(href)) node.setAttribute("href", stripTracking(href));
      else if (!/^(mailto:|#)/i.test(href)) node.removeAttribute("href");
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
      return;
    }
    if (tag !== "img") return;
    node.removeAttribute("srcset");
    const src = (node.getAttribute("src") ?? "").trim();
    if (/^(data:image\/|blob:)/i.test(src)) return;
    // Held back, remote, cid: or anything else: nothing to show here.
    node.parentNode?.removeChild(node);
  };
  const config = opts.sigSlot ? { ...QUOTE_CONFIG, ALLOWED_ATTR: [...(QUOTE_CONFIG.ALLOWED_ATTR ?? []), "class"] } : QUOTE_CONFIG;
  purify.addHook("afterSanitizeAttributes", attrHook as never);
  try {
    return purify.sanitize(flattenDeepHtml(html), config) as unknown as string;
  } finally {
    purify.removeHook("afterSanitizeAttributes", attrHook as never);
  }
}

// ── trackers ───────────────────────────────────────────────────────────────

/** Hosts that only serve open-tracking pixels and beacons (subdomains match too). */
const TRACKER_HOSTS = [
  "google-analytics.com", "doubleclick.net", "googleadservices.com", "googletagmanager.com",
  "mailtrack.io", "getnotify.com", "bananatag.com", "yesware.com", "mixmax.com", "mailfoogae.appspot.com",
  "r.superhuman.com", "t.sidekickopen.com", "track.hubspot.com", "t.hubspotemail.net", "t.hubspotfree.net",
  "pixel.wp.com", "stats.wp.com", "open.convertkit-mail.com", "emltrk.com", "trk.klclick.com",
  "mailstat.us", "pixel.app.returnpath.net", "pixel.monitor1.returnpath.net", "links.iterable.com",
  "ct.sendgrid.net", "click.pstmrk.it",
];

/** Paths of open trackers on hosts that also serve real images. */
const TRACKER_PATH = /\/(track|tracking)\/open|\/wf\/open|\/e\/o\/|\/open\.(php|aspx|gif|png)|\/o\.gif|\/pixel(\.gif|\.png)?$|\/beacon(\.gif)?$|^\/tr\/?$/i;

/**
 * sanitizeQuoteHtml for an HTML sink of the app's own document (innerHTML of
 * the compose editor and its signature slot, execCommand("insertHTML")): the
 * only way such HTML becomes trusted (uplance-quote).
 */
export function trustedQuoteHtml(html: string, opts: QuoteOptions = {}): SafeHTML {
  return quotePolicy(sanitizeQuoteHtml(html, opts));
}

export function isTrackerUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const host = u.hostname.toLowerCase();
  if (TRACKER_HOSTS.some(t => host === t || host.endsWith("." + t))) return true;
  if ((host === "facebook.com" || host.endsWith(".facebook.com")) && u.pathname.startsWith("/tr")) return true;
  return TRACKER_PATH.test(u.pathname);
}

/** 1×1 or hidden images, and images from tracker hosts or paths. */
function isTrackingPixel(img: Element, src: string): boolean {
  const tiny = (v: string | null) => v !== null && /^\s*[01](px)?\s*$/i.test(v);
  if (tiny(img.getAttribute("width")) || tiny(img.getAttribute("height"))) return true;
  const style = (img.getAttribute("style") ?? "").toLowerCase().replace(/\s+/g, "");
  if (/display:none|visibility:hidden|opacity:0(?![.\d])|(^|;)(max-)?(width|height):[01](px)?(;|$)/.test(style)) return true;
  return isTrackerUrl(src);
}

/** Query parameters that only identify the reader or the campaign. */
const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "igshid", "twclid", "ttclid", "li_fat_id",
  "mc_eid", "mc_cid", "_hsenc", "_hsmi", "__hssc", "__hstc", "__hsfp", "hsctatracking", "ref_src", "ref_url",
  "mkt_tok", "oly_anon_id", "oly_enc_id", "vero_id", "vero_conv", "rb_clickid", "s_cid", "_openstat", "wickedid",
  "epik", "ml_subscriber", "ml_subscriber_hash", "trk", "trkcampaign", "sc_cid", "spm",
]);

export function isTrackingParam(k: string): boolean {
  const l = k.toLowerCase();
  return l.startsWith("utm_") || TRACKING_PARAMS.has(l);
}

/** Removes tracking parameters from an http(s) link; anything else stays as is. */
export function stripTracking(raw: string): string {
  const s = raw.trim();
  if (!/^https?:/i.test(s)) return raw;
  const q = s.indexOf("?");
  if (q < 0) return s;
  const hash = s.indexOf("#", q);
  const base = s.slice(0, q);
  const query = s.slice(q + 1, hash < 0 ? undefined : hash);
  const frag = hash < 0 ? "" : s.slice(hash);
  const kept = query.split("&").filter(p => {
    if (!p) return false;
    const k = p.split("=")[0];
    let name = k;
    try {
      name = decodeURIComponent(k.replace(/\+/g, " "));
    } catch {
      // keep the raw name
    }
    return !isTrackingParam(name);
  });
  return base + (kept.length ? "?" + kept.join("&") : "") + frag;
}
