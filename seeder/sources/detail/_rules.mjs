// Generic detail-fetcher interpreter: runs a config/jd_rules/<id>.json recipe
//   match (URL -> vars) -> steps (HTTP requests) -> extract (sources, checks, text).
// The format is documented in README.md ("JD rules"); config/jd_rules.schema.json is
// what `python -m scripts.validate_rules` checks a rule against, and compileRule()
// below fails on anything it cannot execute (bad regex, unknown source type).
// Bespoke flows (a session postback, a CSRF handshake) are code plugins:
// pluginDetailer() gives them the same match/vars/closed handling and the rule's
// text builder, and they read every id and string from the rule's `params`.
import { readFileSync } from 'fs';
import { configFiles } from '../config.mjs';
import { BROWSER_LIKE_USER_AGENT, MACOS_BROWSER_LIKE_USER_AGENT, fetchJsonWithRetry, fetchTextWithRetry } from '../providers/_http.mjs';
import { decodeEntities } from '../providers/_html-entities.mjs';
import { hostMatches } from './_registry.mjs';
import { innerHtmlAll, jsonAfter, jsonLdJobPosting, providerEntries } from './_platform.mjs';
import { htmlToTextFull, joinParts } from './_text.mjs';

const UA = { ua_browser: BROWSER_LIKE_USER_AGENT, ua_macos: MACOS_BROWSER_LIKE_USER_AGENT };
const RESERVED = new Set(['body', 'job', 'vars']);

let RULES;
/** id -> parsed rule, from config/jd_rules/*.json (SEEDER_CONFIG_DIR overrides file by file). Read once per process. */
export function loadRules() {
  if (!RULES) {
    RULES = new Map();
    for (const [file, p] of configFiles('jd_rules')) {
      const id = file.slice(0, -'.json'.length);
      let r;
      try { r = JSON.parse(readFileSync(p, 'utf8')); } catch (e) { throw new Error(`jd_rules/${file}: ${e.message}`); }
      if (!r || r.id !== id) throw new Error(`jd_rules/${file}: "id" must be "${id}"`);
      RULES.set(id, r);
    }
  }
  return RULES;
}

export function ruleFor(id) {
  const r = loadRules().get(id);
  if (!r) throw new Error(`jd_rules: no rule file for "${id}"`);
  return r;
}

// ---- small pieces --------------------------------------------------------------

/** A regex spec is "pattern" or ["pattern", "flags"]. */
function rx(spec, where) {
  const [src, flags = ''] = Array.isArray(spec) ? spec : [spec];
  if (typeof src !== 'string') throw new Error(`${where}: regex must be a string or [pattern, flags]`);
  try { return new RegExp(src, flags); } catch (e) { throw new Error(`${where}: bad regex ${JSON.stringify(src)}: ${e.message}`); }
}

/** Compiles every regex-bearing key below `node` in place (rule copies only). */
const RX_KEYS = new Set(['re', 'skip_re', 'regex', 'elements']);
function prep(node, where) {
  if (Array.isArray(node)) return node.map((x, i) => prep(x, `${where}[${i}]`));
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    const at = `${where}.${k}`;
    if (RX_KEYS.has(k)) out[k] = rx(v, at);
    else if (k === 'drop') out[k] = v.map((x, i) => rx(x, `${at}[${i}]`));
    else if (k === 'replace' || k === 'post_replace') out[k] = v.map(([p, to, f], i) => [rx([p, f || 'g'], `${at}[${i}]`), to]);
    else out[k] = prep(v, at);
  }
  return out;
}

const hostOf = v => {
  if (typeof v !== 'string' || !v) return '';
  try { return new URL(v).hostname.toLowerCase(); } catch { return /^[a-z0-9.-]+$/i.test(v) ? v.toLowerCase() : ''; }
};

/** Path into a value: "a.b.0", "list.*.name" (maps), "@src.x" / "@job.title" / "@vars.id" / "@body.code"; "" or "." is the record. */
export function getPath(p, rec, scope = {}) {
  if (p == null || p === '' || p === '.') return rec;
  const segs = String(p).split('.');
  let cur = rec;
  if (segs[0].startsWith('@')) {
    const k = segs.shift().slice(1);
    cur = RESERVED.has(k) ? scope[k] : scope.src?.[k];
  }
  return walk(cur, segs);
}
function walk(cur, segs) {
  for (let i = 0; i < segs.length; i++) {
    if (cur == null || typeof cur !== 'object') return undefined;
    if (segs[i] === '*') {
      if (!Array.isArray(cur)) return undefined;
      return cur.flatMap(x => { const v = walk(x, segs.slice(i + 1)); return v === undefined ? [] : [v]; });
    }
    cur = cur[segs[i]];
  }
  return cur;
}

/** Request template: {var} raw, {var|uri} encodeURIComponent'd; unknown vars render ''. */
export const fill = (tpl, vars) => String(tpl).replace(/\{([\w-]+)(\|uri)?\}/g, (_, k, enc) => {
  const v = vars[k] == null ? '' : String(vars[k]);
  return enc ? encodeURIComponent(v) : v;
});
const fillDeep = (v, vars) => typeof v === 'string' ? fill(v, vars)
  : Array.isArray(v) ? v.map(x => fillDeep(x, vars))
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillDeep(x, vars)])) : v;

/** Text template: {} is the part's own value, {path} a path into the record. '' when a placeholder is missing. */
function named(tpl, rec, scope, p, value = '') {
  let missing = false;
  const out = tpl.replace(/\{([^{}]*)\}/g, (_, path) => {
    if (path === '') return value;
    let v = getPath(path, rec, scope);
    const absent = p.when === 'not_null' ? v == null : !v;
    if (absent) {
      if (p.defaults && path in p.defaults) v = p.defaults[path];
      else { missing = true; return ''; }
    }
    if (p.number && typeof v === 'number' && Number.isFinite(v)) {
      const x = v / (p.number.div || 1);
      v = p.number.locale ? x.toLocaleString(p.number.locale) : p.number.digits != null ? +x.toFixed(p.number.digits) : x;
    }
    return String(v);
  });
  return missing ? '' : out.trim();
}

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- conditions ----------------------------------------------------------------

/** Condition: {path, eq|ne|present|type|re|eq_var|ne_var} (all given must hold; none = truthy), or {any|all|not}. */
export function test(c, rec, scope) {
  if (c.any) return c.any.some(x => test(x, rec, scope));
  if (c.all) return c.all.every(x => test(x, rec, scope));
  if (c.not) return !test(c.not, rec, scope);
  const v = getPath(c.path, rec, scope);
  let ok = true, ops = 0;
  const op = (k, f) => { if (k in c) { ops++; ok = ok && f(c[k]); } };
  op('eq', x => v === x);
  op('ne', x => v !== x);
  op('present', x => (v != null) === x);
  op('type', x => (x === 'object' ? v !== null && typeof v === 'object' : x === 'array' ? Array.isArray(v) : typeof v === x));
  op('re', x => v != null && v !== '' && x.test(String(v)));
  op('eq_var', x => String(v) === String(scope.vars?.[x]));
  op('ne_var', x => String(v) !== String(scope.vars?.[x]));
  return ops ? ok : !!v;
}

// ---- text ----------------------------------------------------------------------

const REQUIRED = Symbol('required part empty');

const toText = (v, html) => {
  const s = typeof v === 'number' ? String(v) : v;
  if (typeof s !== 'string') return '';
  return html ? htmlToTextFull(s) : s.trim();
};

/** One part -> string, or a list of strings (each / entries / an array value). */
function part(p, rec, scope) {
  if (typeof p === 'string') p = { path: p };
  const html = p.html ?? !(p.format || p.template);
  let out;
  if (p.first) {
    out = '';
    for (const q of p.first) { const r = joinParts([].concat(part(q, rec, scope))); if (r) { out = r; break; } }
  } else if (p.facts) {
    out = p.facts.map(q => joinParts([].concat(part(q, rec, scope)))).filter(Boolean).join(p.sep ?? ' | ');
  } else if (p.paths) {
    if (p.requires && !getPath(p.requires, rec, scope)) return '';
    out = p.paths.map(x => getPath(x, rec, scope)).filter(Boolean).map(String).join(p.join ?? ' ');
  } else if (p.path == null && p.template != null) {
    out = named(p.template, rec, scope, p);
  } else {
    const v = getPath(p.path, rec, scope);
    if (p.each) {
      if (!Array.isArray(v)) return '';
      const items = v.flatMap(x => [].concat(p.each).flatMap(q => [].concat(part(q, x, scope)))).filter(Boolean);
      if (p.join == null) return items;
      out = items.join(p.join);
    } else if (p.entries) {
      if (!v || typeof v !== 'object') return '';
      const order = p.entries.order || [];
      const keys = [...order.filter(k => k in v), ...Object.keys(v).filter(k => !order.includes(k))];
      return keys.flatMap(k => [].concat(part(p.entries.part ?? '.', v[k], scope))).filter(Boolean);
    } else if (Array.isArray(v)) {
      if (p.list === 'bullets') out = v.map(x => htmlToTextFull(String(x ?? ''))).filter(Boolean).map(x => `- ${x}`).join('\n');
      else if (p.join != null) out = v.filter(Boolean).map(String).join(p.join);
      else {
        let items = v.map(x => toText(x, html)).filter(Boolean);
        if (p.dedupe) items = [...new Set(items)];
        return items.map(x => decorate(x, p, rec, scope)).filter(Boolean);
      }
    } else out = toText(v, html);
  }
  return decorate(out, p, rec, scope);
}

function decorate(out, p, rec, scope) {
  if (!out) return '';
  if (p.skip_re && p.skip_re.test(out)) return '';
  if (p.unless_in) {
    const other = htmlToTextFull(getPath(p.unless_in.path, rec, scope));
    if (other.includes(out.slice(0, p.unless_in.chars ?? 80))) return '';
  }
  for (const [re, to] of p.post_replace || []) out = out.replace(re, to);
  if (p.case === 'lower') out = out.toLowerCase();
  out = out.trim();
  if (out && p.format) out = named(p.format, rec, scope, p, out);
  if (!out) return '';
  const h = p.heading ?? (p.heading_path ? String(getPath(p.heading_path, rec, scope) ?? '').trim() : '');
  if (h && !(p.heading_unless_present && new RegExp(`^${escapeRe(h)}\\b`, 'i').test(out))) out = `${h}\n${out}`;
  return out;
}

function parts(list, rec, scope) {
  const out = [];
  for (const p of list || []) {
    const r = [].concat(part(p, rec, scope)).filter(Boolean);
    if (p.required && !r.length) throw REQUIRED;
    out.push(...r);
  }
  return out;
}

/** A text variant: title + head + body + tail, or '' when the body is empty. */
function variant(spec, rec, scope) {
  try {
    const body = joinParts(parts(spec.body, rec, scope));
    if (!body) return '';
    return joinParts([...parts(spec.title ? [spec.title] : [], rec, scope), ...parts(spec.head, rec, scope), body, ...parts(spec.tail, rec, scope)]);
  } catch (e) {
    if (e === REQUIRED) return '';
    throw e;
  }
}

// ---- sources -------------------------------------------------------------------

function readSource(s, body) {
  const html = typeof body === 'string' ? body : '';
  let v;
  if (s.jsonld) v = jsonLdJobPosting(html);
  else if (s.after) v = jsonAfter(html, s.after);
  else if (s.regex) {
    v = s.regex.exec(html)?.[s.group ?? 1];
    if (v != null && s.decode_entities) v = decodeEntities(v);
    if (v != null && s.json) { try { v = JSON.parse(v); } catch { v = undefined; } }
  } else if (s.elements) {
    v = innerHtmlAll(html, s.elements).map(h => (s.drop || []).reduce((acc, d) => innerHtmlAll(acc, d).reduce((x, b) => x.replace(b, ' '), acc), h));
  } else if (s.between) {
    const i = html.indexOf(s.between[0]);
    if (i >= 0) {
      let e = html.indexOf(s.between[1], i);
      if (e > 0 && s.end_at_tag) e = html.lastIndexOf('<', e);
      v = html.slice(html.indexOf('>', i) + 1, e > 0 ? e : undefined);
      for (const [re, to] of s.replace || []) v = v.replace(re, to);
    }
  } else if (s.page_text) v = htmlToTextFull(html);
  return s.path != null ? getPath(s.path, v) : v;
}

// ---- compile -------------------------------------------------------------------

const cache = new Map();

/**
 * Rule -> { id, hosts, limits, match(job) -> vars|null, run(job, ctx, vars), parse(body, {job, vars}),
 *           text(record), body(record) }. Throws on anything it could not execute.
 */
export function compileRule(raw) {
  const where = `jd_rules/${raw.id}.json`;
  const m = raw.match || {};
  const re = (spec, at) => rx(spec, `${where}: match.${at}`);
  const urlRes = (m.url || []).map((s, i) => re(s, `url[${i}]`));
  const hostRe = m.host != null && re(m.host, 'host');
  const pathRe = m.path != null && re(m.path, 'path');
  const hashRe = m.hash != null && re(m.hash, 'hash');
  const queryRes = Object.entries(m.query || {}).map(([k, s]) => [k, re(s, `query.${k}`)]);
  const fromProviders = (m.hosts_from_providers || []).flatMap(spec => {
    const { provider, fields = ['url', 'careers_url', 'api'] } = typeof spec === 'string' ? { provider: spec } : spec;
    return providerEntries(provider).flatMap(e => fields.map(f => hostOf(e[f])));
  });
  const hosts = [...new Set([...(m.hosts || []), ...fromProviders].filter(Boolean))];
  if (!hosts.length) throw new Error(`${where}: match.hosts is empty (fetcher/jd_fetcher.py routes by it)`);
  const gate = m.gate || 'url';
  const provider = m.provider || raw.id;
  if (!['url', 'host', 'host_or_provider', 'provider_or_unclaimed_host'].includes(gate)) throw new Error(`${where}: unknown match.gate "${gate}"`);

  const derived = Object.entries(raw.vars || {}).map(([k, spec]) => {
    const s = prep(spec, `${where}: vars.${k}`);
    let look;
    if (s.provider_lookup) {
      const { provider: pv, key_fields, value_field, value_param } = s.provider_lookup;
      const map = new Map();
      for (const e of providerEntries(pv)) {
        let val;
        try { val = value_param ? new URL(e[value_field]).searchParams.get(value_param) : e[value_field]; } catch { continue; }
        if (val) for (const f of key_fields) { const h = hostOf(e[f]); if (h) map.set(h, val); }
      }
      look = key => map.get(String(key ?? '').toLowerCase());
    }
    return [k, s, look];
  });

  function match(job) {
    const url = job?.url || '';
    let u;
    try { u = new URL(url); } catch { return null; }
    const vars = { ...UA, url, origin: u.origin, host: u.host, hostname: u.hostname, url_nohash: url.split('#')[0], url_noquery: url.split(/[?#]/)[0] };
    const grab = (r, s) => { const x = r.exec(s); if (x) Object.assign(vars, x.groups); return !!x; };
    if (m.scheme && u.protocol !== `${m.scheme}:`) return null;
    if (urlRes.length && !urlRes.some(r => grab(r, url))) return null;
    if (hostRe && !grab(hostRe, u.host)) return null;
    if (pathRe && !grab(pathRe, u.pathname)) return null;
    if (hashRe && !grab(hashRe, u.hash)) return null;
    for (const [k, r] of queryRes) {
      const v = u.searchParams.get(k);
      if (v == null || !r.test(v)) return null;
      vars[k] = v;
    }
    const ats = job.ats_provider;
    const onHost = () => hostMatches(url, hosts);
    if (gate === 'host' && !onHost()) return null;
    if (gate === 'host_or_provider' && !(ats === provider || onHost())) return null;
    if (gate === 'provider_or_unclaimed_host' && !(ats === provider || ((!ats || ats === 'generic') && onHost()))) return null;
    for (const [k, s, look] of derived) {
      try {
        let v = s.from != null ? vars[s.from] : s.template != null ? fill(s.template, vars) : look ? look(vars[s.key || 'hostname']) : undefined;
        if (v != null) {
          if (s.base64) v = Buffer.from(String(v), 'base64').toString('utf8');
          if (s.decode) v = decodeURIComponent(v);
          for (const [r, to] of s.replace || []) v = String(v).replace(r, to);
          if (s.encode) v = encodeURIComponent(v);
        }
        vars[k] = v;
      } catch { return null; }  // e.g. a malformed %-escape: not a URL this rule can use
    }
    return vars;
  }

  const steps = prep(raw.steps || [], `${where}: steps`).map((s, i) => {
    if (!s.url) throw new Error(`${where}: steps[${i}].url is required`);
    const req = Object.entries(s.require || {}).map(([k, v]) => [k, rx(v, `${where}: steps[${i}].require.${k}`)]);
    return { ...s, require: Object.fromEntries(req) };
  });
  const ex = prep(raw.extract || {}, `${where}: extract`);
  const sources = Object.entries(ex.sources || {});
  for (const [name, s] of sources) {
    if (RESERVED.has(name)) throw new Error(`${where}: source name "${name}" is reserved`);
    if (!['jsonld', 'after', 'regex', 'elements', 'between', 'page_text'].some(k => s[k])) throw new Error(`${where}: source "${name}" has no known type`);
  }
  const variants = ex.text == null ? [] : [].concat(ex.text);
  if (!raw.plugin && !steps.length) throw new Error(`${where}: "steps" is required for a rule without a plugin`);
  if (!raw.plugin && !variants.length) throw new Error(`${where}: extract.text is required for a rule without a plugin`);
  const closedStatus = new Set(raw.closed_status || []);

  const scopeOf = (body, job = {}, vars = {}) => {
    const scope = { body, job, vars, src: {} };
    for (const [name, s] of sources) scope.src[name] = readSource(s, body);
    return scope;
  };
  const textOf = (rec, scope) => {
    for (const v of variants) { const t = variant(v, rec, scope); if (t) return t; }
    return '';
  };

  function parse(body, { job = {}, vars = {} } = {}) {
    const scope = scopeOf(body, job, vars);
    const rec = ex.record != null ? getPath(ex.record, body, scope) : body;
    for (const c of ex.checks || []) {
      if (c.null_unless && !test(c.null_unless, rec, scope)) return null;
      if (c.closed_if && test(c.closed_if, rec, scope)) return { text: '', closed: true };
      if (c.error_unless && !test(c.error_unless, rec, scope)) {
        throw new Error((c.message || `${raw.id}: unexpected response`).replace(/\{([^{}]*)\}/g, (_, p) => String(getPath(p, rec, scope))));
      }
    }
    const text = textOf(rec, scope);
    const flag = ex.closed_flag ? test(ex.closed_flag, rec, scope) : undefined;
    if (text) return { text, ...(raw.final && { final: true }), ...(flag !== undefined && { closed: flag }) };
    if (flag) return { text: '', closed: true };
    if ((ex.closed_if_empty || []).some(c => test(c, rec, scope))) return { text: '', closed: true };
    return raw.final ? { text: '', final: true } : null;
  }

  function send(s, vars, ctx) {
    let url = fill(s.url, vars);
    if (s.query) {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(s.query)) { const x = fill(v, vars); if (x) q.set(k, x); }
      const qs = q.toString();
      if (qs) url += (url.includes('?') ? '&' : '?') + qs;
    }
    const opts = { timeoutMs: s.timeout_ms ?? 15_000 };
    if (s.method && s.method !== 'GET') opts.method = s.method;
    if (s.headers) opts.headers = fillDeep(s.headers, vars);
    if (s.body != null) {
      opts.body = typeof s.body === 'string' ? fill(s.body, vars)
        : s.body.json ? JSON.stringify(fillDeep(s.body.json, vars)) : new URLSearchParams(fillDeep(s.body.form, vars)).toString();
    }
    if (s.redirect) opts.redirect = s.redirect;
    const policy = s.retries != null ? { retries: s.retries } : {};
    return (s.as === 'text' ? fetchTextWithRetry : fetchJsonWithRetry)(ctx, url, opts, policy);
  }

  /** HTTP errors -> closed per closed_status / closed_on_redirect; everything else propagates. */
  async function guard(fn) {
    try {
      return await fn();
    } catch (err) {
      const st = err?.status;
      if (closedStatus.has(st) || (raw.closed_on_redirect && st >= 300 && st < 400)) return { text: '', closed: true };
      throw err;
    }
  }

  async function run(job, ctx, vars) {
    return guard(async () => {
      let body;
      for (const s of steps) {
        body = await send(s, vars, ctx);
        for (const [k, p] of Object.entries(s.save || {})) { const v = getPath(p, body); vars[k] = typeof v === 'string' ? v.trim() : v; }
        for (const [k, r] of Object.entries(s.require || {})) if (vars[k] == null || !r.test(String(vars[k]))) return null;
      }
      return parse(body, { job, vars });
    });
  }

  return {
    id: raw.id, hosts, rule: raw, params: raw.params || {}, limits: raw.limits || {},
    match, run, parse, guard,
    /** The rule's text for one record, without checks (shared with listing providers). */
    text: (rec, extra = {}) => textOf(rec, scopeOf(undefined, extra.job, extra.vars)),
    /** Body parts only (no title / facts). */
    body: rec => joinParts(variants.length ? parts(variants[0].body, rec, scopeOf(undefined)) : []),
  };
}

/** compileRule(ruleFor(id)), once per process. */
export function compiledRule(id) {
  if (!cache.has(id)) cache.set(id, compileRule(ruleFor(id)));
  return cache.get(id);
}

/** Detailer for a pure rule: { id, hosts, matches, fetch } plus parse/text for tests and listing providers. */
export function ruleDetailer(id) {
  const c = compiledRule(id);
  return {
    ...c,
    matches: job => !!c.match(job),
    async fetch(job, ctx) {
      const vars = c.match(job);
      return vars ? c.run(job, ctx, vars) : null;
    },
  };
}

/**
 * Detailer for a rule with "plugin": true. impl may give
 *   vars(job)                 -> vars|null: custom URL -> vars (the rule's steps then run as usual), or
 *   fetch(job, ctx, vars, c)  -> result: a custom flow (c.parse / c.text / c.params available),
 *   matches(job)              -> boolean (default: vars(job) or the rule's match),
 *   parse(body, {job, vars})  -> result for an offline fixture (canary), default c.parse.
 */
export function pluginDetailer(id, impl) {
  const c = compiledRule(id);
  const varsOf = impl.vars || c.match;
  return {
    ...c,
    matches: impl.matches || (job => !!varsOf(job)),
    parse: impl.parse || c.parse,
    async fetch(job, ctx) {
      const vars = varsOf(job);
      if (!vars) return null;
      return impl.fetch ? c.guard(() => impl.fetch(job, ctx, vars, c)) : c.run(job, ctx, { ...vars });
    },
  };
}
