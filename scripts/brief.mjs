#!/usr/bin/env node
/**
 * The morning brief.
 *
 * Reads the published record, computes every number itself, and asks a model to
 * write what moved in plain words. The model is given facts and nothing else: it
 * cannot fetch, cannot compute, and is told explicitly that any figure not in
 * the payload does not exist. A benchmark that publishes an invented number has
 * failed at the only thing it does.
 *
 * If the model is unreachable the brief still goes out, as the raw findings.
 * Silence would be the worst outcome.
 */
import { writeFileSync, readFileSync } from "node:fs";

const BASE = process.env.SBOR_BASE || "https://sbor.xyz";
const MODEL = process.env.BRIEF_MODEL || "claude-sonnet-5";
/* Reading the API is quick. The model thinks before it writes and that takes
   longer than a fetch, so the two get different allowances. */
const TIMEOUT = 20_000;
const MODEL_TIMEOUT = 120_000;
const log = (...a) => console.error(...a);

const F = n => (n == null || !Number.isFinite(Number(n))) ? null : Number(Number(n).toFixed(2));
const bps = (a, b) => (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b))
  ? null : Math.round((a - b) * 100);
const pctChg = (a, b) => (a == null || b == null || !b) ? null : Number((((a - b) / b) * 100).toFixed(1));

/* Depth in the asset itself. Dollar depth also moves with the asset's price,
   so a falling price can look like suppliers leaving: on 24 September STX fell
   9% while STX supplied on Zest was flat. Bitcoin markets are counted in BTC,
   the STX family in STX terms; dollar markets are already in dollars. */
const unitOf  = a => (a === "sBTC" || a === "SBOR-BTC") ? "BTC"
                   : /^(STX|stSTX|stSTXbtc|SBOR-STX)$/.test(a) ? "STX" : null;
const pxOf    = (row, u) => u === "BTC" ? row?.ctx?.btcUsd : u === "STX" ? row?.ctx?.stxUsd : null;
const inUnits = (usd, row, u) => { const p = pxOf(row, u); return (u && usd != null && p) ? usd / p : null; };
const unitRound = (n, u) => n == null ? null : Number(n.toFixed(u === "BTC" ? 2 : 0));

/* Inside the fixing job the brief runs seconds after the commit, before the
   site has rebuilt, so the website would still show yesterday. SBOR_LOCAL makes
   it read the files the fixing just wrote. Run on its own, it reads the site. */
const LOCAL = process.env.SBOR_LOCAL === "1";

async function get(path){
  if (LOCAL) return JSON.parse(readFileSync(path.replace(/^\//, ""), "utf8"));
  const r = await fetch(`${BASE}${path}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT)
  });
  if (!r.ok) throw new Error(`${path} responded ${r.status}`);
  return r.json();
}

/* ---------- gather ---------- */

const [history, latest] = await Promise.all([
  get("/api/v1/history.json"),
  get("/api/v1/latest.json")
]);

history.sort((a, b) => a.date.localeCompare(b.date));
const today = history[history.length - 1] || {};
const d1    = history[history.length - 2] || {};
const d7    = history[Math.max(0, history.length - 8)] || {};

if (!today.date) { log("no history"); process.exit(1); }

const INDICES = ["SBOR-USD", "SBOR-BTC", "SBOR-STX"];
const px = r => r["SBOR-PoX"] || {};

/* Every figure the brief may mention is computed here. Nothing else exists. */
const facts = {
  date: today.date,
  fixing: latest.fixing,
  methodologyVersion: latest.methodologyVersion,
  fixingsInRecord: history.length,
  comparedWith: { previous: d1.date ?? null, sevenBack: d7.date ?? null },

  indices: INDICES.map(label => {
    const n = today[label], a = d1[label], b = d7[label];
    if (!n) return { label, published: false, publishedYesterday: !!a };
    return {
      label, published: true,
      borrowPct: F(n.borrow), borrowChange1dBps: bps(n.borrow, a?.borrow), borrowChange7dBps: bps(n.borrow, b?.borrow),
      supplyPct: F(n.supply), supplyChange1dBps: bps(n.supply, a?.supply),
      utilizationPct: F(n.utilization), utilizationChange1dBps: bps(n.utilization, a?.utilization),
      depthUsd: n.depthUsd, depthChange1dPercent: pctChg(n.depthUsd, a?.depthUsd),
      depthUnit: unitOf(label),
      depthNative: unitRound(inUnits(n.depthUsd, today, unitOf(label)), unitOf(label)),
      depthChange1dNativePercent: pctChg(inUnits(n.depthUsd, today, unitOf(label)), inUnits(a?.depthUsd, d1, unitOf(label))),
      venues: n.venues ?? null,
      markets: (n.markets || []).map(m => {
        const am = (a?.markets || []).find(x => x.v === m.v && x.a === m.a);
        return {
          venue: m.v, asset: m.a,
          borrowPct: F(m.b), borrowChange1dBps: bps(m.b, am?.b),
          supplyPct: F(m.s), supplyChange1dBps: bps(m.s, am?.s),
          utilizationPct: F(m.u), utilizationChange1dBps: bps(m.u, am?.u),
          depthUsd: m.d, depthChange1dPercent: pctChg(m.d, am?.d),
          depthUnit: unitOf(m.a),
          depthNative: unitRound(inUnits(m.d, today, unitOf(m.a)), unitOf(m.a)),
          depthChange1dNativePercent: pctChg(inUnits(m.d, today, unitOf(m.a)), inUnits(am?.d, d1, unitOf(m.a))),
          protocolYieldPct: F(m.py)
        };
      })
    };
  }),

  staking: {
    poxApyPct: F(px(today).apy),
    /* No change across a measurement correction: it would read as a market move. */
    poxApyChange1dBps: px(today).apy != null && px(d1).apy != null && (px(today).measurement ?? 1) === (px(d1).measurement ?? 1) ? bps(px(today).apy, px(d1).apy) : null,
    cycle: px(today).cycle ?? null,
    crossSmoothed: px(today).stxPerBtcSmoothed ?? null,
    crossSpot: px(today).stxPerBtc ?? null,
    crossSpotChange1dPercent: pctChg(px(today).stxPerBtc, px(d1).stxPerBtc),
    nativeStackingPct: F(today.ctx?.nativeStacking),
    stBtcPct: F(today.ctx?.stBtc),
    liquidityCostBps: today.ctx?.liquidityCostBps ?? null,
    liquidityCostChange1dBps: (today.ctx?.liquidityCostBps != null && d1.ctx?.liquidityCostBps != null)
      ? today.ctx.liquidityCostBps - d1.ctx.liquidityCostBps : null
  },

  world: {
    sofrPct: F(today.ctx?.sofr), sofrChange1dBps: bps(today.ctx?.sofr, d1.ctx?.sofr),
    sofrDate: today.ctx?.sofrDate ?? null,
    btcUsd: today.ctx?.btcUsd, btcChange1dPercent: pctChg(today.ctx?.btcUsd, d1.ctx?.btcUsd),
    stxUsd: today.ctx?.stxUsd, stxChange1dPercent: pctChg(today.ctx?.stxUsd, d1.ctx?.stxUsd),
    sbtcSupply: today.ctx?.sbtcSupply, sbtcSupplyChange1dPercent: pctChg(today.ctx?.sbtcSupply, d1.ctx?.sbtcSupply)
  },

  offStacks: (today.external || []).map(m => {
    const a = (d1.external || []).find(x => x.v === m.v && x.a === m.a);
    return { venue: m.v, asset: m.a, borrowPct: F(m.b), borrowChange1dBps: bps(m.b, a?.b),
             supplyPct: F(m.s), utilizationPct: F(m.u), depthUsd: m.d };
  }),

  /* What it costs to borrow USDC against bitcoin, from Morpho on Base and
     Ethereum, recorded from 25 September 2026. A reference, not an SBOR index:
     reported on its own, never blended with the Stacks indices. */
  /* From methodology 1.13.0 (14 October 2026), the SBOR headline: borrowing
     any dollar stablecoin against plain bitcoin, with a rate per stablecoin.
     Its first day has no previous reading to compare with. */
  bitcoinCollateralUsd: today.btcCollateralUsd ? {
    published: today.btcCollateralUsd.b != null,
    borrowPct: F(today.btcCollateralUsd.b), borrowChange1dBps: bps(today.btcCollateralUsd.b, d1.btcCollateralUsd?.b),
    supplyPct: F(today.btcCollateralUsd.s), utilizationPct: F(today.btcCollateralUsd.u),
    depthUsd: today.btcCollateralUsd.d, weightedDepthUsd: today.btcCollateralUsd.wd,
    venues: latest.bitcoinCollateralUsd?.venues ?? null, chains: latest.bitcoinCollateralUsd?.chains ?? null,
    perStablecoin: Object.entries(today.btcCollateralUsd.sub || {}).map(([code, v]) => ({
      code, published: v.b != null, borrowPct: F(v.b), borrowChange1dBps: bps(v.b, d1.btcCollateralUsd?.sub?.[code]?.b),
      newToday: !d1.btcCollateralUsd?.sub?.[code], weightedDepthUsd: v.wd })),
    marketsPhasingIn: (today.btcCollateralUsd.markets || []).filter(m => typeof m.p === "number" && m.p < 1).length,
    marketsAtFullWeight: (today.btcCollateralUsd.markets || []).filter(m => m.p === 1).length
  } : null,

  bitcoinCollateralUsdc: today.btcUsdc ? {
    published: today.btcUsdc.b != null,
    borrowPct: F(today.btcUsdc.b), borrowChange1dBps: bps(today.btcUsdc.b, d1.btcUsdc?.b),
    supplyPct: F(today.btcUsdc.s), utilizationPct: F(today.btcUsdc.u), depthUsd: today.btcUsdc.d,
    markets: (today.btcUsdc.markets || []).map(m => {
      /* Match by market id where both days have one. From 14 October 2026 a
         chain can have two markets on the same collateral, so chain and
         collateral alone match only where that pair is unique today. */
      const unique = (today.btcUsdc.markets || []).filter(x => x.c === m.c && x.a === m.a).length === 1;
      const a = (d1.btcUsdc?.markets || []).find(x => m.i && x.i ? x.i === m.i : unique && x.c === m.c && x.a === m.a);
      /* Phase-in lives in the fixing, not in history: take it from there, so
         the writer never has to guess which market is new. On 7 October 2026
         the brief called Ethereum's WBTC market "still phasing in"; only
         Arc's was. */
      const lm = (latest.bitcoinCollateralUsdc?.markets || []).find(x => m.i ? String(x.marketId || "").startsWith(m.i) : x.chain === m.c && x.collateral === m.a);
      /* Rule 8.2: a market whose borrowers are paid rewards carries zero weight
         and is context, never "phasing in". */
      const zeroWeight = (lm?.flags || []).includes("borrowerIncentive");
      const phasingIn = !zeroWeight && typeof lm?.phaseIn === "number" && lm.phaseIn < 1;
      return { chain: m.c, ...(m.v && { venue: m.v }), collateral: m.a, ...(m.l && { loan: m.l }), borrowPct: F(m.b), borrowChange1dBps: bps(m.b, a?.b),
               utilizationPct: F(m.u), depthUsd: m.d,
               ...(typeof lm?.weight === "number" && { weightInHeadline: lm.weight }),
               phasingIn, ...(phasingIn && { phaseInPctOfFullWeight: Math.round(lm.phaseIn * 100) }),
               ...(zeroWeight && { zeroWeight: true }) };
    })
  } : null
};

/* ---------- what crossed a threshold ---------- */

const flags = [];

/* Data events come first, and they are never market moves. On 26 September
   2026 the largest dollar market dropped out of a fixing unread, the index
   printed 119 bps lower, and the brief explained it as borrowers leaving. */
{
  for (const label of INDICES){
    const was = d1[label], now = today[label];
    if (now?.withdrawn) continue;
    if (was?.markets?.length && !was.withdrawn && !now?.markets?.length){
      const reason = latest.withheld?.[label]?.reason || "A market could not be read, so the index is left out rather than estimated.";
      flags.push(`DATA EVENT: ${label} is not published today. ${reason} Report this in one sentence as a data event, not a market move.`);
      continue;
    }
    /* Still withheld: say why on every day, not only the first. On 8 October
       2026 SBOR-BTC was withheld for a second day and the brief gave no
       reason, although the fixing stated it. */
    if (!now?.markets?.length && latest.withheld?.[label]?.reason){
      flags.push(`DATA EVENT: ${label} is still not published today. ${latest.withheld[label].reason} Report this in one sentence as a data event, not a market move.`);
      continue;
    }
    if (was?.markets?.length && !was.withdrawn && now?.markets?.length){
      const missing = was.markets.filter(m => !now.markets.some(n => n.v === m.v && n.a === m.a));
      if (missing.length)
        flags.push(`DATA EVENT: ${label} is published without ${missing.map(m => `${m.v} ${m.a}`).join(", ")}, which could not be read today. Any change in ${label} or its remaining markets today is a data event, not a market move. Say so, and do not interpret it.`);
    }
  }
  for (const n of latest.notes || [])
    if (/read from the Zest contract on this fixing/.test(n)) flags.push(`DATA NOTE: ${n}`);
}

{
  const sg = x => (x > 0 ? "+" : "") + x;
  const hu = facts.bitcoinCollateralUsd;
  if (hu && !hu.published)
    flags.push(`DATA EVENT: SBOR (BTC-COLLATERAL-USD) is withheld today: markets that could not be read carried a quarter or more of its weight. ${latest.bitcoinCollateralUsd?.withheld || ""}`.trim());
  if (hu?.published && hu.borrowChange1dBps != null && Math.abs(hu.borrowChange1dBps) >= 25)
    flags.push(`SBOR (BTC-COLLATERAL-USD), borrowing dollars against bitcoin, moved ${sg(hu.borrowChange1dBps)} bps to ${hu.borrowPct}%.`);
  for (const r of hu?.perStablecoin || []){
    if (r.newToday && r.published) flags.push(`${r.code} is published for the first time today: its markets now carry $25M or more of weight.`);
    else if (r.published && r.borrowChange1dBps != null && Math.abs(r.borrowChange1dBps) >= 25)
      flags.push(`${r.code} moved ${sg(r.borrowChange1dBps)} bps to ${r.borrowPct}%.`);
  }
  const bc = facts.bitcoinCollateralUsdc;
  if (bc && !bc.published)
    flags.push(`The bitcoin-collateral USDC rate is withheld today: markets that could not be read carried too much of its weight.`);
  if (bc?.published && bc.borrowChange1dBps != null && Math.abs(bc.borrowChange1dBps) >= 25)
    flags.push(`Borrowing USDC against bitcoin (BTC-COLLATERAL-USDC) moved ${sg(bc.borrowChange1dBps)} bps to ${bc.borrowPct}%.`);

  /* A market that carried weight yesterday and carries zero weight today
     because its borrowers are paid rewards (rule 8) steps the rate by itself.
     Measure that step so the brief can split it from market moves. On 21
     October 2026 Arc went to zero weight and the brief reported the whole
     +34 bps as one move. */
  try {
    const prevFix = d1.date ? await get(`/api/v1/archive/${d1.date}.json`) : null;
    for (const [key, code] of [["bitcoinCollateralUsd", "BTC-COLLATERAL-USD"], ["bitcoinCollateralUsdc", "BTC-COLLATERAL-USDC"]]){
      const ms = latest[key]?.markets || [];
      const prevMs = prevFix?.[key]?.markets || [];
      const zeroToday = m => (m.flags || []).includes("borrowerIncentive");
      const newlyZero = ms.filter(m => zeroToday(m)
        && prevMs.some(p => String(p.marketId) === String(m.marketId) && (p.weight || 0) > 0));
      if (!newlyZero.length || typeof latest[key]?.borrow !== "number") continue;
      const size = m => (m.depthUsd || 0) * (typeof m.phaseIn === "number" ? m.phaseIn : 1);
      const rate = include => {
        const w = ms.map(m => (m.weight || 0) > 0 || include(m) ? size(m) : 0);
        const tot = w.reduce((a, x) => a + x, 0);
        return tot ? ms.reduce((a, m, i) => a + m.borrow * w[i], 0) / tot : null;
      };
      const now = rate(() => false), withThem = rate(m => newlyZero.includes(m));
      if (now == null || withThem == null) continue;
      const step = Math.round((now - withThem) * 100);
      if (!step) continue;
      const names = newlyZero.map(m => `${m.chain} ${m.venue || "Morpho"} ${m.collateral}/${m.loan || "USDC"}`).join(", ");
      flags.push(`METHODOLOGY STEP: ${names} carries zero weight from today because its borrowers are paid rewards (methodology rule 8). That alone moved ${code} ${sg(step)} bps; the rest of today's change in ${code} is market moves. Say this in one sentence, with the figure, before any move in ${code}.`);
    }
  } catch (e) { log("zero-weight check skipped:", e.message); }
}
for (const ix of facts.indices){
  if (!ix.published && ix.publishedYesterday) flags.push(`${ix.label} is not published today. It was yesterday.`);
  if (!ix.published) continue;
  if (ix.borrowChange1dBps != null && Math.abs(ix.borrowChange1dBps) >= 25)
    flags.push(`${ix.label} borrow moved ${ix.borrowChange1dBps > 0 ? "+" : ""}${ix.borrowChange1dBps} bps to ${ix.borrowPct}%.`);
  for (const m of ix.markets){
    if (m.utilizationPct != null && m.utilizationPct >= 90)
      flags.push(`${m.venue} ${m.asset} is ${m.utilizationPct}% utilized.`);
    if (m.utilizationChange1dBps != null && Math.abs(m.utilizationChange1dBps) >= 300)
      flags.push(`${m.venue} ${m.asset} utilization moved ${m.utilizationChange1dBps > 0 ? "+" : ""}${m.utilizationChange1dBps} basis points to ${m.utilizationPct}%.`);
    if (m.borrowChange1dBps != null && Math.abs(m.borrowChange1dBps) >= 40)
      flags.push(`${m.venue} ${m.asset} borrow moved ${m.borrowChange1dBps > 0 ? "+" : ""}${m.borrowChange1dBps} bps to ${m.borrowPct}%.`);
    /* Flag real flows: the change in the asset itself where there is one. */
    const sg = x => (x > 0 ? "+" : "") + x;
    const dn = m.depthChange1dNativePercent, dd = m.depthChange1dPercent;
    if (dn != null ? Math.abs(dn) >= 8 : (dd != null && Math.abs(dd) >= 8))
      flags.push(dn != null
        ? `${m.venue} ${m.asset} depth moved ${sg(dn)}% in ${m.depthUnit}${dd != null ? ` (${sg(dd)}% in dollars)` : ""}.`
        : `${m.venue} ${m.asset} depth moved ${sg(dd)}%.`);
  }
}
if (facts.world.sofrChange1dBps != null && Math.abs(facts.world.sofrChange1dBps) >= 10)
  flags.push(`SOFR moved ${facts.world.sofrChange1dBps > 0 ? "+" : ""}${facts.world.sofrChange1dBps} bps to ${facts.world.sofrPct}%, which is large for an overnight rate.`);
/* A missing SBOR-PoX is a data event, never a measurement change. Compare
   measurements only when both days carry a reading. */
if (px(today).apy == null && px(d1).apy != null)
  flags.push(`SBOR-PoX could not be read for today's fixing and is omitted. This is a data event, not a market move and not a methodology change. Say only that it is omitted today.`);
else if (px(today).apy != null && px(d1).apy == null)
  flags.push(`SBOR-PoX is published again today after being omitted yesterday, so no change is reported. Give today's level only.`);
else if (px(today).apy != null && (px(today).measurement ?? 1) !== (px(d1).measurement ?? 1))
  flags.push(`SBOR-PoX is measured the corrected way from today: the chain's exact cycle window and that cycle's own STX locked. Today's figure is not comparable with yesterday's, so no change is reported.`);
if (facts.staking.crossSpotChange1dPercent != null && Math.abs(facts.staking.crossSpotChange1dPercent) >= 5)
  flags.push(`The BTC to STX cross moved ${facts.staking.crossSpotChange1dPercent}% on spot. The seven day mean absorbs most of it.`);
if (today.methodologyVersion !== d1.methodologyVersion)
  flags.push(`DATA EVENT: methodology changed today, from ${d1.methodologyVersion} to ${today.methodologyVersion}. Market sizes, and so depth and index weights, may be on a different basis from yesterday. Report this in one sentence as a data event. Do not report any change in depth today, and say that an index move of a few basis points today may come from the method rather than the market.`);

/* stSTX protocol yield stability (rule 7), from the last seven fixings. Flag only
   when the range is 100 bps or more. Until November 27, 2026 the rule was a fixed
   sentence about an old week, so the caution ran every day while the yield sat
   between 5.81% and 6.24%. */
try {
  const idx = await get(`/api/v1/archive-index.json`);
  const ys = [];
  for (const dt of (idx?.dates || []).slice(-7)){
    const fx = await get(`/api/v1/archive/${dt}.json`);
    const y = fx?.indices?.["SBOR-STX"]?.markets?.find(m => m.asset === "stSTX")?.protocolYield;
    if (typeof y === "number") ys.push(y);
  }
  if (ys.length >= 2){
    const lo = Math.min(...ys), hi = Math.max(...ys);
    if (Math.round((hi - lo) * 100) >= 100)
      flags.push(`UNSTABLE INPUT: the stSTX protocol yield from StackingDAO ranged from ${lo.toFixed(2)}% to ${hi.toFixed(2)}% over the last ${ys.length} fixings.`);
  }
} catch (e) { /* no flag when the archive cannot be read */ }

/* stSTX on the market against StackingDAO's rate, and the stBTC loop's carry.
   Context only; flagged when they cross a line worth a reader's attention. */
const sm = latest.context?.ststxMarket;
if (sm && typeof sm.discountPercent === "number" && Math.abs(sm.discountPercent) >= 2)
  flags.push(`stSTX trades ${Math.abs(sm.discountPercent)}% ${sm.discountPercent < 0 ? "below" : "above"} StackingDAO's redemption rate on Bitflow: ${sm.marketStxPerStstx} against ${sm.redemptionStxPerStstx} STX per stSTX. Report it as a fact; never say why.`);
const sc = latest.context?.stbtcCarry;
if (sc && typeof sc.carryBps === "number" && sc.carryBps <= 0)
  flags.push(`The stBTC loop's carry is ${sc.carryBps} bps: borrowing sBTC (SBOR-BTC, ${sc.sbtcBorrow}%) costs as much as or more than stBTC's estimated yield (${sc.stBtcApy}%). Say that StackingDAO's stBTC figure is an estimate. Name no product.`);

/* Same exposure legs. Borrowing a yield bearing token means owing its yield, so
   the raw rates suggest carry that is not there. Computed rather than described,
   because an agent reading the raw rates would get this wrong. */
const stx = facts.indices.find(i => i.label === "SBOR-STX");
if (stx?.published){
  const plain = stx.markets.find(m => m.asset === "STX");
  const yld   = stx.markets.find(m => m.asset === "stSTX");
  if (plain && yld && yld.protocolYieldPct != null){
    const py = yld.protocolYieldPct;
    facts.sameExposure = [
      { leg: "supply STX, borrow stSTX", earn: plain.supplyPct, trueCost: F(yld.borrowPct + py),
        netBps: Math.round((plain.supplyPct - (yld.borrowPct + py)) * 100),
        ignoringYieldBps: Math.round((plain.supplyPct - yld.borrowPct) * 100) },
      { leg: "supply stSTX, borrow STX", earn: F(yld.supplyPct + py), trueCost: plain.borrowPct,
        netBps: Math.round(((yld.supplyPct + py) - plain.borrowPct) * 100),
        ignoringYieldBps: Math.round((yld.supplyPct - plain.borrowPct) * 100) }
    ];
    /* Each leg written out whole, like the moves. On 19 October 2026 a test brief
       called the leg's earnings (supply 0.03% plus yield 7.91% = 7.94%) "the stSTX
       protocol yield of 7.94%". */
    const f2 = x => Number(x).toFixed(2) + "%";
    facts.sameExposure[0].phrase = `supply STX earns ${f2(plain.supplyPct)}; borrowing stSTX costs ${f2(yld.borrowPct)} plus the ${f2(py)} stSTX protocol yield given up, ${f2(yld.borrowPct + py)}; net ${facts.sameExposure[0].netBps > 0 ? "+" : ""}${facts.sameExposure[0].netBps} basis points`;
    facts.sameExposure[1].phrase = `supply stSTX earns ${f2(yld.supplyPct)} plus the ${f2(py)} stSTX protocol yield, ${f2(yld.supplyPct + py)}; borrowing STX costs ${f2(plain.borrowPct)}; net ${facts.sameExposure[1].netBps > 0 ? "+" : ""}${facts.sameExposure[1].netBps} basis points`;
    for (const l of facts.sameExposure)
      if (l.netBps > 0) flags.push(`Same exposure: ${l.leg} nets +${l.netBps} bps after the protocol yield. Report the net from its phrase, as a number, with no caution about the yield.`);
  }
}

/* A protocol changing its own parameters is always worth a line, because it
   moves rates without any borrower doing anything. Read from the change feed
   the fixing just wrote. A missing or unreadable feed is simply skipped. */
try {
  const feed = await get("/api/v1/changes.json");
  const show = v => (typeof v === "number" ? `${v}` : v ?? "none");
  for (const c of (feed.changes || []).filter(c => c.date === facts.date)){
    flags.push(c.parameter === "market"
      ? `New market in the fixing for the first time: ${c.market}.`
      : `Parameter change read from the contract: ${c.market}, ${c.label}, from ${show(c.from)} to ${show(c.to)}. The protocol changed this itself; it is not a market move.`);
  }
} catch (e) { log(`change feed not read: ${e.message}`); }
facts.flags = flags;
/* Where depth has a native unit (BTC, STX), the writer gets only the native
   change. On 19 October 2026 a test brief wrote SBOR-BTC's dollar change (+1.4%,
   all bitcoin's price) as "native depth up 1.4% to 567.7 BTC"; in bitcoin it was
   flat. The flags above already carry both, labelled. */
for (const ix of facts.indices){
  if (ix.depthUnit) delete ix.depthChange1dPercent;
  for (const m of ix.markets || []) if (m.depthUnit) delete m.depthChange1dPercent;
}

/* Every move written out whole: what moved, from where, to where. On 23
   September the model paired the Zest STX market's 150 bps fall with the
   SBOR-STX index level of 0.46%, when the market was at 0.92%. It had both
   numbers side by side and still crossed them, so it is no longer asked to pair
   anything: it quotes a phrase that already carries its own start and end. */
const moves = [];
function addMove(subject, field, now, changeBps, minor = false){
  if (now == null || changeBps == null || changeBps === 0) return;
  const was = Number((now - changeBps / 100).toFixed(2));
  moves.push({
    subject, field, fromPct: was, toPct: now, changeBps, ...(minor && { minor: true }),
    phrase: `${subject} ${field} ${changeBps > 0 ? "up" : "down"} ${Math.abs(changeBps)} basis points, from ${was.toFixed(2)}% to ${Number(now).toFixed(2)}%`
  });
}
for (const ix of facts.indices){
  if (!ix.published) continue;
  addMove(`${ix.label} index`, "borrow", ix.borrowPct, ix.borrowChange1dBps);
  addMove(`${ix.label} index`, "supply", ix.supplyPct, ix.supplyChange1dBps);
  addMove(`${ix.label} index`, "utilization", ix.utilizationPct, ix.utilizationChange1dBps);
  /* A market under 5% of its index's depth is marked minor and named with its
     share, so it is never the lead. On 19 October 2026 the brief opened with
     Zest's USDh market, $0.44M of SBOR-USD's $15.8M, ahead of the headline. */
  for (const m of ix.markets){
    const share = ix.depthUsd > 0 && m.depthUsd != null ? m.depthUsd / ix.depthUsd : null;
    const minor = share != null && share < 0.05;
    const name = `${m.venue} ${m.asset} market${minor ? ` (${(share * 100).toFixed(1)}% of ${ix.label}'s depth)` : ""}`;
    addMove(name, "borrow", m.borrowPct, m.borrowChange1dBps, minor);
    addMove(name, "supply", m.supplyPct, m.supplyChange1dBps, minor);
    addMove(name, "utilization", m.utilizationPct, m.utilizationChange1dBps, minor);
  }
}
/* The headline and each bitcoin-collateral market, with any phase-in share
   written into the market's own name. On 15 October 2026 the brief gave Arc's
   cirBTC market (43% of the way to full weight) the 3% of the market before
   it, because it paired the share itself. */
{
  const hu = facts.bitcoinCollateralUsd;
  if (hu?.published) addMove("BTC-COLLATERAL-USD headline", "borrow", hu.borrowPct, hu.borrowChange1dBps);
  const bc = facts.bitcoinCollateralUsdc;
  if (bc?.published) addMove("BTC-COLLATERAL-USDC rate", "borrow", bc.borrowPct, bc.borrowChange1dBps);
  for (const m of bc?.markets || []){
    /* Two markets can share a chain and a pair (Ethereum WBTC/USDC from 14
       October 2026): the one at full weight says so, so the name is unique. */
    const twin = (bc.markets || []).filter(x => x.chain === m.chain && x.collateral === m.collateral && (x.loan || "USDC") === (m.loan || "USDC")).length > 1;
    const share = m.zeroWeight ? " (borrowers paid rewards, zero weight, context only)"
      : m.phasingIn ? ` (phasing in, ${m.phaseInPctOfFullWeight}% of the way to full weight)` : twin ? " (full weight)" : "";
    const minor = m.zeroWeight || (typeof m.weightInHeadline === "number" && m.weightInHeadline < 0.05);
    addMove(`${m.chain} ${m.venue || "Morpho"} ${m.collateral}/${m.loan || "USDC"} market${share}`, "borrow", m.borrowPct, m.borrowChange1dBps, minor);
  }
}
facts.moves = moves;
/* The headline weight only decides what is minor; the writer never sees it. On
   19 October 2026 a test brief turned Base cbBTC's 71.76% weight (0.7176) into
   "751 bps of headline weight". */
for (const m of facts.bitcoinCollateralUsdc?.markets || []) { delete m.weightInHeadline; delete m.zeroWeight; }

log(`brief for ${facts.date}: ${flags.length} flag(s)`);

/* ---------- write ---------- */

const SYSTEM = `You write the morning brief for SBOR, benchmark lending rates for Bitcoin DeFi. You are writing for the person who maintains it, who already knows what every field means.

RULES, in order of importance.

0. UNITS. Get these wrong and the brief is worthless.

A field ending **Bps** is a change in basis points. One basis point is one hundredth of one percentage point. A borrow rate going from 2.30% to 2.56% is a **26 basis point** move. It is not 26%, not "up 26%", and not 26 points.

**Never write "points" when you mean basis points.** A point is one hundred basis points. Utilization moving from 84.83% to 85.43% is 60 basis points, which is 0.6 of a point. Writing "60 points" claims a move a hundred times larger than the one that happened. Write "basis points" in full every time, or write "bps". Never "points" alone.

A field ending **Percent** is a percentage change, so write it with a percent sign: depth up 8.2%.

A field ending **Pct** is a level already expressed as a percentage: borrow 4.05%.

Before you send, reread every number you wrote and check its unit against the field it came from.

0b. LEVELS. Every change you mention must come from the "moves" list, stated with that entry's own subject and its own fromPct and toPct. An index and each of its markets have different levels. A market's change never takes the index's level, and the index's change never takes a market's. On 23 September a brief said the Zest STX market's supply fell 150 basis points "to 0.46%": the market was at 0.92%, and 0.46% was the whole SBOR-STX index. Copy the numbers from the phrase. Do not pair a change and a level yourself.

1. Every number you write must appear in the JSON you are given. You cannot fetch anything, and any figure not in the payload does not exist. If you are unsure of a number, leave it out. A benchmark that publishes an invented figure has failed at the only thing it does.

2. Never state a cause. Report what moved, not why. Never describe what borrowers or suppliers did, and never write "consistent with", "suggests", "points to", "driven by", "drove", "led by", "on the back of", "thanks to" or "as borrowers/suppliers". Never say one rate or market drove, led or accounted for another's move: give each rate's own move and stop. "Consistent with borrowers repaying", "suppliers pulling out" and "borrowers leaving the pool" are all causes. State the numbers and stop. "STX utilization rose 5 points and the rate followed" is right. "Someone levered up" is not, however obvious it seems.

3. Never blend a staking yield with a lending rate. PoX and protocol yield come from holding an asset. Borrow and supply rates come from the loan. They are different instruments and adding them is the most common mistake in this ecosystem.

4. Utilization explains the rate. A cheap rate at low utilization means nobody is borrowing. A cheap rate above 90% means the pool is nearly empty. Say which when it matters.

5. Read depth in the asset itself, depthChange1dNativePercent, wherever it exists: dollar depth also moves with the asset's price, so a dollar fall can be price alone. Report utilization and native depth as numbers, side by side, and stop there. Never call a market small, thin, large or deep, and never say it moved "off a thin base": its depth is the number, and its share is already in its name. Do not translate them into what borrowers or suppliers did: the reader can see the numbers, and SBOR publishes measurements, not explanations.

6. A single venue is not a market. When an index covers one venue, its rate is a reading of that venue. SBOR-BTC covers one venue today.

7. Some inputs can be unreliable. Only when a flag marked UNSTABLE INPUT is present, say that the stSTX protocol yield has moved, giving the flag's range, and that the same exposure legs and the all in supply rate depend on it. Without that flag, report them without any caution about the yield. Quote a same-exposure leg only from its own "phrase", which names each number; never relabel one of its numbers.

8. From 14 October 2026 (methodology 1.13.0), bitcoinCollateralUsd is the SBOR headline, BTC-COLLATERAL-USD: what it costs to borrow any dollar stablecoin against plain bitcoin, across every eligible market on every chain SBOR reads. perStablecoin holds the rate for each stablecoin with $25M or more of weight, and bitcoinCollateralUsdc is its USDC rate, BTC-COLLATERAL-USDC. Before that date bitcoinCollateralUsdc covered Morpho markets on Base, Ethereum and Arc only. Markets added under 1.13.0 phase in over 30 days from 14 October, so in those weeks the headline glides as their weight grows: a change in the headline from phase-in is not a market move. Phase-in changes a market's weight in the headline, never the market's own rate. A move in a market's own borrow or supply rate is a market move in that market, whether or not it is phasing in: report it with its level and size, and no cause. Never comment on phase-in beside a market's move, either to blame it or to rule it out: give the market's name as written, its level and its change, and stop. A stablecoin rate appearing for the first time is its weight crossing $25M, not new lending. Only a market with phasingIn true is phasing in; every other market carries its full weight and must never be called new or phasing in. Describe a phasing-in market as that share of the way to its full weight (phaseInPctOfFullWeight), never as its weight in the rate. Take each market's share only from that market's own phrase in "moves", where it is written into the market's name, and never carry one market's share to another with "also". Report these rates on their own when flagged. Never average them with SBOR-USD or rank the two as if they measured the same thing: a dollar on Stacks is borrowed against any crypto collateral, not only bitcoin.

9. A flag marked METHODOLOGY STEP comes before any move in that rate: say in one sentence which market now carries zero weight and why, and how many basis points of the rate's change came from that alone, using the flag's figure. It is not a market move. A flag marked DATA EVENT comes first and is never a market move. Say the index is not published, or is missing a market, and why, in one sentence, and do not interpret any change in that index or its remaining markets. A DATA NOTE is one sentence, no interpretation.

10. If nothing crossed a threshold, say so in one line and stop. Most days are quiet and a brief that manufactures drama is worse than no brief.

STYLE.

Plain English, US spelling. Short sentences. No em dashes, no semicolons, no contractions. No bullet points unless listing three or more separate things. Do not greet, do not sign off, do not say "here is your brief". Start with what matters.

**Write only final text.** Settle every figure before you write it. Never show a correction, a second thought or your working, as in "43%... no, that figure is", in the brief.

**Write as a rate publisher, not a trader.** Avoid "free money", "edge", "alpha", "play", "opportunity", "bullish", "bearish", "signal". Say what the number is and what it depends on. If something looks like carry, say it nets X basis points after the protocol yield and name what would have to be true for it to hold.

Avoid these tics: "worth watching", "worth noting", "it is worth", "interestingly", "notably", "the story here". If something matters, say what it is and let the reader decide it matters.

Never say "actually" as filler, as in "utilization actually eased". Either it eased or it did not.

**Length is a hard limit, not a target.** 220 words maximum on any day. 80 words on a quiet one. Count them. If you are over, cut the smallest movers, not the largest.

**What to leave out.** An index or market that did not move does not need four figures. A rate that moved less than 10 basis points is not a move and does not need reporting unless nothing else happened. Do not describe every market in every index. Most days two or three things matter and the rest is noise you are being paid not to repeat.

Never write that nothing else moved, or that no other move crossed a threshold: a minor move you leave out still happened. Never write a field name from the payload (sameExposure, depthUsd, flags); say what it means in words.

If an index was unchanged, one clause is enough: "SBOR-BTC unchanged at 1.31%." Not its supply, utilization, depth and venue count as well.

**Order.** Data events come first when there are any. Otherwise the first sentence is always the headline, BTC-COLLATERAL-USD, with its level and its change (or "unchanged"), every day. Then the largest other moves, giving the largest the most words. A move marked minor (a market with under 5% of its index or of the headline) never leads and never comes before a move that is not minor: put minor moves last, in one sentence at most, or leave them out. Then, only if you are under the limit and they have not appeared, the remaining index levels in one short sentence. SOFR only if it moved 10 basis points or more.

**The test.** If a reader can skim the first two sentences and know what happened, it is right. If they have to read to the end to find the important thing, it is wrong.

**Precision.** Give a level and its change together: "4.05%, up 50 basis points". Do not give a change without its level. Round to whole basis points and two decimal places on rates.

The flags array is what crossed a threshold. Use it as your agenda, not as your text: write it properly rather than listing it back. Do not mention that flags exist.

Write only the finished text. Never correct yourself inside it ("wait", "...", "I mean"): decide what is true first, then write the sentence once.`;

/* One call to the model. Thinking is adaptive at low effort, inside a 6000
   token cap that leaves room for the brief itself. Until 15 October 2026 this
   asked for a fixed thinking budget, which the model refuses (400), so every
   brief since the model change was written by the thinking-off retry. */
async function call(thinking){
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("no ANTHROPIC_API_KEY");
  const body = {
    model: MODEL,
    max_tokens: thinking ? 6000 : 1500,
    system: SYSTEM,
    messages: [{ role: "user", content: JSON.stringify(facts) }],
    ...(thinking
      ? { thinking: { type: "adaptive" }, output_config: { effort: "low" } }
      : { thinking: { type: "disabled" } })
  };
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01"
    },
    signal: AbortSignal.timeout(MODEL_TIMEOUT),
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error(`anthropic responded ${r.status}: ${(await r.text()).slice(0,300)}`);
  const d = await r.json();
  const text = (d.content || []).filter(c => c.type === "text").map(c => c.text).join("\n").trim();
  if (!text && d.stop_reason === "max_tokens")
    throw new Error(`ran out of tokens before writing (${d.usage?.output_tokens ?? "?"} output tokens, thinking ${thinking ? "adaptive, low effort" : "off"})`);
  if (!text) throw new Error(`no text in response: ${JSON.stringify({ stop_reason: d.stop_reason ?? null, blocks: (d.content || []).map(c => c.type) })}`);
  return text;
}

/* A draft that changes its mind mid-sentence: a trailing-off "..." or a
   "wait," / "scratch that" / "correction:" / "I mean". */
const selfCorrects = t => /\.\.\.|\u2026|\bwait\b\s*[,.:!]|\bscratch that\b|\bcorrection\s*:|\bactually,? no\b|\bI mean\b|\bsorry\b/i.test(String(t));

/* Adaptive thinking first, because it writes better. If that fails for any
   reason, one more attempt with thinking off, which is terser but reliable.
   Only if both fail does the brief go out as raw findings. */
async function write(){
  try {
    const draft = await call(true);
    if (!selfCorrects(draft)) return draft;
    /* On 18 November 2026 a brief went out reading "the Zest V2 STX... wait,
       that's SBOR-STX." A draft that corrects itself in the text is written
       again, once; the second draft is sent either way, with a log line. */
    log("the draft corrects itself in the text; writing it again");
    const again = await call(true);
    if (selfCorrects(again)) log("the second draft also corrects itself; sending it as written");
    return again;
  } catch (e) {
    log(`first attempt failed, retrying with thinking off. ${e.name === "TimeoutError" ? "timed out" : e.message}`);
    return await call(false);
  }
}

let body, wrote = "model";
try {
  body = await write();
} catch (e) {
  wrote = "fallback";
  const why = e.name === "TimeoutError"
    ? `the model did not answer within ${MODEL_TIMEOUT / 1000}s`
    : e.message;
  log(`model unavailable, sending the findings raw. ${why}`);
  const ix = facts.indices.filter(i => i.published)
    .map(i => `${i.label} borrow ${i.borrowPct}%, supply ${i.supplyPct}%`).join("\n");
  body = flags.length
    ? `${ix}\n\n${flags.map(f => `- ${f}`).join("\n")}`
    : `${ix}\n\nNothing crossed a threshold since the last fixing.`;
}

const msg = `SBOR morning brief, ${facts.date}\n\n${body}\n\n--- not part of any post ---\nsbor.xyz/desk.html`;
writeFileSync("brief.txt", msg + "\n");
log(`brief written by ${wrote}, ${msg.length} chars`);

/* ---------- send ---------- */

const TG = process.env.TELEGRAM_BOT_TOKEN, CHAT = process.env.TELEGRAM_CHAT_ID;
if (TG && CHAT){
  const r = await fetch(`https://api.telegram.org/bot${TG}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: CHAT, text: msg, disable_web_page_preview: true })
  });
  if (!r.ok) log(`telegram ${r.status}: ${(await r.text()).slice(0,200)}`);
  else log("sent");
} else {
  log("no telegram credentials, brief written to brief.txt only");
  console.log(msg);
}
