#!/usr/bin/env node
/*
 * Sources-section builder (plan 011).
 *
 * /sources/ hosts copies of primary documents that have no stable public URL
 * (the first: audit reports and corrective action plans that OPM's EARS only
 * serves through a script-driven form). Each page is a Markdown file with
 * front matter, rendered beside itself:
 *
 *   sources/index.md            ->  sources/index.html
 *   sources/audits/index.md     ->  sources/audits/index.html
 *   sources/diy/ears/index.md   ->  sources/diy/ears/index.html
 *
 *   npm run rebuild:sources     (node _build/sources.mjs)
 *
 * The documents themselves are link-registry entries (links/_src/*.yaml): a
 * leaf per hosted file, a list per collection. A page embeds a list with
 *
 *   <% links 702 %>
 *
 * on its own line, which renders the list's description, its origin line and
 * its cards exactly as on /links/702/, but without the list title: the page
 * supplies its own heading. Hosted files get their size and SHA-256 from the
 * registry, so the page can promise that a reader may check a copy.
 *
 * Front matter: title and description (required; description feeds
 * og:description), and optionally crumb (a shorter breadcrumb label), image
 * (og:image) and footerNote (Markdown, rendered in the page-note slot).
 * Unknown keys, a missing title, and a directive naming an unknown id or a
 * leaf are errors; all of them are reported before exiting.
 *
 * Always a full rebuild, and no pruning: these directories also hold the
 * hosted files, so a stale index.html is removed by hand.
 */

import { readFileSync, writeFileSync, globSync, existsSync } from "node:fs"
import { join, dirname, relative, sep } from "node:path"
import { Marked } from "marked"
import { markedSmartypants } from "marked-smartypants"
import matter from "gray-matter"
import {
  BASE_CSS, LINKS_CSS, loadConfig, loadTheme, loadDocsFrom, ogHead, pageShell,
  listBodyHtml, descHtml, descText, escapeHtml,
} from "./links.mjs"
import { crumbs as buildCrumbs } from "./chrome.js"

const HERE = import.meta.dirname
const ROOT = join(HERE, "..")
const SOURCES = join(ROOT, "sources")
const LINKS_SRC = join(ROOT, "links", "_src")

// Same syntax as the data directives in _build/directives/index.js. Matched
// here rather than registered there: that module is CommonJS and cannot import
// the ESM registry, and nothing else needs this directive.
const DIRECTIVE = /^[ \t]*<%\s*([\w-]+)\s+([\w-]+)((?:\s+[\w-]+=[^\s%]+)*)\s*%>[ \t]*$/gm

const KEYS = ["title", "description", "crumb", "image", "footerNote"]

// Strikethrough off, as in links.mjs: "~1:47:30" timestamps would pair up.
const md = new Marked({ gfm: true })
md.use(markedSmartypants())
md.use({ tokenizer: { del: () => undefined } })

// "sources/audits/index.md" -> "/sources/audits/"
const urlPathOf = (file) =>
  "/" + relative(ROOT, dirname(file)).split(sep).join("/") + "/"

const loadPage = (file, errors) => {
  const rel = relative(ROOT, file).split(sep).join("/")
  const { data, content } = matter(readFileSync(file, "utf8"))
  Object.keys(data).forEach((k) => {
    if (!KEYS.includes(k)) errors.push(`${rel}: unknown front-matter key "${k}"`)
  })
  const nonEmpty = (v) => typeof v === "string" && v.trim() !== ""
  ;["title", "description"].forEach((k) => {
    if (!nonEmpty(data[k])) errors.push(`${rel}: "${k}" must be a non-empty string`)
  })
  return { file, rel, path: urlPathOf(file), data, content }
}

// Home › Sources › … › current. Each ancestor's label comes from its own
// index.md (crumb, else title); a directory without one is shown unlinked.
const crumbTrail = (page, pagesByPath) => {
  const parts = page.path.split("/").filter(Boolean)
  const ancestors = parts.map((_, i) => "/" + parts.slice(0, i + 1).join("/") + "/")
  const label = (p) => {
    const pg = pagesByPath.get(p)
    return pg ? (pg.data.crumb || pg.data.title) : p.split("/").filter(Boolean).pop()
  }
  return buildCrumbs([
    { label: "Home", href: "/" },
    ...ancestors.slice(0, -1).map((p) => ({ label: label(p), href: pagesByPath.has(p) ? p : undefined })),
    { label: label(page.path) },
  ])
}

// Swap each directive for a placeholder comment Marked leaves alone, render,
// then put the list HTML in. Placeholders keep the generated HTML out of
// Marked's hands entirely.
const renderBody = (page, docs, errors) => {
  const seen = new Set()
  const lists = []
  const src = page.content.replace(DIRECTIVE, (_, name, id) => {
    if (name !== "links") {
      errors.push(`${page.rel}: unknown directive "${name}"`)
      return ""
    }
    const doc = docs.get(id)
    if (!doc) errors.push(`${page.rel}: <% links ${id} %> names an unknown registry id`)
    else if (doc.kind !== "list") errors.push(`${page.rel}: <% links ${id} %> names a leaf; it must be a list`)
    lists.push(doc && doc.kind === "list" ? doc : null)
    return `\n\n<!--sources-list:${lists.length - 1}-->\n\n`
  })
  return md.parse(src).replace(/<!--sources-list:(\d+)-->/g, (_, i) =>
    lists[i] ? `<div class="sources-list">\n${listBodyHtml(lists[i], docs, seen)}</div>` : "")
}

const main = () => {
  const config = loadConfig()
  if (!config.siteOrigin)
    throw new Error(`_build/report.config.json must define "siteOrigin"`)
  const ctx = {
    siteOrigin: config.siteOrigin.replace(/\/+$/, ""),
    defaultOgImage: config.defaultOgImage,
  }
  const css = loadTheme(config.theme || "default") + "\n" + BASE_CSS + LINKS_CSS

  if (!existsSync(SOURCES)) throw new Error("sources/ not found")
  const { docs, errors } = loadDocsFrom(LINKS_SRC)
  const pages = globSync("**/index.md", { cwd: SOURCES })
    .map((f) => loadPage(join(SOURCES, f), errors))
    .sort((a, b) => a.path.localeCompare(b.path))
  const pagesByPath = new Map(pages.map((p) => [p.path, p]))

  const rendered = pages.map((page) => ({ page, body: renderBody(page, docs, errors) }))
  if (errors.length) {
    errors.forEach((e) => console.error(`ERROR ${e}`))
    process.exit(1)
  }

  rendered.forEach(({ page, body }) => {
    const { title, description, image, footerNote } = page.data
    const html = pageShell(
      {
        pageTitle: `${title} — andoverct.info`,
        og: ogHead({ title, description: descText(description), path: page.path, image }, ctx),
        crumbs: crumbTrail(page, pagesByPath),
        body:
          `<h1 class="report-title">${escapeHtml(title)}</h1>\n` +
          `<hr class="report-header-rule">\n` + body,
        footerNote: footerNote ? descHtml(footerNote) : undefined,
      },
      css
    )
    const out = join(dirname(page.file), "index.html")
    writeFileSync(out, html, "utf8")
    console.log(`wrote ${relative(ROOT, out).split(sep).join("/")} (${html.length} chars)`)
  })
}

try {
  main()
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
