/* =====================================================================
 *  HyProfile — RE sizing engine (solar + wind + BESS vs flat plant load)
 *  Two methods:
 *   1. Workbook average-day method (per month, replicates the "Sizing"
 *      sheet: hourly mean efficiency → surplus × RTE into an unlimited
 *      daily BESS → shortfall filled pro-rata).
 *   2. Chronological 8760 h dispatch with a finite BESS (power, energy,
 *      RTE split √η / √η, minimum SOC, cyclic warm-up), electrolyser
 *      minimum turndown and auxiliary-load priority.
 * ===================================================================== */
(function (TRE) {
  'use strict';
  const CAL = TRE.CAL;
  const MD = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const NH3_PER_H2 = 17 / 3;                        // t NH3 per t H2 (stoichiometric)

  const SIZING_DEF = {
    solar: 250, wind: 100,                        // MWp, MW
    bessMWh: 600, bessH: 4,                       // energy, duration (power = MWh / h)
    rte: 85, socMin: 5,                           // %, %
    elecMW: 100, auxMW: 10, elecMin: 0,           // MW, MW, % of elecMW
    sec: 55, avail: 90,                           // kWh/kg H2, %
    target: 5000, basis: 'days',                  // t NH3/month; 'days' (60 kt·d/365) | 'flat'
    pSolar: 2.0, pWind: 3.5, pBess: 2.5,          // Rs/kWh
    payBasis: 'gen',                              // 'gen' take-or-pay on generation | 'used' consumed only
    wbCap: true,
    flatPct: 95, flatHrs: 20,                     // flat-line: supply ≥ flatPct % of load for ≥ flatHrs h/day                                  // cap workbook BESS factor at 1 (improvement)
    month: 5, method: 'hourly'
  };

  /* ---- workbook average-day method for one month --------------------- */
  function avgDayMonth(cfg, sMean, wMean, m) {
    const load = cfg.elecMW + cfg.auxMW, rte = cfg.rte / 100, av = cfg.avail / 100;
    const C = [], D = [], F = [], G = [], H = [], I = [], J = [];
    let sF = 0, sDef = 0;
    for (let h = 0; h < 24; h++) {
      C[h] = cfg.solar / 100 * sMean[h]; D[h] = cfg.wind / 100 * wMean[h];
      const E = C[h] + D[h];
      F[h] = E > load ? (E - load) * rte : 0; G[h] = Math.min(load, E);
      sF += F[h]; sDef += load - G[h];
    }
    let f = sDef > 0 ? sF / sDef : 0;
    const fRaw = f; if (cfg.wbCap) f = Math.min(1, f);
    let sum = { C: 0, D: 0, F: 0, G: 0, H: 0, I: 0, J: 0 };
    for (let h = 0; h < 24; h++) {
      H[h] = (load - G[h]) * f; I[h] = G[h] + H[h];
      J[h] = Math.max(0, Math.min(cfg.elecMW, I[h] - cfg.auxMW)) * av / cfg.sec * NH3_PER_H2;
      sum.C += C[h]; sum.D += D[h]; sum.F += F[h]; sum.G += G[h]; sum.H += H[h]; sum.I += I[h]; sum.J += J[h];
    }
    const needDay = cfg.target * 3 / 17 * cfg.sec / 30 / av;          // MWh/day to electrolysers (workbook I89)
    const ratio = (sum.I - 24 * cfg.auxMW) / needDay;                  // workbook C89
    const prod30 = sum.J * 30;                                         // workbook E89 (30-day month)
    const lacDay = (sum.C * cfg.pSolar + sum.D * cfg.pWind + sum.F * cfg.pBess) * 1000 / 1e5;   // workbook C122
    return { m, C, D, F, G, H, I, J, sum, f, fRaw, ratio, prod30, prodDays: sum.J * MD[m - 1], lacDay, needDay,
      stored: sum.F, unused: Math.max(0, sum.F - sum.H) };
  }
  function monthlyMeans(solar, wind) {
    const s = Array.from({ length: 12 }, () => new Float64Array(24)), w = Array.from({ length: 12 }, () => new Float64Array(24)), n = Array.from({ length: 12 }, () => new Float64Array(24));
    for (let i = 0; i < 8760; i++) { const m = CAL.month[i] - 1, h = CAL.hour[i]; s[m][h] += solar[i]; w[m][h] += wind[i]; n[m][h]++; }
    for (let m = 0; m < 12; m++) for (let h = 0; h < 24; h++) { s[m][h] /= n[m][h] || 1; w[m][h] /= n[m][h] || 1; }
    return { s, w };
  }
  function runWorkbook(cfg, solar, wind, means) {
    const mm = means || monthlyMeans(solar, wind);
    return Array.from({ length: 12 }, (_, k) => avgDayMonth(cfg, mm.s[k], mm.w[k], k + 1));
  }

  /* ---- chronological hourly dispatch --------------------------------- */
  function targetOf(cfg, m) { return cfg.basis === 'flat' ? cfg.target : cfg.target * 12 * MD[m] / 365; }

  function dispatch(cfg, solar, wind, detail) {
    const cap = Math.max(0, cfg.bessMWh), pB = cap > 0 ? cap / Math.max(0.25, cfg.bessH) : 0;
    const eta = Math.sqrt(Math.max(0.01, cfg.rte / 100)), socLo = cap * cfg.socMin / 100;
    const aux = cfg.auxMW, el = cfg.elecMW, elMin = el * cfg.elecMin / 100, load = aux + el;
    const av = cfg.avail / 100, kNH3 = av / cfg.sec * NH3_PER_H2;  // t NH3 per MWh to electrolysers
    const ks = cfg.solar / 100, kw = cfg.wind / 100, flatLim = load * (cfg.flatPct / 100) - 1e-9;
    const M = Array.from({ length: 12 }, () => ({ solar: 0, wind: 0, direct: 0, chg: 0, dis: 0, curt: 0, aux: 0, auxShort: 0, elec: 0, nh3: 0, fullH: 0, zeroH: 0, flatH: 0, h: 0 }));
    let soc = cap * 0.5, throughput = 0;
    const D = detail ? { gen: new Float32Array(8760), elec: new Float32Array(8760), chg: new Float32Array(8760), dis: new Float32Array(8760), curt: new Float32Array(8760), soc: new Float32Array(8760), aux: new Float32Array(8760) } : null;
    for (let pass = 0; pass < 2; pass++) {
      if (pass === 1) { for (const o of M) for (const k in o) o[k] = 0; throughput = 0; }
      for (let i = 0; i < 8760; i++) {
        const ps = ks * solar[i], pw = kw * wind[i], gen = ps + pw;
        const direct = Math.min(load, gen);
        let excess = gen - direct, deficit = load - direct;
        // charge
        let chg = 0;
        if (excess > 0 && cap > 0) { chg = Math.min(excess, pB, (cap - soc) / eta); if (chg < 0) chg = 0; soc += chg * eta; excess -= chg; }
        // discharge (respecting electrolyser minimum turndown)
        let dis = 0;
        if (deficit > 0 && cap > 0 && soc > socLo) {
          const avail = Math.min(pB, (soc - socLo) * eta);
          dis = Math.min(deficit, avail);
          const supply = direct + dis;
          if (elMin > 0 && supply - aux < elMin) dis = Math.max(0, Math.min(dis, aux - direct));     // electrolyser cannot run: only cover aux
          soc -= dis / eta;
        }
        let supply = direct + dis;
        const auxS = Math.min(aux, supply);
        let elec = Math.min(el, supply - auxS);
        let curt = excess;
        if (elMin > 0 && elec < elMin) { curt += elec; elec = 0; }
        const o = M[CAL.month[i] - 1];
        o.solar += ps; o.wind += pw; o.direct += direct; o.chg += chg; o.dis += dis; o.curt += curt;
        o.aux += auxS; o.auxShort += aux - auxS; o.elec += elec; o.nh3 += elec * kNH3; o.h++;
        if (elec + auxS >= flatLim) o.flatH++;
        if (elec >= el * 0.999) o.fullH++; if (elec <= 1e-6) o.zeroH++;
        throughput += dis;
        if (D && pass === 1) { D.gen[i] = gen; D.elec[i] = elec; D.chg[i] = chg; D.dis[i] = dis; D.curt[i] = curt; D.soc[i] = cap > 0 ? soc / cap : 0; D.aux[i] = auxS; }
      }
    }
    const months = M.map((o, k) => {
      const tgt = targetOf(cfg, k);
      return Object.assign(o, { m: k + 1, days: MD[k], target: tgt, ratio: tgt > 0 ? o.nh3 / tgt : 0, met: o.nh3 >= tgt * 0.9995,
        flatDay: o.flatH / MD[k], gen: o.solar + o.wind, gap: Math.max(0, tgt - o.nh3), elecCF: o.elec / (el * o.h || 1) });
    });
    return { months, throughput, D, cap, pB };
  }

  function costOf(cfg, sum) {
    // sum: { solar, wind, dis, curt, used } MWh per year
    const sGen = cfg.payBasis === 'gen' ? sum.solar : sum.solar * (1 - sum.curtShare);
    const wGen = cfg.payBasis === 'gen' ? sum.wind : sum.wind * (1 - sum.curtShare);
    const rs = (sGen * cfg.pSolar + wGen * cfg.pWind + sum.dis * cfg.pBess) * 1000;   // Rs / yr
    return { rsYr: rs, crYr: rs / 1e7, lacDay: rs / 1e5 / 365, lacMonth: rs / 1e5 / 12, lacYr: rs / 1e5, sGen, wGen };
  }

  function runSizing(cfg0, solar, wind, opts) {
    const cfg = Object.assign({}, SIZING_DEF, cfg0 || {});
    opts = opts || {};
    const d = dispatch(cfg, solar, wind, !!opts.detail);
    const A = { solar: 0, wind: 0, direct: 0, chg: 0, dis: 0, curt: 0, aux: 0, auxShort: 0, elec: 0, nh3: 0, target: 0, fullH: 0, zeroH: 0, flatH: 0 };
    for (const o of d.months) for (const k in A) A[k] += o[k];
    A.gen = A.solar + A.wind; A.ratio = A.nh3 / (A.target || 1);
    A.monthsMet = d.months.filter(o => o.met).length;
    A.curtShare = A.gen > 0 ? A.curt / A.gen : 0;
    A.used = A.aux + A.elec;
    A.h2 = A.elec / cfg.sec * cfg.avail / 100;                            // kt? → t: MWh / (kWh/kg) = t
    A.elecCF = A.elec / (cfg.elecMW * 8760);
    A.cycles = d.cap > 0 ? d.throughput / d.cap : 0;
    A.cufS = cfg.solar > 0 ? A.solar / (cfg.solar * 8760) : 0; A.cufW = cfg.wind > 0 ? A.wind / (cfg.wind * 8760) : 0;
    A.minRatio = Math.min(...d.months.map(o => o.ratio));
    A.flatDay = A.flatH / 365; A.minFlatDay = Math.min(...d.months.map(o => o.flatDay));
    A.flatMonths = d.months.filter(o => o.flatDay >= cfg.flatHrs - 1e-9).length;
    A.shortfall = d.months.reduce((s, o) => s + o.gap, 0);
    const cost = costOf(cfg, { solar: A.solar, wind: A.wind, dis: A.dis, curtShare: A.curtShare });
    cost.rsPerT = A.nh3 > 0 ? cost.rsYr / A.nh3 : NaN;                   // Rs / t NH3 (RE only)
    cost.rsPerKWh = A.used > 0 ? cost.rsYr / (A.used * 1000) : NaN;      // delivered Rs/kWh
    cost.rsPerKgH2 = A.h2 > 0 ? cost.rsYr / (A.h2 * 1000) : NaN;
    const out = { cfg, months: d.months, annual: A, cost, bessMW: d.pB };
    if (opts.detail) {
      out.D = d.D;
      // average day per month (and annual) for the stacked chart; month × hour electrolyser loading
      const prof = (sel) => {
        const k = ['solar', 'wind', 'direct', 'chg', 'dis', 'curt', 'elec', 'aux', 'soc'], r = {}; k.forEach(x => r[x] = new Float64Array(24));
        const n = new Float64Array(24);
        for (let i = 0; i < 8760; i++) {
          if (sel && CAL.month[i] !== sel) continue;
          const h = CAL.hour[i]; n[h]++;
          r.solar[h] += cfg.solar / 100 * solar[i]; r.wind[h] += cfg.wind / 100 * wind[i];
          r.chg[h] += d.D.chg[i]; r.dis[h] += d.D.dis[i]; r.curt[h] += d.D.curt[i]; r.elec[h] += d.D.elec[i]; r.aux[h] += d.D.aux[i]; r.soc[h] += d.D.soc[i];
        }
        for (const x of k) for (let h = 0; h < 24; h++) r[x][h] /= n[h] || 1;
        for (let h = 0; h < 24; h++) r.direct[h] = r.elec[h] + r.aux[h] - r.dis[h];
        return r;
      };
      out.avgDay = prof;
      const heat = [];
      const cnt = Array.from({ length: 12 }, () => new Float64Array(24)), acc = Array.from({ length: 12 }, () => new Float64Array(24));
      for (let i = 0; i < 8760; i++) { const m = CAL.month[i] - 1, h = CAL.hour[i]; acc[m][h] += d.D.elec[i]; cnt[m][h]++; }
      for (let m = 0; m < 12; m++) for (let h = 0; h < 24; h++) heat.push([h, m, +(100 * acc[m][h] / (cnt[m][h] || 1) / cfg.elecMW).toFixed(1)]);
      out.heat = heat;
      out.wb = runWorkbook(cfg, solar, wind);
      out.wbBessNeed = Math.max(...out.wb.map(x => x.stored / (cfg.rte / 100)));   // MWh/day energy into BESS (pre-RTE) — largest month
    }
    return out;
  }

  /* ---- grid search: least RE cost meeting the target -------------------- */
  function optimiseSizing(cfg0, solar, wind, o) {
    const cfg = Object.assign({}, SIZING_DEF, cfg0 || {});
    const sArr = o.sArr, wArr = o.wArr, bArr = o.bArr, crit = o.crit || 'months';
    const demandOk = (r) => crit === 'annual' ? r.annual.ratio >= 0.9995 : r.annual.monthsMet === 12;
    const ok = (r) => crit === 'flat' ? (r.annual.flatMonths === 12 && (!o.withDemand || r.annual.monthsMet === 12)) : demandOk(r);
    let best = null; const grid = []; let n = 0;
    for (const b of bArr) for (const s of sArr) for (const w of wArr) {
      const r = runSizing(Object.assign({}, cfg, { solar: s, wind: w, bessMWh: b }), solar, wind);
      n++;
      const cell = { s, w, b, ok: ok(r), lac: r.cost.lacDay, ratio: r.annual.ratio, met: r.annual.monthsMet, flat: r.annual.minFlatDay, flatAvg: r.annual.flatDay, lacM: r.cost.lacMonth, lacY: r.cost.lacYr, curt: r.annual.curtShare, rsT: r.cost.rsPerT };
      grid.push(cell);
      if (cell.ok && (!best || cell.lac < best.lac)) best = cell;
    }
    return { best, grid, n };
  }

  Object.assign(TRE, { SIZING_DEF, runSizing, optimiseSizing, runWorkbookSizing: runWorkbook, sizingMonthlyMeans: monthlyMeans });
})(window.TRE);
