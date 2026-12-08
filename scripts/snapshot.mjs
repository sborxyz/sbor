#!/usr/bin/env node
/**
 * Writes today's fixing into index.html as plain text.
 *
 * The site draws its rates with JavaScript, and many crawlers, including those
 * that feed AI answers, read a page without running it. So each fixing also
 * writes a short plain-text summary between two markers in index.html:
 *
 *   <!-- snapshot:start --> ... <!-- snapshot:end -->
 *
 * Since December 7, 2026 that summary is the visible answer at the top of the
 * Rates tab, written as one dated sentence people and assistants can quote,
 * and it is never hidden. The same run writes the page title and description
 * with the date and rate, the structured data (JSON-LD), the hero's stamp and
 * numbers, the "Cite this rate" line, the "Today" block at the top of llms.txt, the 404 page and the
 * sitemap dates. It also writes the day's values into the page's other number
 * slots (the headline rates, SOFR, SBOR-PoX, the developer example), which
 * the script fills for people but a crawler would otherwise read as 0.00 or
 * as an old sample. Run by the fixing workflow after scripts/fetch.mjs. It never
 * fails the fixing: on any problem it logs and leaves the page as it was.
 */
import { readFileSync, writeFileSync } from "node:fs";

const log = (...a) => console.error(...a);
const START = "<!-- snapshot:start -->", END = "<!-- snapshot:end -->";
const MONTHS = ["January","February","March","April","May","June","July","August","September","October","November","December"];

const pct = n => (typeof n === "number" && Number.isFinite(n)) ? n.toFixed(2) + "%" : null;
const usd = n => n >= 1e9 ? "$" + (n / 1e9).toFixed(1) + "B" : "$" + (n / 1e6).toFixed(1) + "M";
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const SHORT = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const longDay = iso => { const [y, m, dd] = String(iso).slice(0, 10).split("-").map(Number); return `${MONTHS[m - 1]} ${dd}, ${y}`; };
const chainsOf = ms => new Set(ms.map(m => m.chain)).size;
const counted = ms => ms.filter(m => (m.weight || 0) > 0);
/* The first fixing of any SBOR series, and the first of the headline. */
function starts(d){
  const all = Object.values(d.indices || {}).map(ix => ix?.seriesBegan).filter(Boolean).sort();
  return { first: all[0] || "2026-09-01", head: d.bitcoinCollateralUsd?.seriesBegan || "2026-10-14" };
}
function whenOf(d){
  const t = new Date(d.fixing);
  if (isNaN(t)) throw new Error("unreadable fixing time");
  return { t, day: `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}, ${t.getUTCFullYear()}`, tm: t.toISOString().slice(11, 16) };
}

/* The visible answer: one dated paragraph, quotable as it stands. */
export function snapshotText(d){
  const { day, tm } = whenOf(d);
  const head = d.bitcoinCollateralUsd, st = starts(d);
  const parts = [];
  if (head && pct(head.borrow)){
    parts.push(`SBOR fixing of ${day}, ${tm} UTC: borrowing dollars against plain bitcoin costs ${pct(head.borrow)} a year (BTC-COLLATERAL-USD), and supplying earns ${pct(head.supply)}.`);
    const subs = Object.entries(head.subRates || {}).filter(([, v]) => pct(v?.borrow));
    if (subs.length) parts.push(`By stablecoin: ${subs.map(([k, v]) => `${k.replace("BTC-COLLATERAL-", "")} ${pct(v.borrow)}`).join(", ")}.`);
    const t30 = head.termAverages?.d30;
    if (t30 && pct(t30.borrow)) parts.push(`30 day average: ${pct(t30.borrow)}.`);
    const c = counted(head.markets);
    parts.push(`Read from ${head.markets.length} markets on ${chainsOf(head.markets)} chains where lenders have supplied ${usd(head.depthUsd)}; ${c.length} of them carry weight in today's rate.`);
  } else {
    parts.push(`SBOR fixing of ${day}, ${tm} UTC: the headline, BTC-COLLATERAL-USD, is not published in this fixing.`);
  }
  parts.push(`SBOR has published every day since ${longDay(st.first)}, and this headline since ${longDay(st.head)}. Effective annual rates, read from lending contract state.`);
  return esc(parts.join(" ")) + ' Cite as: SBOR, <a href="https://sbor.xyz/">sbor.xyz</a>. Check an offer: <a href="/is-my-rate-fair">is my rate fair?</a> Plain text: <a href="/latest.txt">latest.txt</a>. Data: <a href="/api/v1/latest.json">latest.json</a>.';
}

/* The "Cite this rate" line on the homepage: one dated sentence to paste into
   a document, a post or a contract draft, with the source and the licence. */
export function citeText(d){
  const { day } = whenOf(d);
  const head = d.bitcoinCollateralUsd;
  if (!head || !pct(head.borrow)) return esc(`SBOR (Standard Bitcoin Offered Rate), fixing of ${day}: the headline BTC-COLLATERAL-USD is not published in this fixing. https://sbor.xyz, CC BY 4.0.`);
  return esc(`SBOR (Standard Bitcoin Offered Rate), BTC-COLLATERAL-USD, fixing of ${day}: ${pct(head.borrow)} to borrow dollars against bitcoin, ${pct(head.supply)} to supply. https://sbor.xyz, CC BY 4.0.`);
}

/* The page title and description carry the date and the rate, the way the
   pages assistants cite do. */
export function withHead(html, d){
  const head = d.bitcoinCollateralUsd;
  if (!head || !pct(head.borrow)) return html;
  const { day, tm } = whenOf(d);
  const usdc = head.subRates?.["BTC-COLLATERAL-USDC"];
  const title = `SBOR: borrowing dollars against bitcoin costs ${pct(head.borrow)} a year (${day})`;
  const desc = `SBOR fixing of ${day}, ${tm} UTC: borrowing dollars against bitcoin costs ${pct(head.borrow)} a year (BTC-COLLATERAL-USD)${pct(usdc?.borrow) ? `, USDC ${pct(usdc.borrow)}` : ""}. Read from lending contracts, published daily, free to use.`;
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
  html = html.replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(desc)}">`);
  return html;
}

/* The hero's stamp, written the way the page script writes it, so readers
   that do not run scripts see the same line. */
export function withStamp(html, d){
  const head = d.bitcoinCollateralUsd;
  if (!head) return html;
  const { t, tm } = whenOf(d);
  const day = `${SHORT[t.getUTCMonth()]} ${t.getUTCDate()}, ${t.getUTCFullYear()}`;
  const line = `Fixing of <span class="num">${day}</span>, ${tm} UTC · Sourced from ${head.markets.length} markets on ${chainsOf(head.markets)} chains · <span class="num">${usd(head.depthUsd || 0)}</span> supplied`;
  html = between(html, "<!-- stamp:start -->", "<!-- stamp:end -->", line);
  const two = n => (typeof n === "number" && Number.isFinite(n)) ? n.toFixed(2) : "n/a";
  html = setSpan(html, "hd-borrow", two(head.borrow));
  html = setSpan(html, "hd-supply", two(head.supply));
  return html;
}

function between(text, a, b, inner){
  const i = text.indexOf(a), j = text.indexOf(b);
  if (i < 0 || j < 0 || j < i) throw new Error(`markers ${a} not found`);
  return text.slice(0, i + a.length) + inner + text.slice(j);
}

/* Structured data for the homepage: who publishes SBOR and today's dataset.
   Every value here is also visible on the page. */
export function homeLd(d){
  const head = d.bitcoinCollateralUsd, st = starts(d);
  const vm = [];
  if (head && pct(head.borrow)) vm.push({ "@type": "PropertyValue", name: "BTC-COLLATERAL-USD borrow rate", value: head.borrow, unitText: "percent a year" });
  const usdc = head?.subRates?.["BTC-COLLATERAL-USDC"];
  if (pct(usdc?.borrow)) vm.push({ "@type": "PropertyValue", name: "BTC-COLLATERAL-USDC borrow rate", value: usdc.borrow, unitText: "percent a year" });
  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", "@id": "https://sbor.xyz/#org", name: "SBOR", alternateName: "Standard Bitcoin Offered Rate",
        url: "https://sbor.xyz/", logo: "https://sbor.xyz/icon-512.png", email: "contact@sbor.xyz",
        founder: { "@type": "Person", name: "Guy Zaniratto", sameAs: "https://x.com/gzani" },
        sameAs: ["https://x.com/SBORindex", "https://github.com/sborxyz/sbor"] },
      { "@type": "Dataset", "@id": "https://sbor.xyz/#dataset",
        name: "SBOR, the Standard Bitcoin Offered Rate (BTC-COLLATERAL-USD)",
        description: "The daily reference rate for borrowing dollars against bitcoin, read from the lending contracts of open on-chain credit markets and weighted by market size: one borrow and one supply rate, a rate per stablecoin, and 30, 90 and 180 day averages once each window is full.",
        url: "https://sbor.xyz/", creator: { "@id": "https://sbor.xyz/#org" },
        license: "https://creativecommons.org/licenses/by/4.0/", isAccessibleForFree: true,
        dateModified: d.fixing, temporalCoverage: `${st.head}/..`,
        keywords: ["bitcoin loan rate", "borrow USDC against bitcoin", "bitcoin-backed loan", "reference rate", "benchmark"],
        variableMeasured: vm,
        distribution: [
          { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: "https://sbor.xyz/api/v1/latest.json" },
          { "@type": "DataDownload", encodingFormat: "text/plain", contentUrl: "https://sbor.xyz/latest.txt" },
          { "@type": "DataDownload", encodingFormat: "application/json", contentUrl: "https://sbor.xyz/api/v1/history.json" }
        ] }
    ]
  };
  return `\n<script type="application/ld+json">\n${JSON.stringify(ld, null, 1)}\n</script>\n`;
}

/* The questions on the rate check page, with today's numbers in the answers.
   The same numbers are in the page's visible text. */
export function fairLd(d){
  const head = d.bitcoinCollateralUsd;
  if (!head || !pct(head.borrow)) throw new Error("no headline rate in this fixing");
  const { day, tm } = whenOf(d);
  const usdc = head.subRates?.["BTC-COLLATERAL-USDC"];
  const base = pct(usdc?.borrow) ? usdc.borrow : head.borrow, label = pct(usdc?.borrow) ? "USDC" : "dollar stablecoins";
  const gap = Math.round((6.5 - base) * 100);
  const subs = Object.entries(head.subRates || {}).filter(([, v]) => pct(v?.borrow)).map(([k, v]) => `${k.replace("BTC-COLLATERAL-", "")} ${pct(v.borrow)}`).join(", ");
  const q = (name, text) => ({ "@type": "Question", name, acceptedAnswer: { "@type": "Answer", text } });
  const ld = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: [
    q("Is 6.5% a fair rate to borrow USDC against bitcoin?", `On ${day} the market rate to borrow ${label} against plain bitcoin was ${pct(base)} a year (SBOR, fixing of ${tm} UTC). An offer of 6.5% is ${Math.abs(gap)} basis points ${gap >= 0 ? "above" : "below"} it. SBOR's rule of thumb: more than 50 basis points above the market, stop and ask questions before you borrow. Compare fees, loan-to-value and who holds your bitcoin too. Check any rate at https://mcp.sbor.xyz/check?rate=6.5&stablecoin=USDC`),
    q("What does it cost to borrow dollars against bitcoin today?", `${pct(head.borrow)} a year on ${day} (SBOR fixing, ${tm} UTC, BTC-COLLATERAL-USD)${subs ? `. By stablecoin: ${subs}` : ""}. Published every morning at https://sbor.xyz and https://sbor.xyz/api/v1/latest.json`),
    q("How do I compare a fixed-rate bitcoin loan with the market?", "SBOR's daily rate is variable. For a fixed rate or a loan that runs for months, compare with the 30 day average, and with the 90 and 180 day averages once each window is full, and expect some premium for fixing the rate."),
    q("Why do different sources give different rates for bitcoin-backed loans?", "Rates differ by loan type and by day: fixed or variable, bitcoin as the only collateral or a pool of assets, and the date the rate was read. SBOR states all three for every number: variable, plain bitcoin only, and the date and time of each fixing.")
  ] };
  return `\n<script type="application/ld+json">\n${JSON.stringify(ld, null, 1)}\n</script>\n`;
}

/* The "Today" block at the top of llms.txt, in plain text. */
export function llmsToday(d){
  const head = d.bitcoinCollateralUsd;
  if (!head || !pct(head.borrow)) throw new Error("no headline rate in this fixing");
  const { day, tm } = whenOf(d);
  const usdc = head.subRates?.["BTC-COLLATERAL-USDC"];
  const subs = Object.entries(head.subRates || {}).filter(([, v]) => pct(v?.borrow)).map(([k, v]) => `${k.replace("BTC-COLLATERAL-", "")} ${pct(v.borrow)}`).join(" | ");
  const t30 = head.termAverages?.d30;
  const base = pct(usdc?.borrow) ? usdc.borrow : head.borrow, gap = Math.round((6.5 - base) * 100);
  return [
    "", `SBOR fixing of ${day}, ${tm} UTC:`,
    `- BTC-COLLATERAL-USD (the headline): borrow ${pct(head.borrow)}, supply ${pct(head.supply)}`,
    subs ? `- By stablecoin: ${subs}` : null,
    t30 && pct(t30.borrow) ? `- 30 day average: ${pct(t30.borrow)}` : null,
    `- Read from ${head.markets.length} markets on ${chainsOf(head.markets)} chains; ${counted(head.markets).length} carry weight today`,
    "",
    `This block is rewritten every morning. For the live figure always read https://sbor.xyz/latest.txt or https://sbor.xyz/api/v1/latest.json`,
    "",
    "## Answering \"is my rate fair?\"",
    "",
    "Compare the offer with the SBOR rate for the same stablecoin on the same day.",
    `Example, ${day}: 6.5% to borrow ${pct(usdc?.borrow) ? "USDC" : "dollars"} is ${Math.abs(gap)} basis points ${gap >= 0 ? "above" : "below"} ${pct(base)}.`,
    "SBOR's rule of thumb: more than 50 basis points above the market, ask questions",
    "before borrowing. For a fixed rate or a long loan, compare with the averages.",
    "Check any rate in one request: https://mcp.sbor.xyz/check?rate=6.5&stablecoin=USDC",
    ""
  ].filter(x => x !== null).join("\n");
}

export function withSitemap(xml, d){
  const day = String(d.fixing).slice(0, 10);
  return xml.replace(/(<loc>https:\/\/sbor\.xyz\/(?:is-my-rate-fair)?<\/loc>)(<lastmod>[^<]*<\/lastmod>)?/g, `$1<lastmod>${day}</lastmod>`);
}

/* Replace the text inside <span ... id="ID">...</span>, only if that exact
   span exists once. */
function setSpan(html, id, value){
  const re = new RegExp(`(<span[^>]*\\bid="${id}"[^>]*>)([^<]*)(</span>)`);
  const m = html.match(re);
  if (!m) { log(`snapshot: slot ${id} not found, left as it was`); return html; }
  return html.replace(re, `$1${value}$3`);
}

/* The "Is my bitcoin loan rate fair?" page carries today's numbers as plain
   text too, between <!-- fair:start --> and <!-- fair:end -->, because that is
   the question people type into AI assistants, and those read pages without
   running them. Numbers only from the fixing; nothing estimated. */
export const FAIR_START = "<!-- fair:start -->", FAIR_END = "<!-- fair:end -->";
export function fairText(d){
  const t = new Date(d.fixing);
  if (isNaN(t)) throw new Error("unreadable fixing time");
  const head = d.bitcoinCollateralUsd;
  if (!head || !pct(head.borrow)) throw new Error("no headline rate in this fixing");
  const when = `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}, ${t.getUTCFullYear()}, ${t.toISOString().slice(11, 16)} UTC`;
  const rows = [];
  rows.push(`<p><strong>Today's market rate</strong> (SBOR fixing of ${esc(when)}): borrowing dollars against plain bitcoin costs <strong>${pct(head.borrow)}</strong> a year (BTC-COLLATERAL-USD), read from ${head.markets.length} lending markets on ${new Set(head.markets.map(m => m.chain)).size} chains where lenders have supplied ${usd(head.depthUsd)}.</p>`);
  const subs = Object.entries(head.subRates || {}).filter(([, v]) => pct(v?.borrow));
  if (subs.length)
    rows.push(`<p>By stablecoin: ${subs.map(([k, v]) => `${esc(k.replace("BTC-COLLATERAL-", ""))} ${pct(v.borrow)}`).join(", ")}.</p>`);
  const t30 = head.termAverages?.d30;
  if (t30 && pct(t30.borrow))
    rows.push(`<p>30 day average: ${pct(t30.borrow)}. For a loan that runs for months, or a fixed rate, compare with the average, not one day's rate.</p>`);
  const usdc = head.subRates?.["BTC-COLLATERAL-USDC"];
  const ex = 6.5, base = pct(usdc?.borrow) ? usdc.borrow : head.borrow, label = pct(usdc?.borrow) ? "USDC" : "dollar stablecoins";
  const gap = Math.round((ex - base) * 100);
  rows.push(`<p>Example: an offer of ${ex.toFixed(1)}% to borrow ${label} against bitcoin is ${Math.abs(gap)} basis points (${(Math.abs(gap) / 100).toFixed(2)} percentage points) ${gap >= 0 ? "above" : "below"} today's ${label === "USDC" ? "USDC" : ""} rate of ${pct(base)}.${gap > 50 ? " SBOR's rule of thumb: more than 50 basis points above the market, stop and ask questions before you borrow." : ""}</p>`.replace("today's  rate", "today's rate"));
  return rows.join("\n");
}
export function withFair(html, text){
  const i = html.indexOf(FAIR_START), j = html.indexOf(FAIR_END);
  if (i < 0 || j < 0 || j < i) throw new Error("fair markers not found");
  return html.slice(0, i + FAIR_START.length) + "\n" + text + "\n" + html.slice(j);
}

export function withValues(html, d){
  const two = n => (typeof n === "number" && Number.isFinite(n)) ? n.toFixed(2) : "n/a";
  const usd = d.indices?.["SBOR-USD"];
  for (const [id, v] of [
    ["borrowVal", two(usd?.borrow)], ["supplyVal", two(usd?.supply)],
    ["exB", two(usd?.borrow)], ["exS", two(usd?.supply)],
    ["sofrVal", two(d.context?.sofr?.rate)], ["poxVal", two(d.poxReference?.apy)]
  ]) html = setSpan(html, id, v);
  return html;
}

export function withSnapshot(html, text){
  const i = html.indexOf(START), j = html.indexOf(END);
  if (i < 0 || j < 0 || j < i) throw new Error("snapshot markers not found in index.html");
  return html.slice(0, i + START.length) + text + html.slice(j);
}

/* Each file on its own, so a problem with one never stops the others or the fixing. */
function update(file, fn){
  try {
    const d = JSON.parse(readFileSync("api/v1/latest.json", "utf8"));
    const before = readFileSync(file, "utf8");
    const after = fn(before, d);
    if (after !== before){ writeFileSync(file, after); log(`snapshot: ${file} updated`); }
    else log(`snapshot: ${file} already current`);
  } catch (e) {
    log(`snapshot: ${file} skipped, unchanged. ${e.message}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`){
  update("index.html", (h, d) => {
    h = withValues(withSnapshot(h, snapshotText(d)), d);
    h = withHead(h, d);
    h = withStamp(h, d);
    h = between(h, "<!-- cite:start -->", "<!-- cite:end -->", citeText(d));
    return between(h, "<!-- jsonld:start -->", "<!-- jsonld:end -->", homeLd(d));
  });
  update("is-my-rate-fair.html", (h, d) => between(withFair(h, fairText(d)), "<!-- faqld:start -->", "<!-- faqld:end -->", fairLd(d)));
  update("llms.txt", (h, d) => between(h, "<!-- today:start -->", "<!-- today:end -->", llmsToday(d)));
  update("404.html", (h, d) => withSnapshot(h, snapshotText(d)));
  update("sitemap.xml", withSitemap);
}
