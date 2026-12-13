# andoverct.info

The repository behind **https://andoverct.info** — a civic-information hub for
Andover, CT. It is a small monorepo: the root owns the site's shared chrome and
coordinates everything, while each content **area** owns how it is authored and
built. One command surface at the root rebuilds any area and publishes the
result.

## Repository layout

| Path                                                           | What it is                                                                                 | Built by                                                             |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `index.html`, `style.css`, `idx.php`, `favicon.*`, `.htaccess` | Top-level hub chrome                                                                       | hand-authored                                                        |
| `site-map.html`                                                | Printable site map — every home-page link with a readable URL and a QR code                | `_build/site-map.mjs` (registries → HTML)                            |
| `the-facts/`                                                   | Newspaper-style "the facts" editions                                                       | `the-facts/_build/render.js` (Markdown → HTML)                       |
| `reports/`                                                     | Long-form civic/analytical reports                                                         | `_build/report.mjs` (Markdown → HTML + PDF)                          |
| `opinion/`                                                     | Opinion pieces and proposals — argued and signed, facts sourced ([registry](opinion/opinion.json)) | `_build/report.mjs` with `kind: opinion` or `kind: proposal` in the front matter |
| `town-charter/`                                                | Town-charter guide pages                                                                   | `town-charter/convert.js` (data → HTML)                              |
| `links/`                                                       | Link registry — shareable pages for campaign sources ([docs](links/README.md))             | `_build/links.mjs` (YAML in `links/_src/` → HTML)                    |
| `sources/`                                                     | Hosted primary documents with no stable public URL (EARS audits, …)                        | `_build/sources.mjs` (Markdown + registry lists → HTML)              |
| `reference/`                                                   | Reference landing page                                                                     | hand-authored                                                        |
| `reference/video/`                                             | Town-meeting transcripts (the former *TownMeetings* project, folded in)                    | `reference/video/download-transcripts.js` + `transcribe-deepgram.js` |
| `_build/`                                                      | Shared report engine + the deploy tool                                                     | —                                                                    |

**Not in this repo** (separate GitHub Pages sites on their own subdomains, linked
from the hub): `charter22` / `charter24` / `flyer`.andoverct.info. They keep their
own repos and deploy independently.

### Build & publish model

Each area is built locally; the **deploy** step uploads only the files whose
contents changed. So the day-to-day loop is: *edit → rebuild the area → deploy*.
You never have to think about what changed — the deploy tool diffs it for you.

## Commands

Run all of these from the repo root.

| Command                        | Does                                                           |
| ------------------------------ | -------------------------------------------------------------- |
| `npm run setup`                | Install dependencies (root + the video pipeline)               |
| `npm run rebuild:reports`      | Rebuild every report and opinion piece (HTML + PDF)            |
| `npm run rebuild:the-facts`    | Rebuild every "the facts" edition                              |
| `npm run rebuild:town-charter` | Rebuild the town-charter pages                                 |
| `npm run rebuild:links`        | Rebuild the link-registry pages from `links/_src/*.yaml`       |
| `npm run rebuild:sources`      | Rebuild `/sources/` pages from `sources/**/index.md`           |
| `npm run rebuild:audit-chart`  | Redraw the audit report's timeline SVG from its `findings.json` |
| `npm run rebuild:site-map`     | Rebuild the printable site map (`/site-map.html`) with QR codes |
| `npm run rebuild:private`      | Rebuild the private reports                                    |
| `npm run rebuild:clippings`    | Rebuild the 55th letters-to-the-editor library from its letters.json |
| `npm run rebuild:all`          | Reports + the-facts + town-charter + links + sources + private (the fast, local builds) |
| `npm run rebuild:videos`       | Fetch/render new **YouTube** meeting transcripts               |
| `npm run rebuild:videos:boe`   | Transcribe missing **BOE (Zoom)** meetings via Deepgram        |
| `npm run votes:update`         | Enter a day's early-voting counts, then commit, deploy, push   |
| `npm run deploy`               | **Dry run** — show exactly what would upload, transfer nothing |
| `npm run deploy:go`            | Upload the changed files to the live server                    |
| `npm run deploy:commit`        | stage, `deploy:go`, restage, then commit (pass `-- "message"`) |
| `npm run publish`              | `rebuild:all` then `deploy:go`                                 |

Notes:
- `rebuild:videos*` are intentionally **not** part of `rebuild:all` — they are slow,
  networked, and need extra tools/keys (see below). Run them deliberately.
- Build a single report instead of all: `npm run report -- reports/<area>/<name>/<file>.md`.

## The link registry

`/links/` gives every source cited in a post or campaign a stable, shareable
page (`https://andoverct.info/links/<id>/`) with proper Open Graph tags, so a
Facebook share unfurls into a clean preview instead of a raw PDF or archive
link. Sources are authored as one small YAML file each under `links/_src/`;
**list** docs collect them into per-campaign pages, and `npm run rebuild:links`
generates all the HTML (with strict validation — dangling references and
schema errors fail the build). Full authoring reference:
[`links/README.md`](links/README.md).

`/sources/` builds on the registry to host documents that have no stable
public URL of their own, such as the audits OPM serves only through a search
form. Each hosted file is a registry leaf with a local `url` (its card shows the
file's size and SHA-256) and an `origin:` naming where the original lives. Pages
are Markdown at `sources/**/index.md`; a `<% links <id> %>` line embeds a
registry list in the body. `npm run rebuild:sources` renders them (after
`rebuild:links` in `rebuild:all`).

## Setting up on a new machine

1. **Clone and install dependencies.**
   ```sh
   git clone https://github.com/CrossEye/andoverct.info.git
   cd andoverct.info
   npm run setup
   ```

2. **Add the secrets.** Two gitignored `.env` files (copy the `.env.sample`
   next to each):
   - `./.env` — `FTP_PASSWORD=...` (the `crosseye` FTP password). Needed only to
     **deploy**.
   - `./reference/video/.env` — `DEEPGRAM_API_KEY=...`. Needed only to
     **transcribe BOE meetings**.

3. **Install system tools for the heavier builds** (only if you'll run them):
   - **Reports (PDF):** Python with WeasyPrint — `pip install weasyprint`
     (`_build/report.mjs` shells out to `python -m weasyprint`).
   - **Videos:** `ffmpeg` on `PATH`; Playwright's browser
     (`npx --prefix reference/video playwright install chromium`) for the Zoom
     passcode flow. `yt-dlp` downloads itself into `reference/video/bin/` on first run.

That's it. Editing a page and deploying needs only step 1 + the FTP password.
Building reports adds WeasyPrint; regenerating transcripts adds the video tools.

## Deploying — details

The deploy tool ([`_build/deploy.mjs`](_build/deploy.mjs)) publishes over plain
FTP to the origin web root (`/www` on `pup.phpwebhosting.com`). It hashes each
file an area publishes and compares against the committed baseline in
`.deploy-state.json`, uploading only the difference.

- **Dry run is the default.** `npm run deploy` never transfers anything; use it to
  preview. `npm run deploy:go` performs the upload.
- **Deploy, then commit.** Every upload rewrites `.deploy-state.json`, so
  committing first leaves the baseline dirty and forces a second commit.
  `npm run deploy:commit -- "Add new videos"` stages the working tree (staged
  files pass the untracked-file guard), uploads, stages again so the rewritten
  baseline is picked up, and commits content and baseline together. A failed
  upload stops before the commit.
- **Useful flags** (pass after `--`, e.g. `npm run deploy -- --area video`):
  - `--area <id>` — limit to one area (`root`, `the-facts`, `reports`, `opinion`,
    `town-charter`, `reference`, `video`).
  - `--delete` — also remove files on the server that are gone locally (off by
    default; deletions are otherwise only reported).
  - `--seed` — record the current files as the baseline **without uploading**
    (used once when content is already live, so the next deploy is a true delta).
  - `--verbose` — full file lists and the FTP protocol log.

What gets published and where each area maps on the server is defined in
[`_build/site.manifest.json`](_build/site.manifest.json). Source files
(`*.md`, `*.py`, `*.xlsx`), build tooling, and the intermediate
`reference/video/vtt/` data are excluded from deployment.

## Git

`main` on `origin` (github.com/CrossEye/andoverct.info). Ordinary day-to-day git
is all you need; nothing here requires rebases or history rewriting.
