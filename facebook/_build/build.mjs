// Builds facebook/index.html: the posts Scott has made on Facebook, gathered on
// one page for readers who are not on Facebook. Each post is a Markdown file in
// facebook/posts/ whose body is the post text exactly as posted, with the media
// file, the first comment, the date and the Facebook link in its front matter:
//
//   ---
//   date: 2026-12-11
//   time: 9:30 am                 # optional
//   fb_url: https://www.facebook.com/share/v/…/
//   media: media/clip.mp4         # .mp4/.webm play as video; anything else is an image
//   poster: media/clip.jpg        # optional still for a video
//   media_alt: What the video or image shows
//   first_comment: |
//     The first comment, exactly as posted.
//   ---
//   The post text, exactly as posted.
//
// Text keeps its line breaks, as Facebook shows it; bare URLs become links.
// Newest post first. The page is unlinked from the rest of the site and carries
// a noindex tag: it is shared by hand.
//
//   node facebook/_build/build.mjs

import { readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import matter from "gray-matter"

const require = createRequire(import.meta.url)
const { escapeHtml } = require("../../_build/chrome.js")

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..")
const POSTS = join(HERE, "posts")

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

const isVideo = (src) => /\.(mp4|webm|mov)$/i.test(src)
const mediaHtml = ({ media, poster, media_alt: alt = "" }) =>
  !media ? ""
    : isVideo(media)
      ? `<video controls preload="metadata" playsinline${poster ? ` poster="${escapeHtml(poster)}"` : ""} aria-label="${escapeHtml(alt)}"><source src="${escapeHtml(media)}" type="video/${media.split(".").pop().toLowerCase() === "webm" ? "webm" : "mp4"}"></video>`
      : `<img src="${escapeHtml(media)}" alt="${escapeHtml(alt)}">`

const postHtml = ({ data, content }) => {
  const iso = isoDate(data.date)
  const when = longDate(iso) + (data.time ? `, ${escapeHtml(data.time)}` : "")
  const stamp = data.fb_url
    ? `<a href="${escapeHtml(data.fb_url)}" title="See this post on Facebook">${when}</a>`
    : when
  return `<article class="fb-post" id="post-${iso}">
  <p class="meta">Posted ${stamp}${data.fb_url ? ` <span class="dot">·</span> <a href="${escapeHtml(data.fb_url)}">View on Facebook</a>` : ""}</p>
  <div class="fb-text">${fbText(content)}</div>
  ${mediaHtml(data)}
  ${data.first_comment ? `<div class="fb-comment"><p class="fb-comment-label">First comment</p><div class="fb-text">${fbText(data.first_comment)}</div></div>` : ""}
</article>`
}

const posts = readdirSync(POSTS)
  .filter((f) => f.endsWith(".md"))
  .map((f) => matter(readFileSync(join(POSTS, f), "utf8")))
  .sort((a, b) => isoDate(b.data.date).localeCompare(isoDate(a.data.date)) || String(b.data.time ?? "").localeCompare(String(a.data.time ?? "")))

const html = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <title>On Facebook — Scott Sauyet</title>
    <link rel="icon" href="/favicon.ico" sizes="any">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;0,8..60,700;1,8..60,400&family=IBM+Plex+Sans:wght@400;500;600&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="../style.css">
    <style>
      .fb-post { margin: 2.5rem 0 3rem; }
      .fb-post .meta a { color: inherit; }
      .fb-text { white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--sans); font-size: 1rem; line-height: 1.5; }
      .fb-post video, .fb-post img { display: block; width: 100%; max-width: 36rem; margin: 1.25rem 0; border: 1px solid var(--rule); background: var(--bg-card); }
      .fb-comment { margin-top: 1rem; padding: 0.9rem 1.1rem; background: var(--bg-card); border: 1px solid var(--rule-soft); border-radius: 0.6rem; }
      .fb-comment-label { margin: 0 0 0.4rem; font-family: var(--sans); font-size: 0.8rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--ink-mute); }
      .fb-comment .fb-text { font-size: 0.95rem; }
    </style>
  </head>
  <body>
    <main class="page">
      <nav class="crumbs">
          <a href="/">Home</a><span class="sep">›</span><span class="current">On Facebook</span>
        </nav>

      <header>
        <p class="eyebrow">Scott Sauyet · Personal posts</p>
        <h1 class="title">On Facebook</h1>
        <p class="subtitle">Posts about Andover's town and school finances, for readers who are not on Facebook.</p>

        <p class="lede">
          Each post appears here as it was posted on Facebook: the text, the video or image, and the first comment, which usually carries the sources. The date on each one links to the original post, for anyone who wants to see it there. Newest first.
        </p>
      </header>

      <hr class="rule">

${posts.map(postHtml).join("\n\n<hr class=\"rule\">\n\n")}

      <hr class="rule">
      <p class="meta">Personal work of Scott Sauyet. Not an official communication of the Town of Andover, Region 8 (RHAM), the Norton Children's Fund Commission, or the Democratic Town Committee.</p>
    </main>
  </body>
</html>
`

writeFileSync(join(HERE, "index.html"), html)
console.log(`wrote facebook/index.html (${posts.length} post${posts.length === 1 ? "" : "s"})`)
