#!/usr/bin/env node
/*
 * Link-registry builder.
 *
 * Renders the hand-authored YAML docs under links/_src/ into static pages at
 * links/<id>/index.html plus a links/index.html listing every collection.
 * Always a full rebuild (list and index pages depend on every leaf):
 *
 *   npm run rebuild:links
 *   node _build/links.mjs
 *
 * Also importable: other build scripts (e.g. the town-asset renderer) reuse
 * loadDocsFrom() plus the render/shell helpers to emit registry pages into
 * their own output trees. Importing never runs the CLI, and the orphan-prune
 * step is CLI-only — pruning would be wrong in a staged tree.
 *
 * Two doc shapes, distinguished by their keys:
 *   leaf  — { id, title, description, url, image?, date?, archived?, origin? }
 *   list  — { id, title, description, image?, origin?, groups | links }
 * where groups is an ordered array of { title, description?, links } and a
 * top-level links array is an untitled single group. Link arrays reference
 * other docs by id (= filename stem).
 *
 * Lists never nest: a reference to another list renders as a plain link card
 * pointing at that list's own page, which structurally rules out recursion.
 * Every referenced doc must exist; any validation failure is a build error,
 * and all errors across all files are reported before exiting.
 *
 * origin is an optional { text, url } naming where a document came from — for
 * a hosted copy, the system a reader can retrieve the original from.
 *
 * A leaf whose root-relative url resolves to a file in this repo gets that
 * file's size and SHA-256 computed at load time and printed on its card, so a
 * reader can check a hosted copy against one fetched from the original source.
 *
 * Descriptions (doc and group) are Markdown, rendered on the page; the
 * og:description share text is the same Markdown reduced to plain text.
 *
 * Body hrefs stay root-relative (a local test vhost sees its own copies);
 * only og:url / og:image / rel=canonical are absolutized, using the
 * "siteOrigin" value from _build/report.config.json.
 */

import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs"
import { createHash } from "node:crypto"
import { join, resolve, relative, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { load as parseYaml } from "js-yaml"
import { Marked } from "marked"
import {
  escapeHtml, pageNoteHtml, siteFooterBarHtml, crumbs as buildCrumbs, banner as pageBanner,
  footer as FOOTER, lightboxScript,
} from "./chrome.js"

// A private Marked instance: importers (the town-asset renderer) configure the
// shared `marked` singleton with their own extensions, and registry output must
// not depend on which script happened to load this module.
//
// GFM strikethrough is switched off: descriptions mark approximate video
// timestamps as "~1:47:30", and GFM reads any pair of single tildes as a
// strikethrough, striking out the text between two timestamps.
const md = new Marked({ gfm: true })
md.use({ tokenizer: { del: () => undefined } })

// Description Markdown -> block HTML for the page.
export const descHtml = (text) => md.parse(text).trim()

// Description Markdown -> plain text for og:description: rendered, tags
// dropped, marked's entity escapes undone (ogHead re-escapes), whitespace
// collapsed. An embedded image contributes nothing to the share text.
const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" }
export const descText = (text) =>
  descHtml(text)
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (e) => ENTITIES[e])
    .replace(/\s+/g, " ")
    .trim()

const HERE = import.meta.dirname
const ROOT = resolve(HERE, "..")
const SRC_DIR = join(ROOT, "links", "_src")
const OUT_DIR = join(ROOT, "links")

const ID_RE = /^[A-Za-z0-9_-]+$/
const URL_RE = /^(https?:\/\/|\/)/; // external or root-relative internal
const EXT_RE = /^https?:\/\//

export const BASE_CSS = readFileSync(join(HERE, "base.css"), "utf8")

// Registry-specific chrome, layered onto the shared theme + base.css.
export const LINKS_CSS = `
.link-card {
    border: 1px solid var(--rule);
    background: var(--bg);
    border-radius: 4px;
    padding: 14px 18px;
    margin: 0 0 14px 0;
    scroll-margin-top: 16px;
}
.link-card:target {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent);
}
.link-card-title {
    font-family: var(--font-sans);
    font-size: 12pt;
    font-weight: 700;
    margin: 0;
}
.link-card-title .ext-mark {
    margin-left: 0.35em;
    font-size: 9pt;
    color: var(--ink-faint);
}
.link-card-desc {
    margin: 6px 0 0 0;
    font-size: 10.5pt;
    color: var(--ink-soft);
}
.link-card-desc p,
.link-group-desc p,
.link-list-desc p,
.report-subtitle p { margin: 0 0 8px 0; }
.link-card-desc > :last-child,
.link-group-desc > :last-child,
.report-subtitle > :last-child { margin-bottom: 0; }
.link-card-desc img { display: block; margin: 10px 0 0 0; }
.link-card-meta {
    font-family: var(--font-sans);
    margin: 8px 0 0 0;
    font-size: 9pt;
    color: var(--ink-faint);
}
.link-card-meta .sha {
    font-family: var(--font-mono);
    font-size: 8.5pt;
    overflow-wrap: anywhere;
}
.link-list-desc { margin: 0 0 10px 0; }
.link-origin {
    font-family: var(--font-sans);
    font-size: 9.5pt;
    color: var(--ink-mute);
    margin: 0 0 14px 0;
}
.link-group-desc {
    color: var(--ink-mute);
    margin: 0 0 14px 0;
}
.links-count {
    font-family: var(--font-sans);
    margin-top: 28px;
    font-size: 9pt;
    color: var(--ink-faint);
}
`

// ---------------------------------------------------------------------------
// Helpers shared with report.mjs (copied — report.mjs exports nothing)
// ---------------------------------------------------------------------------

// escapeHtml and the footer helpers now live in the shared chrome module;
// re-export them so existing importers (town-asset-render.mjs, weir-votes.mjs)
// keep working.
export { escapeHtml, pageNoteHtml, siteFooterBarHtml }

export const loadConfig = () => {
  const p = join(HERE, "report.config.json")
  if (!existsSync(p)) return {}
  try {
    return JSON.parse(readFileSync(p, "utf8"))
  } catch {
    return {}
  }
}

export const loadTheme = (name) => {
  const dir = join(HERE, "themes")
  const base = readFileSync(join(dir, "default.css"), "utf8")
  if (!name || name === "default") return base
  const p = join(dir, `${name}.css`)
  if (!existsSync(p)) throw new Error(`theme "${name}" not found: ${p}`)
  return base + "\n" + readFileSync(p, "utf8")
}

// ---------------------------------------------------------------------------
// Load + validate sources
// ---------------------------------------------------------------------------

// Structural validation of one parsed YAML doc. Returns error strings; an
// empty array means the doc is safe to normalize.
const validateDoc = (raw, stem, rel) => {
  const errs = []
  const err = (m) => errs.push(`${rel}: ${m}`)

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    err("document must be a YAML mapping")
    return errs
  }
  if (raw.id === undefined) err(`missing "id"`)
  else if (String(raw.id) !== stem) err(`id "${raw.id}" does not match filename`)

  const shapeKeys = ["url", "groups", "links"].filter((k) => raw[k] !== undefined)
  if (shapeKeys.length !== 1) {
    err(
      `must be a leaf ("url") or a list ("groups" or "links"); found: ` +
        (shapeKeys.join(", ") || "none")
    )
    return errs
  }
  const kind = shapeKeys[0] === "url" ? "leaf" : "list"

  const allowed =
    kind === "leaf"
      ? ["id", "title", "description", "url", "image", "date", "archived", "origin"]
      : ["id", "title", "description", "image", "origin", "groups", "links"]
  Object.keys(raw).forEach((k) => {
    if (!allowed.includes(k)) err(`unknown key "${k}"`)
  })

  const nonEmptyString = (v) => typeof v === "string" && v.trim() !== ""
  if (!nonEmptyString(raw.title)) err(`"title" must be a non-empty string`)
  if (!nonEmptyString(raw.description)) err(`"description" must be a non-empty string`)
  if (raw.image !== undefined && !(typeof raw.image === "string" && URL_RE.test(raw.image)))
    err(`"image" must start with "/" or "http(s)://"`)
  if (raw.origin !== undefined) {
    const o = raw.origin
    if (!o || typeof o !== "object" || Array.isArray(o)) err(`"origin" must be a mapping of text and url`)
    else {
      Object.keys(o).forEach((k) => {
        if (!["text", "url"].includes(k)) err(`origin: unknown key "${k}"`)
      })
      if (!nonEmptyString(o.text)) err(`origin: "text" must be a non-empty string`)
      if (!(typeof o.url === "string" && URL_RE.test(o.url)))
        err(`origin: "url" must start with "/" (internal) or "http(s)://" (external)`)
    }
  }

  if (kind === "leaf") {
    if (!(typeof raw.url === "string" && URL_RE.test(raw.url)))
      err(`"url" must start with "/" (internal) or "http(s)://" (external)`)
    if (
      raw.archived !== undefined &&
      !(typeof raw.archived === "string" && EXT_RE.test(raw.archived))
    )
      err(`"archived" must be an http(s) URL`)
    if (raw.date !== undefined) {
      // js-yaml parses a bare YYYY-MM-DD into a JS Date; accept either form.
      const ok =
        raw.date instanceof Date
          ? !isNaN(raw.date)
          : typeof raw.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.date)
      if (!ok) err(`"date" must be YYYY-MM-DD`)
    }
    return errs
  }

  const checkLinks = (arr, where) => {
    if (!Array.isArray(arr) || arr.length === 0) {
      err(`${where} must be a non-empty array of ids`)
      return
    }
    arr.forEach((x) => {
      if (!ID_RE.test(String(x))) err(`${where} contains invalid id "${x}"`)
    })
  }

  if (raw.groups !== undefined) {
    if (!Array.isArray(raw.groups) || raw.groups.length === 0) {
      err(`"groups" must be a non-empty array`)
      return errs
    }
    raw.groups.forEach((g, i) => {
      const where = `groups[${i}]`
      if (!g || typeof g !== "object" || Array.isArray(g)) {
        err(`${where} must be a mapping`)
        return
      }
      Object.keys(g).forEach((k) => {
        if (!["title", "description", "links"].includes(k))
          err(`${where}: unknown key "${k}"`)
      })
      if (!nonEmptyString(g.title)) err(`${where}: "title" must be a non-empty string`)
      if (g.description !== undefined && !nonEmptyString(g.description))
        err(`${where}: "description" must be a non-empty string`)
      checkLinks(g.links, `${where}.links`)
    })
  } else {
    checkLinks(raw.links, `"links"`)
  }
  return errs
}

// Size and SHA-256 of the repo file a root-relative url points at, or
// undefined when it points at a page, a directory, or nothing on disk.
const localFileInfo = (url) => {
  if (!url.startsWith("/")) return undefined
  const path = join(ROOT, decodeURIComponent(url.replace(/[?#].*$/, "")))
  if (!existsSync(path) || !statSync(path).isFile()) return undefined
  const bytes = readFileSync(path)
  return { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length }
}

// A validated doc, reshaped for rendering: ids stringified, dates formatted,
// and an ungrouped links array folded into a single untitled group.
const normalizeDoc = (raw, stem) => {
  const kind = raw.url !== undefined ? "leaf" : "list"
  const doc = {
    id: stem,
    kind,
    title: raw.title.trim(),
    description: raw.description.trim(),
  }
  if (raw.image) doc.image = raw.image
  if (raw.origin) doc.origin = { text: raw.origin.text.trim(), url: raw.origin.url }
  if (kind === "leaf") {
    doc.url = raw.url
    const file = localFileInfo(raw.url)
    if (file) doc.file = file
    if (raw.archived) doc.archived = raw.archived
    if (raw.date !== undefined)
      doc.date =
        raw.date instanceof Date ? raw.date.toISOString().slice(0, 10) : raw.date
  } else {
    doc.groups = raw.groups
      ? raw.groups.map((g) => ({
          title: g.title.trim(),
          description: g.description ? g.description.trim() : undefined,
          links: g.links.map(String),
        }))
      : [{ links: raw.links.map(String) }]
  }
  return doc
}

// Reads every <dir>/*.yaml into a Map<id, doc>, collecting all problems
// (bad filename, parse failure, schema violation, dangling reference) so the
// caller can report the whole batch at once. Error messages name files by
// their path relative to the repo root (e.g. "links/_src/foo.yaml").
export const loadDocsFrom = (dir) => {
  if (!existsSync(dir)) throw new Error(`source directory not found: ${dir}`)
  const label = relative(ROOT, dir).split(sep).join("/") || "."
  const errors = []
  const docs = new Map()
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".yaml"))
    .sort()
  files.forEach((file) => {
    const rel = `${label}/${file}`
    const stem = file.slice(0, -".yaml".length)
    if (!ID_RE.test(stem)) {
      errors.push(`${rel}: filename id "${stem}" must be letters/digits/_/- only`)
      return
    }
    let raw
    try {
      raw = parseYaml(readFileSync(join(dir, file), "utf8"))
    } catch (e) {
      errors.push(`${rel}: YAML parse error: ${e.message}`)
      return
    }
    const errs = validateDoc(raw, stem, rel)
    if (errs.length) {
      errors.push(...errs)
      return
    }
    docs.set(stem, normalizeDoc(raw, stem))
  })
  for (const [id, doc] of docs) {
    if (doc.kind !== "list") continue
    for (const g of doc.groups) {
      for (const ref of g.links) {
        if (!docs.has(ref))
          errors.push(`${label}/${id}.yaml: reference to unknown id "${ref}"`)
      }
    }
  }
  return { docs, errors }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export const absUrl = (u, siteOrigin) => {
  return u.startsWith("/") ? siteOrigin + u : u
}

export const ogHead = ({ title, description, path, image }, { siteOrigin, defaultOgImage }) => {
  const url = siteOrigin + path
  const lines = [
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
  ]
  const img = image || defaultOgImage
  if (img)
    lines.push(
      `<meta property="og:image" content="${escapeHtml(absUrl(img, siteOrigin))}">`
    )
  lines.push(`<link rel="canonical" href="${escapeHtml(url)}">`)
  return lines.join("\n")
}

// Home › Links › <title>; pass currentTitle=null on the index page itself.
export const crumbsHtml = (currentTitle) => {
  const trail = [{ label: "Home", href: "/" }]
  let current = "Links"
  if (currentTitle !== null) {
    trail.push({ label: "Links", href: "/links/" })
    current = currentTitle
  }
  return buildCrumbs([...trail, { label: current }])
}

/* The site footer, in two parts — now two separate elements.
 *
 * .site-footer is CONSTANT SITE-WIDE and is the whole point of the
 * consolidation: who wrote this, how to reach him, and what it is not —
 * official communication of the Town, of Region 8 (RHAM), or of any party or
 * town committee, and not legal advice. Do not fork it per section. It renders
 * as a full-width bar carrying the banner's background, so the page is
 * bookended by the same chrome, and it sticks to the bottom of a short page.
 *
 * .page-note is the optional per-page slot: sources, method, the
 * "authoritative sources are the Charter and the statutes" line, an edition
 * note. It stays in the page flow above the bar, because it belongs to the
 * document rather than to the site. Pass plain HTML; pass nothing and only the
 * bar renders.
 */
// The canonical identity string and the footer/crumb/banner helpers now live in
// the shared chrome module (_build/chrome.js), sourced from footer.json.
export const SITE_FOOTER_ID = FOOTER.id

export const pageShell = ({ pageTitle, og, crumbs, body, footerNote }, css) => {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${og}
    <link rel="icon" href="/favicon.ico" sizes="any">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
<title>${escapeHtml(pageTitle)}</title>
<style>${css}</style>
</head>
<body>
${pageBanner(crumbs)}
<div class="container">
${body}
</div>
${pageNoteHtml(footerNote)}
${siteFooterBarHtml()}
<script>${lightboxScript()}</script>
</body>
</html>`
}

const extMark = (url) =>
  EXT_RE.test(url) ? `<span class="ext-mark" title="external link">&#8599;</span>` : ""

const originHtml = ({ text, url }) =>
  `<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>${extMark(url)}`

const sizeText = (n) =>
  n < 1024 ? `${n} bytes`
    : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB`
    : `${(n / (1024 * 1024)).toFixed(1)} MB`

const fileLineHtml = (doc) => {
  const ext = doc.url.replace(/[?#].*$/, "").match(/\.([A-Za-z0-9]+)$/)
  const bits = [
    ext && escapeHtml(ext[1].toUpperCase()),
    sizeText(doc.file.bytes),
    `SHA-256 <code class="sha">${doc.file.sha256}</code>`,
  ].filter(Boolean)
  return `\n  <p class="link-card-meta">${bits.join(" · ")}</p>`
}

const metaLineHtml = (doc) => {
  const bits = []
  if (doc.date) bits.push(escapeHtml(doc.date))
  if (doc.origin) bits.push(`Original: ${originHtml(doc.origin)}`)
  if (doc.archived)
    bits.push(`<a href="${escapeHtml(doc.archived)}">archived copy</a>`)
  return (bits.length
    ? `\n  <p class="link-card-meta">${bits.join(" · ")}</p>`
    : "") + (doc.file ? fileLineHtml(doc) : "")
}

// The card for a leaf doc, both on its own page and inlined in lists. Only
// the first occurrence per page carries the fragment id (withFragment).
export const leafCardHtml = (doc, withFragment) => {
  const idAttr = withFragment ? ` id="link-${doc.id}"` : ""
  return `<div class="link-card"${idAttr}>
  <div class="link-card-title"><a href="${escapeHtml(doc.url)}">${escapeHtml(doc.title)}</a>${extMark(doc.url)}</div>
  <div class="link-card-desc">${descHtml(doc.description)}</div>${metaLineHtml(doc)}
</div>`
}

// The card for a list doc referenced from another page: links to the list's
// own page instead of inlining its contents (the no-nesting rule).
export const listRefCardHtml = (doc, withFragment) => {
  const idAttr = withFragment ? ` id="link-${doc.id}"` : ""
  return `<div class="link-card"${idAttr}>
  <div class="link-card-title"><a href="/links/${doc.id}/">${escapeHtml(doc.title)}</a></div>
  <div class="link-card-desc">${descHtml(doc.description)}</div>
</div>`
}

export const renderLeafPage = (doc, ctx) => {
  const body =
    `<p class="section-label">Source</p>\n` + leafCardHtml(doc, true)
  return pageShell(
    {
      pageTitle: `${doc.title} — andoverct.info`,
      og: ogHead(
        {
          title: doc.title,
          description: descText(doc.description),
          path: `/links/${doc.id}/`,
          image: doc.image,
        },
        ctx
      ),
      crumbs: crumbsHtml(doc.title),
      body,
    },
    ctx.css
  )
}

// The origin line and the groups of cards for a list. Shared by the list's own
// page and by pages that embed the list (the sources generator). `seen`
// carries fragment-anchor state across everything on one page, so a page
// embedding two lists still anchors each id only once.
const groupsHtml = (doc, docs, seen) =>
  (doc.origin ? `<p class="link-origin">Original source: ${originHtml(doc.origin)}</p>\n` : "") +
  doc.groups.map((g) =>
    (g.title ? `<h2>${escapeHtml(g.title)}</h2>\n` : "") +
    (g.description ? `<div class="link-group-desc">${descHtml(g.description)}</div>\n` : "") +
    g.links.map((ref) => {
      const target = docs.get(ref)
      const withFragment = !seen.has(ref)
      seen.add(ref)
      return (target.kind === "leaf"
        ? leafCardHtml(target, withFragment)
        : listRefCardHtml(target, withFragment)) + "\n"
    }).join("")
  ).join("")

// A list inlined in another page: its description, then origin and cards,
// without the title (the embedding page supplies its own heading).
export const listBodyHtml = (doc, docs, seen = new Set()) =>
  `<div class="link-list-desc">${descHtml(doc.description)}</div>\n` + groupsHtml(doc, docs, seen)

export const renderListPage = (doc, docs, ctx) => {
  const body =
    `<h1 class="report-title">${escapeHtml(doc.title)}</h1>\n` +
    `<div class="report-subtitle">${descHtml(doc.description)}</div>\n` +
    `<hr class="report-header-rule">\n` +
    groupsHtml(doc, docs, new Set())
  return pageShell(
    {
      pageTitle: `${doc.title} — andoverct.info`,
      og: ogHead(
        {
          title: doc.title,
          description: descText(doc.description),
          path: `/links/${doc.id}/`,
          image: doc.image,
        },
        ctx
      ),
      crumbs: crumbsHtml(doc.title),
      body,
    },
    ctx.css
  )
}

export const renderIndexPage = (docs, ctx) => {
  const byId = (a, b) =>
    /^\d+$/.test(a.id) && /^\d+$/.test(b.id)
      ? Number(a.id) - Number(b.id)
      : a.id.localeCompare(b.id)
  const all = [...docs.values()]
  const lists = all.filter((d) => d.kind === "list").sort(byId)
  const leaves = all.filter((d) => d.kind === "leaf")
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`
  const description = "Sources referenced in andoverct.info posts and campaigns."
  const body =
    `<h1 class="report-title">Link registry</h1>\n` +
    `<p class="report-subtitle">${escapeHtml(description)}</p>\n` +
    `<hr class="report-header-rule">\n` +
    lists.map((d) => listRefCardHtml(d, false)).join("\n") +
    `\n<p class="links-count">${plural(lists.length, "collection")} · ${plural(leaves.length, "source")}</p>`
  return pageShell(
    {
      pageTitle: "Link registry — andoverct.info",
      og: ogHead({ title: "Link registry — andoverct.info", description, path: "/links/" }, ctx),
      crumbs: crumbsHtml(null),
      body,
    },
    ctx.css
  )
}

// ---------------------------------------------------------------------------
// Main (CLI only — importing this module never reaches here; the orphan
// prune below must stay out of the exported functions, because callers
// rendering into staging trees must never prune)
// ---------------------------------------------------------------------------

const main = () => {
  const config = loadConfig()
  if (!config.siteOrigin)
    throw new Error(
      `_build/report.config.json must define "siteOrigin" (e.g. "https://andoverct.info")`
    )
  const css =
    loadTheme(config.theme || "default") + "\n" + BASE_CSS + LINKS_CSS
  const ctx = {
    siteOrigin: config.siteOrigin.replace(/\/+$/, ""),
    defaultOgImage: config.defaultOgImage,
    css,
  }

  const { docs, errors } = loadDocsFrom(SRC_DIR)
  if (errors.length) {
    for (const e of errors) console.error(`ERROR ${e}`)
    process.exit(1)
  }

  docs.forEach((doc, id) => {
    const html =
      doc.kind === "leaf"
        ? renderLeafPage(doc, ctx)
        : renderListPage(doc, docs, ctx)
    mkdirSync(join(OUT_DIR, id), { recursive: true })
    writeFileSync(join(OUT_DIR, id, "index.html"), html, "utf8")
    console.log(`wrote links/${id}/index.html (${html.length} chars)`)
  })

  const idx = renderIndexPage(docs, ctx)
  writeFileSync(join(OUT_DIR, "index.html"), idx, "utf8")
  console.log(`wrote links/index.html (${idx.length} chars)`)

  // Prune output dirs whose source is gone, so the local tree stays canonical.
  // Only dirs that contain exactly our own output are touched.
  ;(readdirSync(OUT_DIR, { withFileTypes: true })).forEach((entry) => {
    if (!entry.isDirectory()) return
    const name = entry.name
    if (name === "_src" || docs.has(name) || !ID_RE.test(name)) return
    const contents = readdirSync(join(OUT_DIR, name))
    if (contents.length === 1 && contents[0] === "index.html") {
      rmSync(join(OUT_DIR, name), { recursive: true })
      console.log(`pruned links/${name}/`)
    } else {
      console.warn(
        `WARNING links/${name}/ has no source but holds unexpected files; not pruned`
      )
    }
  })
}

// Run the CLI only when executed directly (node _build/links.mjs), never on
// import.
const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isMain) {
  try {
    main()
  } catch (err) {
    console.error(err.message)
    process.exit(1)
  }
}
