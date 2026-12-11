// Builds facebook/index.html: the posts Scott has made on Facebook, gathered on
// one page for readers who are not on Facebook.
//
// With no post selected the page is a bare list of links. Each link (and any
// shared link of the form /facebook/#post-2026-12-11) opens that post in a
// focused, lightbox-style view over the list: CSS :target does the work, so a
// shared link opens straight into it and the Back button closes it. A few lines
// of script add Escape-to-close and stop a playing video when the view closes.
//
// Each post is a Markdown file in facebook/posts/ whose body is the post text
// exactly as posted, with the rest in front matter:
//
//   ---
//   date: 2026-12-11
//   time: 9:30 am                 # optional
//   id: post-2026-12-11           # optional; default post-<date>, -2, -3 … for a second post that day
//   label: Short list label       # optional; default is the post's first line
//   fb_url: https://www.facebook.com/share/v/…/
//   media: media/clip.mp4         # .mp4/.webm/.mov play as video; anything else is an image
//   poster: media/clip.jpg        # optional still for a video
//   media_alt: What the video or image shows
//   first_comment: |
//     The first comment, exactly as posted.
//   ---
//   The post text, exactly as posted.
//
// Text keeps its line breaks, as Facebook shows it; bare URLs become links.
// Styling is the site's report skin: themes/default.css + themes/bluegold.css +
// base.css, inlined as report.mjs does, plus the chrome.js banner and footer.
// The page is unlinked from the rest of the site and carries a noindex tag.
//
//   node facebook/_build/build.mjs     (npm run rebuild:facebook)

import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import matter from "gray-matter"

const require = createRequire(import.meta.url)
const { escapeHtml, crumbs, banner, pageNoteHtml, siteFooterBarHtml } = require("../../_build/chrome.js")

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..")
const SITE_BUILD = join(HERE, "..", "_build")
const POSTS = join(HERE, "posts")

const readCss = (...parts) => readFileSync(join(SITE_BUILD, ...parts), "utf8")
const SKIN = [readCss("themes", "default.css"), readCss("themes", "bluegold.css"), readCss("base.css")].join("\n")

const MONTHS = ["January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December"]

// gray-matter turns an unquoted YAML date into a Date (at UTC midnight).
const isoDate = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d))
const longDate = (iso) => {
  const [y, m, d] = iso.split("-").map(Number)
  return `${MONTHS[m - 1]} ${d}, ${y}`
}

// Plain text as Facebook shows it: escaped, line breaks kept, URLs linked.
const fbText = (text) =>
  escapeHtml(String(text ?? "").trim())
    .replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)"']/g, (url) => `<a href="${url}">${url}</a>`)

const firstLine = (text) => String(text ?? "").trim().split("\n")[0].trim()

const isVideo = (src) => /\.(mp4|webm|mov)$/i.test(src)
const videoType = (src) => (/\.webm$/i.test(src) ? "video/webm" : "video/mp4")
const mediaHtml = ({ media, poster, media_alt: alt = "" }) =>
  !media ? ""
    : isVideo(media)
      ? `<video controls preload="metadata" playsinline${poster ? ` poster="${escapeHtml(poster)}"` : ""} aria-label="${escapeHtml(alt)}"><source src="${escapeHtml(media)}" type="${videoType(media)}"></video>`
      : `<img src="${escapeHtml(media)}" alt="${escapeHtml(alt)}">`

// Read every post, newest first, and give each a unique id.
const posts = readdirSync(POSTS)
  .filter((f) => f.endsWith(".md"))
  .map((f) => matter(readFileSync(join(POSTS, f), "utf8")))
  .map(({ data, content }) => ({ data, content, iso: isoDate(data.date) }))
  .sort((a, b) => b.iso.localeCompare(a.iso) || String(b.data.time ?? "").localeCompare(String(a.data.time ?? "")))
  .reduce((acc, p) => {
    const base = p.data.id ?? `post-${p.iso}`
    const taken = acc.filter((q) => q.id === base || q.id.startsWith(`${base}-`)).length
    return [...acc, { ...p, id: taken ? `${base}-${taken + 1}` : base }]
  }, [])

const when = ({ iso, data }) => longDate(iso) + (data.time ? `, ${escapeHtml(data.time)}` : "")

const listItem = (p) =>
  `<li><a href="#${p.id}"><span class="fb-date">${when(p)}</span> <span class="fb-label">${escapeHtml(p.data.label ?? firstLine(p.content))}</span></a></li>`

const postHtml = (p) => {
  const { data, content, id } = p
  const stamp = data.fb_url
    ? `<a href="${escapeHtml(data.fb_url)}" title="See this post on Facebook">${when(p)}</a> <span class="fb-dot">·</span> <a href="${escapeHtml(data.fb_url)}">View on Facebook</a>`
    : when(p)
  return `<article class="fb-post" id="${id}" role="dialog" aria-modal="true" aria-label="Facebook post, ${when(p)}">
  <div class="fb-panel">
    <a class="fb-close" href="#posts" aria-label="Close and return to the list">×</a>
    <p class="fb-stamp">Posted ${stamp}</p>
    <div class="fb-text">${fbText(content)}</div>
    ${mediaHtml(data)}
    ${data.first_comment ? `<div class="fb-comment"><p class="fb-comment-label">First comment</p><div class="fb-text">${fbText(data.first_comment)}</div></div>` : ""}
    <p class="fb-back"><a href="#posts">← All posts</a></p>
  </div>
</article>`
}

// Page-specific additions to the report skin. Colours come from the theme
// variables only (see CLAUDE.md: no literals outside _build/themes/).
const EXTRA_CSS = `
.fb-index { list-style: none; padding: 0; margin: 1.5rem 0 2rem; }
.fb-index li { margin: 0 0 0.9rem; }
.fb-index a { text-decoration: none; }
.fb-index a:hover .fb-label { text-decoration: underline; }
.fb-date { display: block; font-family: var(--font-sans); font-size: 0.85rem; color: var(--ink-mute); }
.fb-label { font-size: 1.1rem; }

.fb-post { display: none; }
.fb-post:target {
  display: flex; position: fixed; inset: 0; z-index: 100;
  align-items: flex-start; justify-content: center; overflow-y: auto;
  padding: 2.5rem 1rem;
  background: color-mix(in srgb, var(--ink) 72%, transparent);
}
body:has(.fb-post:target) { overflow: hidden; }
.fb-panel {
  position: relative; width: 100%; max-width: 38rem; padding: 2rem 1.75rem 1.5rem;
  background: var(--bg); color: var(--ink); border-top: 4px solid var(--accent);
  box-shadow: 0 1rem 3rem color-mix(in srgb, var(--ink) 35%, transparent);
}
.fb-close {
  position: absolute; top: 0.4rem; right: 0.8rem; font: 400 2rem/1 var(--font-sans);
  color: var(--ink-mute); text-decoration: none;
}
.fb-close:hover { color: var(--ink); }
.fb-stamp { margin: 0 0 1rem; font-family: var(--font-sans); font-size: 0.9rem; color: var(--ink-mute); }
.fb-dot { margin: 0 0.25rem; }
.fb-text { white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--font-sans); font-size: 1rem; line-height: 1.5; }
.fb-panel video, .fb-panel img { display: block; width: 100%; margin: 1.25rem 0; border: 1px solid var(--rule); background: var(--bg-soft); cursor: auto; }
.fb-comment { margin-top: 1rem; padding: 0.9rem 1.1rem; background: var(--bg-soft); border: 1px solid var(--rule); border-radius: 0.5rem; }
.fb-comment-label { margin: 0 0 0.4rem; font-family: var(--font-sans); font-size: 0.75rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--ink-mute); }
.fb-comment .fb-text { font-size: 0.95rem; }
.fb-back { margin: 1.5rem 0 0; font-family: var(--font-sans); font-size: 0.9rem; }
`

// Escape closes the focused post; leaving a post stops its video.
const SCRIPT = `
const stopVideos = () => document.querySelectorAll(".fb-post video").forEach((v) => v.pause())
addEventListener("hashchange", stopVideos)
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.querySelector(".fb-post:target")) location.hash = "posts"
})
`

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
    <link rel="icon" href="/favicon.ico" sizes="any">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
<title>On Facebook — andoverct.info</title>
<style>${SKIN}
${EXTRA_CSS}</style>
</head>
<body>
${banner(crumbs([{ label: "Home", href: "/" }, { label: "On Facebook" }]))}
<div class="container">
<h1 class="report-title">On Facebook</h1>
<p class="report-subtitle">Posts about Andover's town and school finances, for readers who are not on Facebook.</p>
<hr class="report-header-rule">
<p>Each post opens here as it was posted: the text, the video or image, and the first comment, which usually carries the sources. The date on each links to the original post on Facebook. Newest first.</p>
<ul class="fb-index" id="posts">
${posts.map(listItem).join("\n")}
</ul>
</div>
${posts.map(postHtml).join("\n")}
${pageNoteHtml("Also not an official communication of the Norton Children's Fund Commission.")}
${siteFooterBarHtml("opinion")}
<script>${SCRIPT}</script>
</body>
</html>
`

writeFileSync(join(HERE, "index.html"), html)
console.log(`wrote facebook/index.html (${posts.length} post${posts.length === 1 ? "" : "s"})`)
