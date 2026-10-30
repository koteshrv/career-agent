/**
 * The page an MCP Apps host (ChatGPT, Claude) draws a tool result in: one self-contained file, a string rather than a
 * .html so `tsc` carries it into dist/ with no Dockerfile change. No backticks or dollar-brace inside. Its hash is
 * the resource URI (mcp.ts): editing this changes the URI, so hosts never show a stale copy from their cache.
 * Adapted from freehire (MIT); the notice travels inside the page.
 */
export const WIDGET_HTML = String.raw`<!doctype html>
<!--
Adapted from freehire internal/api/mcpapp/widget/jobs.html.

MIT License

Copyright (c) 2026 freehire contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
-->
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>CareerAgent jobs</title>
<style>
  /* The host's own variables win (MCP Apps hostContext.styles); ours are the fallback,
     the same as freehire's. */
  :root {
    color-scheme: light dark;
    --ca-bg: var(--color-background-primary, light-dark(oklch(0.997 0.003 130), oklch(0.16 0.006 110)));
    --ca-fg: var(--color-text-primary, light-dark(oklch(0.13 0 0), oklch(0.985 0 0)));
    --ca-muted-fg: var(--color-text-secondary, light-dark(oklch(0.43 0 0), oklch(0.72 0 0)));
    --ca-muted: var(--color-background-secondary, light-dark(oklch(0.955 0 0), oklch(0.24 0 0)));
    --ca-border: var(--color-border-primary, light-dark(oklch(0.92 0 0), oklch(1 0 0 / 8%)));
    --ca-good: light-dark(oklch(0.52 0.14 150), oklch(0.78 0.15 150));
    --ca-warn: light-dark(oklch(0.55 0.15 70), oklch(0.83 0.19 84));
    --ca-bad: light-dark(oklch(0.577 0.245 27.3), oklch(0.704 0.191 22.2));
    --ca-radius: var(--border-radius-md, 10px);
    --ca-font: var(--font-sans, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif);
  }
  :root[data-theme="light"] { color-scheme: light; }
  :root[data-theme="dark"] { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 0; background: transparent; color: var(--ca-fg); font: 14px/1.45 var(--ca-font); }
  .notice { margin: 0 0 8px; padding: 8px 10px; border-radius: var(--ca-radius); background: var(--ca-muted); color: var(--ca-muted-fg); font-size: 12px; }
  .empty { padding: 16px; color: var(--ca-muted-fg); }
  .list { display: flex; flex-direction: column; }
  .card { display: flex; gap: 12px; padding: 12px; border-bottom: 1px solid var(--ca-border); }
  .list .card:last-child { border-bottom: 0; }
  .logo { flex: none; width: 40px; height: 40px; border-radius: 8px; object-fit: contain; background: #fff; border: 1px solid var(--ca-border); }
  .mono { display: flex; align-items: center; justify-content: center; background: var(--ca-muted); color: var(--ca-muted-fg); font-weight: 600; font-size: 16px; }
  .body { min-width: 0; flex: 1; }
  .title { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.3; }
  .meta { margin: 2px 0 0; color: var(--ca-muted-fg); font-size: 13px; }
  .facts { display: flex; flex-wrap: wrap; gap: 4px 12px; margin: 6px 0 0; font-size: 13px; }
  .salary { font-weight: 600; }
  .skills { display: flex; flex-wrap: wrap; gap: 4px; margin: 8px 0 0; padding: 0; list-style: none; }
  .skills li { padding: 1px 8px; border-radius: 999px; background: var(--ca-muted); font-size: 12px; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 10px 0 0; }
  .btn { display: inline-block; padding: 5px 12px; border-radius: 999px; border: 1px solid var(--ca-border); color: var(--ca-fg); text-decoration: none; font-size: 13px; font-weight: 500; cursor: pointer; background: transparent; font-family: inherit; }
  .btn.primary { background: var(--ca-fg); color: var(--ca-bg); border-color: var(--ca-fg); }
  .source { margin-left: auto; color: var(--ca-muted-fg); font-size: 12px; }
  .badges { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 0; }
  .badge { padding: 2px 8px; border-radius: 999px; border: 1px solid currentColor; font-size: 12px; }
  .badge.good { color: var(--ca-good); }
  .badge.warn { color: var(--ca-warn); }
  .badge.bad { color: var(--ca-bad); }
  .badge.plain { color: var(--ca-muted-fg); }
  .detail { padding: 0 12px 12px; }
  .detail h3 { margin: 14px 0 6px; font-size: 13px; font-weight: 600; }
  .detail ul { margin: 0; padding-left: 18px; }
  .detail .apply { margin: 14px 0 0; color: var(--ca-muted-fg); font-size: 13px; }
  .description { margin: 0; white-space: pre-line; overflow-wrap: anywhere; }
  .description.collapsed { max-height: 9.5em; overflow: hidden; -webkit-mask-image: linear-gradient(#000 60%, transparent); mask-image: linear-gradient(#000 60%, transparent); }
  .more { margin: 6px 0 0; }
</style>
</head>
<body>
<main id="root"></main>
<script>
"use strict";
// Draws a CareerAgent search_jobs, get_job or similar_jobs result inside an MCP Apps host (ChatGPT, Claude).
//
// Values are inserted as text, never as markup; a URL is used only when it is https; no request of its own:
// everything drawn arrives in the tool result (the resource declares an empty CSP allowlist).
(function () {
  const root = document.getElementById("root");
  const SKILLS_SHOWN = 5;
  let hostCapabilities = {};
  let nextId = 1;

  // ---- the bridge: JSON-RPC over postMessage to the host -------------------------------

  const pending = new Map();
  // "*" is deliberate, and what the official ext-apps PostMessageTransport sends with. The
  // page runs in a sandboxed frame and cannot know its host's origin (ChatGPT's and Claude's
  // differ, and neither is ours to list), while the recipient is fixed: window.parent, the
  // frame's own embedder. What goes out is the handshake, the frame size and a public job
  // URL to open — nothing a third party could not read off the posting itself. Incoming
  // messages are the side that needs a check, and get one: event.source must be the parent.
  function send(message) { window.parent.postMessage(message, "*"); }
  function request(method, params) {
    const id = nextId++;
    send({ jsonrpc: "2.0", id: id, method: method, params: params });
    return new Promise(function (resolve, reject) { pending.set(id, { resolve: resolve, reject: reject }); });
  }
  function notify(method, params) { send({ jsonrpc: "2.0", method: method, params: params || {} }); }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    const message = event.data;
    if (!message || message.jsonrpc !== "2.0") return;
    if (message.id !== undefined && pending.has(message.id)) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter.reject(message.error); else waiter.resolve(message.result);
      return;
    }
    if (message.method === "ui/notifications/tool-result") {
      render(message.params);
    } else if (message.method === "ui/notifications/host-context-changed") {
      applyHostContext(message.params);
    }
  });

  function applyHostContext(context) {
    if (!context) return;
    if (context.theme === "light" || context.theme === "dark") {
      document.documentElement.dataset.theme = context.theme;
    }
    const variables = context.styles && context.styles.variables;
    if (variables) {
      for (const name of Object.keys(variables)) {
        if (name.startsWith("--") && typeof variables[name] === "string") {
          document.documentElement.style.setProperty(name, variables[name]);
        }
      }
    }
  }

  // The frame is as tall as the host makes it; the page says how tall it wants to be.
  //
  // Measured as the official ext-apps App does: the root's scrollHeight is never less than
  // the frame, so a frame that grew could never shrink again ("Show less", a shorter result).
  // max-content measures the content itself. Sent only on a change, and only once the host
  // has been told the page is ready — before that it may not accept a notification.
  let ready = false, lastWidth = 0, lastHeight = 0;
  function reportSize() {
    if (!ready) return;
    const html = document.documentElement;
    const original = html.style.height;
    html.style.height = "max-content";
    const height = Math.ceil(html.getBoundingClientRect().height);
    html.style.height = original;
    const width = Math.ceil(window.innerWidth);
    if (width === lastWidth && height === lastHeight) return;
    lastWidth = width;
    lastHeight = height;
    notify("ui/notifications/size-changed", { width: width, height: height });
  }

  function start() {
    notify("ui/notifications/initialized");
    ready = true;
    const observer = new ResizeObserver(reportSize);
    observer.observe(document.documentElement);
    observer.observe(document.body);
  }

  // Field names are McpUiInitializeRequest's (ext-apps src/spec.types.ts); a test holds them.
  request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "careeragent-jobs", version: "1" },
    appCapabilities: {},
  }).then(function (init) {
    hostCapabilities = (init && init.hostCapabilities) || {};
    applyHostContext(init && init.hostContext);
    start();
  }, start);

  // ChatGPT also hands the result to the page directly, before any bridge message.
  if (window.openai && window.openai.toolOutput) {
    render({ structuredContent: window.openai.toolOutput });
  }

  // ---- links ----------------------------------------------------------------------------

  function safeURL(value) {
    if (typeof value !== "string") return "";
    try {
      return new URL(value).protocol === "https:" ? value : "";
    } catch (e) {
      return "";
    }
  }

  // A link is a real anchor, so a host with no bridge still opens it; where the host can open
  // links itself, that is what the click asks for instead.
  function link(label, href, primary) {
    const a = el("a", primary ? "btn primary" : "btn", label);
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.addEventListener("click", function (event) {
      if (hostCapabilities.openLinks) {
        event.preventDefault();
        request("ui/open-link", { url: href }).catch(function () { window.open(href, "_blank", "noopener"); });
      } else if (window.openai && typeof window.openai.openExternal === "function") {
        event.preventDefault();
        window.openai.openExternal({ href: href });
      }
    });
    return a;
  }

  // ---- rendering ------------------------------------------------------------------------

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null && text !== "") node.textContent = String(text);
    return node;
  }

  function render(toolResult) {
    root.replaceChildren();
    if (!toolResult) return;
    if (toolResult.isError) {
      const first = (toolResult.content || [])[0];
      root.append(el("p", "empty", first && first.text ? first.text : "CareerAgent could not answer this request."));
      return;
    }
    const result = toolResult.structuredContent;
    if (!result) return;
    if (Array.isArray(result.jobs)) renderList(result);
    else if (typeof result.description === "string") renderDetail(result);
  }

  function renderList(result) {
    if (result.ignored_params && result.ignored_params.length) {
      root.append(el("p", "notice", "Not applied: " + result.ignored_params.join(", ") + ". These results are wider than asked."));
    }
    if (typeof result.total === "number" && result.jobs.length) {
      root.append(el("p", "notice", "Showing " + result.jobs.length + " of " + result.total.toLocaleString("en-IN") + " open jobs."));
    }
    if (!result.jobs.length) {
      root.append(el("p", "empty", "No open postings matched."));
      return;
    }
    const list = el("div", "list");
    for (const job of result.jobs) list.append(card(job, true));
    root.append(list);
  }

  function renderDetail(job) {
    root.append(card(job, false));
    const detail = el("section", "detail");
    const seen = ago(job.last_verified_at);
    if (seen) detail.append(el("p", "apply", "Last verified open " + seen + "."));
    if (job.description) {
      detail.append(el("h3", "", "Description"));
      const text = el("p", "description collapsed", job.description.replace(/<\/?untrusted-job-data>/g, "").trim());
      detail.append(text);
      const more = el("button", "btn more", "Show all");
      more.type = "button";
      more.addEventListener("click", function () {
        const collapsed = text.classList.toggle("collapsed");
        more.textContent = collapsed ? "Show all" : "Show less";
      });
      detail.append(more);
    }
    root.append(detail);
  }

  // card is the header both views share: who, what, where, how much, and the way out.
  function card(job, compact) {
    const node = el("article", "card");
    node.append(monogram(job.company));
    const body = el("div", "body");
    body.append(el(compact ? "h2" : "h1", "title", job.title));
    body.append(el("p", "meta", [job.company, where(job)].filter(Boolean).join(" · ")));

    const facts = el("p", "facts");
    const pay = salary(job.salary);
    if (pay) facts.append(el("span", "salary", pay));
    if (job.seniority) facts.append(el("span", "", label(job.seniority)));
    if (job.employment_type) facts.append(el("span", "", label(job.employment_type)));
    const posted = ago(job.posted_at);
    if (posted) facts.append(el("span", "", "Posted " + posted));
    if (facts.childElementCount) body.append(facts);
    if (job.preview) body.append(el("p", "meta", job.preview));

    const skills = (job.skills || []).slice(0, SKILLS_SHOWN);
    if (skills.length) {
      const ul = el("ul", "skills");
      for (const skill of skills) ul.append(el("li", "", skill));
      body.append(ul);
    }

    const actions = el("div", "actions");
    const page = safeURL(job.careeragent_url);
    if (page) actions.append(link("Open on CareerAgent", page, true));
    const apply = safeURL(job.apply_url);
    if (apply) actions.append(link(job.source ? "Apply via " + label(job.source) : "Employer's posting", apply, false));
    body.append(actions);

    node.append(body);
    return node;
  }

  function monogram(company) {
    return el("div", "logo mono", (company || "?").trim().charAt(0).toUpperCase());
  }

  function where(job) {
    const place = job.location || job.country || "";
    const mode = job.work_mode ? label(job.work_mode) : "";
    if (place && mode && place.toLowerCase().indexOf(job.work_mode) === -1) return place + " · " + mode;
    return place || mode;
  }

  // Pay exactly as the posting states it.
  function salary(pay) {
    if (!pay) return "";
    const format = function (n) {
      try {
        return new Intl.NumberFormat("en-IN", { style: "currency", currency: pay.currency, notation: "compact", maximumFractionDigits: 1 }).format(n);
      } catch (e) {
        return pay.currency + " " + n;
      }
    };
    const range = pay.min != null && pay.max != null && pay.min !== pay.max ? format(pay.min) + "–" + format(pay.max) : format(pay.min != null ? pay.min : pay.max);
    return range + (pay.period ? " per " + pay.period : "") + " (as stated)";
  }

  function label(value) {
    const words = String(value).replace(/[_-]+/g, " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  function ago(timestamp) {
    const then = Date.parse(timestamp || "");
    if (isNaN(then)) return "";
    const days = Math.floor((Date.now() - then) / 86400000);
    if (days < 1) return "today";
    if (days < 30) return days + "d ago";
    if (days < 365) return Math.floor(days / 30) + "mo ago";
    return Math.floor(days / 365) + "y ago";
  }
})();
</script>
</body>
</html>
`;
