/*
  RainBank calculation core.
  Plain functions with no page code, so they can be tested on their own
  (node test.js) and explained easily in a viva.

  Key idea: 1 mm of rain on 1 square metre of roof = 1 litre of water.
  Water you can collect = roof area (m²) x rainfall (mm) x runoff coefficient.
*/
const RainCalc = (() => {

  // Long-term average rainfall for Bengaluru city, mm per month, 1991-2020
  // (IMD station data, as listed in JMA's climate normals for station 43295).
  // Used only when live rainfall data can't be downloaded.
  const BENGALURU_NORMALS_MM = [1.5, 7.1, 15.2, 63.8, 133.8, 110.8, 117.2, 162.9, 205.3, 183.7, 64.5, 15.4];

  // Share of rain that actually reaches the down-pipe for each roof type.
  // Typical values from rainwater harvesting guides (CGWB designs use 0.8 for roofs;
  // published ranges: GI sheet >0.9, tiles 0.8-0.9, concrete 0.6-0.8).
  const ROOF_TYPES = {
    rcc:      { label: 'Concrete (RCC) flat roof', c: 0.80 },
    metal:    { label: 'Metal / GI sheet roof',    c: 0.90 },
    tile:     { label: 'Clay (Mangalore) tiles',   c: 0.80 },
    asbestos: { label: 'Asbestos / cement sheet',  c: 0.80 }
  };

  // Tank sizes you can actually buy or build (litres).
  const TANK_SIZES = [500, 1000, 2000, 3000, 5000, 7500, 10000, 15000, 20000, 30000,
                      50000, 75000, 100000, 150000, 200000, 300000, 500000];

  const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const EARTH_R = 6371008.8; // metres

  // Area of a small polygon given as [[lat, lng], ...], in square metres.
  // Projects the points onto a flat grid around their centre (fine for a roof),
  // then uses the shoelace formula.
  function polygonAreaM2(points) {
    if (!points || points.length < 3) return 0;
    const lat0 = points.reduce((s, p) => s + p[0], 0) / points.length;
    const lng0 = points.reduce((s, p) => s + p[1], 0) / points.length;
    const k = Math.PI / 180;
    const xy = points.map(([lat, lng]) => [
      (lng - lng0) * k * EARTH_R * Math.cos(lat0 * k),
      (lat - lat0) * k * EARTH_R
    ]);
    let twice = 0;
    for (let i = 0; i < xy.length; i++) {
      const [x1, y1] = xy[i];
      const [x2, y2] = xy[(i + 1) % xy.length];
      twice += x1 * y2 - x2 * y1;
    }
    return Math.abs(twice) / 2;
  }

  // Turn Open-Meteo's daily rainfall into yearly and monthly summaries.
  // dates: ['2016-01-01', ...], mm: [0, 2.3, null, ...]
  function summariseDaily(dates, mm) {
    const clean = mm.map(v => (typeof v === 'number' && isFinite(v) && v > 0 ? v : 0));
    const yearTotals = {};
    const monthSums = new Array(12).fill(0);
    dates.forEach((d, i) => {
      const y = +d.slice(0, 4);
      const m = +d.slice(5, 7) - 1;
      yearTotals[y] = (yearTotals[y] || 0) + clean[i];
      monthSums[m] += clean[i];
    });
    const years = Object.keys(yearTotals).map(Number).sort((a, b) => a - b)
      .map(y => ({ year: y, mm: yearTotals[y] }));
    const n = years.length || 1;
    return {
      years,
      nYears: years.length,
      monthlyAvgMm: monthSums.map(s => s / n),
      annualAvgMm: years.reduce((s, y) => s + y.mm, 0) / n,
      dailyMm: clean
    };
  }

  // Water balance for one tank size.
  // Each step: rain flows in (anything above capacity overflows to the recharge pit),
  // then the household draws what it needs from whatever is stored.
  function simulateTank(inflows, demands, capacity) {
    let stored = 0, used = 0, demand = 0, overflow = 0;
    for (let i = 0; i < inflows.length; i++) {
      stored += inflows[i];
      if (stored > capacity) { overflow += stored - capacity; stored = capacity; }
      const take = Math.min(demands[i], stored);
      stored -= take;
      used += take;
      demand += demands[i];
    }
    return { used, demand, overflow, pctMet: demand > 0 ? (used / demand) * 100 : 0 };
  }

  // Try every tank size; recommend the smallest one that gets at least 90%
  // of the benefit the biggest tank would give. Past that point a bigger tank
  // costs more but adds very little water.
  function recommendTank(inflows, demands) {
    const curve = TANK_SIZES.map(size => ({ size, ...simulateTank(inflows, demands, size) }));
    const best = curve[curve.length - 1].pctMet;
    const pick = curve.find(p => p.pctMet >= 0.9 * best) || curve[curve.length - 1];
    return { curve, pick };
  }

  /*
    Main calculation.
    input = {
      areaM2, c (runoff coefficient), people, lpcd (litres per person per day),
      pricePerKL (rupees per 1000 L),
      rain: { mode: 'live', dates, mm }  or  { mode: 'normals' }
    }
  */
  function compute(input) {
    const { areaM2, c, people, lpcd, pricePerKL, rain } = input;
    const dailyDemand = Math.max(0, people) * Math.max(0, lpcd);

    let inflows, demands, nYears, monthlyAvgMm, annualAvgMm, years = null;

    if (rain && rain.mode === 'live') {
      const s = summariseDaily(rain.dates, rain.mm);
      inflows = s.dailyMm.map(mm => areaM2 * mm * c);
      demands = s.dailyMm.map(() => dailyDemand);
      nYears = s.nYears;
      monthlyAvgMm = s.monthlyAvgMm;
      annualAvgMm = s.annualAvgMm;
      years = s.years;
    } else {
      // Offline fallback: monthly steps with long-term averages, two years in a row
      // (the second year starts with whatever water the first year left behind).
      monthlyAvgMm = BENGALURU_NORMALS_MM.slice();
      annualAvgMm = monthlyAvgMm.reduce((a, b) => a + b, 0);
      const oneYearIn = monthlyAvgMm.map(mm => areaM2 * mm * c);
      const oneYearDemand = DAYS_IN_MONTH.map(d => d * dailyDemand);
      inflows = oneYearIn.concat(oneYearIn);
      demands = oneYearDemand.concat(oneYearDemand);
      nYears = 2;
    }

    const { curve, pick } = recommendTank(inflows, demands);
    const perYear = v => v / nYears;

    const harvestYear = areaM2 * annualAvgMm * c;
    const usedYear = perYear(pick.used);
    const demandYear = dailyDemand * 365;

    let driest = null, wettest = null;
    if (years && years.length) {
      const sorted = years.slice().sort((a, b) => a.mm - b.mm);
      driest = { year: sorted[0].year, mm: sorted[0].mm, litres: areaM2 * sorted[0].mm * c };
      const w = sorted[sorted.length - 1];
      wettest = { year: w.year, mm: w.mm, litres: areaM2 * w.mm * c };
    }

    return {
      harvestYear,                                   // litres caught per average year
      monthlyHarvest: monthlyAvgMm.map(mm => areaM2 * mm * c),
      monthlyDemand: DAYS_IN_MONTH.map(d => d * dailyDemand),
      monthlyAvgMm,
      annualAvgMm,
      demandYear,
      tank: pick.size,
      pctMet: pick.pctMet,                           // % of yearly water need covered
      usedYear,                                      // litres actually used from the tank
      rechargeYear: Math.max(0, harvestYear - usedYear), // the rest can go to a recharge pit
      savedRupees: (usedYear / 1000) * pricePerKL,
      tankerLoads: harvestYear / 6000,
      curve: curve.map(p => ({ size: p.size, pctMet: p.pctMet })),
      driest, wettest,
      years
    };
  }

  // Indian-style number formatting for litres: 86,400 L / 1.2 lakh L / 3.4 crore L
  function formatLitres(l, withUnit = true) {
    const u = withUnit ? ' L' : '';
    if (!isFinite(l)) return '–';
    if (l >= 1e8) return Math.round(l / 1e7).toLocaleString('en-IN') + ' crore' + u;
    if (l >= 1e7) return +(l / 1e7).toFixed(1) + ' crore' + u;
    if (l >= 1e5) return (l >= 1e6 ? Math.round(l / 1e5) : +(l / 1e5).toFixed(1)) + ' lakh' + u;
    return Math.round(l).toLocaleString('en-IN') + u;
  }

  function formatRupees(r) {
    if (!isFinite(r)) return '–';
    if (r >= 1e7) return '₹' + (r / 1e7).toFixed(1) + ' crore';
    if (r >= 1e5) return '₹' + (r / 1e5).toFixed(1) + ' lakh';
    return '₹' + Math.round(r).toLocaleString('en-IN');
  }

  return {
    BENGALURU_NORMALS_MM, ROOF_TYPES, TANK_SIZES,
    polygonAreaM2, summariseDaily, simulateTank, recommendTank, compute,
    formatLitres, formatRupees
  };
})();

if (typeof module !== 'undefined') module.exports = RainCalc;
