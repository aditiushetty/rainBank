/*
  RainBank page logic: satellite map, roof drawing, rainfall download,
  results panel and charts. All the maths lives in rain.js.
*/
{
  'use strict';

  const $ = id => document.getElementById(id);
  const R = RainCalc;
  const SQFT_PER_M2 = 10.7639;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const NORMAL_ANNUAL_MM = R.BENGALURU_NORMALS_MM.reduce((a, b) => a + b, 0);

  // Where the map opens, and quick jumps around Bengaluru (approximate area centres).
  const START = { lat: 12.876, lng: 77.585, zoom: 17 };
  const PLACES = [
    ['JP Nagar 8th Phase (RVITM area)', 12.876, 77.585],
    ['Jayanagar', 12.925, 77.593],
    ['Malleshwaram', 13.003, 77.570],
    ['Hebbal', 13.035, 77.597],
    ['Whitefield', 12.969, 77.750],
    ['Bellandur', 12.926, 77.676],
    ['Electronic City', 12.845, 77.660]
  ];
  const SAMPLE_AREA_M2 = 1200 / SQFT_PER_M2; // roof of a typical 30 x 40 ft house

  const ROOF_STYLE = { color: '#ff7a45', weight: 2, fillColor: '#ff7a45', fillOpacity: 0.35 };
  const DRAFT_STYLE = { color: '#ffd166', weight: 2, dashArray: '6 6', fillColor: '#ffd166', fillOpacity: 0.2, interactive: false };

  const state = {
    roofs: [],              // { id, points: [[lat, lng]], layer, areaM2 }
    drawing: null,          // { points, shape, dots } while the user is clicking corners
    nextRoofId: 1,
    manualAreaM2: SAMPLE_AREA_M2,
    sample: true,
    rain: null,             // { mode: 'live', dates, mm, lat, lng, start, end } or { mode: 'normals' }
    rainKey: '',
    cache: new Map(),
    charts: {}
  };

  /* ---------- small helpers ---------- */

  const fmtInt = n => Math.round(n).toLocaleString('en-IN');
  const fmtArea = m2 => `${fmtInt(m2)} m² (${fmtInt(m2 * SQFT_PER_M2)} sq ft)`;
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const setText = (id, text) => { $(id).textContent = text; };
  const setHint = text => { $('drawHint').textContent = text; };
  const shortSize = s => s >= 100000 ? `${s / 100000} lakh` : s >= 1000 ? `${s / 1000}k` : String(s);

  function setSource(text, showRetry) {
    setText('sourceLine', text);
    $('retryBtn').hidden = !showRetry;
  }

  /* ---------- form setup ---------- */

  for (const [key, t] of Object.entries(R.ROOF_TYPES)) {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = `${t.label} (${t.c.toFixed(2)})`;
    $('roofType').appendChild(opt);

    const tr = document.createElement('tr');
    const a = document.createElement('td'); a.textContent = t.label;
    const b = document.createElement('td'); b.textContent = t.c.toFixed(2);
    tr.append(a, b);
    $('coefBody').appendChild(tr);
  }

  PLACES.forEach(([name], i) => {
    const opt = document.createElement('option');
    opt.value = String(i);
    opt.textContent = name;
    $('preset').appendChild(opt);
  });

  /* ---------- map ---------- */

  let map = null;
  let rainPin = null;

  function showMapNote(text) { const n = $('mapNote'); n.textContent = text; n.hidden = !text; }

  try {
    map = L.map('map', { maxZoom: 20, zoomControl: true }).setView([START.lat, START.lng], START.zoom);

    const esri = path => `https://server.arcgisonline.com/ArcGIS/rest/services/${path}/MapServer/tile/{z}/{y}/{x}`;
    const imagery = L.tileLayer(esri('World_Imagery'), {
      maxZoom: 20, maxNativeZoom: 19,
      attribution: 'Imagery © Esri, Maxar, Earthstar Geographics, GIS User Community'
    }).addTo(map);
    const labels = L.tileLayer(esri('Reference/World_Boundaries_and_Places'), {
      maxZoom: 20, maxNativeZoom: 19, attribution: 'Labels © Esri'
    }).addTo(map);
    const streets = L.tileLayer(esri('World_Street_Map'), {
      maxZoom: 20, maxNativeZoom: 19, attribution: 'Streets © Esri, HERE, OpenStreetMap contributors'
    });
    L.control.layers({ Satellite: imagery, Streets: streets }, { 'Place names': labels }).addTo(map);
    L.control.scale({ imperial: false }).addTo(map);

    let tileOk = 0, tileBad = 0;
    imagery.on('tileload', () => { tileOk++; if (tileBad) showMapNote(''); });
    imagery.on('tileerror', () => {
      tileBad++;
      if (tileBad > 4 && tileOk === 0) {
        showMapNote('The satellite map needs an internet connection. You can still type the roof area under "Your details".');
      }
    });

    map.on('click', e => { if (state.drawing) addPoint(e.latlng); });

    let moveTimer = null;
    map.on('moveend', () => {
      if (state.roofs.length) return;           // rainfall follows the roofs once there are some
      clearTimeout(moveTimer);
      moveTimer = setTimeout(() => refreshRain(false), 700);
    });

    const mapObserver = new ResizeObserver(() => map.invalidateSize());
    mapObserver.observe($('map'));
  } catch (err) {
    showMapNote('The map could not start. You can still type the roof area under "Your details".');
    console.error(err);
  }

  function placeRainPin() {
    if (!map || !state.rain || state.rain.mode !== 'live') {
      if (rainPin) { rainPin.remove(); rainPin = null; }
      return;
    }
    const ll = [state.rain.lat, state.rain.lng];
    if (!rainPin) {
      rainPin = L.marker(ll, {
        icon: L.divIcon({ className: '', html: '<div class="rain-pin"></div>', iconSize: [16, 16] }),
        keyboard: false, interactive: true
      }).bindTooltip('Rainfall data point', { direction: 'top' }).addTo(map);
    } else {
      rainPin.setLatLng(ll);
    }
  }

  /* ---------- drawing roofs ---------- */

  function updateButtons() {
    const d = state.drawing;
    $('undoBtn').disabled = !(d && d.points.length);
    $('finishBtn').disabled = !(d && d.points.length >= 3);
    $('clearBtn').disabled = !(state.roofs.length || d);
  }

  function startDrawing() {
    if (!map) return;
    if (state.drawing) { endDrawing(); setHint('Drawing cancelled.'); return; }
    state.drawing = { points: [], shape: null, dots: L.layerGroup().addTo(map) };
    map.doubleClickZoom.disable();
    $('map').classList.add('drawing');
    $('drawBtn').textContent = 'Cancel drawing';
    $('drawBtn').classList.add('active');
    setHint('Click each corner of the roof. Click the first corner again, or press Finish roof, to close it. Esc cancels.');
    updateButtons();
  }

  function addPoint(latlng) {
    const d = state.drawing;
    if (d.points.length >= 3) {
      const first = map.latLngToContainerPoint(d.points[0]);
      if (first.distanceTo(map.latLngToContainerPoint(latlng)) < 14) { finishRoof(); return; }
    }
    d.points.push([latlng.lat, latlng.lng]);
    redrawDraft();
  }

  function redrawDraft() {
    const d = state.drawing;
    if (d.shape) { d.shape.remove(); d.shape = null; }
    d.dots.clearLayers();
    d.points.forEach((p, i) => {
      L.circleMarker(p, {
        radius: i === 0 ? 7 : 5, color: '#fff', weight: 2,
        fillColor: i === 0 ? '#ff7a45' : '#ffd166', fillOpacity: 1, interactive: false
      }).addTo(d.dots);
    });
    if (d.points.length >= 3) {
      d.shape = L.polygon(d.points, DRAFT_STYLE).addTo(map);
      setHint(`Roof so far: ${fmtArea(R.polygonAreaM2(d.points))}. Click the first corner or press Finish roof.`);
    } else if (d.points.length === 2) {
      d.shape = L.polyline(d.points, DRAFT_STYLE).addTo(map);
    }
    updateButtons();
  }

  function undoPoint() {
    if (!state.drawing || !state.drawing.points.length) return;
    state.drawing.points.pop();
    redrawDraft();
  }

  function endDrawing() {
    const d = state.drawing;
    if (!d) return;
    if (d.shape) d.shape.remove();
    d.dots.remove();
    state.drawing = null;
    map.doubleClickZoom.enable();
    $('map').classList.remove('drawing');
    $('drawBtn').textContent = 'Draw a roof';
    $('drawBtn').classList.remove('active');
    updateButtons();
  }

  function finishRoof() {
    const d = state.drawing;
    if (!d || d.points.length < 3) return;
    const areaM2 = R.polygonAreaM2(d.points);
    const id = state.nextRoofId++;
    const layer = L.polygon(d.points, ROOF_STYLE).addTo(map);
    layer.bindTooltip(`Roof ${id}: ${fmtInt(areaM2)} m²`, { permanent: true, direction: 'center', className: 'roof-label' });
    state.roofs.push({ id, points: d.points, layer, areaM2 });
    endDrawing();
    state.manualAreaM2 = null;
    state.sample = false;
    setHint('Roof added. Draw another building to add it to the total, or adjust your details below.');
    afterRoofsChanged();
  }

  function removeRoof(id) {
    const i = state.roofs.findIndex(r => r.id === id);
    if (i < 0) return;
    state.roofs[i].layer.remove();
    state.roofs.splice(i, 1);
    state.manualAreaM2 = null;
    afterRoofsChanged();
  }

  function clearAll() {
    if (state.drawing) endDrawing();
    state.roofs.forEach(r => r.layer.remove());
    state.roofs = [];
    state.manualAreaM2 = null;
    state.sample = false;
    setHint('Cleared. Press Draw a roof to start again, or type an area below.');
    afterRoofsChanged();
  }

  function afterRoofsChanged() {
    renderRoofList();
    syncAreaField();
    updateButtons();
    refreshRain(false);
    recompute();
  }

  function renderRoofList() {
    const list = $('roofList');
    list.textContent = '';
    state.roofs.forEach(r => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = `Roof ${r.id}`;
      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = fmtArea(r.areaM2);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ghost';
      btn.textContent = 'Remove';
      btn.addEventListener('click', () => removeRoof(r.id));
      li.append(name, num, btn);
      list.appendChild(li);
    });
  }

  /* ---------- roof area field ---------- */

  const drawnTotal = () => state.roofs.reduce((s, r) => s + r.areaM2, 0);
  const currentAreaM2 = () => (state.manualAreaM2 != null ? state.manualAreaM2 : drawnTotal());
  const unitFactor = () => ($('areaUnit').value === 'sqft' ? SQFT_PER_M2 : 1);

  function syncAreaField() {
    const a = currentAreaM2();
    $('areaInput').value = a > 0 ? String(Math.round(a * unitFactor())) : '';
    let help;
    if (state.sample) help = 'Sample: the roof of a 30 × 40 ft house. Draw a roof on the map to replace it.';
    else if (state.manualAreaM2 != null && state.roofs.length) help = `Typed by you. The roofs you drew add up to ${fmtArea(drawnTotal())}.`;
    else if (state.manualAreaM2 != null) help = 'Typed by you.';
    else if (state.roofs.length) help = 'Measured from the roofs you drew. You can also type a different value.';
    else help = 'Draw a roof on the map, or type its area here.';
    setText('areaHelp', help);
  }

  $('areaInput').addEventListener('input', () => {
    const v = parseFloat($('areaInput').value);
    state.manualAreaM2 = isFinite(v) && v >= 0 ? v / unitFactor() : null;
    state.sample = false;
    const help = state.manualAreaM2 == null ? 'Using the roofs you drew.' : 'Typed by you.';
    setText('areaHelp', help);
    recompute();
  });
  $('areaUnit').addEventListener('change', syncAreaField);

  /* ---------- rainfall data ---------- */

  function rainPoint() {
    if (state.roofs.length) {
      const pts = state.roofs.flatMap(r => r.points);
      return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
    }
    if (map) { const c = map.getCenter(); return [c.lat, c.lng]; }
    return [START.lat, START.lng];
  }

  // The rainfall grid is about 10 km wide, so nearby points share one download.
  const keyFor = (lat, lng) => `${(Math.round(lat * 20) / 20).toFixed(2)},${(Math.round(lng * 20) / 20).toFixed(2)}`;

  async function fetchRain(lat, lng) {
    const end = new Date().getFullYear() - 1;
    const start = end - 9;
    const url = 'https://archive-api.open-meteo.com/v1/archive?' + new URLSearchParams({
      latitude: lat.toFixed(4),
      longitude: lng.toFixed(4),
      start_date: `${start}-01-01`,
      end_date: `${end}-12-31`,
      daily: 'precipitation_sum',
      timezone: 'Asia/Kolkata'
    });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`rainfall service answered ${res.status}`);
      const j = await res.json();
      const dates = j.daily && j.daily.time;
      const mm = j.daily && j.daily.precipitation_sum;
      if (!Array.isArray(dates) || !Array.isArray(mm) || dates.length < 365) throw new Error('no rainfall data in the reply');
      return { mode: 'live', dates, mm, lat: j.latitude, lng: j.longitude, start, end };
    } finally {
      clearTimeout(timer);
    }
  }

  async function refreshRain(force) {
    const [lat, lng] = rainPoint();
    const key = keyFor(lat, lng);
    if (!force && key === state.rainKey && state.rain) return;
    state.rainKey = key;

    if (!force && state.cache.has(key)) {
      state.rain = state.cache.get(key);
      placeRainPin();
      recompute();
      return;
    }

    setSource('Downloading ten years of daily rainfall for this spot…', false);
    let result;
    try {
      result = await fetchRain(lat, lng);
      state.cache.set(key, result);
    } catch (err) {
      const reason = err && err.name === 'AbortError' ? 'the rainfall service took too long'
        : err instanceof TypeError ? 'no internet connection' : String(err && err.message || err);
      result = { mode: 'normals', error: reason };
    }
    if (key !== state.rainKey) return;   // the user moved on while this was loading
    state.rain = result;
    placeRainPin();
    recompute();
  }

  /* ---------- results ---------- */

  function readInputs() {
    const num = id => { const v = parseFloat($(id).value); return isFinite(v) && v >= 0 ? v : 0; };
    return {
      people: num('people'),
      lpcd: num('lpcd'),
      price: num('price'),
      c: R.ROOF_TYPES[$('roofType').value].c
    };
  }

  function recompute() {
    const area = currentAreaM2();
    const inp = readInputs();
    const rain = state.rain || { mode: 'normals' };

    if (!(area > 0)) { renderEmpty(); return; }

    const r = R.compute({ areaM2: area, c: inp.c, people: inp.people, lpcd: inp.lpcd, pricePerKL: inp.price, rain });
    renderResult(r, inp, rain);
    renderCharts(r);
  }

  function renderSource(r, rain) {
    if (!state.rain) {
      setSource(`Using Bengaluru's long-term averages while live rainfall loads…`, false);
    } else if (rain.mode === 'live') {
      setSource(`Rainfall: Open-Meteo daily data, ${rain.start}–${rain.end}, near ${rain.lat.toFixed(2)}°N ${rain.lng.toFixed(2)}°E. ` +
        `Average ${fmtInt(r.annualAvgMm)} mm a year (Bengaluru city's 1991–2020 average is ${fmtInt(NORMAL_ANNUAL_MM)} mm).`, false);
    } else {
      setSource(`Offline mode: live rainfall couldn't be loaded (${rain.error || 'no connection'}), so this uses Bengaluru city's ` +
        `1991–2020 monthly averages (${fmtInt(NORMAL_ANNUAL_MM)} mm a year).`, true);
    }
  }

  function renderResult(r, inp, rain) {
    setText('bigLitres', `${R.formatLitres(r.harvestYear, false)} litres`);
    const loads = r.tankerLoads >= 10 ? fmtInt(r.tankerLoads) : r.tankerLoads.toFixed(1);
    setText('bigSub', `of rainwater in an average year. That's about ${loads} tanker loads of 6,000 L.`);

    const water = $('water');
    if (r.demandYear > 0) {
      setText('tankSize', R.formatLitres(r.tank));
      setText('pctLine', `Covers ${Math.round(r.pctMet)}% of the ${R.formatLitres(r.demandYear)} used in a year.`);
      water.style.transform = `scaleY(${Math.min(1, r.pctMet / 100).toFixed(3)})`;
      setText('usedYear', `${R.formatLitres(r.usedYear)} a year`);
      setText('savedYear', `${R.formatRupees(r.savedRupees)} a year`);
      setText('rechargeYear', `${R.formatLitres(r.rechargeYear)} a year`);
    } else {
      setText('tankSize', '–');
      setText('pctLine', 'Enter how many people use the water to size a tank.');
      water.style.transform = 'scaleY(0)';
      setText('usedYear', '–');
      setText('savedYear', '–');
      setText('rechargeYear', `${R.formatLitres(r.harvestYear)} a year`);
    }

    if (r.driest) {
      setText('driestYear', `${R.formatLitres(r.driest.litres)} (${r.driest.year})`);
    } else {
      setText('driestYear', 'needs live data');
    }

    renderSource(r, rain);

    const lpcd = inp.lpcd > 0 ? inp.lpcd : 135;
    const people = (r.harvestYear * 1000) / (lpcd * 365);
    const scale = $('scaleText');
    scale.textContent = '';
    const parts = [
      'If ', ['1,000 roofs'], ' like this one harvested rain, together they would catch ',
      [R.formatLitres(r.harvestYear * 1000)], ' a year, enough for ', [`${fmtInt(people)} people`],
      ` at ${fmtInt(lpcd)} litres a day.`
    ];
    parts.forEach(p => {
      if (Array.isArray(p)) { const s = document.createElement('strong'); s.textContent = p[0]; scale.appendChild(s); }
      else scale.appendChild(document.createTextNode(p));
    });
  }

  function renderEmpty() {
    setText('bigLitres', '–');
    setText('bigSub', 'Draw a roof on the map, or type its area under "Your details", to see results.');
    setText('tankSize', '–');
    setText('pctLine', '–');
    $('water').style.transform = 'scaleY(0)';
    ['usedYear', 'savedYear', 'rechargeYear', 'driestYear'].forEach(id => setText(id, '–'));
    setText('scaleText', 'Draw a roof to see what a whole neighbourhood could save.');
    for (const c of Object.values(state.charts)) c.destroy();
    state.charts = {};
  }

  /* ---------- charts ---------- */

  function shortLitres(v) {
    if (v >= 1e7) return `${+(v / 1e7).toFixed(1)} cr`;
    if (v >= 1e5) return `${+(v / 1e5).toFixed(1)} lakh`;
    if (v >= 1000) return `${+(v / 1000).toFixed(0)}k`;
    return String(Math.round(v));
  }

  function renderCharts(r) {
    if (typeof Chart === 'undefined') return;
    const blue = css('--blue'), clay = css('--clay'), muted = css('--muted'), line = css('--line');
    Chart.defaults.font.family = '"Source Sans 3", system-ui, sans-serif';
    Chart.defaults.font.size = 13;
    Chart.defaults.color = muted;
    const narrow = window.innerWidth < 520;

    const monthData = {
      labels: narrow ? MONTHS.map(m => m[0]) : MONTHS,
      datasets: [
        { type: 'bar', label: 'Rain caught', data: r.monthlyHarvest.map(Math.round), backgroundColor: blue, borderRadius: 4, order: 2 },
        { type: 'line', label: 'Water used', data: r.monthlyDemand.map(Math.round), borderColor: clay, backgroundColor: clay, borderWidth: 2, pointRadius: 3, order: 1 }
      ]
    };
    if (!state.charts.month) {
      state.charts.month = new Chart($('monthChart'), {
        type: 'bar',
        data: monthData,
        options: {
          responsive: true, maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { position: 'bottom', labels: { boxWidth: 14 } },
            tooltip: { callbacks: { label: c => `${c.dataset.label}: ${R.formatLitres(c.parsed.y)}` } }
          },
          scales: {
            x: { grid: { display: false } },
            y: { beginAtZero: true, grid: { color: line }, ticks: { callback: v => shortLitres(v), maxTicksLimit: 6 } }
          }
        }
      });
    } else {
      state.charts.month.data = monthData;
      state.charts.month.update();
    }

    // Show tank sizes up to where the curve flattens out, so the chart stays readable.
    const best = r.curve[r.curve.length - 1].pctMet;
    let cut = r.curve.findIndex(p => p.pctMet >= best * 0.995);
    cut = Math.max(cut + 2, r.curve.findIndex(p => p.size === r.tank) + 2, 6);
    const pts = r.curve.slice(0, Math.min(cut, r.curve.length));
    const pickIdx = pts.findIndex(p => p.size === r.tank);

    const tankData = {
      labels: pts.map(p => shortSize(p.size)),
      datasets: [{
        label: 'Share of yearly need covered',
        data: pts.map(p => +p.pctMet.toFixed(1)),
        borderColor: blue, backgroundColor: blue, borderWidth: 2, tension: 0.25,
        pointRadius: pts.map((_, i) => (i === pickIdx ? 7 : 3)),
        pointBackgroundColor: pts.map((_, i) => (i === pickIdx ? clay : blue)),
        pointBorderColor: pts.map((_, i) => (i === pickIdx ? clay : blue))
      }]
    };
    if (!state.charts.tank) {
      state.charts.tank = new Chart($('tankChart'), {
        type: 'line',
        data: tankData,
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { title: c => `${c[0].label} L tank`, label: c => `Covers ${c.parsed.y}% of yearly need` } }
          },
          scales: {
            x: { title: { display: !narrow, text: 'Tank size (litres)' }, grid: { display: false } },
            y: { min: 0, max: 100, grid: { color: line }, ticks: { callback: v => `${v}%`, stepSize: 25 } }
          }
        }
      });
    } else {
      state.charts.tank.data = tankData;
      state.charts.tank.update();
    }

    if (r.demandYear > 0) {
      const extra = Math.max(0, best - r.pctMet);
      setText('tankCap', `The orange point is the recommended ${R.formatLitres(r.tank)} tank. ` +
        `Even a ${R.formatLitres(R.TANK_SIZES[R.TANK_SIZES.length - 1])} tank would add only ${extra.toFixed(1)} more percentage points, so going bigger isn't worth the extra cost.`);
    } else {
      setText('tankCap', 'Enter how many people use the water to see how tank size changes the result.');
    }
  }

  // Rebuild charts with the right colours when the system switches light/dark.
  const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  const onSchemeChange = () => { for (const c of Object.values(state.charts)) c.destroy(); state.charts = {}; recompute(); };
  if (darkQuery.addEventListener) darkQuery.addEventListener('change', onSchemeChange);

  let lastNarrow = window.innerWidth < 520;
  window.addEventListener('resize', () => {
    const n = window.innerWidth < 520;
    if (n !== lastNarrow) { lastNarrow = n; onSchemeChange(); }
  });

  /* ---------- search and location ---------- */

  async function searchPlaces(q) {
    // Photon (OpenStreetMap data) first, Nominatim as a backup.
    try {
      const res = await fetch('https://photon.komoot.io/api/?' + new URLSearchParams({ q, limit: '6', lat: '12.97', lon: '77.59', lang: 'en' }));
      if (!res.ok) throw new Error(res.status);
      const j = await res.json();
      return (j.features || []).map(f => {
        const p = f.properties || {};
        const bits = [p.name, p.street, p.district || p.locality, p.city, p.state].filter(Boolean);
        return { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], label: [...new Set(bits)].join(', ') || 'Unnamed place' };
      });
    } catch (e) {
      const res = await fetch('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q, format: 'json', limit: '6', countrycodes: 'in' }));
      if (!res.ok) throw new Error(res.status);
      const j = await res.json();
      return j.map(p => ({ lat: +p.lat, lng: +p.lon, label: p.display_name }));
    }
  }

  function showResults(items, message) {
    const ul = $('searchResults');
    ul.textContent = '';
    if (message) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = message;
      ul.appendChild(li);
    }
    items.forEach(it => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = it.label;
      b.addEventListener('click', () => {
        if (map) map.setView([it.lat, it.lng], 18);
        ul.hidden = true;
        setHint('Zoom in until the roof is clear, then press Draw a roof.');
      });
      li.appendChild(b);
      ul.appendChild(li);
    });
    ul.hidden = false;
  }

  $('searchForm').addEventListener('submit', async e => {
    e.preventDefault();
    const q = $('searchInput').value.trim();
    if (!q) return;
    showResults([], 'Searching…');
    try {
      const items = await searchPlaces(q);
      showResults(items, items.length ? '' : 'Nothing found. Try a shorter name, or just zoom the map.');
    } catch (err) {
      showResults([], 'Search needs an internet connection. You can still move the map by hand.');
    }
  });

  document.addEventListener('click', e => {
    if (!e.target.closest('.toolbar')) $('searchResults').hidden = true;
  });

  $('preset').addEventListener('change', () => {
    const p = PLACES[+$('preset').value];
    if (p && map) map.setView([p[1], p[2]], 17);
    $('preset').value = '';
  });

  $('locateBtn').addEventListener('click', () => {
    if (!navigator.geolocation) { setHint('This browser can’t share your location. Search or move the map instead.'); return; }
    setHint('Finding your location…');
    navigator.geolocation.getCurrentPosition(
      pos => { if (map) map.setView([pos.coords.latitude, pos.coords.longitude], 18); setHint('Found you. Press Draw a roof and click the corners of your roof.'); },
      err => setHint(`Couldn’t get your location (${err.message || 'permission denied'}). Search or move the map instead.`),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  /* ---------- wiring ---------- */

  $('drawBtn').addEventListener('click', startDrawing);
  $('undoBtn').addEventListener('click', undoPoint);
  $('finishBtn').addEventListener('click', finishRoof);
  $('clearBtn').addEventListener('click', clearAll);
  $('retryBtn').addEventListener('click', () => refreshRain(true));
  ['roofType', 'people', 'lpcd', 'price'].forEach(id => {
    $(id).addEventListener('input', recompute);
    $(id).addEventListener('change', recompute);
  });
  $('inputsForm').addEventListener('submit', e => e.preventDefault());

  document.addEventListener('keydown', e => {
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement && document.activeElement.tagName);
    if (e.key === 'Escape') {
      $('searchResults').hidden = true;
      if (state.drawing) { endDrawing(); setHint('Drawing cancelled.'); }
    } else if (e.key === 'Enter' && state.drawing && !typing) {
      finishRoof();
    } else if ((e.key === 'Backspace' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) && state.drawing && !typing) {
      e.preventDefault();
      undoPoint();
    }
  });

  syncAreaField();
  updateButtons();
  recompute();
  refreshRain(true);
}
