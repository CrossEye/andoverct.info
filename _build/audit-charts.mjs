#!/usr/bin/env node
/*
 * Audit-findings charts, drawn from the report's findings.json.
 *
 *   1. The report chart (findings-timeline.svg): one labelled row per finding
 *      subject, one column per fiscal year, auditor terms in the legend, a
 *      header line and two footnotes. Transparent background, sized for the
 *      white content card of the bluegold theme.
 *   2. A Facebook card (1080 x 1080 SVG, optionally a PNG): the same blocks
 *      without row labels and with a plain-language legend, in a box between a
 *      title band and a closing line.
 *
 * Both come from the same data, palette and row order, so they cannot disagree
 * with each other or with the report's tables.
 *
 *   npm run rebuild:audit-chart      # the report chart, in place
 *
 *   node _build/audit-charts.mjs reports/budget/audit-findings/findings.json \
 *       --card-svg card.svg --card-png card.png --question "Closing line"
 *
 * Only the outputs named are written. The card's closing line has no default:
 * it is campaign copy and belongs to the post, not to this repo. --card-png
 * renders the card SVG with headless Chrome (or Edge).
 *
 * The card's title and closing line take *single* or **double** stars to
 * highlight words: gold in the white title, white in the gold closing line;
 * single stars also italicise. A line too wide for the card shrinks until it
 * fits, measured with embedded Georgia Bold metrics.
 *
 * Data contract (findings.json):
 *   years[]    { fy, findings[] }; each finding has id, level, entities[].
 *              level is mw (material weakness), sd (significant deficiency),
 *              qc (questioned cost) or nc (noncompliance finding).
 *   threads[]  { key, lane, label, findings[] } in display order. lane is
 *              "town" or "school". A thread is one chart row; its findings are
 *              its blocks, at most one per fiscal year.
 * Every finding must sit on exactly one row in each lane named in its
 * entities. Anything else is an error, so a finding can never drop off the
 * chart silently.
 *
 * Ported from the build_audit_charts.py that produced the first version, and
 * kept byte-identical to it: numbers are formatted as Python formats them
 * (a float that happens to be whole prints as "405.0"; rounding ties go to
 * even), and legend text widths come from a fixed table of Roboto advances,
 * so the output is the same on any machine.
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs"
import { resolve } from "node:path"
import { spawnSync } from "node:child_process"
import { pathToFileURL } from "node:url"

// ---- Palette: the site's bluegold theme ------------------------------------
// Literal colours are deliberate: these SVGs are standalone images (and a
// Facebook card), where the theme's custom properties do not reach.
const NAVY = "#0f2a4a"   // most serious; headings; card bands
const MID = "#8db2d8"    // second severity level
const TRACK = "#e9eef5"  // empty row track
const INK = "#19222e"
const MUTE = "#5b6775"
const GOLD = "#e8a800"   // rules and the card's closing line
const PAGE = "#f4f6f9"   // card background
const CARD_MARGIN = 60   // side margin for the card's title and closing line
const RULE = "#e3e8ef"   // card box border
const WHITE = "#ffffff"

const SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, Inter, Helvetica, Arial, sans-serif"
const SERIF = "Georgia, Gelasio, 'Times New Roman', serif"

const LEVEL_NAME = {
  mw: "material weakness",
  sd: "significant deficiency",
  qc: "questioned cost",
  nc: "noncompliance finding",
}
const PLURAL = {
  mw: "material weaknesses",
  sd: "significant deficiencies",
  qc: "questioned costs",
  nc: "noncompliance findings",
}
const FILLED = ["mw", "sd"] // solid blocks; anything else is outlined

const REPORT_LEGEND = [
  ["mw", "Material weakness"],
  ["sd", "Significant deficiency"],
  ["ot", "Questioned cost or noncompliance"],
]
const CARD_LEGEND = [["mw", "Most serious"], ["sd", "Significant"], ["ot", "Other"]]

// Roboto advance widths in 1/1000 em (kerning ignored).
const ADVANCE = {
  " ": 248, a: 544, b: 562, c: 523, d: 564, e: 530, f: 348, g: 562,
  h: 551, i: 243, j: 239, k: 507, l: 243, m: 877, n: 552, o: 570,
  p: 562, q: 568, r: 339, s: 516, t: 327, u: 551, v: 484, w: 751,
  x: 496, y: 473, z: 496, A: 652, B: 623, C: 651, D: 656, E: 568,
  F: 553, G: 681, H: 713, I: 272, J: 552, K: 627, L: 539, M: 873,
  N: 713, O: 688, P: 631, Q: 688, R: 616, S: 594, T: 597, U: 648,
  V: 637, W: 887, X: 627, Y: 601, Z: 599, 0: 562, 1: 562, 2: 562,
  3: 562, 4: 562, 5: 562, 6: 562, 7: 562, 8: 562, 9: 562, "-": 276,
  ",": 197, ".": 264, "'": 175, "&": 622, "/": 413, "(": 342, ")": 348, ":": 242,
}
const DEFAULT_ADVANCE = 540

const textWidth = (text, size) =>
  [...text].reduce((sum, ch) => sum + (ADVANCE[ch] ?? DEFAULT_ADVANCE), 0) * size / 1000

// Georgia Bold and Bold Italic advance widths in 1/1000 em, in the order of
// SERIF_CHARS: printable ASCII, then curly quotes, dashes and the ellipsis.
// Taken from the Windows georgiab.ttf / georgiaz.ttf (Gelasio, the fallback,
// is metric-compatible). Used to shrink a card line until it fits.
const SERIF_CHARS = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), ..."‘’“”–—…"]
const serifTable = (widths) => Object.fromEntries(SERIF_CHARS.map((ch, i) => [ch, widths[i]]))
const GEORGIA_BOLD = serifTable([
  254, 376, 510, 703, 641, 879, 799, 269, 447, 447, 482, 703, 328, 379, 328,
  472, 701, 490, 626, 625, 649, 599, 648, 554, 676, 648, 367, 367, 703, 703,
  703, 548, 967, 758, 757, 715, 834, 721, 671, 807, 913, 446, 595, 817, 686,
  1023, 839, 820, 701, 820, 797, 649, 684, 833, 762, 1126, 809, 732, 689,
  447, 472, 447, 703, 703, 500, 596, 646, 531, 663, 572, 393, 577, 680, 354,
  346, 632, 344, 1016, 690, 636, 658, 648, 520, 513, 397, 677, 567, 863, 588,
  562, 525, 500, 388, 500, 703, 269, 269, 519, 519, 703, 928, 942,
])
const GEORGIA_BOLD_ITALIC = serifTable([
  254, 376, 510, 703, 641, 879, 799, 269, 447, 447, 482, 703, 328, 379, 328,
  472, 701, 490, 626, 625, 649, 599, 648, 566, 676, 648, 367, 367, 703, 703,
  703, 548, 967, 758, 759, 715, 834, 721, 671, 807, 913, 451, 595, 817, 686,
  1033, 830, 820, 706, 820, 797, 653, 684, 833, 762, 1126, 802, 732, 689,
  447, 472, 447, 703, 703, 500, 660, 649, 536, 663, 557, 381, 649, 675, 366,
  365, 641, 354, 1002, 690, 636, 663, 650, 534, 517, 417, 685, 612, 934, 583,
  669, 517, 500, 388, 500, 703, 269, 269, 519, 519, 703, 928, 942,
])

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

// ---- Card text: emphasis and fitting ----------------------------------------

// Split "Jeff wants the *Town* to oversee the **School**?" into runs. A run in
// *single* or **double** stars is emphasised (em 1 or 2); the card draws it in
// the highlight colour, and single stars also set it in italic.
const emphasisRuns = (text) =>
  text.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/).filter(Boolean).map((part) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? { text: part.slice(2, -2), em: 2 }
      : part.startsWith("*") && part.endsWith("*") && part.length > 2 ? { text: part.slice(1, -1), em: 1 }
      : { text: part, em: 0 })

const runsWidth = (runs, size) =>
  runs.reduce((sum, { text, em }) => {
    const table = em === 1 ? GEORGIA_BOLD_ITALIC : GEORGIA_BOLD
    return sum + [...text].reduce((w, ch) => w + (table[ch] ?? 700), 0)
  }, 0) * size / 1000

// One centred line of bold serif text in a band: shrunk (whole pixels) until
// it fits maxWidth, and moved so it stays vertically centred on the band
// rather than sinking to the original baseline. Unemphasised text that already
// fits renders exactly as it always did.
const cardLine = (text, { x, y, centre, size, maxWidth, fill, highlight }) => {
  const runs = emphasisRuns(text)
  const width = runsWidth(runs, size)
  const fitted = width <= maxWidth ? size : Math.floor(size * maxWidth / width)
  if (fitted < size * 0.6) console.warn(`card: "${text}" shrank to ${fitted}px; consider shorter text`)
  const baseline = fitted === size ? y : round1(centre + (y - centre) * fitted / size)
  const body = runs.map(({ text: t, em }) => em === 0 ? esc(t)
    : `<tspan fill="${highlight}"${em === 1 ? ' font-style="italic"' : ""}>${esc(t)}</tspan>`).join("")
  return `<text x="${x}" y="${baseline}" text-anchor="middle" font-family="${SERIF}" font-size="${fitted}" font-weight="700" fill="${fill}">${body}</text>`
}

// ---- Python number formatting -----------------------------------------------

// A Python float: shortest round-trip repr, with ".0" on whole values.
const f = (n) => (Number.isInteger(n) ? `${n}.0` : String(n))

// Round to d (0 or 1) decimals, ties to even, as Python's round() and
// format() do. toFixed already rounds the exact binary value, so only an exact
// tie differs. Scaling by 10 to look for one would itself round, so the test
// uses powers of two, which are exact: a tie at 0 decimals is an odd multiple
// of 1/2, and at 1 decimal (x.25, x.75) an odd multiple of 1/4.
const roundStr = (n, d) => {
  const k = n * 2 ** (d + 1)
  const tie = Number.isInteger(k) && Math.abs(k % 2) === 1
  if (!tie) return n.toFixed(d)
  const lo = Math.floor(n * 10 ** d) // exact here: n is a multiple of 1/4
  return ((lo % 2 === 0 ? lo : lo + 1) / 10 ** d).toFixed(d)
}
const fix = roundStr                         // "{x:.Nf}"
const round1 = (n) => Number(roundStr(n, 1)) // round(x, 1), still a float
const roundInt = (n) => Number(roundStr(n, 0))

// ---- Data -------------------------------------------------------------------

const fail = (msg) => {
  throw new Error(msg)
}

const load = (path) => {
  const data = JSON.parse(readFileSync(path, "utf8"))
  const byId = new Map()
  data.years.forEach(({ fy, findings }) => findings.forEach((fd) => {
    if (byId.has(fd.id)) fail(`duplicate finding id ${fd.id}`)
    byId.set(fd.id, { fy, fd })
  }))

  const placed = new Map()
  const lanes = { town: [], school: [] }
  data.threads.forEach((t) => {
    if (!lanes[t.lane]) fail(`thread ${t.key}: unknown lane "${t.lane}"`)
    const cells = new Map()
    t.findings.forEach((fid) => {
      if (!byId.has(fid)) fail(`thread ${t.key}: unknown finding ${fid}`)
      const { fy, fd } = byId.get(fid)
      if (!fd.entities.includes(t.lane)) fail(`thread ${t.key}: finding ${fid} is not a ${t.lane} finding`)
      if (cells.has(fy)) fail(`thread ${t.key}: two findings in FY ${fy}`)
      cells.set(fy, { level: fd.level, fid })
      placed.set(fid, [...(placed.get(fid) || []), t.lane])
    })
    lanes[t.lane].push({ label: t.label, cells })
  })

  byId.forEach(({ fy, fd }, fid) => {
    const on = [...(placed.get(fid) || [])].sort()
    if (on.join() !== [...fd.entities].sort().join())
      fail(`finding ${fid} (FY ${fy}) has entities [${fd.entities}] but is on rows in [${on}]`)
  })

  const fys = data.years.map((y) => y.fy).sort((a, b) => a - b)
  const years = Array.from({ length: fys.at(-1) - fys[0] + 1 }, (_, i) => fys[0] + i)
  return { town: lanes.town, school: lanes.school, years }
}

// Cells of a row, in fiscal-year order.
const sortedCells = (cells) => [...cells.entries()].sort(([a], [b]) => a - b)

const describe = (name, rows, years) => {
  const counts = {}
  const active = new Set()
  rows.forEach(({ cells }) => cells.forEach(({ level }, fy) => {
    counts[level] = (counts[level] || 0) + 1
    active.add(fy)
  }))
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  const parts = ["mw", "sd", "qc", "nc"]
    .filter((lv) => counts[lv])
    .map((lv) => `${counts[lv]} ${counts[lv] === 1 ? LEVEL_NAME[lv] : PLURAL[lv]}`)
  return `The ${name} section has ${rows.length} rows and ${total} findings ` +
    `(${parts.join(", ")}), with at least one finding in ${active.size} of ${years.length} years.`
}

const legendSwatch = (kind, lx, ly, big) =>
  big
    ? (kind === "ot"
      ? `<rect x="${f(lx + 1.5)}" y="${f(ly - 18.5)}" width="41" height="19" rx="3" fill="${WHITE}" stroke="${NAVY}" stroke-width="3"/>`
      : `<rect x="${f(lx)}" y="${ly - 20}" width="44" height="22" rx="3" fill="${kind === "mw" ? NAVY : MID}"/>`)
    : (kind === "ot"
      ? `<rect x="${f(lx + 1)}" y="${ly - 10}" width="18" height="11" rx="2" fill="${WHITE}" stroke="${NAVY}" stroke-width="1.5"/>`
      : `<rect x="${f(lx)}" y="${ly - 11}" width="20" height="13" rx="2" fill="${kind === "mw" ? NAVY : MID}"/>`)

// A centred legend row: swatch, gap to its label, then `gap` to the next.
// `start` turns the row's total width into its first x; the two charts centre
// with slightly different arithmetic, kept as the Python had it.
const legend = (items, start, ly, size, labelOffset, gap, big) => {
  const total = items.reduce((s, [, lab]) => s + labelOffset + textWidth(lab, size), 0) + gap * (items.length - 1)
  let lx = start(total)
  return items.map(([kind, lab]) => {
    const out = legendSwatch(kind, lx, ly, big) +
      `<text x="${f(round1(lx + labelOffset))}" y="${ly}" font-size="${size}" fill="${INK}">${lab}</text>`
    lx = round1(lx + labelOffset + textWidth(lab, size) + gap)
    return out
  }).join("")
}

// ---- Report chart -----------------------------------------------------------

const reportSvg = ({ town, school, years }, url) => {
  const n = years.length
  const labelW = 312                       // room for right-aligned row labels
  const cw = Math.max(18, roundInt(480 / n)) // 32 at fifteen years
  const width = Math.max(810, labelW + n * cw + 18)
  const rh = 20
  const bh = 13
  const x = (fy) => labelW + (fy - years[0]) * cw
  const o = []

  const lane = (title, rows, top) => {
    o.push(`<text x="0" y="${top - 12}" font-family="${SERIF}" font-size="16" font-weight="700" fill="${NAVY}">${title}</text>`)
    rows.forEach(({ label, cells }, i) => {
      const y = top + i * rh
      o.push(`<rect x="${labelW}" y="${y}" width="${n * cw - 2}" height="${bh}" rx="2" fill="${TRACK}"/>`)
      o.push(`<text x="${labelW - 10}" y="${y + 11}" text-anchor="end" font-size="12.5" fill="${INK}">${esc(label)}</text>`)
      sortedCells(cells).forEach(([fy, { level, fid }]) => {
        const tip = `<title>FY ${fy}, finding ${fid}: ${esc(label)} (${LEVEL_NAME[level]})</title>`
        o.push(FILLED.includes(level)
          ? `<rect x="${x(fy)}" y="${y}" width="${cw - 2}" height="${bh}" rx="2" fill="${level === "mw" ? NAVY : MID}">${tip}</rect>`
          : `<rect x="${x(fy) + 1}" y="${y + 1}" width="${cw - 4}" height="${bh - 2}" rx="2" fill="${WHITE}" stroke="${NAVY}" stroke-width="1.5">${tip}</rect>`)
      })
    })
    return top + rows.length * rh
  }

  o.push(`<text x="0" y="16" font-size="13" font-weight="700" letter-spacing="1.2" fill="${NAVY}">` +
    `TOWN OF ANDOVER AUDITS · FISCAL ${years[0]}–${years.at(-1)}</text>`)
  o.push(`<line x1="0" y1="28" x2="${width}" y2="28" stroke="${GOLD}" stroke-width="2"/>`)
  years.forEach((fy) => o.push(
    `<text x="${fix(x(fy) + cw / 2 - 1, 0)}" y="54" text-anchor="middle" font-size="12" fill="${MUTE}">’${String(fy % 100).padStart(2, "0")}</text>`))
  const townEnd = lane("Town", town, 68)
  o.push(`<line x1="0" y1="${townEnd + 10}" x2="${width}" y2="${townEnd + 10}" stroke="${GOLD}" stroke-width="1.5"/>`)
  const end = lane("School", school, townEnd + 42)

  const ly = end + 26
  o.push(legend(REPORT_LEGEND, (t) => round1((width - t) / 2), ly, 12.5, 27, 34, false))
  o.push(`<text x="${f(width / 2)}" y="${ly + 28}" text-anchor="middle" font-size="12" fill="${MUTE}">` +
    "Each block is one finding in one annual audit. Each row is one subject.</text>")
  o.push(`<text x="${f(width / 2)}" y="${ly + 46}" text-anchor="middle" font-size="12" fill="${MUTE}">` +
    `Sources and notes: ${esc(url)}</text>`)
  const height = ly + 56
  const desc = "Timeline chart with one row per finding subject and one column per fiscal year. " +
    describe("Town", town, years) + " " + describe("School", school, years)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" ` +
    `height="${height}" role="img" font-family="${SANS}">` +
    `<title>Audit findings by year, Town and School, fiscal ${years[0]} to ${years.at(-1)}</title>` +
    `<desc>${esc(desc)}</desc>` + o.join("") + "</svg>\n"
}

// ---- Facebook card ----------------------------------------------------------

const cardSvg = ({ town, school, years }, title, question) => {
  const size = 1080
  const [bx, by, bw, boxH, pad] = [40, 168, 1000, 738, 34]
  const n = years.length
  const x0 = bx + pad
  const cw = (bw - 2 * pad) / n
  // Fit the rows to the box: the years line, two lane titles, a gap and the
  // legend take a fixed 232px of its height.
  const rh = Math.min(22, Math.trunc((boxH - 232) / (town.length + school.length)))
  const bar = Math.max(8, rh - 7)
  const x = (fy) => x0 + (fy - years[0]) * cw
  const o = [`<rect width="${size}" height="${size}" fill="${PAGE}"/>`]
  o.push(`<rect x="0" y="0" width="${size}" height="138" fill="${NAVY}"/><rect x="0" y="138" width="${size}" height="6" fill="${GOLD}"/>`)
  const lineBox = { x: f(size / 2), maxWidth: size - 2 * CARD_MARGIN }
  o.push(cardLine(title, { ...lineBox, y: 94, centre: 69, size: 64, fill: WHITE, highlight: GOLD }))
  o.push(`<rect x="0" y="930" width="${size}" height="6" fill="${GOLD}"/><rect x="0" y="936" width="${size}" height="144" fill="${NAVY}"/>`)
  o.push(cardLine(question, { ...lineBox, y: 1024, centre: 1008, size: 45, fill: GOLD, highlight: WHITE }))
  o.push(`<rect x="${bx}" y="${by}" width="${bw}" height="${boxH}" rx="10" fill="${WHITE}" stroke="${RULE}" stroke-width="2"/>`)

  years.forEach((fy) => o.push(
    `<text x="${fix(x(fy) + cw / 2 - 2, 0)}" y="${by + 46}" text-anchor="middle" font-size="20" fill="${MUTE}">’${String(fy % 100).padStart(2, "0")}</text>`))

  const lane = (name, rows, top) => {
    o.push(`<text x="${x0}" y="${top - 13}" font-size="28" font-weight="700" fill="${NAVY}">${name}</text>`)
    rows.forEach(({ cells }, i) => {
      const y = top + i * rh
      o.push(`<rect x="${x0}" y="${y}" width="${fix(n * cw - 4, 0)}" height="${bar}" rx="3" fill="${TRACK}"/>`)
      sortedCells(cells).forEach(([fy, { level }]) => o.push(FILLED.includes(level)
        ? `<rect x="${fix(x(fy), 1)}" y="${y}" width="${fix(cw - 4, 1)}" height="${bar}" rx="3" fill="${level === "mw" ? NAVY : MID}"/>`
        : `<rect x="${fix(x(fy) + 1.5, 1)}" y="${f(y + 1.5)}" width="${fix(cw - 7, 1)}" height="${bar - 3}" rx="3" fill="${WHITE}" stroke="${NAVY}" stroke-width="3"/>`))
    })
    return top + rows.length * rh
  }

  const townEnd = lane("Town", town, by + 104)
  const end = lane("School", school, townEnd + 62)
  const ly = end + 46
  o.push(legend(CARD_LEGEND, (t) => round1(size / 2 - t / 2), ly, 23, 56, 64, true))
  if (ly + 12 > by + boxH) fail("card: the rows no longer fit in the box; reduce the row count or the row height")
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" ` +
    `height="${size}" font-family="${SANS}">` + o.join("") + "</svg>\n"
}

// ---- PNG via headless Chrome -------------------------------------------------

const BROWSERS = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
]

const renderPng = (svgPath, pngPath, px) => {
  const browser = process.env.CHROME || BROWSERS.find(existsSync)
  if (!browser) fail("no Chrome or Edge found for --card-png; set CHROME to its path")
  const r = spawnSync(browser, [
    "--headless", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
    `--window-size=${px},${px}`, `--screenshot=${resolve(pngPath)}`,
    pathToFileURL(resolve(svgPath)).href,
  ], { stdio: "pipe" })
  if (r.status !== 0 || !existsSync(pngPath)) fail(`browser exited ${r.status}: ${r.stderr}`)
}

// ---- Command line -------------------------------------------------------------

const parseArgs = (argv) => {
  const opts = { title: "Andover Audit Findings", url: "andoverct.info/reports/budget/audit-findings" }
  const pos = []
  for (let i = 0; i < argv.length; i++) {
    const m = argv[i].match(/^--([a-z-]+)(?:=(.*))?$/)
    if (!m) pos.push(argv[i])
    else opts[m[1].replace(/-(.)/g, (_, c) => c.toUpperCase())] = m[2] ?? argv[++i]
  }
  return { findings: pos[0], ...opts }
}

const main = () => {
  const args = parseArgs(process.argv.slice(2))
  if (!args.findings) fail("usage: audit-charts.mjs findings.json [--report-svg F] [--card-svg F] [--card-png F --question TEXT] [--title TEXT] [--url TEXT]")
  const data = load(args.findings)
  const blocks = (rows) => rows.reduce((s, { cells }) => s + cells.size, 0)
  console.log(`${data.town.length} Town rows / ${blocks(data.town)} blocks, ${data.school.length} School rows / ${blocks(data.school)} blocks, FY ${data.years[0]}-${data.years.at(-1)}`)

  if (args.reportSvg) {
    writeFileSync(args.reportSvg, reportSvg(data, args.url), "utf8")
    console.log("wrote", args.reportSvg)
  }
  if (args.cardSvg || args.cardPng) {
    if (!args.question) fail("the card needs --question: its closing line has no default")
    const svgPath = args.cardSvg || args.cardPng.replace(/\.[^.]+$/, "") + ".svg"
    writeFileSync(svgPath, cardSvg(data, args.title, args.question), "utf8")
    console.log("wrote", svgPath)
    if (args.cardPng) {
      renderPng(svgPath, args.cardPng, 1080)
      console.log("wrote", args.cardPng)
    }
  }
  if (!args.reportSvg && !args.cardSvg && !args.cardPng)
    console.log("nothing written: name at least one of --report-svg, --card-svg, --card-png")
}

try {
  main()
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
