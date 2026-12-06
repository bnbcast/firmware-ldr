'use strict';

const IS_LOCAL = (
  location.hostname === 'localhost' ||
  location.hostname === '127.0.0.1' ||
  location.hostname.endsWith('.run.app')
);
const API_BASE = IS_LOCAL ? '' : null;
const CF_API_BASE = 'https://solartracker-api.pages.dev';
const ADMIN_TOKEN_KEY = 'st_admin_token_v1';

let isAdmin = IS_LOCAL;
let activeViewName = document.querySelector('.nav-tab.active')?.dataset?.view || 'live';
let checklistDirty = false;
let logsDirty = false;
let chartDirty = false;
let chartRafId = 0;
let lastChecklistKey = null;
let lastFaultsKey = null;
let activeChartRange = 'live';
let historyPts = [];
let historySummaryTxt = '';

function scheduleChartDraw() {
  if (activeViewName !== 'live') {
    chartDirty = true;
    return;
  }
  if (chartRafId) return;
  chartRafId = requestAnimationFrame(() => {
    chartRafId = 0;
    drawChart();
  });
}

// Video-Editor-Style Interactive Timeline State (Zoom + Pan + Playhead)
let tlZoom = 1;       // 1x .. 12x
let tlPan = 1;        // 0 = oldest left, 1 = newest right
let tlHoverX = null;  // Canvas X of cursor/touch playhead
let tlPinnedIdx = null; // Clicked/pinned point index for detailed inspector
let tlDragging = false;
let tlDragMoved = false;
let tlDragStartX = 0;
let tlDragStartPan = 1;
let tlPinchDist = 0;
let tlPinchStartZoom = 1;

let lastLogId = 0;
let paused = false;
let sliderDragging = false;
const allLogs = [];
const chartPts = [];
const MAX_PTS = 300;

let webSerialActive = false;
let serialPort = null;
let serialWriter = null;
let mqttClient = null;
let mqttConnected = false;
let mqttConnectedAt = 0;
let mqttDeviceOnline = false;
let mqttDevId = 'rig1';
let lastRenderedStatus = null;
let lastSmoothedStatus = null;
let stableBattUiState = null;
let servoModeRetryTimer = 0;
let wsPacketCount = 0;
let wsLastTrim = 0;

// Offline detection & timestamped Event Log state
const ESP_OFFLINE_TIMEOUT_MS = 6000;
const ESP_INITIAL_VERIFY_TIMEOUT_MS = 3500;
let lastTelemRxAt = 0;
let espCurrentlyOnline = false;
let localServerOnline = true;
const eventLog = [];
let showAllEvents = false;
let seenServerEventIds = new Set();
let prevDirectFaults = new Set();
let prevDirectSagPeak = 0;
let prevDirectEmiPeak = 0;
let prevDirectBo = null;
let prevDirectSunOk = null;
let prevDirectSunRsn = '';
let lastUiEventDedup = { key: '', ts: 0 };

function formatEventTime(tsMs = Date.now()) {
  const d = new Date(tsMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function renderEventLog() {
  const box = document.getElementById('eventLogBox');
  const cnt = document.getElementById('eventCountLabel');
  const tgl = document.getElementById('toggleEventsBtn');
  if (cnt) cnt.textContent = String(eventLog.length);
  if (tgl) tgl.textContent = showAllEvents ? '5 Terbaru' : `Semua (${eventLog.length})`;
  if (!box) return;
  if (eventLog.length === 0) {
    box.innerHTML = '<div class="event-empty">Belum ada event cahaya/error/warning/daya.</div>';
    return;
  }
  box.innerHTML = '';
  const limit = showAllEvents ? eventLog.length : Math.min(5, eventLog.length);
  for (let i = eventLog.length - 1; i >= eventLog.length - limit; i--) {
    const ev = eventLog[i];
    const row = document.createElement('div');
    row.className = `event-item ev-${ev.severity}`;
    const tsEl = document.createElement('span');
    tsEl.className = 'ev-ts';
    tsEl.textContent = ev.time;
    const catEl = document.createElement('span');
    catEl.className = 'ev-cat';
    catEl.textContent = `${ev.severity}/${ev.category}`;
    const msgEl = document.createElement('span');
    msgEl.className = 'ev-msg';
    msgEl.textContent = ev.message;
    row.appendChild(tsEl);
    row.appendChild(catEl);
    row.appendChild(msgEl);
    box.appendChild(row);
  }
}

let macToastTimer = 0;
function showMacToast(msg, tone = 'info') {
  const el = document.getElementById('macToast');
  if (!el || !msg) return;
  clearTimeout(macToastTimer);
  el.textContent = String(msg);
  el.className = `mac-toast is-${tone} is-open`;
  el.hidden = false;
  macToastTimer = setTimeout(() => {
    el.classList.remove('is-open');
    setTimeout(() => { el.hidden = true; }, 220);
  }, 2400);
}

function renderSunDebug(d) {
  const sun = d.sun;
  const txtEl = document.getElementById('sunDebugText');
  const metEl = document.getElementById('sunDebugMetrics');
  if (!txtEl || !metEl) return;
  if (!sun) {
    setPill('sunStatePill', 'sunStateText', 'st-neutral', 'Perlu Update');
    txtEl.textContent = 'Perbarui program ESP32 untuk melihat kondisi cahaya dan sensor daya secara lengkap.';
    metEl.textContent = `Timur: ${d.ldr1?.pct ?? 0}% · Barat: ${d.ldr2?.pct ?? 0}%`;
    return;
  }
  const map = {
    TRACKING_LDR1:       ['st-ok',      'Mengikuti Timur',   'Cahaya lebih terang di sisi Timur — panel sedang bergerak menghadap ke Timur.'],
    TRACKING_LDR2:       ['st-ok',      'Mengikuti Barat',   'Cahaya lebih terang di sisi Barat — panel sedang bergerak menghadap ke Barat.'],
    BALANCED_ON_SUN:     ['st-ok',      'Seimbang (Pas)',    'Cahaya Timur dan Barat sudah merata — panel menghadap lurus ke matahari.'],
    DIFF_BELOW_THRESH:   ['st-warn',    'Selisih Tipis',     `Cahaya terdeteksi, tetapi perbedaan Timur & Barat (${sun.adv >= 0 ? '+' : ''}${sun.adv}) masih di bawah batas gerak (±${sun.thr}) supaya motor tidak bolak-balik.`],
    TOO_DARK_NO_SUN:     ['st-neutral', 'Cahaya Redup',      'Cahaya masih redup atau malam hari. Jika sedang di ruangan redup, lakukan kalibrasi "Set Gelap 0%" terlebih dahulu.'],
    BOTH_SATURATED_EQUAL:['st-warn',    'Cahaya Sangat Terik','Kedua sensor menerima cahaya sangat terik secara merata. Beri sekat pemisah tipis di antara kedua sensor bila perlu.'],
    CLOCK_MODE:          ['st-ok',      'Ikut Jam Matahari', 'Mode Ikut Jam aktif — panel bergerak mengikuti jadwal matahari sehingga tidak terganggu bayangan awan.'],
    MANUAL_MODE:         ['st-warn',    'Mode Manual',       'Panel sedang di mode Manual. Pilih "Otomatis", "Ikut Jam", atau "Gabungan" agar bergerak sendiri.'],
    SAFE_LOCKED:         ['st-err',     'Motor Dikunci',     d.ina?.stall ? 'Motor dikunci otomatis karena tertahan (arus tinggi). Periksa engsel panel lalu pilih mode Otomatis.' : (Array.isArray(d.faults) && d.faults.includes('BROWNOUT_RESET') ? 'Motor dikunci sementara setelah listrik sempat drop. Periksa kabel daya ~6.5V lalu pilih Otomatis.' : 'Motor sedang dihentikan. Pilih mode Otomatis untuk mengaktifkan kembali.')],
    AT_LIMIT:            ['st-warn',    'Mentok Batas Aman', `Panel sudah sampai batas gerak aman (${d.servo?.min ?? 15}°–${d.servo?.max ?? 165}°).`],
    NIGHT_PARKED:        ['st-neutral', 'Parkir Malam',      `Panel sedang istirahat di posisi ${d.park?.deg ?? 90}° menunggu pagi. Akan bangun otomatis saat cahaya muncul.`],
    WIRING_FAULT:        ['st-err',     'Cek Kabel Sensor',  'Salah satu sensor cahaya tidak terbaca normal — gerak otomatis dihentikan sementara.']
  };
  const [cls, badge, desc] = map[sun.rsn] || ['st-neutral', sun.st || '--', `Status: ${sun.rsn || '--'}`];
  setPill('sunStatePill', 'sunStateText', cls, badge);
  txtEl.textContent = desc;
  const parkInfo = d.park
    ? (d.park.on ? ` · Parkir aktif (${d.park.deg}°)` : (d.park.darkS > 0 ? ` · Parkir dalam ${Math.max(0, (d.park.thrS || 300) - d.park.darkS)} dtk` : ` · Parkir: ${d.park.deg}°`))
    : '';
  metEl.textContent = `Timur: ${sun.lx1} lx · Barat: ${sun.lx2} lx · Selisih: ${sun.adv >= 0 ? '+' : ''}${sun.adv} (Batas ±${sun.thr})${parkInfo}`;
}

const recentEventDedupMap = new Map();
function pushEvent(severity, category, message, customTime = null) {
  const now = Date.now();
  const key = `${severity}|${category}|${message}`;
  if (!customTime) {
    const prevTs = recentEventDedupMap.get(key) || 0;
    if ((now - prevTs) < 8000) return;
    recentEventDedupMap.set(key, now);
    if (recentEventDedupMap.size > 80) recentEventDedupMap.clear();
  }
  eventLog.push({
    time: customTime || formatEventTime(now),
    severity: severity || 'INFO',
    category: category || 'SYS',
    message: String(message || '')
  });
  while (eventLog.length > 200) eventLog.shift();
  renderEventLog();
}

function markEspOffline(reason) {
  const wasOnline = espCurrentlyOnline;
  espCurrentlyOnline = false;
  mqttDeviceOnline = false;
  setPill('connPill', 'connText', 'st-err', 'ESP32 OFFLINE');
  const exp = document.getElementById('explainText');
  if (exp) exp.textContent = `ESP32 OFFLINE (${formatEventTime()}): ${reason}`;
  const rx = document.getElementById('lastRxLabel');
  if (rx && lastTelemRxAt > 0) rx.textContent = `RX: ${Math.round((Date.now() - lastTelemRxAt) / 1000)} dtk lalu (OFFLINE)`;
  if (wasOnline || eventLog.length === 0) {
    pushEvent('ERROR', 'CONN', `ESP32 OFFLINE — ${reason}`);
  }
  if (typeof onOtaEspOffline === 'function') onOtaEspOffline(reason);
}

function setPill(pillId, textId, statusClass, text) {
  const pill = document.getElementById(pillId);
  const txt = document.getElementById(textId);
  if (pill) pill.className = 'status-pill ' + statusClass;
  if (txt) txt.textContent = text;
}

function mapHealth(h) {
  if (h === 'OK') return ['NORMAL', 'st-ok'];
  if (h === 'SATURATED_HIGH') return ['MENTOK ATAS', 'st-warn'];
  if (h === 'SATURATED_LOW') return ['MENTOK BAWAH', 'st-warn'];
  return ['CEK KABEL', 'st-err'];
}

function mapDecision(dec) {
  if (dec === 'HOLD') return 'Diam (Sudah Pas)';
  if (dec === 'LDR1 BRIGHTER') return 'Arah ke Timur';
  if (dec === 'LDR2 BRIGHTER') return 'Arah ke Barat';
  return dec;
}

function setupHiDpiCanvas(canvas, fixedW, fixedH) {
  const rect = canvas.getBoundingClientRect();
  const w = fixedW || Math.max(100, Math.round(rect.width));
  const h = fixedH || Math.max(80, Math.round(rect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const needW = Math.round(w * dpr);
  const needH = Math.round(h * dpr);
  if (canvas.width !== needW || canvas.height !== needH) {
    canvas.width = needW;
    canvas.height = needH;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function estimateLightSource(p1, p2, servoDeg, invert, fwLight) {
  const maxPct = Math.max(p1 || 0, p2 || 0);
  if (maxPct <= 1 && !(fwLight && fwLight.deg >= 0)) {
    return { active: false, deg: null, label: 'Gelap / Tidak Terdeteksi (0 lux)' };
  }
  const diff = (p1 || 0) - (p2 || 0);
  const dirSign = invert ? -1 : 1;
  const estDeg = (fwLight && typeof fwLight.deg === 'number' && fwLight.deg >= 0)
    ? fwLight.deg
    : Math.max(0, Math.min(180, Math.round((servoDeg ?? 90) + dirSign * (diff * 0.45))));

  // Consistent optical direction relative to LDR1 (Timur) / LDR2 (Barat) — never contradicts Keputusan!
  const offDeg = (fwLight && typeof fwLight.offDeg === 'number') ? fwLight.offDeg : Math.round(diff * 0.45);
  let sideTxt = 'Sejajar Panel';
  if (offDeg >= 6) sideTxt = `Sisi Timur · LDR1 (+${offDeg}°)`;
  else if (offDeg <= -6) sideTxt = `Sisi Barat · LDR2 (${offDeg}°)`;

  if (fwLight && typeof fwLight.lux === 'number') {
    const lux = fwLight.lux;
    const luxStr = lux >= 1000 ? `${(lux / 1000).toFixed(1)}k lux` : `${lux} lux`;
    const wm2 = (typeof fwLight.wm2 === 'number') ? fwLight.wm2 : (lux / 110);
    const wm2Str = wm2 >= 10 ? `${Math.round(wm2)} W/m²` : `${wm2.toFixed(1)} W/m²`;
    const regMap = {
      DIRECT_SUN:   'Matahari Terik (∞)',
      CLOUDY_SUN:   'Matahari Berawan (∞)',
      OVERCAST_SKY: 'Langit Mendung (∞)',
      INDOOR_LAMP:  'Ruangan / Lampu',
      DIM_INDOOR:   'Ruangan Redup',
      DARK:         'Gelap'
    };
    const regTxt = regMap[fwLight.reg] || (lux >= 5000 ? 'Matahari (∞)' : (lux >= 500 ? 'Langit Outdoor (∞)' : 'Cahaya Ruangan'));
    return { active: true, deg: estDeg, label: `${sideTxt} (~${estDeg}°) · ${luxStr} (~${wm2Str}) · ${regTxt}` };
  }
  return { active: true, deg: estDeg, label: `${sideTxt} (~${estDeg}°)` };
}

function drawServoGauge(deg, targetDeg, lightDeg = null) {
  const c = document.getElementById('servoGauge');
  if (!c) return;
  const { ctx, w, h } = setupHiDpiCanvas(c, 210, 122);
  const cx = w / 2, cy = h - 18, r = 78;
  ctx.clearRect(0, 0, w, h);

  const rad = (d) => Math.PI + (Math.max(0, Math.min(180, d)) / 180) * Math.PI;

  // 1. Subtle radial precision ticks (every 15 deg)
  for (let d = 0; d <= 180; d += 15) {
    const a = rad(d);
    const major = (d % 45 === 0);
    const inner = major ? r - 17 : r - 13;
    const outer = r - 9;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
    ctx.strokeStyle = major ? 'rgba(29, 29, 31, 0.28)' : 'rgba(29, 29, 31, 0.12)';
    ctx.lineWidth = major ? 1.5 : 1;
    ctx.stroke();
  }

  // 2. Soft recessed Apple track arc (0..180 deg)
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy, r, rad(0), rad(180), false);
  ctx.strokeStyle = 'rgba(118, 118, 128, 0.14)';
  ctx.lineWidth = 10;
  ctx.stroke();

  // 3. Safe mechanical range arc (15..165 deg)
  ctx.beginPath();
  ctx.arc(cx, cy, r, rad(15), rad(165), false);
  ctx.strokeStyle = 'rgba(0, 122, 255, 0.16)';
  ctx.lineWidth = 10;
  ctx.stroke();

  // 4. Active System Blue progress arc from 90 deg center -> current deg
  const grad = ctx.createLinearGradient(cx - r, cy, cx + r, cy);
  grad.addColorStop(0, '#34aadc');
  grad.addColorStop(0.5, '#007aff');
  grad.addColorStop(1, '#5856d6');
  const a0 = rad(Math.min(90, deg));
  const a1 = rad(Math.max(90, deg));
  if (Math.abs(deg - 90) > 0.5) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, a0, a1, false);
    ctx.strokeStyle = grad;
    ctx.lineWidth = 10;
    ctx.stroke();
  }

  // 5. Target marker (Apple Orange ring dot on arc)
  const ta = rad(targetDeg);
  const tx = cx + Math.cos(ta) * r;
  const ty = cy + Math.sin(ta) * r;
  ctx.beginPath();
  ctx.arc(tx, ty, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#ff9500';
  ctx.stroke();

  // 5b. Estimated Light Source Sun Marker (golden glow dot on outer arc)
  if (typeof lightDeg === 'number') {
    const la = rad(lightDeg);
    const lx = cx + Math.cos(la) * (r + 1);
    const ly = cy + Math.sin(la) * (r + 1);
    ctx.save();
    ctx.shadowColor = 'rgba(255, 204, 0, 0.75)';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.arc(lx, ly, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffcc00';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();
  }

  // 6. Tapered macOS precision needle with soft shadow
  const ca = rad(deg);
  const tipX = cx + Math.cos(ca) * (r - 12);
  const tipY = cy + Math.sin(ca) * (r - 12);
  const perpX = -Math.sin(ca);
  const perpY = Math.cos(ca);

  ctx.save();
  ctx.shadowColor = 'rgba(0, 122, 255, 0.28)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.beginPath();
  ctx.moveTo(cx + perpX * 3.4, cy + perpY * 3.4);
  ctx.lineTo(tipX, tipY);
  ctx.lineTo(cx - perpX * 3.4, cy - perpY * 3.4);
  ctx.closePath();
  ctx.fillStyle = '#1d1d1f';
  ctx.fill();
  ctx.restore();

  // 7. Glossy Apple pivot hub
  ctx.beginPath();
  ctx.arc(cx, cy, 8, 0, Math.PI * 2);
  ctx.fillStyle = '#007aff';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  // 8. Minimal degree labels (15° Timur, 90°, 165° Barat)
  ctx.fillStyle = '#86868b';
  ctx.font = '600 9.5px "SF Mono", "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText('90°', cx, cy - r + 26);
  ctx.textAlign = 'left';
  ctx.fillText('15° T', 10, h - 6);
  ctx.textAlign = 'right';
  ctx.fillText('165° B', w - 10, h - 6);
  ctx.textAlign = 'start';
}

const chartOverlays = { ldr1: true, ldr2: true, pvW: true, cosEff: true };

function updateZoomLabel() {
  const b = document.getElementById('btnZoomReset');
  if (b) b.textContent = tlZoom <= 1.01 ? '1×' : `${tlZoom.toFixed(1)}×`;
}

function getActiveChartPts() {
  return (activeChartRange !== 'live') ? historyPts : chartPts;
}

function clampTimeline() {
  tlZoom = Math.max(1, Math.min(12, tlZoom));
  tlPan = Math.max(0, Math.min(1, tlPan));
  updateZoomLabel();
}

function renderChartInspector() {
  const box = document.getElementById('chartInspector');
  if (!box) return;
  const allPts = getActiveChartPts();
  if (tlPinnedIdx === null || tlPinnedIdx < 0 || tlPinnedIdx >= allPts.length) {
    box.style.display = 'none';
    return;
  }
  const pt = allPts[tlPinnedIdx];
  const prev = tlPinnedIdx > 0 ? allPts[tlPinnedIdx - 1] : pt;
  const d1 = (pt.p1 || 0) - (prev.p1 || 0);
  const d2 = (pt.p2 || 0) - (prev.p2 || 0);
  const arrow = (d) => d > 0 ? ` ▲+${d}%` : (d < 0 ? ` ▼${d}%` : '');
  const dt = pt.ts ? new Date(pt.ts).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : `Titik #${tlPinnedIdx + 1}`;
  document.getElementById('inspTime').textContent = `📌 ${dt}`;
  document.getElementById('inspL1').textContent = `LDR1: ${pt.p1}%${arrow(d1)}${pt.r1 !== undefined ? ` (${pt.r1} raw${pt.mv1 ? `/${pt.mv1}mV` : ''})` : ''}`;
  document.getElementById('inspL2').textContent = `LDR2: ${pt.p2}%${arrow(d2)}${pt.r2 !== undefined ? ` (${pt.r2} raw${pt.mv2 ? `/${pt.mv2}mV` : ''})` : ''}`;
  const diff = (pt.p1 || 0) - (pt.p2 || 0);
  const metaParts = [`Δ ${diff >= 0 ? '+' : ''}${diff}%`];
  if (typeof pt.pvW === 'number') metaParts.push(`PV ${Number(pt.pvW).toFixed(2)}W`);
  if (typeof pt.cosEff === 'number') metaParts.push(`Eff ${Number(pt.cosEff).toFixed(1)}%`);
  if (typeof pt.deg === 'number') metaParts.push(`Servo ${pt.deg}°`);
  if (typeof pt.tempC === 'number' && pt.tempC > 0) metaParts.push(`${pt.tempC}°C`);
  if (typeof pt.rssi === 'number' && pt.rssi < 0) metaParts.push(`${pt.rssi}dBm`);
  document.getElementById('inspMeta').textContent = metaParts.join(' · ');
  box.style.display = 'flex';
}

function drawChart() {
  const c = document.getElementById('chart');
  if (!c) return;
  const { ctx, w, h } = setupHiDpiCanvas(c);
  ctx.clearRect(0, 0, w, h);

  const isHist = activeChartRange !== 'live';
  const allPts = getActiveChartPts();
  const showPv = !!chartOverlays.pvW;
  const showEff = !!chartOverlays.cosEff;
  const showL1 = !!chartOverlays.ldr1;
  const showL2 = !!chartOverlays.ldr2;

  const leftPad = 40, rightPad = showPv ? 44 : 12, topPad = 14, botPad = 28;
  const plotW = Math.max(20, w - leftPad - rightPad);
  const plotH = Math.max(20, h - topPad - botPad);

  // Horizontal percentage grid (Left Y-axis: LDR % & Tracking Efficiency %)
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.07)';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#86868b';
  ctx.font = '11px "SF Mono", "JetBrains Mono", monospace';
  [100, 50, 0].forEach((pct, i) => {
    const py = topPad + plotH * (i / 2);
    ctx.beginPath();
    ctx.moveTo(leftPad, py);
    ctx.lineTo(w - rightPad, py);
    ctx.stroke();
    ctx.fillText(pct + '%', 4, py + 4);
  });

  if (allPts.length < 2) {
    ctx.fillStyle = '#86868b';
    ctx.font = '13px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(
      isHist
        ? 'Belum cukup data histori untuk rentang ini (ESP32 simpan 1 titik/menit ke Cloudflare D1).'
        : 'Menunggu data live...',
      leftPad + 12,
      topPad + plotH / 2
    );
    return;
  }

  // Compute visible slice based on zoom & pan
  const total = allPts.length;
  const visCount = Math.max(2, Math.round(total / tlZoom));
  const maxStart = Math.max(0, total - visCount);
  const startIdx = Math.round(tlPan * maxStart);
  const endIdx = Math.min(total - 1, startIdx + visCount - 1);
  const span = Math.max(1, endIdx - startIdx);

  // Dynamic nice ceiling for right Y-axis (PV Power in Watts)
  let peakPv = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const pw = Number(allPts[i]?.pvW ?? 0);
    if (pw > peakPv) peakPv = pw;
  }
  const maxPvW = peakPv <= 4.2 ? 5 : (peakPv <= 8.5 ? 10 : (peakPv <= 17 ? 20 : Math.ceil((peakPv * 1.15) / 5) * 5));

  if (showPv) {
    ctx.fillStyle = '#b45309';
    ctx.font = '10.5px "SF Mono", "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    [maxPvW, maxPvW / 2, 0].forEach((wv, i) => {
      const py = topPad + plotH * (i / 2);
      const lbl = Number.isInteger(wv) ? `${wv}W` : `${wv.toFixed(1)}W`;
      ctx.fillText(lbl, w - 4, py + 4);
    });
    ctx.textAlign = 'start';
  }

  const xAt = (idx) => leftPad + ((idx - startIdx) / span) * plotW;
  const yAt = (pct) => (topPad + plotH) - (Math.max(0, Math.min(100, pct || 0)) / 100) * plotH;
  const yAtPv = (pw) => (topPad + plotH) - (Math.max(0, Math.min(maxPvW, pw || 0)) / maxPvW) * plotH;

  // Soft Apple-blue gradient area fill under LDR1
  if (showL1) {
    const grad = ctx.createLinearGradient(0, topPad, 0, topPad + plotH);
    grad.addColorStop(0, 'rgba(0, 122, 255, 0.12)');
    grad.addColorStop(1, 'rgba(0, 122, 255, 0.0)');
    ctx.beginPath();
    ctx.moveTo(xAt(startIdx), topPad + plotH);
    for (let i = startIdx; i <= endIdx; i++) ctx.lineTo(xAt(i), yAt(allPts[i].p1));
    ctx.lineTo(xAt(endIdx), topPad + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
  }

  // Tracking Efficiency (%) (Emerald dot-dashed)
  if (showEff) {
    ctx.strokeStyle = '#16a34a';
    ctx.lineWidth = 1.9;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    for (let i = startIdx; i <= endIdx; i++) {
      const eff = allPts[i]?.cosEff ?? 100;
      const x = xAt(i), y = yAt(eff);
      if (i === startIdx) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // LDR1 Solid (Apple Blue)
  if (showL1) {
    ctx.strokeStyle = '#007aff';
    ctx.lineWidth = 2.3;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (let i = startIdx; i <= endIdx; i++) {
      const x = xAt(i), y = yAt(allPts[i].p1);
      if (i === startIdx) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // LDR2 Dashed (Dark Graphite)
  if (showL2) {
    ctx.strokeStyle = '#515154';
    ctx.lineWidth = 1.9;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    for (let i = startIdx; i <= endIdx; i++) {
      const x = xAt(i), y = yAt(allPts[i].p2);
      if (i === startIdx) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // PV Power (W) (Solar Amber solid on right Y-axis)
  if (showPv) {
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2.2;
    ctx.setLineDash([]);
    ctx.beginPath();
    for (let i = startIdx; i <= endIdx; i++) {
      const pw = allPts[i]?.pvW ?? 0;
      const x = xAt(i), y = yAtPv(pw);
      if (i === startIdx) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // X-axis time ticks (4 evenly spaced marks)
  ctx.fillStyle = '#86868b';
  ctx.font = '10px "SF Mono", "JetBrains Mono", monospace';
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmtTs = (ts) => {
    if (!ts) return '';
    const dt = new Date(ts);
    return (activeChartRange === '24h' || activeChartRange === '7d' || activeChartRange === '30d')
      ? `${pad2(dt.getDate())}/${pad2(dt.getMonth() + 1)} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`
      : `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`;
  };
  for (let m = 0; m < 4; m++) {
    const idx = Math.round(startIdx + (span * m) / 3);
    const lbl = fmtTs(allPts[idx]?.ts);
    if (!lbl) continue;
    const tx = xAt(idx);
    const drawX = (m === 3) ? Math.min(tx - 54, w - rightPad - 58) : (m === 0 ? leftPad : tx - 24);
    ctx.fillText(lbl, drawX, topPad + plotH + 13);
  }

  // Timeline mini scrollbar indicator at very bottom when zoomed
  if (tlZoom > 1.02) {
    const barY = h - 5;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.08)';
    ctx.fillRect(leftPad, barY, plotW, 3);
    const thumbW = Math.max(24, plotW / tlZoom);
    const thumbX = leftPad + tlPan * (plotW - thumbW);
    ctx.fillStyle = '#007aff';
    ctx.fillRect(thumbX, barY, thumbW, 3);
  }

  // Draw Pinned Marker if user clicked a point
  if (tlPinnedIdx !== null && tlPinnedIdx >= startIdx && tlPinnedIdx <= endIdx) {
    const ptP = allPts[tlPinnedIdx];
    const pxP = xAt(tlPinnedIdx);
    ctx.strokeStyle = '#ff9500';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pxP, topPad);
    ctx.lineTo(pxP, topPad + plotH);
    ctx.stroke();
    ctx.fillStyle = '#ff9500';
    if (showL1) { ctx.beginPath(); ctx.arc(pxP, yAt(ptP.p1), 5, 0, Math.PI * 2); ctx.fill(); }
    if (showL2) { ctx.beginPath(); ctx.arc(pxP, yAt(ptP.p2), 4.5, 0, Math.PI * 2); ctx.fill(); }
    if (showEff) { ctx.fillStyle = '#16a34a'; ctx.beginPath(); ctx.arc(pxP, yAt(ptP.cosEff ?? 100), 4, 0, Math.PI * 2); ctx.fill(); }
    if (showPv) { ctx.fillStyle = '#f59e0b'; ctx.beginPath(); ctx.arc(pxP, yAtPv(ptP.pvW ?? 0), 4.5, 0, Math.PI * 2); ctx.fill(); }
  }

  // Video-Editor Playhead Crosshair & Floating Tooltip on Hover/Scrub
  if (tlHoverX !== null && tlHoverX >= leftPad && tlHoverX <= w - rightPad) {
    const ratio = (tlHoverX - leftPad) / plotW;
    const idx = Math.max(startIdx, Math.min(endIdx, Math.round(startIdx + ratio * span)));
    const pt = allPts[idx];
    const px = xAt(idx);

    // Playhead vertical line
    ctx.strokeStyle = 'rgba(0, 122, 255, 0.75)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px, topPad);
    ctx.lineTo(px, topPad + plotH);
    ctx.stroke();

    // Playhead cap triangle
    ctx.fillStyle = '#007aff';
    ctx.beginPath();
    ctx.moveTo(px - 5, topPad - 2);
    ctx.lineTo(px + 5, topPad - 2);
    ctx.lineTo(px, topPad + 5);
    ctx.closePath();
    ctx.fill();

    // Active point dots
    if (showL1) {
      ctx.fillStyle = '#007aff';
      ctx.beginPath(); ctx.arc(px, yAt(pt.p1), 4, 0, Math.PI * 2); ctx.fill();
    }
    if (showL2) {
      ctx.fillStyle = '#515154';
      ctx.beginPath(); ctx.arc(px, yAt(pt.p2), 3.5, 0, Math.PI * 2); ctx.fill();
    }
    if (showEff) {
      ctx.fillStyle = '#16a34a';
      ctx.beginPath(); ctx.arc(px, yAt(pt.cosEff ?? 100), 3.5, 0, Math.PI * 2); ctx.fill();
    }
    if (showPv) {
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath(); ctx.arc(px, yAtPv(pt.pvW ?? 0), 4, 0, Math.PI * 2); ctx.fill();
    }

    // Frosted macOS tooltip box
    const timeStr = fmtTs(pt.ts) || `#${idx + 1}`;
    const line1 = `${timeStr}`;
    const line2 = `LDR1: ${pt.p1}%  ·  LDR2: ${pt.p2}%`;
    const pvTxt = (typeof pt.pvW === 'number') ? `PV: ${Number(pt.pvW).toFixed(2)}W` : '';
    const effTxt = (typeof pt.cosEff === 'number') ? `Eff: ${Number(pt.cosEff).toFixed(1)}%` : '';
    const line3 = [pvTxt, effTxt].filter(Boolean).join(' · ');
    const line4 = (typeof pt.deg === 'number') ? `Servo: ${pt.deg}°${typeof pt.tempC === 'number' && pt.tempC > 0 ? ` · ${pt.tempC}°C` : ''}` : '';
    const boxW = 192;
    const boxH = line3 && line4 ? 66 : (line3 || line4 ? 52 : 38);
    const bx = (px + 12 + boxW > w - rightPad) ? (px - boxW - 12) : (px + 12);
    const by = topPad + 8;

    ctx.fillStyle = 'rgba(29, 29, 31, 0.90)';
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 8);
    ctx.fill();

    ctx.fillStyle = '#a1a1a6';
    ctx.font = '10px "SF Mono", "JetBrains Mono", monospace';
    ctx.fillText(line1, bx + 9, by + 14);
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 11px "SF Mono", "JetBrains Mono", monospace';
    ctx.fillText(line2, bx + 9, by + 29);
    let nextY = by + 44;
    if (line3) {
      ctx.fillStyle = '#fcd34d';
      ctx.font = '600 10.5px "SF Mono", "JetBrains Mono", monospace';
      ctx.fillText(line3, bx + 9, nextY);
      nextY += 14;
    }
    if (line4) {
      ctx.fillStyle = '#93c5fd';
      ctx.font = '10px "SF Mono", "JetBrains Mono", monospace';
      ctx.fillText(line4, bx + 9, nextY);
    }
  }
}

function renderChecklist(items) {
  const box = document.getElementById('checklistBox');
  if (!box || !Array.isArray(items)) return;
  if (activeViewName !== 'check') {
    checklistDirty = true;
    return;
  }
  const key = items.map((it) => `${it.title}|${it.status}|${it.badge}|${it.detail}`).join('||');
  if (key === lastChecklistKey && !checklistDirty) return;
  lastChecklistKey = key;
  checklistDirty = false;

  let okCount = 0, errCount = 0;
  const frag = document.createDocumentFragment();
  for (const it of items) {
    if (it.status === 'ok') okCount++;
    if (it.status === 'err') errCount++;
    const stClass = it.status === 'ok' ? 'st-ok' : (it.status === 'err' ? 'st-err' : 'st-warn');
    const div = document.createElement('div');
    div.className = 'check-row';
    const head = document.createElement('div');
    head.className = 'check-row-head';
    const titleEl = document.createElement('span');
    titleEl.className = 'check-row-title';
    titleEl.textContent = it.title || '';
    const pill = document.createElement('span');
    pill.className = `status-pill ${stClass}`;
    const dot = document.createElement('span');
    dot.className = 'status-dot';
    const badgeEl = document.createElement('span');
    badgeEl.textContent = it.badge || '';
    pill.append(dot, badgeEl);
    head.append(titleEl, pill);
    const detailEl = document.createElement('div');
    detailEl.className = 'check-row-detail';
    detailEl.textContent = it.detail || '';
    div.append(head, detailEl);
    frag.appendChild(div);
  }
  box.replaceChildren(frag);
  const sumClass = errCount > 0 ? 'st-err' : (okCount === items.length ? 'st-ok' : 'st-warn');
  setPill('checklistSummaryPill', 'checklistPillText', sumClass, `${okCount}/${items.length} OK`);
}

function renderStatus(d) {
  if (d.sourceMode === 'sim') setPill('connPill', 'connText', 'st-warn', `SIM (${d.preset})`);
  else if (d.espOnline === false) setPill('connPill', 'connText', 'st-err', 'ESP32 OFFLINE');
  else if (d.hardwareConnected) setPill('connPill', 'connText', 'st-ok', `LIVE ${d.serialPort}`);
  else setPill('connPill', 'connText', 'st-err', 'ESP32 OFFLINE');

  const presetEl = document.getElementById('presetSelect');
  if (presetEl && document.activeElement !== presetEl && d.preset && presetEl.value !== d.preset) {
    presetEl.value = d.preset;
  }

  if (Array.isArray(d.events)) {
    let added = false;
    for (const ev of d.events) {
      if (ev && ev.id && !seenServerEventIds.has(ev.id)) {
        seenServerEventIds.add(ev.id);
        eventLog.push({
          time: ev.time || formatEventTime(),
          severity: ev.severity || 'INFO',
          category: ev.category || 'SYS',
          message: ev.message || ''
        });
        added = true;
      }
    }
    if (added) {
      while (eventLog.length > 200) eventLog.shift();
      renderEventLog();
    }
  }

  const isV3 = /^(SIM-)?([1-9]\d*|0\.[3-9]|0\.\d{2,})\./.test(d.firmwareVersion || '');
  setPill('fwPill', 'fwPillText', isV3 ? 'st-ok' : 'st-warn', d.firmwareVersion || '--');
  document.getElementById('rtcTopChip').textContent = d.rtc.time || '--';
  if (activeChartRange === 'live') {
    document.getElementById('pktChip').textContent = `${d.packetCount || 0} pkt · ${d.packetRateHz || 0} Hz`;
  } else if (historySummaryTxt) {
    document.getElementById('pktChip').textContent = historySummaryTxt;
  }

  // LDR 1
  const [h1Lbl, h1Cls] = mapHealth(d.ldr1.health);
  setPill('b1', 'b1Text', h1Cls, h1Lbl);
  document.getElementById('p1').textContent = `${d.ldr1.pct}%`;
  document.getElementById('bar1').style.width = `${d.ldr1.pct}%`;
  document.getElementById('raw1').textContent = `${d.ldr1.raw} / 4095`;
  document.getElementById('mv1').textContent = `${d.ldr1.mv} mV`;
  document.getElementById('win1').textContent = `${d.ldr1.min} / ${d.ldr1.max} (SD ${d.ldr1.sd})`;
  document.getElementById('bih1').textContent = d.ldr1.bih ? 'Normal (ADC naik saat terang)' : 'Inverted (ADC turun saat terang)';

  // LDR 2
  const [h2Lbl, h2Cls] = mapHealth(d.ldr2.health);
  setPill('b2', 'b2Text', h2Cls, h2Lbl);
  document.getElementById('p2').textContent = `${d.ldr2.pct}%`;
  document.getElementById('bar2').style.width = `${d.ldr2.pct}%`;
  document.getElementById('raw2').textContent = `${d.ldr2.raw} / 4095`;
  document.getElementById('mv2').textContent = `${d.ldr2.mv} mV`;
  document.getElementById('win2').textContent = `${d.ldr2.min} / ${d.ldr2.max} (SD ${d.ldr2.sd})`;
  document.getElementById('bih2').textContent = d.ldr2.bih ? 'Normal (ADC naik saat terang)' : 'Inverted (ADC turun saat terang)';

  // Servo MG996R (Metal Gear) — hold optimistic mode briefly so in-flight stale packets never flicker back!
  const srv = d.servo || { mode: 'AUTO', deg: 90, target: 90, trim: 0, min: 15, max: 165, ctr: 90, invert: false, pwm: false, locked: false, softStart: false };
  const sMin = srv.min ?? 15;
  const sMax = srv.max ?? 165;
  const sCtr = srv.ctr ?? Math.round((sMin + sMax) / 2);
  let displayMode = String(srv.mode || 'AUTO').toUpperCase();
  if (window._pendingServoMode) {
    if (displayMode === window._pendingServoMode.mode || Date.now() > window._pendingServoMode.until) {
      window._pendingServoMode = null;
      if (servoModeRetryTimer) { clearTimeout(servoModeRetryTimer); servoModeRetryTimer = 0; }
    } else {
      displayMode = window._pendingServoMode.mode;
    }
  }
  let freeMode = !!srv.free;
  const freeSupported = (typeof srv.freeSupported === 'boolean') ? srv.freeSupported : (typeof srv.free === 'boolean');
  if (window._pendingServoFree) {
    if (freeMode === window._pendingServoFree.val) {
      window._pendingServoFree = null;
    } else if (Date.now() > window._pendingServoFree.until) {
      if (!freeSupported && d.firmwareVersion && d.firmwareVersion !== '--') {
        window._pendingServoFree = null;
        showMacToast(`ESP32 masih di firmware ${d.firmwareVersion} — flash v0.8.2-ota-free dulu agar Mode Bebas bisa aktif.`, 'warn');
      } else if (!window._pendingServoFree.retried) {
        window._pendingServoFree.retried = true;
        window._pendingServoFree.until = Date.now() + 2500;
        postServo({ mode: window._pendingServoFree.val ? 'free on' : 'free off' });
        freeMode = window._pendingServoFree.val;
      } else {
        window._pendingServoFree = null;
        showMacToast('ESP32 belum mengonfirmasi Mode Bebas — cek koneksi MQTT/USB.', 'warn');
      }
    } else {
      freeMode = window._pendingServoFree.val;
    }
  }
  const freeBtn = document.getElementById('btnServoFreeMode');
  if (freeBtn) {
    freeBtn.classList.toggle('is-active', freeMode);
    freeBtn.setAttribute('aria-pressed', freeMode ? 'true' : 'false');
    freeBtn.textContent = freeMode ? 'Mode Bebas: ON' : 'Mode Bebas: OFF';
  }
  const isTrackMode = (displayMode === 'AUTO' || displayMode === 'CLOCK' || displayMode === 'HYBRID');
  const rawInaBusV = Number(d.ina?.busV || 0);
  const bSavePaused = !freeMode && !!(d.ina && d.ina.ok && d.ina.st !== 'NO_12V' && rawInaBusV >= 5.0 && d.ina.bSave && isTrackMode);
  const sCls = srv.locked ? 'st-err' : (freeMode ? 'st-ok' : (bSavePaused ? 'st-warn' : (isTrackMode ? 'st-ok' : 'st-warn')));
  const pillModeTxt = srv.locked ? 'SAFE-LOCK' : (freeMode ? `${displayMode} · BEBAS` : (bSavePaused ? `${displayMode} · JEDA` : displayMode));
  setPill('servoModePill', 'servoModeText', sCls, pillModeTxt);
  document.querySelectorAll('.mac-segmented .seg-btn[data-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === displayMode);
  });
  document.getElementById('servoDegBig').textContent = `${srv.deg}°`;
  document.getElementById('servoTargetTxt').textContent = `${srv.target}°`;
  const rangeEl = document.getElementById('servoRangeTxt');
  if (rangeEl) rangeEl.textContent = `${sMin}°–${sMax}°`;
  const minLbl = document.getElementById('sliderMinLbl');
  const maxLbl = document.getElementById('sliderMaxLbl');
  if (minLbl) minLbl.textContent = `${sMin}° Timur`;
  if (maxLbl) maxLbl.textContent = `${sMax}° Barat`;
  const goCtrBtn = document.getElementById('btnGoCenter');
  if (goCtrBtn) goCtrBtn.textContent = `Ke Tengah (${sCtr}°)`;
  const trimVal = srv.trim || 0;
  setTxt('servoTrimTxt', `${trimVal >= 0 ? '+' : ''}${trimVal}°`);
  setTxt('servoInvTxt', srv.invert ? 'Dibalik' : 'Normal');
  setTxt('servoPwmTxt', srv.locked ? 'Dikunci' : (window._pendingServoMode ? 'Menyinkronkan...' : (freeMode ? 'Bebas Gerak (Tanpa Jeda)' : (bSavePaused ? 'Dijeda: LOAD <11.8V' : (srv.softStart ? 'Bergerak Halus' : (srv.pwm ? 'Aktif' : 'Siaga'))))));

  let schedPreviewStr = '06:00–18:00';
  const clkEl = document.getElementById('clockTargetTxt');
  if (clkEl && d.clk) {
    const fmtMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const sStr = fmtMin(d.clk.sMin ?? 360);
    const eStr = fmtMin(d.clk.eMin ?? 1080);
    schedPreviewStr = `${sStr}–${eStr}`;
    const biasTxt = (srv.mode === 'HYBRID' && d.clk.bias) ? ` (koreksi ${d.clk.bias >= 0 ? '+' : ''}${d.clk.bias}°)` : '';
    clkEl.textContent = d.clk.day
      ? `${d.clk.deg}°${biasTxt} · ${sStr}–${eStr}`
      : `Malam → Parkir ${d.clk.deg}° (${sStr}–${eStr})`;
    const sInp = document.getElementById('clockStartInp');
    const eInp = document.getElementById('clockEndInp');
    const bInp = document.getElementById('clockBiasInp');
    if (sInp && document.activeElement !== sInp) sInp.value = sStr;
    if (eInp && document.activeElement !== eInp) eInp.value = eStr;
    if (bInp && document.activeElement !== bInp && typeof d.clk.maxB === 'number') bInp.value = String(d.clk.maxB);
  }
  setTxt('servoAdvPreview', `Batas ${sMin}°–${sMax}° · Geser ${trimVal >= 0 ? '+' : ''}${trimVal}° · ${schedPreviewStr}`);
  const astroEl = document.getElementById('astroPhysicsTxt');
  if (astroEl && d.astro) {
    const a = d.astro;
    astroEl.textContent = `Tinggi ${Number(a.el || 0).toFixed(1)}° · Arah ${a.az ?? 90}° · Ketepatan ${Number(a.eff ?? 100).toFixed(1)}%`;
    const latInp = document.getElementById('geoLatInp');
    const lonInp = document.getElementById('geoLonInp');
    const stpInp = document.getElementById('cosStepInp');
    if (latInp && document.activeElement !== latInp && typeof a.lat === 'number') latInp.value = a.lat.toFixed(2);
    if (lonInp && document.activeElement !== lonInp && typeof a.lon === 'number') lonInp.value = a.lon.toFixed(2);
    if (stpInp && document.activeElement !== stpInp && typeof a.step === 'number') stpInp.value = String(a.step);
  }
  document.getElementById('dec').textContent = mapDecision(d.decision);
  document.getElementById('knDelta').textContent = `${d.delta >= 0 ? '+' : ''}${d.delta}%`;
  const lightEst = estimateLightSource(d.ldr1.pct, d.ldr2.pct, srv.deg, srv.invert, d.light);
  const lvEl = document.getElementById('lightVectorTxt');
  if (lvEl) lvEl.textContent = lightEst.label;
  const slEl = document.getElementById('servoSlider');
  if (slEl) {
    slEl.min = String(sMin);
    slEl.max = String(sMax);
    if (!sliderDragging) slEl.value = srv.target;
  }
  if (activeViewName === 'live') {
    drawServoGauge(srv.deg, srv.target, lightEst.deg);
  }
  renderSunDebug(d);

  // Faults & Diagnosis (memoized to prevent 4Hz DOM rebuilds)
  const faults = Array.isArray(d.faults) ? d.faults : [];
  const fb = document.getElementById('faultCountBadge');
  if (faults.length > 0) { fb.style.display = 'inline-block'; fb.textContent = String(faults.length); }
  else fb.style.display = 'none';

  const faultsKey = faults.join('|');
  if (faultsKey !== lastFaultsKey) {
    lastFaultsKey = faultsKey;
    const fp = document.getElementById('faultPills');
    const frag = document.createDocumentFragment();
    if (faults.length === 0) {
      const pill = document.createElement('span');
      pill.className = 'status-pill st-ok';
      const dot = document.createElement('span');
      dot.className = 'status-dot';
      pill.append(dot, document.createTextNode('Semua Normal'));
      frag.appendChild(pill);
    } else {
      for (const f of faults) {
        const txt = String(f);
        const cls = (txt.includes('BROWNOUT') || txt.includes('WIRING') || txt.includes('WRONG') || txt.includes('NO_RESPONSE')) ? 'st-err' : 'st-warn';
        const pill = document.createElement('span');
        pill.className = `status-pill ${cls}`;
        const dot = document.createElement('span');
        dot.className = 'status-dot';
        pill.append(dot, document.createTextNode(txt));
        frag.appendChild(pill);
      }
    }
    fp.replaceChildren(frag);
  }

  document.getElementById('explainText').textContent = d.explain || '';
  const gb = document.getElementById('guideBanner');
  if (d.guide && d.guide.state && d.guide.state !== 'IDLE') {
    gb.style.display = 'block';
    document.getElementById('guideText').textContent = d.guide.prompt;
  } else gb.style.display = 'none';

  // Debug & Matrix
  const upMs = d.uptimeMs || 0;
  const upSec = Math.floor(upMs / 1000);
  const upH = Math.floor(upSec / 3600), upM = Math.floor((upSec % 3600) / 60), upS = upSec % 60;
  const upFmt = `${String(upH).padStart(2, '0')}j ${String(upM).padStart(2, '0')}m ${String(upS).padStart(2, '0')}d`;
  const elUp = document.getElementById('uptimeTxt');
  if (elUp) elUp.textContent = upMs ? upFmt : '--';
  const elBoot = document.getElementById('bootCountTxt');
  if (elBoot) elBoot.textContent = d.bootCount ? `#${d.bootCount}` : '#--';
  document.getElementById('blackboxLabel').textContent = d.wifi?.ok
    ? `WiFi: ${d.wifi.ssid} (${d.wifi.ip || '-'}) · ${d.wifi.rssi} dBm · CH${d.wifi.ch || '?'} · Putus ${d.wifi.disc || 0}x · MQTT Reconn ${d.mqtt?.reconn || 0}x`
    : `Blackbox: logs/${d.blackboxFile || '--'}`;
  document.getElementById('resetReasonTxt').textContent = d.resetReason || '--';
  const heapKb = d.freeHeap ? `${Math.round(d.freeHeap / 1024)} KB` : '--';
  const minHeapKb = d.minHeap ? ` (min ${Math.round(d.minHeap / 1024)} KB)` : '';
  document.getElementById('heapTxt').textContent = heapKb + minHeapKb;
  const elMetaWifi = document.getElementById('metaWifi');
  if (elMetaWifi) {
    elMetaWifi.textContent = d.wifi?.ok
      ? `${d.wifi.ssid} · ${d.wifi.ip || '-'} · ${d.wifi.rssi} dBm · Disc ${d.wifi.disc || 0}x · MQTT Reconn ${d.mqtt?.reconn || 0}x (Fail ${d.mqtt?.fail || 0})`
      : 'Offline / USB Only';
  }
  const elMetaUp = document.getElementById('metaUptime');
  if (elMetaUp) {
    const tempTxt = (typeof d.tempC === 'number') ? ` · ${d.tempC.toFixed(1)}°C` : '';
    const loopTxt = (typeof d.loopMs === 'number') ? ` · Loop ${d.loopMs}ms` : '';
    const allocTxt = d.maxAlloc ? ` · MaxAlloc ${Math.round(d.maxAlloc / 1024)}KB` : '';
    elMetaUp.textContent = `${upMs ? upFmt : '--'} · Boot #${d.bootCount ?? '?'}${tempTxt}${loopTxt}${allocTxt}`;
  }
  const elMetaPwr = document.getElementById('metaPower');
  if (elMetaPwr) {
    const pwr = d.pwr || {};
    const srvInfo = d.servo || {};
    elMetaPwr.textContent = `3V3 Sag ${pwr.sagMv || 0}mV · EMI +${pwr.emiSd || 0}SD · PWM ${srvInfo.us || 1500}µs (${srvInfo.moves || 0} step, ${srvInfo.pwmS || 0}s) · I2C Err ${d.i2cErr || 0}`;
  }

  // Public Summary Stat Tiles
  const elPubTemp = document.getElementById('pubTemp');
  if (elPubTemp) {
    const tc = (typeof d.tempC === 'number') ? d.tempC : null;
    elPubTemp.textContent = tc !== null ? `${tc.toFixed(1)}°C` : '--°C';
    const sub = document.getElementById('pubTempSub');
    if (sub) sub.textContent = tc === null ? 'Sensor internal' : (tc < 55 ? 'Normal & aman' : (tc < 70 ? 'Hangat' : 'Panas!'));
  }
  const elPubRssi = document.getElementById('pubRssi');
  if (elPubRssi) {
    const rssi = d.wifi?.ok ? d.wifi.rssi : null;
    elPubRssi.textContent = rssi !== null ? `${rssi} dBm` : 'Offline';
    const sub = document.getElementById('pubWifiSub');
    if (sub) sub.textContent = rssi === null ? 'Menunggu WiFi' : (rssi >= -55 ? 'Sangat Kuat' : (rssi >= -70 ? 'Stabil' : 'Lemah'));
  }
  const elPubUp = document.getElementById('pubUptime');
  if (elPubUp) {
    elPubUp.textContent = upMs ? upFmt : '--';
    const sub = document.getElementById('pubBootSub');
    if (sub) sub.textContent = `Mulai #${d.bootCount ?? '--'}`;
  }
  const elPubPwr = document.getElementById('pubPower');
  if (elPubPwr) {
    const bo = d.brownoutCount || 0;
    const sagMv = d.pwr?.sagMv || 0;
    const i2cErr = d.i2cErr || 0;
    elPubPwr.textContent = bo > 0 ? `${bo}× drop` : 'Aman';
    const sub = document.getElementById('pubPowerSub');
    if (sub) {
      sub.textContent = i2cErr > 0
        ? `Cek kabel sensor (${i2cErr} galat)`
        : (sagMv >= 40 ? `Tegangan 3.3V turun ${sagMv} mV` : `Tegangan 3.3V stabil (${sagMv} mV)`);
    }
  }

  // Pre-compute stabilized PV & UPS power alongside stabilized 12V battery view so ALL cards,
  // Watt Meters, charts, and Tab 2 ledgers read from ONE unified smoothed snapshot (`lastSmoothedStatus`).
  const stablePwr = (window.SolarEnergyMath && typeof window.SolarEnergyMath.computeStablePowerView === 'function')
    ? window.SolarEnergyMath.computeStablePowerView(d.pv || null, d.ups || null, window._stablePowerState || null, Date.now())
    : null;
  if (stablePwr) window._stablePowerState = stablePwr.nextState;
  const pvSmoothed = d.pv && stablePwr
    ? { ...d.pv, busV: stablePwr.pv.busV, ma: stablePwr.pv.ma, w: stablePwr.pv.w }
    : (d.pv || null);
  const upsSmoothed = d.ups && stablePwr
    ? { ...d.ups, batV: stablePwr.ups.batV, pct: stablePwr.ups.pct, needPct: stablePwr.ups.needPct }
    : (d.ups || null);

  let smoothedStatus = { ...d, pv: pvSmoothed, ups: upsSmoothed };

  // INA219 12V Power & VRLA Battery Card
  const ina = d.ina;
  if (document.getElementById('inaBusV')) {
    let verdictTone = 'is-neutral';
    let verdictMsg = 'Menunggu data sensor daya INA219 — status kelistrikan akan muncul otomatis saat perangkat terhubung.';
    let liveLoadW = 0;
    let liveBusV = 0;
    let liveEffV = 0;
    let liveSoc = null;
    let liveNo12v = true;
    let liveCarPctTxt = '--%';
    let liveUpsPctTxt = '--%';

    if (!ina || !ina.ok) {
      stableBattUiState = null;
      setPill('inaStatePill', 'inaStateText', 'st-neutral', 'Menunggu Sensor');
      document.getElementById('inaBusV').textContent = '-- V';
      document.getElementById('inaMinMaxV').textContent = 'Menunggu bacaan sensor aki';
      document.getElementById('inaMa').textContent = '-- mA';
      document.getElementById('inaPeakMa').textContent = 'Puncak: -- mA';
      document.getElementById('inaW').textContent = '-- W';
      document.getElementById('inaSrv6Ma').textContent = 'Puncak: -- W · Motor ~-- mA';
      document.getElementById('inaSoc').textContent = '--%';
      document.getElementById('inaSocBar').style.width = '0%';
      document.getElementById('inaRunH').textContent = 'Perkiraan tahan: -- jam';
      document.getElementById('inaCumTxt').textContent = 'Total lewat: -- mAh · -- Wh · Menunggu sensor daya...';
      const chgBadge = document.getElementById('inaChgBadge');
      if (chgBadge) { chgBadge.textContent = 'MENUNGGU'; chgBadge.className = 'batt-badge batt-badge-idle'; }
      setTxt('inaNeedPctTxt', '--%');
      setTxt('inaNeedWhTxt', '(~-- Wh)');
      setTxt('inaLastChgVal', '--');
      setTxt('inaDailyVal', '-- mAh · -- Wh');
      setTxt('inaChgEffVal', '-- mnt · -- mWh/gerak');
      setTxt('inaSunYieldVal', '~-- W (~-- Wh)');
      renderChargeAcceptanceUi(null, true);
      verdictTone = 'is-warn';
      verdictMsg = 'Sensor aki 12V belum terbaca — tunggu alat menyala atau cek sambungan kabel.';
    } else {
      const battView = (window.SolarEnergyMath && typeof window.SolarEnergyMath.computeStableBatteryView === 'function')
        ? window.SolarEnergyMath.computeStableBatteryView({ ...d, pv: pvSmoothed }, stableBattUiState)
        : null;
      if (battView) stableBattUiState = battView.nextState;

      const no12v = battView ? battView.no12v : (ina.st === 'NO_12V' || Number(ina.busV || 0) < 5.0);
      liveNo12v = no12v;
      liveBusV = Number(ina.busV || 0);
      const effBusV = (!no12v && battView) ? battView.effectiveV : liveBusV;
      liveEffV = effBusV;
      const effBattSt = (!no12v && battView) ? battView.state : (ina.st || 'NORMAL');
      const effIsChg = (!no12v && battView) ? battView.isCharging : !!ina.isChg;
      const sccDropSuspected = !!(battView && battView.sccDropSuspected);
      const rawInaMa = Number(ina.ma || 0);
      const rawInaW = Number(ina.w || 0);
      const saneInaMa = (Math.abs(rawInaMa) <= 3500) ? rawInaMa : Math.round((rawInaW / Math.max(5, liveBusV)) * 1000);
      liveLoadW = no12v ? 0 : ((rawInaW <= 60 && !(saneInaMa < 5 && rawInaW > 0.5)) ? rawInaW : Number(((liveBusV * Math.abs(saneInaMa)) / 1000).toFixed(2)));
      const legacyFalseBSave = !!ina.bSave && (sccDropSuspected || effIsChg || effBusV >= 11.85);
      const stMap = {
        CHARGING:  ['st-ok', 'Sedang Cas'],
        FLOAT:     ['st-ok', 'Aki Penuh'],
        SOLAR_CHG: ['st-ok', 'Cas Surya'],
        NORMAL:    ['st-ok', 'Normal (Pakai Aki)'],
        LOW:       ['st-warn', 'Aki Lemah'],
        CRITICAL:  ['st-err', 'Aki Kritis!'],
        NO_12V:    ['st-warn', 'Aki 12V Off']
      };
      let [iCls, iLbl] = stMap[effBattSt] || ['st-neutral', effBattSt || 'OK'];
      if (!no12v && ina.stall) { iCls = 'st-err'; iLbl = 'Motor Tertahan!'; }
      else if (!no12v && ina.bSave && !legacyFalseBSave) { iCls = 'st-warn'; iLbl = 'Mode Hemat Aki'; }
      setPill('inaStatePill', 'inaStateText', iCls, iLbl);
      document.getElementById('inaBusV').textContent = `${(no12v ? liveBusV : effBusV).toFixed(2)} V`;
      document.getElementById('inaMinMaxV').textContent = no12v
        ? 'Colok aki 12V / nyalakan tombol LOAD'
        : (sccDropSuspected
          ? `LOAD+ ${liveBusV.toFixed(2)} V (drop −${battView.sccLoadDropV.toFixed(2)} V · cek SCC)`
          : `${Number(ina.minV || 0).toFixed(2)} / ${Number(ina.maxV || 0).toFixed(2)} V`);
      document.getElementById('inaMa').textContent = no12v ? '0 mA' : `${saneInaMa} mA`;
      document.getElementById('inaPeakMa').textContent = no12v
        ? 'Jalur 12V belum aktif'
        : `Puncak ${ina.peakMa ?? 0} mA`;
      document.getElementById('inaW').textContent = no12v ? '0.00 W' : `${liveLoadW.toFixed(2)} W`;
      smoothedStatus = {
        ...d,
        pv: pvSmoothed,
        ups: upsSmoothed,
        ina: {
          ...ina,
          busV: no12v ? liveBusV : effBusV,
          rawBusV: liveBusV,
          ma: no12v ? 0 : saneInaMa,
          w: liveLoadW,
          soc: no12v ? 0 : (battView ? battView.soc : (ina.soc ?? 0)),
          st: effBattSt,
          isChg: effIsChg,
          needPct: (battView && typeof battView.needPct === 'number') ? battView.needPct : Math.max(0, 100 - (battView ? battView.soc : (ina.soc ?? 0))),
          needWh: (battView && typeof battView.needWh === 'number') ? battView.needWh : Number(ina.needWh || 0),
          runH: Number((battView && !no12v) ? battView.estRunH : (ina.runH || 0)),
          sccDrop: sccDropSuspected
        }
      };
      const recon = (window.SolarEnergyMath && typeof window.SolarEnergyMath.computeReconciledLoadSummary === 'function')
        ? window.SolarEnergyMath.computeReconciledLoadSummary(smoothedStatus)
        : null;
      document.getElementById('inaSrv6Ma').textContent = no12v
        ? 'Jalur 12V belum aktif'
        : (recon ? recon.tab1Subtext : `Puncak ${Number(ina.peakW || 0).toFixed(2)} W · Motor ~${ina.srv6Ma ?? 0} mA`);
      const soc = no12v ? 0 : Math.max(0, Math.min(100, battView ? battView.soc : (ina.soc ?? 0)));
      liveSoc = no12v ? null : soc;
      document.getElementById('inaSoc').textContent = no12v ? '--%' : `${soc}%`;
      const bar = document.getElementById('inaSocBar');
      bar.style.width = no12v ? '0%' : `${soc}%`;
      bar.style.background = soc < 25 ? '#ff3b30' : (soc < 50 ? '#ff9f0a' : 'linear-gradient(90deg,#34c759,#30d158)');
      const runH = Number((battView && !no12v) ? battView.estRunH : (ina.runH || 0));
      const runFmt = runH >= 48 ? `~${(runH / 24).toFixed(1)} hari` : `~${runH.toFixed(1)} jam`;
      document.getElementById('inaRunH').textContent = no12v ? 'Menunggu aki 12V' : `Perkiraan tahan: ${runFmt}`;
      document.getElementById('inaCumTxt').textContent =
        `Total lewat: ${Number(ina.mah || 0).toFixed(1)} mAh · ${Number(ina.wh || 0).toFixed(2)} Wh · Rata-rata: ${no12v ? 0 : (ina.avgMa ?? 0)} mA · Drop voltase: ${ina.sagMv ?? 0} mV`;

      const chgBadge = document.getElementById('inaChgBadge');
      if (chgBadge) {
        chgBadge.textContent = no12v ? '12V OFF' : (effIsChg ? 'SEDANG CAS' : 'TIDAK CAS');
        chgBadge.className = `batt-badge ${(!no12v && effIsChg) ? 'batt-badge-chg' : 'batt-badge-idle'}`;
      }
      const needPct = (battView && typeof battView.needPct === 'number') ? battView.needPct : Math.max(0, 100 - soc);
      const needWh = (battView && typeof battView.needWh === 'number') ? battView.needWh : Number(ina.needWh || 0);
      setTxt('inaNeedPctTxt', no12v ? '--%' : `+${needPct}%`);
      setTxt('inaNeedWhTxt', no12v ? '(aki 12V belum aktif)' : `(~${needWh.toFixed(1)} Wh)`);
      setTxt('inaLastChgVal', ina.lastChg || '--');
      setTxt('inaDailyVal', `${Number(ina.tMah || 0).toFixed(1)} mAh · ${Number(ina.tWh || 0).toFixed(2)} Wh`);
      setTxt('inaChgEffVal', `${ina.chgMin ?? 0} mnt · ${Number(ina.mwhMv || 0).toFixed(1)} mWh/gerak`);
      const pv = pvSmoothed;
      const pvMeasured = !!(pv && pv.ok);
      const pvW = pvMeasured ? Number(pv.w || 0) : Number(ina.sunW || pv?.w || 0);
      const pvTWh = pvMeasured ? Number(pv.tWh || 0) : Number(ina.sunWh || pv?.tWh || 0);
      setTxt('inaSunYieldVal', pvMeasured
        ? `${pvW.toFixed(2)} W (${pvTWh.toFixed(2)} Wh · Sensor Aktif)`
        : `~${pvW.toFixed(1)} W (~${pvTWh.toFixed(2)} Wh · Perkiraan)`);
      const carStartV = (sccDropSuspected && ina.minV)
        ? Math.max(Number(ina.minV), effBusV - 0.25)
        : (ina.minV || effBusV);
      const carObj = window.SolarEnergyMath ? window.SolarEnergyMath.computeChargeAcceptance({
        startV: carStartV,
        currentV: effBusV,
        pvInWh: pvTWh,
        usableWh: 138.6,
        isCharging: effIsChg
      }) : ina.car;
      renderChargeAcceptanceUi(carObj, no12v);
      if (!no12v && carObj && carObj.grade !== 'OFFLINE') {
        liveCarPctTxt = `${Math.max(0, Math.min(100, Number(carObj.acceptancePct || 0))).toFixed(0)}%`;
      }
      if (pvMeasured) {
        document.getElementById('inaCumTxt').textContent =
          `Dipakai: ${Number(ina.mah || 0).toFixed(1)} mAh · ${Number(ina.wh || 0).toFixed(2)} Wh · Panel Total: ${Number(pv.wh || 0).toFixed(2)} Wh · Drop voltase: ${ina.sagMv ?? 0} mV`;
      }

      // Compute plain-Indonesian 3-second health verdict
      const diffW = pvW - liveLoadW;
      if (no12v) {
        verdictTone = 'is-warn';
        verdictMsg = 'Aki 12V belum aktif (< 5 V) — pastikan kabel aki terpasang dan tombol LOAD menyala.';
      } else if (ina.stall) {
        verdictTone = 'is-err';
        verdictMsg = 'Arus motor terlalu tinggi — motor kemungkinan tertahan. Cek engsel dan penggerak panel.';
      } else if (effBattSt === 'CRITICAL' || (ina.bSave && !legacyFalseBSave)) {
        verdictTone = 'is-err';
        verdictMsg = `Isi aki 12V kritis (${soc}%, ${effBusV.toFixed(2)} V) — alat membatasi gerak motor agar aki awet.`;
      } else if (legacyFalseBSave) {
        verdictTone = 'is-warn';
        verdictMsg = `Aki aman/terisi (${effBusV.toFixed(2)} V · ${soc}%), namun jalur SCC LOAD+ turun ke ${liveBusV.toFixed(2)} V sehingga firmware lama menjeda servo. Klik Update OTA ke v0.8.1 untuk perbaikan permanen.`;
      } else if (effBattSt === 'LOW') {
        verdictTone = 'is-warn';
        verdictMsg = `Isi aki 12V mulai rendah (${soc}%, ${effBusV.toFixed(2)} V) — butuh pengisian dari panel surya (saat ini ${pvW.toFixed(1)} W).`;
      } else if (effIsChg || diffW > 0.08) {
        verdictTone = 'is-ok';
        verdictMsg = `Untung listrik (+${Math.max(0, diffW).toFixed(2)} W): Panel surya mencukupi pemakaian alat dan mengisi aki 12V (${soc}% · ${effBusV.toFixed(2)} V).`;
      } else {
        verdictTone = 'is-neutral';
        verdictMsg = `Kondisi normal: Alat memakai ${liveLoadW.toFixed(2)} W dari aki 12V (sisa ${soc}% · perkiraan tahan ${runFmt}).`;
      }
    }

    function renderChargeAcceptanceUi(car, no12v) {
      const gradeEl = document.getElementById('inaCarGradePill');
      const barEl = document.getElementById('inaCarBarFill');
      const progEl = document.getElementById('inaCarProgress');
      const pvBarEl = document.getElementById('inaCarPvBar');
      const storedBarEl = document.getElementById('inaCarStoredBar');
      if (no12v || !car || car.grade === 'OFFLINE') {
        setTxt('inaCarPctVal', '--%');
        setTxt('inaCarPvWhVal', '-- Wh');
        setTxt('inaCarStoredWhVal', '-- Wh');
        setTxt('inaCarDeltaVVal', '-- V');
        setTxt('inaCarVoltRangeVal', '-- → -- V');
        if (gradeEl) { gradeEl.textContent = 'OFFLINE'; gradeEl.className = 'car-grade-pill car-grade-idle'; }
        if (barEl) barEl.style.width = '0%';
        if (progEl) progEl.setAttribute('aria-valuenow', '0');
        if (pvBarEl) pvBarEl.style.width = '0%';
        if (storedBarEl) storedBarEl.style.width = '0%';
        return;
      }
      const pct = Math.max(0, Math.min(100, Number(car.acceptancePct || 0)));
      const gradeMap = {
        OPTIMAL:   ['BAGUS', 'car-grade-ok', 'linear-gradient(90deg, #34c759, #16a34a)'],
        FAIR:      ['SEDANG', 'car-grade-warn', 'linear-gradient(90deg, #f59e0b, #fbbf24)'],
        LOW:       ['RENDAH', 'car-grade-low', 'linear-gradient(90deg, #ef4444, #f87171)'],
        WAITING:   ['MENUNGGU', 'car-grade-idle', 'linear-gradient(90deg, #94a3b8, #cbd5e1)'],
        DISCHARGE: ['TERPAKAI', 'car-grade-low', 'linear-gradient(90deg, #ef4444, #f87171)'],
        IDLE:      ['SIAGA', 'car-grade-idle', 'linear-gradient(90deg, #94a3b8, #cbd5e1)']
      };
      const [gTxt, gCls, barBg] = gradeMap[car.grade] || gradeMap.IDLE;
      if (gradeEl) {
        gradeEl.textContent = gTxt;
        gradeEl.className = `car-grade-pill ${gCls}`;
      }
      setTxt('inaCarPctVal', `${pct.toFixed(1)}%`);
      if (barEl) {
        barEl.style.width = `${pct.toFixed(1)}%`;
        barEl.style.background = barBg;
      }
      if (progEl) progEl.setAttribute('aria-valuenow', String(Math.round(pct)));

      const pvWh = Math.max(0, Number(car.pvInWh || 0));
      const stWh = Math.max(0, Number(car.storedWh || 0));
      const maxWh = Math.max(0.001, pvWh, stWh);
      if (pvBarEl) pvBarEl.style.width = `${pvWh > 0 ? Math.max(4, (pvWh / maxWh) * 100).toFixed(1) : 0}%`;
      if (storedBarEl) {
        storedBarEl.style.width = `${stWh > 0 ? Math.max(4, (stWh / maxWh) * 100).toFixed(1) : 0}%`;
        storedBarEl.style.background = barBg;
      }
      const fmtWhShort = (w) => w < 0.1 ? `${(w * 1000).toFixed(0)} mWh` : `${w.toFixed(2)} Wh`;
      setTxt('inaCarPvWhVal', fmtWhShort(pvWh));
      setTxt('inaCarStoredWhVal', fmtWhShort(stWh));

      const dv = Number(car.deltaV || 0);
      const dvMv = Math.round(dv * 1000);
      setTxt('inaCarDeltaVVal', `${dv >= 0 ? '+' : ''}${dv.toFixed(3)} V (${dv >= 0 ? '+' : ''}${dvMv} mV)`);
      setTxt('inaCarVoltRangeVal', `${Number(car.startV || 0).toFixed(2)} → ${Number(car.currentV || 0).toFixed(2)} V`);
    }

    // Panel Surya & Arah Matahari inside #inaPowerCard (using unified pre-smoothed PV state)
    const pv = pvSmoothed;
    const pvMeasured = !!(pv && pv.ok);
    const livePvW = pvMeasured ? Number(pv.w || 0) : Number(pv?.w ?? ina?.sunW ?? 0);
    const pvTagEl = document.getElementById('pvSourceTag');
    if (pvTagEl) {
      if (pvMeasured) {
        pvTagEl.textContent = `Sensor Panel Surya & Aki 12V Aktif`;
        pvTagEl.className = 'pv-src-meta mono pv-src-measured';
      } else {
        pvTagEl.textContent = `Panel Surya: Perkiraan Cahaya · Aki 12V: Sensor Aktif`;
        pvTagEl.className = 'pv-src-meta mono pv-src-est';
      }
    }
    if (pvMeasured) {
      setTxt('pvVolt', `${Number(pv.busV || 0).toFixed(2)} V`);
      setTxt('pvMaSub', `${pv.ma ?? 0} mA · Puncak ${pv.peakMa ?? 0} mA`);
      setTxt('pvPowerW', `${livePvW.toFixed(2)} W`);
      setTxt('pvEnergySub', `Hari ini: ${Number(pv.tWh || 0).toFixed(2)} Wh · Puncak ${Number(pv.peakW || 0).toFixed(2)} W`);
    } else {
      const estWh = Number(pv?.tWh ?? ina?.sunWh ?? 0);
      setTxt('pvVolt', '-- V');
      setTxt('pvMaSub', 'Perkiraan dari sensor cahaya');
      setTxt('pvPowerW', `~${livePvW.toFixed(1)} W`);
      setTxt('pvEnergySub', `Hari ini: ~${estWh.toFixed(2)} Wh · Perkiraan`);
    }
    const cosEff = Number(d.astro?.eff ?? 100);
    const aoiDeg = Number(d.astro?.aoi ?? 0);
    setTxt('pvCosEff', `${cosEff.toFixed(1)}% tepat`);
    setTxt('pvTrackSub', `Meleset ${aoiDeg.toFixed(1)}°`);

    const loadTWh = Number(ina?.tWh || 0);
    const activeSunWh = pvMeasured ? Number(pv?.tWh || 0) : Number(pv?.tWh ?? ina?.sunWh ?? 0);
    const netWh = (pv && typeof pv.netWh === 'number') ? pv.netWh : (activeSunWh - loadTWh);
    const netEl = document.getElementById('pvNetWh');
    if (netEl) {
      const prefix = netWh >= 0 ? '+' : '';
      netEl.textContent = `${prefix}${netWh.toFixed(2)} Wh`;
      netEl.className = `ina-v2-val mono ${netWh >= 0 ? 'pv-net-pos' : 'pv-net-neg'}`;
    }
    setTxt('pvNetSub', `Dipakai ${loadTWh.toFixed(2)} Wh · ${Number(ina?.mwhMv || 0).toFixed(1)} mWh/gerak`);

    if (d.ups) {
      const u = upsSmoothed || d.ups;
      const upsM = (window.SolarEnergyMath && typeof window.SolarEnergyMath.computeUpsMetrics === 'function')
        ? window.SolarEnergyMath.computeUpsMetrics(u)
        : null;
      const uPct = upsM ? upsM.pct : Math.max(0, Math.min(100, u.pct ?? 100));
      const upsHw = upsM ? upsM.hw : !!(u.hw || u.est === false);
      const batV = upsM ? upsM.batV : Number(u.batV || 0);
      const isChg = upsM ? upsM.chg : !!u.chg;
      liveUpsPctTxt = upsHw && batV > 0
        ? `${uPct}% (${batV.toFixed(2)}V${isChg ? ' · Cas' : ''})`
        : `${uPct}%${isChg ? ' · Cas' : ''}`;
      setTxt('upsPctBig', `${uPct}%`);
      const uSrcTag = document.getElementById('upsSourceTag');
      if (uSrcTag) {
        if (upsHw && batV > 0) {
          uSrcTag.textContent = `${batV.toFixed(2)}V`;
          uSrcTag.className = 'eff-mini-tag measured';
        } else {
          uSrcTag.textContent = 'Perkiraan';
          uSrcTag.className = 'eff-mini-tag';
        }
      }
      const uModePill = document.getElementById('upsModePill');
      if (uModePill && upsM) {
        uModePill.className = `status-pill ${upsM.pillCls} ups-mode-pill`;
        setTxt('upsModeText', upsM.pillLabel);
      }
      const uBar = document.getElementById('upsBarFill');
      if (uBar) {
        uBar.style.width = `${uPct}%`;
        uBar.style.background = isChg
          ? 'linear-gradient(90deg,#0a84ff,#30d158)'
          : (uPct < 25 ? '#ff3b30' : (uPct < 50 ? '#ff9f0a' : 'linear-gradient(90deg,#34c759,#30d158)'));
      }
      setTxt('upsMaVal', upsHw && batV > 0 ? `${batV.toFixed(2)} V · ~${u.ma ?? 145} mA` : `~${u.ma ?? 145} mA`);
      setTxt('upsRemHVal', isChg ? (uPct >= 100 ? 'Penuh (USB)' : `Cas ~${(upsM?.estChgRemH ?? 0).toFixed(1)} jam`) : `~${Number(u.remH || 0).toFixed(1)} jam`);
      setTxt('upsNeedVal', `+${u.needPct ?? (100 - uPct)}%`);
      setTxt('upsUsedTxt', `${u.usedMah ?? 0} / ${u.capMah ?? 4400} mAh`);
      setTxt('upsLastFullVal', `Penuh: ${upsM ? upsM.lastFull : (u.lastFull || '--')}`);
      if (upsM) {
        setTxt('upsStateDetailVal', isChg
          ? (uPct >= 100 ? 'Penuh · USB Siaga' : `Sedang Cas · +${upsM.chgW.toFixed(2)} W`)
          : `Dipakai (Discharge) · ${upsM.useW.toFixed(2)} W`);
        setTxt('upsLastChgVal', `Cas: ${upsM.lastChg}`);
        setTxt('upsDailyUsedVal', `${upsM.todayUsedMah.toFixed(1)} mAh · ${upsM.todayUsedWh.toFixed(2)} Wh`);
        setTxt('upsChgMinVal', `${upsM.chgMin.toFixed(0)} mnt · penuh ~${upsM.estChgRemH.toFixed(1)} jam`);
        setTxt('upsUsageRatesVal', `${upsM.usePerHourWh.toFixed(2)} / ${upsM.usePerDayWh.toFixed(1)} / ${upsM.usePerWeekWh.toFixed(0)} Wh`);
        setTxt('upsChgRatesVal', `${upsM.todayChgWh.toFixed(2)} Wh · butuh ~${upsM.chgNeedPerDayWh.toFixed(1)} Wh/hr`);
      }
      pushUpsPowerSample(uPct, liveLoadW);
      const accBody = document.getElementById('inaDetailsBody');
      if (activeViewName === 'live' && accBody && !accBody.hidden) drawUpsPowerChart();
    }

    // Update 3-second verdict, Watt Meter Aktual LCDs, live delta, accordion preview, layman guide, and area chart from ONE smoothedStatus
    lastSmoothedStatus = smoothedStatus;
    updateInaVerdictBanner(verdictTone, verdictMsg);
    renderWattMeterDisplays(smoothedStatus);
    updateInaChartLiveDelta(livePvW, liveLoadW, !!(ina && ina.ok));
    const akiPctLabel = liveNo12v ? '--%' : `${liveSoc}%`;
    setTxt('inaDetailsPreview', `Aki 12V ${akiPctLabel} · Serap Cas ${liveCarPctTxt} · Baterai 5V ${liveUpsPctTxt}`);
    updateInaLaymanGuide(smoothedStatus);
    pushInaPowerTrendSample({
      ts: Date.now(),
      pvW: Number(livePvW.toFixed(2)),
      loadW: Number(liveLoadW.toFixed(2)),
      busV: liveNo12v ? null : Number(liveEffV.toFixed(2)),
      soc: liveSoc,
      pvMeasured
    });
    if (activeViewName === 'live') scheduleInaAreaChartDraw();
  }
  lastSmoothedStatus = smoothedStatus;
  const elPubMov = document.getElementById('pubMoves');
  if (elPubMov) {
    elPubMov.textContent = `${d.servo?.moves || 0} kali`;
    const sub = document.getElementById('pubPwmSub');
    if (sub) sub.textContent = d.servo?.locked ? 'Motor dikunci' : (d.servo?.pwm ? `Aktif · ${d.servo?.pwmS || 0} dtk` : `Siaga · ${d.servo?.pwmS || 0} dtk`);
  }
  const elPubTrk = document.getElementById('pubTrack');
  if (elPubTrk) {
    elPubTrk.textContent = `${d.stats?.trackS || 0} dtk`;
    const sub = document.getElementById('pubSatSub');
    if (sub) sub.textContent = `Diam ${d.stats?.holdS || 0} dtk · Redup ${d.stats?.satS || 0} dtk`;
  }
  document.getElementById('lastRxLabel').textContent = d.lastRxAgoMs !== null ? `RX: ${d.lastRxAgoMs} ms lalu` : 'RX: --';
  document.getElementById('tbRaw1').textContent = d.ldr1.raw;
  document.getElementById('tbRaw2').textContent = d.ldr2.raw;
  document.getElementById('tbMv1').textContent = `${d.ldr1.mv} mV`;
  document.getElementById('tbMv2').textContent = `${d.ldr2.mv} mV`;
  document.getElementById('tbPct1').textContent = `${d.ldr1.pct}%`;
  document.getElementById('tbPct2').textContent = `${d.ldr2.pct}%`;
  document.getElementById('tbMinMax1').textContent = `${d.ldr1.min} / ${d.ldr1.max}`;
  document.getElementById('tbMinMax2').textContent = `${d.ldr2.min} / ${d.ldr2.max}`;
  document.getElementById('tbSd1').textContent = d.ldr1.sd;
  document.getElementById('tbSd2').textContent = d.ldr2.sd;
  if (d.cal) {
    document.getElementById('tbCal1').textContent = `${d.cal.dark1} .. ${d.cal.bright1}`;
    document.getElementById('tbCal2').textContent = `${d.cal.dark2} .. ${d.cal.bright2}`;
  }
  if (d.sessionStats && d.sessionStats.totalCycles > 0) {
    document.getElementById('tbSess1').textContent = `${d.sessionStats.ldr1MinRaw} .. ${d.sessionStats.ldr1MaxRaw}`;
    document.getElementById('tbSess2').textContent = `${d.sessionStats.ldr2MinRaw} .. ${d.sessionStats.ldr2MaxRaw}`;
  }
  document.getElementById('tbHealth1').textContent = d.ldr1.health;
  document.getElementById('tbHealth2').textContent = d.ldr2.health;
  document.getElementById('metaI2c').textContent = `I2C Bersama (Pin 21/22): RTC 0x68${d.eeprom ? ' + EEPROM' : ''} + INA #1 (0x40) + INA #2 (0x41) · Cadangan Pin 25/26 · Error ${d.i2cErr || 0}`;
  document.getElementById('brownoutTxt').textContent = `Drop Listrik ${d.brownoutCount || 0}x · Macet ${d.wdtCount || 0}x · Crash ${d.panicCount || 0}x (Mulai: ${d.resetReason || '--'})`;

  if (d.checklist) renderChecklist(d.checklist);

  const chartPvW = (smoothedStatus.pv && smoothedStatus.pv.ok)
    ? Number(smoothedStatus.pv.w || 0)
    : Number(smoothedStatus.pv?.w ?? smoothedStatus.ina?.sunW ?? 0);
  const chartCosEff = Number(d.astro?.eff ?? 100);
  chartPts.push({
    ts: Date.now(),
    p1: d.ldr1.pct, p2: d.ldr2.pct,
    r1: d.ldr1.raw, r2: d.ldr2.raw,
    mv1: d.ldr1.mv, mv2: d.ldr2.mv,
    pvW: Number(chartPvW.toFixed(2)),
    pvOk: !!(d.pv && d.pv.ok),
    cosEff: Number(chartCosEff.toFixed(1)),
    aoi: Number(d.astro?.aoi ?? 0),
    deg: srv.deg,
    tempC: d.tempC,
    rssi: d.wifi?.ok ? d.wifi.rssi : 0
  });
  if (chartPts.length > MAX_PTS) {
    chartPts.shift();
    if (activeChartRange === 'live' && tlPinnedIdx !== null) {
      tlPinnedIdx = Math.max(0, tlPinnedIdx - 1);
      renderChartInspector();
    }
  }
  if (activeViewName === 'live') {
    scheduleChartDraw();
  } else {
    chartDirty = true;
  }
  recordClientEnergySample(smoothedStatus);
  if (window.SolarRig3D) window.SolarRig3D.updateFromStatus(smoothedStatus);
}

function renderLogs() {
  const box = document.getElementById('logBox');
  if (!box) return;
  if (activeViewName !== 'debug') {
    logsDirty = true;
    return;
  }
  logsDirty = false;
  const maxLvl = parseInt(document.getElementById('lvlFilter').value, 10);
  const query = (document.getElementById('logSearch').value || '').toLowerCase();
  const frag = document.createDocumentFragment();
  let shown = 0;
  for (const item of allLogs) {
    if (item.lvl > maxLvl) continue;
    if (query && !item.txt.toLowerCase().includes(query)) continue;
    const div = document.createElement('div');
    div.className = `log-line lvl-${item.lvl}`;
    div.textContent = isAdmin
      ? item.txt
      : item.txt.replace(/(wss?:\/\/)?[a-z0-9.-]*emqxsl\.com(:\d+)?(\/\S*)?/gi, '[cloud-broker]');
    frag.appendChild(div);
    shown++;
  }
  box.replaceChildren(frag);
  document.getElementById('logCountLabel').textContent = String(shown);
  box.scrollTop = box.scrollHeight;
}

let pollStatusInFlight = false;
let pollLogsInFlight = false;
let energyFetchInFlight = false;

async function fetchWithTimeout(url, opts = {}, timeoutMs = 4000) {
  if (typeof AbortController === 'undefined') return fetch(url, opts);
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(tid);
  }
}

async function pollStatus() {
  if (!IS_LOCAL || webSerialActive || mqttConnected || pollStatusInFlight) return;
  pollStatusInFlight = true;
  try {
    const r = await fetchWithTimeout(API_BASE + '/api/status', { cache: 'no-store' }, 3500);
    if (!r.ok) throw new Error();
    const data = await r.json();
    if (!localServerOnline) {
      localServerOnline = true;
      pushEvent('INFO', 'CONN', 'Live server (localhost) terhubung kembali');
    }
    lastRenderedStatus = data;
    wsLastTrim = (data.servo && typeof data.servo.trim === 'number') ? data.servo.trim : 0;
    renderStatus(data);
  } catch {
    setPill('connPill', 'connText', 'st-err', 'SERVER OFFLINE');
    if (localServerOnline) {
      localServerOnline = false;
      pushEvent('ERROR', 'CONN', 'Live server (localhost) OFFLINE / tidak merespons');
    }
  } finally {
    pollStatusInFlight = false;
  }
}

async function pollLogs() {
  if (!IS_LOCAL || webSerialActive || mqttConnected || paused || pollLogsInFlight) return;
  pollLogsInFlight = true;
  try {
    const r = await fetchWithTimeout(API_BASE + '/api/logs?since=' + lastLogId, { cache: 'no-store' }, 3500);
    if (!r.ok) return;
    const d = await r.json();
    if (d.logs && d.logs.length > 0) {
      for (const item of d.logs) {
        if (item.id > lastLogId) lastLogId = item.id;
        allLogs.push(item);
        if (typeof otaHandleLogLine === 'function' && item.txt) otaHandleLogLine(item.txt);
      }
      while (allLogs.length > 300) allLogs.shift();
      renderLogs();
    }
  } catch {} finally {
    pollLogsInFlight = false;
  }
}

function handleDirectTelem(j, transportLabel) {
  wsPacketCount++;
  lastTelemRxAt = Date.now();
  if (!espCurrentlyOnline) {
    espCurrentlyOnline = true;
    mqttDeviceOnline = (transportLabel === 'MQTT');
    pushEvent('INFO', 'CONN', `ESP32 ONLINE via ${transportLabel} (${j.fw || '--'})`);
  }
  if (typeof onOtaTelemetry === 'function') onOtaTelemetry(j);
  const srv = j.srv || {};
  if (typeof srv.trim === 'number') wsLastTrim = srv.trim;
  const faults = Array.isArray(j.faults) ? j.faults : [];

  // Record fault transitions & electricity flow anomalies into timestamped Event Log
  const nextFaultSet = new Set(faults);
  for (const f of faults) {
    if (!prevDirectFaults.has(f)) {
      const isPower = f.includes('BROWNOUT') || f.includes('SAG') || f.includes('EMI');
      const isErr = f.includes('BROWNOUT') || f.includes('WIRING') || f.includes('WRONG') || f.includes('NO_RESPONSE') || f.includes('SAG');
      pushEvent(isErr ? 'ERROR' : 'WARN', isPower ? 'PWR' : 'FAULT', `Fault aktif: ${f}`);
    }
  }
  for (const old of prevDirectFaults) {
    if (!nextFaultSet.has(old)) pushEvent('INFO', 'FAULT', `Fault pulih: ${old}`);
  }
  prevDirectFaults = nextFaultSet;

  if (typeof j.bo === 'number') {
    if (prevDirectBo !== null && j.bo > prevDirectBo) {
      pushEvent('ERROR', 'PWR', `BROWNOUT RESET baru terdeteksi! Total=${j.bo}x (Boot #${j.boot ?? '?'})`);
    }
    prevDirectBo = j.bo;
  }
  if (j.pwr) {
    if ((j.pwr.sagMv || 0) >= 40 && j.pwr.sagMv > prevDirectSagPeak) {
      prevDirectSagPeak = j.pwr.sagMv;
      pushEvent('ERROR', 'PWR', `Tegangan 3.3V drop -${j.pwr.sagMv} mV (base ${j.pwr.baseMv} mV -> min ${j.pwr.minMv} mV)`);
    }
    if ((j.pwr.emiSd || 0) >= 35 && j.pwr.emiSd > prevDirectEmiPeak) {
      prevDirectEmiPeak = j.pwr.emiSd;
      pushEvent('WARN', 'PWR', `Noise EMI / ground bounce +${j.pwr.emiSd} SD saat servo aktif`);
    }
  }
  if (j.sun) {
    const sunOk = !!j.sun.ok;
    const sunRsn = j.sun.rsn || '';
    if (prevDirectSunOk !== null && sunOk !== prevDirectSunOk) {
      if (sunOk) {
        pushEvent('INFO', 'SUN', `Cahaya/Matahari terdeteksi! LDR1=${j.l1?.pct ?? 0}% (${j.sun.lx1 ?? 0} lx, exc=${j.sun.e1 ?? 0}) · LDR2=${j.l2?.pct ?? 0}% (${j.sun.lx2 ?? 0} lx, exc=${j.sun.e2 ?? 0})`);
      } else {
        pushEvent('INFO', 'SUN', `Cahaya hilang / gelap (HOLD · raw ${j.l1?.raw ?? 0}/${j.l2?.raw ?? 0})`);
      }
    }
    if (sunRsn === 'BOTH_SATURATED_EQUAL' && prevDirectSunRsn !== 'BOTH_SATURATED_EQUAL') {
      pushEvent('WARN', 'SUN', `Kedua LDR mentok cahaya sama kuat (raw ${j.l1?.raw ?? 0}/${j.l2?.raw ?? 0}) — pasang sekat pemisah LDR`);
    }
    prevDirectSunOk = sunOk;
    prevDirectSunRsn = sunRsn;
  }

  const rssiTxt = (j.wifi && j.wifi.ok) ? ` · ${j.wifi.rssi}dBm` : '';
  const d = {
    sourceMode: 'live',
    hardwareConnected: true,
    espOnline: true,
    serialPort: `${transportLabel}${rssiTxt}`,
    firmwareVersion: j.fw || '--',
    uptimeMs: j.up || 0,
    resetReason: j.rst || '--',
    bootCount: j.boot ?? null,
    wdtCount: j.wdt ?? 0,
    panicCount: j.panic ?? 0,
    freeHeap: j.heap || 0,
    minHeap: j.minHeap || 0,
    maxAlloc: j.maxAlloc || 0,
    tempC: (typeof j.tempC === 'number') ? j.tempC : null,
    loopMs: (typeof j.loopMs === 'number') ? j.loopMs : null,
    i2cErr: j.i2cErr || 0,
    eeprom: !!j.eeprom,
    pwr: j.pwr || null,
    stats: j.stats || null,
    lastCmd: j.lastCmd || '-',
    wifi: j.wifi || null,
    mqtt: j.mqtt || null,
    packetCount: wsPacketCount,
    packetRateHz: srv.mov ? 2 : 1,
    lastRxAgoMs: 0,
    brownoutCount: (typeof j.bo === 'number') ? j.bo : (faults.includes('BROWNOUT_RESET') ? 1 : 0),
    ldr1: {
      raw: j.l1?.raw ?? 0, mv: j.l1?.mv ?? 0, pct: j.l1?.pct ?? 0,
      min: j.l1?.min ?? 0, max: j.l1?.max ?? 0, sd: j.l1?.sd ?? 0,
      health: j.l1?.h || 'OK', bih: j.l1?.bih ?? true
    },
    ldr2: {
      raw: j.l2?.raw ?? 0, mv: j.l2?.mv ?? 0, pct: j.l2?.pct ?? 0,
      min: j.l2?.min ?? 0, max: j.l2?.max ?? 0, sd: j.l2?.sd ?? 0,
      health: j.l2?.h || 'OK', bih: j.l2?.bih ?? true
    },
    cal: j.cal ? {
      dark1: j.cal.d1, bright1: j.cal.b1,
      dark2: j.cal.d2, bright2: j.cal.b2,
      calibrated: !!j.cal.ok
    } : null,
    decision: j.dec || 'HOLD',
    delta: j.delta || 0,
    light: j.light || null,
    sun: j.sun || null,
    park: j.park || null,
    clk: j.clk || null,
    astro: j.astro || null,
    ina: j.ina || null,
    pv: j.pv || null,
    ups: j.ups || null,
    rtc: {
      time: j.rtc?.t || '--',
      present: !!j.rtc?.p,
      running: !!j.rtc?.r,
      plausible: !!j.rtc?.ok
    },
    servo: {
      mode: srv.mode || 'AUTO',
      deg: srv.deg ?? 90,
      target: srv.target ?? 90,
      trim: srv.trim ?? 0,
      min: srv.min ?? 15,
      max: srv.max ?? 165,
      ctr: srv.ctr ?? Math.round(((srv.min ?? 15) + (srv.max ?? 165)) / 2),
      phys: srv.phys ?? (srv.deg ?? 90),
      us: srv.us ?? 1500,
      pwmS: srv.pwmS ?? 0,
      moves: srv.moves ?? 0,
      dirChg: srv.dirChg ?? 0,
      invert: !!srv.inv,
      moving: !!srv.mov,
      pwm: !!srv.pwm,
      atLimit: !!srv.lim,
      locked: !!srv.lock,
      softStart: !!srv.soft,
      free: !!srv.free,
      freeSupported: typeof srv.free === 'boolean'
    },
    faults,
    checklist: [
      {
        title: '1. Koneksi & Firmware ESP32',
        status: (j.wifi?.ok && j.mqtt?.ok) ? 'ok' : (transportLabel === 'WEB SERIAL' ? 'ok' : 'warn'),
        badge: j.fw || '--',
        detail: j.wifi?.ok
          ? `WiFi "${j.wifi.ssid}" (${j.wifi.rssi} dBm) · MQTT ${j.mqtt?.ok ? 'terhubung' : 'terputus'} · Boot #${j.boot ?? '?'}`
          : `Terhubung via ${transportLabel}`
      },
      {
        title: '2. Daya & Stabilitas (Anti-Brownout)',
        status: faults.includes('BROWNOUT_RESET') ? 'err' : ((j.bo || 0) > 0 ? 'warn' : 'ok'),
        badge: faults.includes('BROWNOUT_RESET') ? 'BROWNOUT' : `${j.bo || 0}x Total`,
        detail: faults.includes('BROWNOUT_RESET')
          ? 'Reset terakhir karena tegangan drop! Pakai power 5V 2A / DC 9-12V di board ekspansi.'
          : `Reset terakhir: ${j.rst || '--'} · Free Heap: ${Math.round((j.heap || 0) / 1024)} KB`
      },
      {
        title: '3. Sensor LDR 1 (GPIO34 · Timur)',
        status: j.l1?.h === 'CHECK WIRING' ? 'err' : (j.l1?.h === 'OK' ? 'ok' : 'warn'),
        badge: j.l1?.h || '--',
        detail: `Raw ${j.l1?.raw ?? 0} · ${j.l1?.mv ?? 0} mV · ${j.l1?.pct ?? 0}% · SD ${j.l1?.sd ?? 0}`
      },
      {
        title: '4. Sensor LDR 2 (GPIO35 · Barat)',
        status: j.l2?.h === 'CHECK WIRING' ? 'err' : (j.l2?.h === 'OK' ? 'ok' : 'warn'),
        badge: j.l2?.h || '--',
        detail: `Raw ${j.l2?.raw ?? 0} · ${j.l2?.mv ?? 0} mV · ${j.l2?.pct ?? 0}% · SD ${j.l2?.sd ?? 0}`
      },
      {
        title: '5. Kalibrasi NVS & Polaritas',
        status: j.cal?.ok ? 'ok' : 'warn',
        badge: j.cal?.ok ? 'TERKALIBRASI' : 'BELUM',
        detail: j.cal
          ? `LDR1 (${j.cal.d1}..${j.cal.b1}) · LDR2 (${j.cal.d2}..${j.cal.b2})`
          : 'Jalankan Tes Terpandu atau Gelap 0% & Terang 100%.'
      },
      {
        title: '6. RTC DS1307 (I2C 0x68)',
        status: (j.rtc?.p && j.rtc?.r && j.rtc?.ok) ? 'ok' : 'err',
        badge: (j.rtc?.p && j.rtc?.r && j.rtc?.ok) ? 'VALID' : 'CEK RTC',
        detail: `Waktu: ${j.rtc?.t || '--'} · Running: ${j.rtc?.r ? 'Ya' : 'Tidak'}`
      },
      {
        title: '7. Servo MG996R (GPIO18 · ~6.5V via XL4015 #1)',
        status: (faults.includes('WRONG_DIRECTION_SUSPECTED') || faults.includes('SERVO_NO_RESPONSE') || srv.lock) ? 'err' : (srv.lim ? 'warn' : 'ok'),
        badge: srv.lock ? 'SAFE-LOCK' : (faults.includes('SERVO_NO_RESPONSE') ? 'NO RESPONSE' : `${srv.deg ?? 90}° (${srv.mode || 'AUTO'})`),
        detail: srv.lock
          ? (faults.includes('SERVO_STALL_PROTECT')
            ? 'Servo dikunci oleh STALL PROTECT (arus 12V tinggi > 1.5 dtk). Cek mekanik macet lalu klik AUTO / servo unlock.'
            : (faults.includes('BROWNOUT_RESET')
              ? 'PWM dimatikan otomatis pasca BROWNOUT untuk cegah boot-loop. Cek output ~6.5V XL4015 #1 & Common GND lalu klik AUTO / servo unlock.'
              : 'Servo dalam mode SAFE-LOCK (PWM OFF). Klik AUTO atau kirim "servo unlock" untuk membuka.'))
          : (faults.includes('SERVO_NO_RESPONSE')
            ? 'Servo MG996R tidak merespons saat AUTO! Cek kabel sinyal P18, output ~6.5V XL4015 #1, atau tuas macet.'
            : `Target ${srv.target ?? 90}° · Trim ${(srv.trim ?? 0) >= 0 ? '+' : ''}${srv.trim ?? 0}° · Fisik ${srv.phys ?? (srv.deg ?? 90)}° · Soft-start aktif`)
      }
    ],
    explain: faults.length === 0
      ? `Sistem normal (${transportLabel}${rssiTxt}). Boot #${j.boot ?? '?'} · Cmd terakhir: ${j.lastCmd || '-'}`
      : `Fault aktif: ${faults.join(', ')} · Boot #${j.boot ?? '?'} · Cmd: ${j.lastCmd || '-'}`
  };
  lastRenderedStatus = d;
  renderStatus(d);
}

// View Tabs
document.querySelectorAll('.nav-tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextView = btn.dataset.view || 'live';
    if (nextView === activeViewName) return;
    activeViewName = nextView;

    document.querySelectorAll('.nav-tab').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    btn.classList.add('active');
    const target = document.getElementById('view-' + nextView);
    if (target) target.classList.add('active');

    if (window.SolarRig3D) window.SolarRig3D.setActiveView(nextView);

    if (nextView === 'live') {
      chartDirty = false;
      scheduleChartDraw();
      scheduleInaAreaChartDraw();
      const accBody = document.getElementById('inaDetailsBody');
      if (accBody && !accBody.hidden) drawUpsPowerChart();
      if (lastRenderedStatus?.servo) {
        const srv = lastRenderedStatus.servo;
        const lightEst = estimateLightSource(lastRenderedStatus.ldr1?.pct || 0, lastRenderedStatus.ldr2?.pct || 0, srv.deg, srv.invert, lastRenderedStatus.light);
        drawServoGauge(srv.deg, srv.target, lightEst.deg);
      }
    } else if (nextView === 'energy') {
      renderEnergyAnalytics();
      fetchServerEnergy();
    } else if (nextView === 'debug' && logsDirty) {
      renderLogs();
    } else if (nextView === 'check' && checklistDirty && lastRenderedStatus?.checklist) {
      renderChecklist(lastRenderedStatus.checklist);
    }
  });
});

// Servo Controls (Admin-only guard)
function isDirectTransport() { return webSerialActive || mqttConnected; }

function postServo(payload) {
  if (!isAdmin) {
    showMacToast('Login Admin terlebih dahulu untuk mengontrol penggerak.', 'warn');
    return false;
  }
  if (isDirectTransport()) {
    if (typeof payload.trimDelta === 'number') {
      wsLastTrim = Math.max(-45, Math.min(45, wsLastTrim + payload.trimDelta));
      sendSerialCmd('servo trim ' + wsLastTrim);
      return true;
    }
    if (typeof payload.nudge === 'number') {
      sendSerialCmd('servo nudge ' + Math.round(payload.nudge));
      return true;
    }
    if (typeof payload.deg === 'number') {
      sendSerialCmd('servo ' + Math.round(payload.deg));
      return true;
    }
    if (payload.mode) sendSerialCmd('servo ' + payload.mode);
    return true;
  }
  if (!IS_LOCAL) { showMacToast('Hubungkan Cloud (MQTT) atau USB dulu untuk mengontrol motor.', 'warn'); return false; }
  fetch(API_BASE + '/api/servo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  return true;
}

let lastServoBtnMs = 0;
document.querySelectorAll('button[data-srv]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const cmd = btn.dataset.srv;
    if (!cmd) return;
    const nowClick = Date.now();
    if (btn.dataset.mode && (nowClick - lastServoBtnMs) < 350) return;
    lastServoBtnMs = nowClick;
    const isTrackCmd = (cmd === 'auto' || cmd === 'clock' || cmd === 'hybrid');
    const wasLocked = !!(lastRenderedStatus?.servo?.locked);
    const wasBSave = !!(lastRenderedStatus?.ina?.bSave);

    if (servoModeRetryTimer) { clearTimeout(servoModeRetryTimer); servoModeRetryTimer = 0; }

    let dispatched = false;
    if (isTrackCmd && (wasLocked || wasBSave) && isDirectTransport() && isAdmin) {
      sendSerialCmd('servo unlock');
      setTimeout(() => { postServo({ mode: cmd }); }, 180);
      dispatched = true;
    } else {
      dispatched = postServo({ mode: cmd });
    }
    if (!dispatched) return;

    if (btn.dataset.mode) {
      const m = btn.dataset.mode.toUpperCase();
      window._pendingServoMode = { mode: m, until: Date.now() + 3500 };
      const sCls = (m === 'AUTO' || m === 'CLOCK' || m === 'HYBRID') ? 'st-ok' : 'st-warn';
      setPill('servoModePill', 'servoModeText', sCls, m);
      setTxt('servoPwmTxt', 'Menyinkronkan...');
      document.querySelectorAll('.mac-segmented .seg-btn[data-mode]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      if (isDirectTransport()) {
        servoModeRetryTimer = setTimeout(() => {
          servoModeRetryTimer = 0;
          if (window._pendingServoMode && window._pendingServoMode.mode === m && isDirectTransport()) {
            sendSerialCmd('servo ' + cmd);
          }
        }, 1800);
      }
    }

    const toastLabels = {
      auto: 'Mode Otomatis (ikut cahaya) diaktifkan',
      clock: 'Mode Ikut Jam Matahari diaktifkan',
      hybrid: 'Mode Gabungan (Jam + Cahaya) diaktifkan',
      manual: 'Mode Manual diaktifkan — geser slider untuk atur sudut',
      stop: 'Motor dihentikan & dikunci aman',
      center: 'Menggerakkan panel ke posisi tengah',
      setmin: 'Batas aman Timur berhasil disimpan',
      setmax: 'Batas aman Barat berhasil disimpan',
      park: 'Panel diarahkan ke posisi parkir malam',
      setpark: 'Sudut parkir malam berhasil disimpan',
      invert: 'Arah gerak motor dibalik',
      setcenter: 'Titik tengah panel berhasil disimpan',
      resettrim: 'Pergeseran sudut dikembalikan ke 0°',
      resetlim: 'Batas aman dikembalikan ke 15°–165°'
    };
    if (isTrackCmd && wasBSave) {
      showMacToast(`${toastLabels[cmd]} · Catatan: LOAD+ terbaca <11.8V (hemat aki), cek baut SCC atau flash firmware baru agar jalan normal.`, 'warn');
    } else {
      showMacToast(toastLabels[cmd] || 'Perintah motor dikirim', cmd === 'stop' ? 'warn' : 'ok');
    }
  });
});

document.querySelectorAll('button[data-trim]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const delta = Number(btn.dataset.trim);
    postServo({ trimDelta: delta });
    showMacToast(`Titik tengah digeser ${delta >= 0 ? '+' : ''}${delta}°`, 'ok');
  });
});

const btnSaveClock = document.getElementById('btnSaveClock');
if (btnSaveClock) {
  btnSaveClock.addEventListener('click', () => {
    if (!isAdmin) return;
    const start = (document.getElementById('clockStartInp')?.value || '06:00').trim();
    const end = (document.getElementById('clockEndInp')?.value || '18:00').trim();
    const bias = Number(document.getElementById('clockBiasInp')?.value || 15);
    const lat = Number(document.getElementById('geoLatInp')?.value ?? -6.20);
    const lon = Number(document.getElementById('geoLonInp')?.value ?? 106.82);
    const step = Number(document.getElementById('cosStepInp')?.value || 4);
    const tz = 7;
    if (isDirectTransport()) {
      sendSerialCmd(`clock ${start} ${end} ${bias}`);
      setTimeout(() => sendSerialCmd(`geo ${lat.toFixed(2)} ${lon.toFixed(2)} ${tz} ${step}`), 150);
    } else if (IS_LOCAL) {
      fetch(API_BASE + '/api/clock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start, end, bias, lat, lon, tz, step })
      });
    } else {
      showMacToast('Hubungkan USB atau MQTT dulu untuk menyimpan jadwal matahari.', 'warn');
      return;
    }
    const orig = btnSaveClock.textContent;
    btnSaveClock.textContent = 'Tersimpan!';
    showMacToast(`Jadwal matahari (${start}–${end}) tersimpan`, 'ok');
    setTimeout(() => { btnSaveClock.textContent = orig; }, 1400);
  });
}

const btnServoFree = document.getElementById('btnServoFreeMode');
if (btnServoFree) {
  btnServoFree.addEventListener('click', () => {
    if (!isAdmin) { showMacToast('Login Admin terlebih dahulu untuk mengubah Mode Bebas.', 'warn'); return; }
    const curFree = !!(window._pendingServoFree ? window._pendingServoFree.val : lastRenderedStatus?.servo?.free);
    const nextFree = !curFree;
    window._pendingServoFree = { val: nextFree, until: Date.now() + 3500, retried: false };
    btnServoFree.classList.toggle('is-active', nextFree);
    btnServoFree.setAttribute('aria-pressed', nextFree ? 'true' : 'false');
    btnServoFree.textContent = nextFree ? 'Mode Bebas: ON' : 'Mode Bebas: OFF';
    postServo({ mode: nextFree ? 'free on' : 'free off' });
    showMacToast(
      nextFree
        ? 'Mode Bebas AKTIF — Otomatis, Ikut Jam, Gabungan & Manual bergerak tanpa jeda/batasan!'
        : 'Mode Bebas DIMATIKAN — kembali ke aturan hemat aki & jadwal normal.',
      nextFree ? 'ok' : 'info'
    );
  });
}

document.querySelectorAll('button[data-nudge]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!isAdmin) { showMacToast('Login Admin terlebih dahulu untuk menggerakkan panel.', 'warn'); return; }
    const delta = Number(btn.dataset.nudge || 0);
    const srv = lastRenderedStatus?.servo || {};
    const sMin = Number(srv.min ?? 15);
    const sMax = Number(srv.max ?? 165);
    const curTarget = Number(srv.target ?? srv.deg ?? 90);
    const nextDeg = Math.max(sMin, Math.min(sMax, Math.round(curTarget + delta)));
    postServo({ nudge: nextDeg });
    const modeNow = String(srv.mode || 'AUTO').toUpperCase();
    document.getElementById('servoTargetTxt').textContent = `${nextDeg}°`;
    if (!sliderDragging && slider) slider.value = String(nextDeg);
    showMacToast(`Geser ${delta >= 0 ? '+' : ''}${delta}° → ${nextDeg}° (tetap di mode ${modeNow})`, 'ok');
  });
});

const slider = document.getElementById('servoSlider');
slider.addEventListener('input', () => {
  sliderDragging = true;
  document.getElementById('servoTargetTxt').textContent = `${slider.value}°`;
});
slider.addEventListener('change', () => {
  sliderDragging = false;
  const freeNow = !!(window._pendingServoFree ? window._pendingServoFree.val : lastRenderedStatus?.servo?.free);
  const targetDeg = Number(slider.value);
  if (freeNow && lastRenderedStatus?.servo?.mode && String(lastRenderedStatus.servo.mode).toUpperCase() !== 'MANUAL') {
    postServo({ nudge: targetDeg });
    showMacToast(`Geser bebas ke ${targetDeg}° di mode ${String(lastRenderedStatus.servo.mode).toUpperCase()}`, 'ok');
    return;
  }
  window._pendingServoMode = { mode: 'MANUAL', until: Date.now() + 2800 };
  setPill('servoModePill', 'servoModeText', 'st-warn', 'MANUAL');
  document.querySelectorAll('.mac-segmented .seg-btn[data-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === 'MANUAL');
  });
  postServo({ mode: 'manual', deg: targetDeg });
});

// Copy AI Debug Bundle
async function copyAiDebug(btn) {
  const orig = btn.textContent;
  try {
    const view = getMergedEnergyView();
    const curBucket = view.horizons[activeEnergyHorizon] || view.horizons['1h'] || {};
    const uiSnapshot = {
      activeHorizon: activeEnergyHorizon,
      activeChartMode: activeEnergyChartMode,
      calculatorMode: activeEffCalcMode,
      displayedPct: document.getElementById('effPctBig')?.textContent || '--',
      displayedHealth: document.getElementById('effHealthText')?.textContent || '--',
      displayedPv: document.getElementById('effPvVal')?.textContent || '--',
      displayedLoad: document.getElementById('effLoadVal')?.textContent || '--'
    };
    const clientEnergyReport = {
      ok: true,
      horizon: activeEnergyHorizon,
      instant: view.inst,
      horizons: view.horizons,
      rates: view.rates,
      rawSeries: getActiveRawRows().slice(0, 15)
    };
    const clientDiag = EM ? EM.buildEnergyDebugDiagnostics({
      status: lastRenderedStatus || {},
      energyReport: clientEnergyReport,
      horizon: activeEnergyHorizon,
      calcMode: activeEffCalcMode,
      manualInputs: getManualEffInputs()
    }) : null;
    if (clientDiag) {
      clientDiag.uiSnapshot = uiSnapshot;
      clientDiag.activeBucket = curBucket;
    }

    let bundle;
    if (isDirectTransport() || !IS_LOCAL) {
      bundle = {
        generatedAt: new Date().toISOString(),
        source: mqttConnected ? 'mqtt-wss' : 'web-serial',
        status: lastRenderedStatus,
        energyDiagnostics: clientDiag,
        events: eventLog.slice(-60),
        recentLogs: allLogs.slice(-60).map((x) => x.txt)
      };
    } else {
      bundle = await (await fetch(`${API_BASE}/api/debug-bundle?horizon=${encodeURIComponent(activeEnergyHorizon)}`, { cache: 'no-store' })).json();
      if (clientDiag) {
        if (!bundle.energyDiagnostics) {
          bundle.energyDiagnostics = clientDiag;
        } else {
          bundle.energyDiagnostics.calculatorMode = activeEffCalcMode;
          bundle.energyDiagnostics.manualInputs = activeEffCalcMode === 'manual' ? getManualEffInputs() : null;
          bundle.energyDiagnostics.uiSnapshot = uiSnapshot;
          if (activeEffCalcMode === 'manual') {
            bundle.energyDiagnostics.efficiencyComparison = clientDiag.efficiencyComparison;
          }
        }
      }
    }
    await navigator.clipboard.writeText('```json\n' + JSON.stringify(bundle, null, 2) + '\n```');
    btn.textContent = 'Tersalin!';
    showMacToast('Laporan diagnostik (JSON) tersalin ke clipboard', 'ok');
    setTimeout(() => { btn.textContent = orig; }, 1600);
  } catch {
    showMacToast('Gagal menyalin otomatis — izinkan akses clipboard di browser.', 'err');
  }
}
document.getElementById('btnCopyAi').addEventListener('click', (e) => copyAiDebug(e.target));
document.getElementById('btnCopyAi2').addEventListener('click', (e) => copyAiDebug(e.target));

// Calibration & Hardware Actions
document.querySelectorAll('button[data-cal]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const act = btn.dataset.cal;
    const calToast = {
      guide: 'Tes Terpandu dimulai — ikuti petunjuk di kotak Status & Diagnosis',
      dark: 'Patokan Gelap 0% berhasil disimpan',
      bright: 'Patokan Terang 100% berhasil disimpan',
      reset: 'Kalibrasi dikembalikan ke setelan awal',
      resetstats: 'Statistik sesi berhasil direset'
    };
    if (isDirectTransport()) {
      sendSerialCmd(act === 'resetstats' ? 'resetstats' : ('cal ' + act));
      showMacToast(calToast[act] || 'Perintah kalibrasi dikirim', 'ok');
      return;
    }
    if (!IS_LOCAL) { showMacToast('Hubungkan Cloud (MQTT) atau USB dulu untuk kalibrasi.', 'warn'); return; }
    fetch(API_BASE + '/api/cal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: act })
    });
    showMacToast(calToast[act] || 'Perintah kalibrasi dikirim', 'ok');
  });
});

// ==================== SUPERADMIN OTA MODAL & LIVE TELEMETRY ====================
const otaState = {
  active: false,
  startedAt: 0,
  lastProgressAt: 0,
  timerId: 0,
  sawDisconnect: false,
  prevFw: '',
  url: 'https://bnbcast.github.io/firmware-ldr/firmware.bin',
  lines: []
};
const OTA_STEP_ORDER = ['auth', 'send', 'prep', 'download', 'reboot', 'verify'];

function appendOtaLog(kind, msg) {
  const box = document.getElementById('otaLogBox');
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const stamp = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const tagMap = { step: 'STEP', ok: 'OK  ', warn: 'WARN', err: 'ERR ', info: 'INFO' };
  const textLine = `[${stamp}][${tagMap[kind] || 'INFO'}] ${msg}`;
  otaState.lines.push(textLine);
  if (otaState.lines.length > 150) otaState.lines.shift();
  if (box) {
    const div = document.createElement('div');
    div.className = `ota-log-line ${kind || 'info'}`;
    div.textContent = textLine;
    box.appendChild(div);
    while (box.children.length > 150) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }
}

function setOtaStepState(stepKey, status) {
  const el = document.querySelector(`#otaStepsList .ota-step[data-ota-step="${stepKey}"]`);
  if (!el) return;
  el.classList.remove('is-active', 'is-done', 'is-err');
  if (status === 'active') el.classList.add('is-active');
  else if (status === 'done') el.classList.add('is-done');
  else if (status === 'err') el.classList.add('is-err');
}

function advanceOtaStepsThrough(activeKey) {
  const idx = OTA_STEP_ORDER.indexOf(activeKey);
  if (idx < 0) return;
  OTA_STEP_ORDER.forEach((k, i) => {
    if (i < idx) setOtaStepState(k, 'done');
    else if (i === idx) setOtaStepState(k, 'active');
    else setOtaStepState(k, 'pending');
  });
}

function setOtaUiProgress(pct, statusText, mode = 'normal', curBytes = 0, totBytes = 0) {
  const safePct = Math.max(0, Math.min(100, Math.round(Number(pct || 0))));
  const fill = document.getElementById('otaBarFill');
  const track = document.getElementById('otaProgressTrack');
  const pctEl = document.getElementById('otaPctTxt');
  const stEl = document.getElementById('otaStatusTxt');
  const bytesEl = document.getElementById('otaBytesTxt');
  if (fill) {
    fill.style.width = `${safePct}%`;
    fill.classList.toggle('is-err', mode === 'err');
    fill.classList.toggle('is-done', mode === 'done');
  }
  if (track) track.setAttribute('aria-valuenow', String(safePct));
  if (pctEl) pctEl.textContent = `${safePct}%`;
  if (stEl && statusText) stEl.textContent = statusText;
  if (bytesEl && totBytes > 0) {
    bytesEl.textContent = `${(curBytes / 1024).toFixed(0)} / ${(totBytes / 1024).toFixed(0)} KB`;
  }
}

function stopOtaTimers() {
  otaState.active = false;
  if (otaState.timerId) {
    clearInterval(otaState.timerId);
    otaState.timerId = 0;
  }
  const btnStart = document.getElementById('btnOtaStart');
  if (btnStart) {
    btnStart.disabled = false;
    btnStart.textContent = 'Verifikasi & Mulai OTA';
  }
}

function resetOtaModalState() {
  stopOtaTimers();
  otaState.sawDisconnect = false;
  otaState.lines = [];
  const box = document.getElementById('otaLogBox');
  if (box) box.replaceChildren();
  const errEl = document.getElementById('otaAuthErr');
  if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
  const curFw = String(lastRenderedStatus?.firmwareVersion || lastRenderedStatus?.fw || '--');
  otaState.prevFw = curFw;
  setPill('otaVerBadge', 'otaVerBadgeTxt', espCurrentlyOnline ? 'st-ok' : 'st-warn', `FW: ${curFw}`);
  const warnBox = document.getElementById('otaLegacyWarn');
  if (warnBox) {
    const isLegacy = curFw !== '--' && /^0\.[0-7]\./.test(curFw);
    warnBox.hidden = !isLegacy;
    setTxt('otaLegacyFw', curFw);
    if (isLegacy) {
      appendOtaLog('warn', `Firmware terpasang (${curFw}) memakai partisi lama tanpa OTA. Perlu 1× flash USB dulu.`);
    }
  }
  OTA_STEP_ORDER.forEach((k) => setOtaStepState(k, 'pending'));
  setOtaUiProgress(0, 'Menunggu verifikasi sandi Superadmin', 'normal');
  setTxt('otaBytesTxt', '0 / -- KB');
  setTxt('otaElapsedTxt', '0 dtk');
  appendOtaLog('info', `Siap. Target ESP32 (${mqttDevId}) · Firmware sekarang: ${curFw}`);
}

function openOtaModal() {
  const modal = document.getElementById('otaModal');
  if (!modal) return;
  resetOtaModalState();
  modal.style.display = 'flex';
  const passInp = document.getElementById('otaSuperPassInp');
  if (passInp) {
    passInp.value = '';
    setTimeout(() => passInp.focus(), 40);
  }
}

function otaHandleLogLine(txt) {
  const raw = String(txt || '');
  if (!otaState.active && !raw.includes('[OTA_EVT]')) return;
  const evtPos = raw.indexOf('[OTA_EVT]');
  if (evtPos >= 0) {
    const jsonPart = raw.slice(evtPos + 9).trim();
    try {
      const ev = JSON.parse(jsonPart);
      otaState.lastProgressAt = Date.now();
      const stage = String(ev.stage || 'info');
      const pct = Number(ev.pct || 0);
      const cur = Number(ev.cur || 0);
      const tot = Number(ev.tot || 0);
      const msg = String(ev.msg || stage);
      if (stage === 'error') {
        const activeEl = document.querySelector('#otaStepsList .ota-step.is-active');
        setOtaStepState(activeEl?.dataset?.otaStep || 'download', 'err');
        setOtaUiProgress(pct, `OTA Gagal: ${msg}`, 'err', cur, tot);
        appendOtaLog('err', msg);
        pushEvent('ERROR', 'OTA', msg);
        stopOtaTimers();
        return;
      }
      if (stage === 'prep') {
        advanceOtaStepsThrough('prep');
        setOtaUiProgress(pct, msg, 'normal', cur, tot);
        appendOtaLog('step', msg);
      } else if (stage === 'connect' || stage === 'download') {
        advanceOtaStepsThrough('download');
        setOtaUiProgress(pct, msg, 'normal', cur, tot);
        appendOtaLog('step', tot > 0 ? `${msg} (${(cur / 1024).toFixed(0)}/${(tot / 1024).toFixed(0)} KB)` : msg);
      } else if (stage === 'reboot') {
        advanceOtaStepsThrough('reboot');
        setOtaUiProgress(pct, msg, 'normal', cur, tot);
        appendOtaLog('ok', msg);
      } else if (stage === 'verify') {
        OTA_STEP_ORDER.forEach((k) => setOtaStepState(k, 'done'));
        setOtaUiProgress(100, msg, 'done', cur, tot);
        appendOtaLog('ok', msg);
        stopOtaTimers();
      }
      return;
    } catch {}
  }
  if (raw.includes('[OTA')) {
    const clean = raw.replace(/^(\[[^\]]*\]\s*)+/, '').trim() || raw;
    const isErr = raw.includes('[ERROR]');
    const isWarn = raw.includes('[WARN');
    if (isErr) {
      otaState.lastProgressAt = Date.now();
      const activeEl = document.querySelector('#otaStepsList .ota-step.is-active');
      setOtaStepState(activeEl?.dataset?.otaStep || 'download', 'err');
      setOtaUiProgress(Number(document.getElementById('otaProgressTrack')?.getAttribute('aria-valuenow') || 0), clean, 'err');
      appendOtaLog('err', clean);
      pushEvent('ERROR', 'OTA', clean);
      stopOtaTimers();
    } else {
      appendOtaLog(isWarn ? 'warn' : 'info', clean);
    }
  }
}

function onOtaEspOffline(reason) {
  if (!otaState.active) return;
  otaState.sawDisconnect = true;
  otaState.lastProgressAt = Date.now();
  advanceOtaStepsThrough('reboot');
  setOtaUiProgress(92, 'ESP32 memutus koneksi & sedang restart ke partisi baru...', 'normal');
  appendOtaLog('step', `ESP32 offline (${reason}) — menunggu boot firmware baru...`);
}

function onOtaTelemetry(j) {
  if (!otaState.active) return;
  const elapsed = Date.now() - otaState.startedAt;
  const newFw = String(j?.fw || '--');
  const fwChanged = newFw !== '--' && otaState.prevFw && newFw !== otaState.prevFw;
  if (otaState.sawDisconnect || (elapsed > 12000 && fwChanged)) {
    OTA_STEP_ORDER.forEach((k) => setOtaStepState(k, 'done'));
    setOtaUiProgress(100, `Update OTA berhasil! Firmware aktif: ${newFw}`, 'done');
    setPill('otaVerBadge', 'otaVerBadgeTxt', 'st-ok', `FW: ${newFw}`);
    appendOtaLog('ok', `VERIFIKASI SUKSES — ESP32 online dengan firmware ${newFw} (boot #${j?.boot ?? '?'})`);
    pushEvent('INFO', 'OTA', `OTA sukses -> ${newFw}`);
    showMacToast(`Update OTA berhasil! ESP32 kini di ${newFw}`, 'ok');
    stopOtaTimers();
  }
}

async function runSuperadminOta() {
  if (otaState.active) return;
  if (!isDirectTransport() && !IS_LOCAL) {
    showMacToast('Hubungkan Cloud (MQTT) atau USB dulu untuk Update OTA.', 'warn');
    return;
  }
  const pass = String(document.getElementById('otaSuperPassInp')?.value || '');
  const otaUrl = String(document.getElementById('otaUrlInp')?.value || 'https://bnbcast.github.io/firmware-ldr/firmware.bin').trim();
  const errEl = document.getElementById('otaAuthErr');
  const btnStart = document.getElementById('btnOtaStart');
  if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
  if (!pass) {
    if (errEl) { errEl.textContent = 'Masukkan sandi rahasia Superadmin.'; errEl.style.display = 'block'; }
    return;
  }
  if (!/^https?:\/\/.+/.test(otaUrl)) {
    if (errEl) { errEl.textContent = 'URL firmware harus diawali https:// atau http://'; errEl.style.display = 'block'; }
    return;
  }

  otaState.active = true;
  otaState.startedAt = Date.now();
  otaState.lastProgressAt = Date.now();
  otaState.sawDisconnect = false;
  otaState.url = otaUrl;
  if (btnStart) {
    btnStart.disabled = true;
    btnStart.textContent = 'Memproses OTA...';
  }
  if (otaState.timerId) clearInterval(otaState.timerId);
  otaState.timerId = setInterval(() => {
    const sec = Math.floor((Date.now() - otaState.startedAt) / 1000);
    setTxt('otaElapsedTxt', `${sec} dtk`);
    if (otaState.active && (Date.now() - otaState.lastProgressAt) > 90000) {
      const msg = 'Timeout >90 dtk tanpa respons OTA. Pastikan ESP32 sudah memakai firmware v0.8.0+ (partisi min_spiffs) & WiFi stabil.';
      const activeEl = document.querySelector('#otaStepsList .ota-step.is-active');
      setOtaStepState(activeEl?.dataset?.otaStep || 'prep', 'err');
      setOtaUiProgress(0, 'Timeout OTA (>90 dtk)', 'err');
      appendOtaLog('err', msg);
      pushEvent('ERROR', 'OTA', msg);
      stopOtaTimers();
    }
  }, 500);

  advanceOtaStepsThrough('auth');
  setOtaUiProgress(8, 'Memverifikasi sandi rahasia Superadmin ke Cloudflare...', 'normal');
  appendOtaLog('step', 'Memverifikasi otorisasi Superadmin (/api/auth/superadmin)...');

  try {
    const authUrl = `${IS_LOCAL ? API_BASE : CF_API_BASE}/api/auth/superadmin`;
    const r = await fetch(authUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pass, dev: mqttDevId })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) {
      setOtaStepState('auth', 'err');
      const eMsg = d.error || 'Verifikasi Superadmin gagal.';
      if (errEl) { errEl.textContent = eMsg; errEl.style.display = 'block'; }
      setOtaUiProgress(0, eMsg, 'err');
      appendOtaLog('err', eMsg);
      pushEvent('WARN', 'OTA_AUTH', eMsg);
      stopOtaTimers();
      return;
    }
  } catch (e) {
    setOtaStepState('auth', 'err');
    const eMsg = 'Gagal menghubungi server verifikasi Superadmin.';
    if (errEl) { errEl.textContent = eMsg; errEl.style.display = 'block'; }
    setOtaUiProgress(0, eMsg, 'err');
    appendOtaLog('err', `${eMsg} (${e.message || e})`);
    stopOtaTimers();
    return;
  }

  document.getElementById('otaSuperPassInp').value = '';
  setOtaStepState('auth', 'done');
  appendOtaLog('ok', 'Sandi Superadmin terverifikasi!');
  pushEvent('INFO', 'OTA_AUTH', `Superadmin OTA dimulai (${otaUrl})`);

  advanceOtaStepsThrough('send');
  setOtaUiProgress(15, 'Mengirim perintah OTA ke ESP32...', 'normal');
  const otaCmd = otaUrl === 'https://bnbcast.github.io/firmware-ldr/firmware.bin' ? 'ota' : `ota ${otaUrl}`;
  appendOtaLog('step', `Mengirim perintah "${otaCmd}"...`);
  if (isDirectTransport()) {
    sendSerialCmd(otaCmd);
  } else {
    fetch(API_BASE + '/api/cmd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd: otaCmd })
    });
  }
  otaState.lastProgressAt = Date.now();
  advanceOtaStepsThrough('prep');
  setOtaUiProgress(18, 'Menunggu ESP32 mematikan servo & memulai unduhan...', 'normal');
  logAdminAction('OTA', `Superadmin trigger OTA: ${otaUrl}`);
}

document.getElementById('btnHeaderOta')?.addEventListener('click', openOtaModal);
document.getElementById('btnOtaStart')?.addEventListener('click', runSuperadminOta);
document.getElementById('otaSuperPassInp')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') runSuperadminOta();
});
document.getElementById('btnOtaClose')?.addEventListener('click', () => {
  if (otaState.active && !window.confirm('Proses OTA masih dipantau. Tutup jendela (update di ESP32 tetap berjalan)?')) return;
  const modal = document.getElementById('otaModal');
  if (modal) modal.style.display = 'none';
});
document.getElementById('btnOtaCopyLog')?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(otaState.lines.join('\n') || 'Belum ada log OTA.');
    showMacToast('Log OTA disalin ke clipboard', 'ok');
  } catch {
    showMacToast('Gagal menyalin log OTA', 'warn');
  }
});
document.getElementById('btnOtaClearLog')?.addEventListener('click', () => {
  otaState.lines = [];
  const box = document.getElementById('otaLogBox');
  if (box) box.replaceChildren();
});
document.getElementById('btnHeaderFlash').addEventListener('click', () => {
  if (!IS_LOCAL) { connectWebSerial(); return; }
  fetch(API_BASE + '/api/pio/flash', { method: 'POST' });
  showMacToast('Proses upload firmware ESP32 dimulai — pantau di tab Serial & Log', 'info');
});
document.getElementById('btnSelfTest').addEventListener('click', () => {
  if (isDirectTransport()) { sendSerialCmd('selftest'); showMacToast('Tes Mandiri 8 Titik dijalankan', 'info'); return; }
  if (!IS_LOCAL) { showMacToast('Hubungkan Cloud (MQTT) atau USB dulu untuk Tes Mandiri.', 'warn'); return; }
  fetch(API_BASE + '/api/selftest', { method: 'POST' });
  showMacToast('Tes Mandiri 8 Titik dijalankan', 'info');
});
document.getElementById('btnReconnect').addEventListener('click', () => {
  if (!IS_LOCAL) { connectWebSerial(); return; }
  fetch(API_BASE + '/api/pio/reconnect', { method: 'POST' });
  showMacToast('Mencoba menyambung ulang kabel USB ESP32...', 'info');
});
function resolveCsvRangeForContext(explicitRange) {
  if (explicitRange) return explicitRange;
  const energyView = document.getElementById('view-energy');
  if (energyView && energyView.classList.contains('active')) {
    return (activeEnergyHorizon === '1s' || activeEnergyHorizon === '1m') ? 'live' : activeEnergyHorizon;
  }
  return activeChartRange || '7d';
}
function buildCsvDownloadUrl(section = 'all', range = '7d') {
  const sec = section || 'all';
  const r = range || '7d';
  if (!IS_LOCAL) {
    return `${CF_API_BASE}/api/history.csv?dev=${encodeURIComponent(mqttDevId)}&range=${encodeURIComponent(r)}&section=${encodeURIComponent(sec)}`;
  }
  return `${API_BASE}/api/export.csv?range=${encodeURIComponent(r)}&section=${encodeURIComponent(sec)}`;
}
async function triggerCsvFileDownload(url, filenameHint) {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filenameHint || 'solartracker.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
  } catch (err) {
    showMacToast(`Gagal mengunduh CSV (${err.message || 'jaringan'}).`, 'err');
  }
}
async function downloadFeatureCsv(section = 'all', explicitRange = null) {
  const r = resolveCsvRangeForContext(explicitRange);
  const sec = section || 'all';
  showMacToast(`Mengunduh CSV ${sec.toUpperCase()} (${r === '30d' ? '1 Bulan' : r})...`, 'ok');
  await triggerCsvFileDownload(buildCsvDownloadUrl(sec, r), `solartracker-${mqttDevId}-${sec}-${r}.csv`);
}
document.querySelectorAll('[data-csv-section]').forEach((btn) => {
  btn.addEventListener('click', () => {
    downloadFeatureCsv(btn.dataset.csvSection || 'all', btn.dataset.csvRange || null);
  });
});
const btnCsvEl = document.getElementById('btnCsv');
if (btnCsvEl) {
  btnCsvEl.addEventListener('click', () => {
    const sec = document.getElementById('csvSectionSelect')?.value || 'all';
    const r = document.getElementById('csvRangeSelect')?.value || '7d';
    downloadFeatureCsv(sec, r);
  });
}
const btnCsvBundle = document.getElementById('btnCsvBundle');
if (btnCsvBundle) {
  btnCsvBundle.addEventListener('click', async () => {
    const r = document.getElementById('csvRangeSelect')?.value || '30d';
    const sections = ['all', 'monitor', 'energy', 'servo', 'ups'];
    showMacToast(`Mengunduh 5 file CSV (${r === '30d' ? '1 Bulan' : r})...`, 'ok');
    for (const sec of sections) {
      await triggerCsvFileDownload(buildCsvDownloadUrl(sec, r), `solartracker-${mqttDevId}-${sec}-${r}.csv`);
      await new Promise((res) => setTimeout(res, 320));
    }
  });
}
const btnInaThesisCsv = document.getElementById('btnInaThesisCsv');
if (btnInaThesisCsv) {
  btnInaThesisCsv.addEventListener('click', () => downloadFeatureCsv('energy'));
}
document.getElementById('btnJsonl').addEventListener('click', () => {
  if (!IS_LOCAL) { showMacToast('Unduh catatan lengkap (.jsonl) hanya tersedia saat server lokal aktif.', 'warn'); return; }
  showMacToast('Mengunduh catatan sesi lengkap...', 'ok');
  window.location = API_BASE + '/api/export.jsonl';
});

document.getElementById('btnRtc').addEventListener('click', () => {
  const now = new Date();
  if (isDirectTransport()) {
    const pad = (n) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    sendSerialCmd('settime ' + ts);
    showMacToast(`Jam alat disamakan ke ${ts} WIB`, 'ok');
    return;
  }
  if (!IS_LOCAL) { showMacToast('Hubungkan Cloud (MQTT) atau USB dulu untuk menyamakan jam.', 'warn'); return; }
  const utcEpoch = Math.floor(now.getTime() / 1000);
  const localEpoch = Math.floor((now.getTime() - now.getTimezoneOffset() * 60000) / 1000);
  fetch(API_BASE + '/api/rtc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ epoch: localEpoch, utcEpoch })
  });
  showMacToast('Jam alat berhasil disamakan dengan waktu komputer (WIB)', 'ok');
});

document.getElementById('presetSelect').addEventListener('change', (e) => {
  if (!IS_LOCAL) return;
  fetch(API_BASE + '/api/sim/preset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preset: e.target.value })
  });
});

function auditAdminCmd(cmd) {
  const tok = localStorage.getItem(ADMIN_TOKEN_KEY);
  if (!tok || IS_LOCAL) return;
  fetch(`${CF_API_BASE}/api/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: JSON.stringify({ dev: mqttDevId, category: 'CMD', detail: cmd })
  }).catch(() => {});
}

function sendSerialCmd(cmd) {
  if (!cmd || !isAdmin) return;
  if (mqttConnected && mqttClient) {
    mqttClient.publish(`solartracker/${mqttDevId}/cmd`, cmd, { qos: 1 });
    pushClientLog(2, `[MQTT TX] ${cmd}`);
    auditAdminCmd(cmd);
    return;
  }
  if (webSerialActive && serialWriter) { serialWriter.write(new TextEncoder().encode(cmd + '\n')); return; }
  if (!IS_LOCAL) return;
  fetch(API_BASE + '/api/serial/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cmd })
  });
}

function pushClientLog(lvl, txt) {
  allLogs.push({ id: ++lastLogId, lvl, txt });
  while (allLogs.length > 300) allLogs.shift();
  if (!paused) renderLogs();
  if (typeof otaHandleLogLine === 'function') otaHandleLogLine(txt);
  if ((lvl <= 1 || String(txt).includes('[SUN ]') || String(txt).includes('[PARK]') || String(txt).includes('[CLK ]') || String(txt).includes('[OTA ]')) && !String(txt).includes('[MQTT STATUS]')) {
    const tagMatch = String(txt).match(/\[(PWR|EMI|SRVO|SUN|PARK|CLK|WIFI|MQTT|RTC|I2C|LDR[12]|BOOT|HIST|CONN|OTA)\s*\]/);
    const cat = tagMatch ? tagMatch[1].trim() : (String(txt).includes('BROWNOUT') ? 'PWR' : 'SYS');
    const clean = String(txt).replace(/^(\[[^\]]*\]\s*)+/, '').trim() || String(txt);
    pushEvent(lvl === 0 ? 'ERROR' : (lvl === 1 ? 'WARN' : 'INFO'), cat, clean);
  }
}
document.getElementById('btnSendSerial').addEventListener('click', () => {
  const inp = document.getElementById('serialCmdInput');
  sendSerialCmd(inp.value.trim());
  inp.value = '';
});
document.getElementById('serialCmdInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { sendSerialCmd(e.target.value.trim()); e.target.value = ''; }
});
document.querySelectorAll('button[data-quickcmd]').forEach((btn) => {
  btn.addEventListener('click', () => sendSerialCmd(btn.dataset.quickcmd));
});
const btnPingRtt = document.getElementById('btnPingRtt');
if (btnPingRtt) {
  btnPingRtt.addEventListener('click', () => {
    btnPingRtt.textContent = 'Ping...';
    sendSerialCmd('ping ' + Date.now());
  });
}
const upsPowerHistory = [];
let lastUpsSampleAt = 0;
function pushUpsPowerSample(upsPct, pwrW) {
  const now = Date.now();
  if (upsPowerHistory.length > 0 && (now - lastUpsSampleAt) < 1000) return;
  lastUpsSampleAt = now;
  upsPowerHistory.push({ ups: upsPct, w: pwrW });
  if (upsPowerHistory.length > 90) upsPowerHistory.shift();
}

function drawUpsPowerChart() {
  const c = document.getElementById('upsPowerChart');
  if (!c) return;
  const ctx = c.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const wCss = Math.max(160, Math.floor(c.clientWidth || 300));
  const hCss = 54;
  if (c.width !== wCss * dpr || c.height !== hCss * dpr) {
    c.width = wCss * dpr;
    c.height = hCss * dpr;
  }
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, wCss, hCss);

  const topPad = 16;
  const botPad = 5;
  const plotH = Math.max(12, hCss - topPad - botPad);

  // Subtle horizontal grid (0%, 50%, 100%) below legend
  ctx.strokeStyle = 'rgba(60, 60, 67, 0.08)';
  ctx.lineWidth = 1;
  [topPad, topPad + plotH / 2, hCss - botPad].forEach((y) => {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(wCss, y); ctx.stroke();
  });

  if (upsPowerHistory.length < 2) {
    ctx.fillStyle = '#86868b';
    ctx.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText('Mengumpulkan sampel live...', 6, topPad + plotH / 2 + 3);
    ctx.restore();
    return;
  }

  const n = upsPowerHistory.length;
  const xAt = (i) => (i / Math.max(1, n - 1)) * (wCss - 6) + 3;
  const yUps = (pct) => (hCss - botPad) - (Math.max(0, Math.min(100, pct)) / 100) * plotH;
  const maxW = Math.max(5, ...upsPowerHistory.map((p) => p.w));
  const yW = (val) => (hCss - botPad) - (Math.max(0, Math.min(maxW, val)) / maxW) * plotH;

  // Area fill under UPS % curve
  const grad = ctx.createLinearGradient(0, topPad, 0, hCss - botPad);
  grad.addColorStop(0, 'rgba(52, 199, 89, 0.24)');
  grad.addColorStop(1, 'rgba(52, 199, 89, 0.02)');
  ctx.beginPath();
  ctx.moveTo(xAt(0), hCss - botPad);
  upsPowerHistory.forEach((p, i) => ctx.lineTo(xAt(i), yUps(p.ups)));
  ctx.lineTo(xAt(n - 1), hCss - botPad);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();

  // UPS % line (green)
  ctx.beginPath();
  upsPowerHistory.forEach((p, i) => {
    const x = xAt(i), y = yUps(p.ups);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#34c759';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 12V Power W line (amber)
  ctx.beginPath();
  upsPowerHistory.forEach((p, i) => {
    const x = xAt(i), y = yW(p.w);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#ff9f0a';
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // Mini inline legend cleanly above the plot area
  ctx.font = '600 9px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillStyle = '#1d8f3b';
  ctx.fillText('● UPS %', 4, 10);
  ctx.fillStyle = '#c96f00';
  ctx.fillText(`● Daya 12V (maks ${maxW.toFixed(1)}W)`, 52, 10);
  ctx.restore();
}

const btnUpsFull = document.getElementById('btnUpsFull');
let upsFullArmUntil = 0;
if (btnUpsFull) {
  btnUpsFull.addEventListener('click', () => {
    if (!isAdmin) return;
    const now = Date.now();
    if (now > upsFullArmUntil) {
      upsFullArmUntil = now + 5000;
      showMacToast('Klik sekali lagi dalam 5 detik untuk menandai baterai 5V penuh 100%.', 'warn');
      return;
    }
    upsFullArmUntil = 0;
    sendSerialCmd('ups full');
    showMacToast('Baterai cadangan 5V ditandai penuh 100%', 'ok');
  });
}

document.getElementById('lvlFilter').addEventListener('change', renderLogs);
document.getElementById('logSearch').addEventListener('input', renderLogs);
document.getElementById('pauseBtn').addEventListener('click', (e) => { paused = !paused; e.target.textContent = paused ? 'Lanjut' : 'Jeda'; });
document.getElementById('clearLogBtn').addEventListener('click', () => { allLogs.length = 0; renderLogs(); showMacToast('Catatan layar dibersihkan', 'info'); });
const clearEventsBtn = document.getElementById('clearEventsBtn');
if (clearEventsBtn) {
  clearEventsBtn.addEventListener('click', () => { eventLog.length = 0; renderEventLog(); showMacToast('Daftar kejadian dibersihkan', 'info'); });
}
const btnResetEnergy = document.getElementById('btnResetEnergy');
if (btnResetEnergy) {
  btnResetEnergy.addEventListener('click', () => {
    if (!isAdmin) return;
    sendSerialCmd('energy reset');
    showMacToast('Hitungan listrik harian direset ke 0 Wh', 'ok');
  });
}
const toggleEventsBtn = document.getElementById('toggleEventsBtn');
if (toggleEventsBtn) {
  toggleEventsBtn.addEventListener('click', () => { showAllEvents = !showAllEvents; renderEventLog(); });
}

async function connectWebSerial() {
  if (!('serial' in navigator)) { showMacToast('Gunakan browser Chrome atau Edge untuk koneksi USB langsung.', 'warn'); return; }
  try {
    serialPort = await navigator.serial.requestPort();
    await serialPort.open({ baudRate: 115200 });
    webSerialActive = true;
    wsPacketCount = 0;
    serialWriter = serialPort.writable.getWriter();
    setPill('connPill', 'connText', 'st-ok', 'WEB SERIAL');
    const decoder = new TextDecoderStream();
    serialPort.readable.pipeTo(decoder.writable).catch(() => {});
    const reader = decoder.readable.getReader();
    let buf = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const rawLine of lines) {
          const l = rawLine.trim();
          if (!l) continue;
          const telemIdx = l.indexOf('[TELEM] {');
          if (telemIdx !== -1) {
            try { handleDirectTelem(JSON.parse(l.slice(telemIdx + 8)), 'WEB SERIAL'); } catch {}
            continue;
          }
          pushClientLog(l.includes('[ERROR]') ? 0 : (l.includes('[WARN') ? 1 : 2), l);
        }
      }
    } finally {
      try { reader.releaseLock(); } catch {}
      try { serialWriter?.releaseLock(); } catch {}
      serialWriter = null;
    }
    webSerialActive = false;
    markEspOffline('Koneksi Web Serial USB terputus');
  } catch (err) {
    console.warn('Web Serial:', err);
    try { serialWriter?.releaseLock(); } catch {}
    serialWriter = null;
    if (webSerialActive) {
      webSerialActive = false;
      markEspOffline('Koneksi Web Serial USB terputus');
    } else if (!IS_LOCAL) {
      setPill('connPill', 'connText', 'st-warn', 'KLIK MQTT / USB');
    }
  }
}

document.getElementById('btnWebSerial').addEventListener('click', connectWebSerial);

// ==================== MQTT WSS CLOUD CLIENT (Auto-Connect Default) ====================
const MQTT_LS_KEY = 'st_mqtt_cfg_v2';
const DEFAULT_MQTT_CFG = {
  url: 'wss://u99bd9a9.ala.asia-southeast1.emqxsl.com:8084/mqtt',
  user: 'solartracker',
  pass: 'bbpvp',
  dev: 'rig1'
};

function normalizeBrokerUrl(raw) {
  let u = String(raw || '').trim();
  if (!u) return DEFAULT_MQTT_CFG.url;
  u = u.replace(/^https?:\/\//i, 'wss://');
  if (!/^wss?:\/\//i.test(u)) u = 'wss://' + u;
  if (!/:\d+/.test(u.replace(/^wss?:\/\//i, ''))) {
    u = u.replace(/\/+$/, '') + ':8084/mqtt';
  }
  return u;
}

function loadMqttConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(MQTT_LS_KEY) || 'null');
    if (saved && saved.url) return { ...DEFAULT_MQTT_CFG, ...saved, url: normalizeBrokerUrl(saved.url) };
  } catch {}
  return { ...DEFAULT_MQTT_CFG };
}

function saveMqttConfig(cfg) {
  localStorage.setItem(MQTT_LS_KEY, JSON.stringify(cfg));
}

function disconnectMqtt() {
  if (mqttClient) { try { mqttClient.end(true); } catch {} mqttClient = null; }
  mqttConnected = false;
  mqttDeviceOnline = false;
  setPill('mqttModalPill', 'mqttModalStatus', 'st-neutral', 'Terputus');
  if (!IS_LOCAL && !webSerialActive) setPill('connPill', 'connText', 'st-warn', 'KLIK MQTT / USB');
}

function connectMqtt(cfg) {
  if (typeof window.mqtt === 'undefined') { showMacToast('Modul koneksi Cloud (MQTT) belum termuat. Periksa koneksi internet.', 'err'); return; }
  if (!cfg || !cfg.url) return;
  disconnectMqtt();
  mqttDevId = (cfg.dev || 'rig1').trim() || 'rig1';
  setPill('mqttModalPill', 'mqttModalStatus', 'st-warn', 'Menghubungkan...');
  setPill('connPill', 'connText', 'st-warn', 'MQTT CONNECT...');

  const brokerUrl = normalizeBrokerUrl(cfg.url);
  mqttClient = window.mqtt.connect(brokerUrl, {
    username: cfg.user || undefined,
    password: cfg.pass || undefined,
    clean: true,
    keepalive: 20,
    resubscribe: true,
    reconnectPeriod: 4000,
    connectTimeout: 10000
  });

  mqttClient.on('connect', () => {
    mqttConnected = true;
    mqttConnectedAt = Date.now();
    lastTelemRxAt = 0;
    espCurrentlyOnline = false;
    mqttDeviceOnline = false;
    wsPacketCount = 0;
    setPill('mqttModalPill', 'mqttModalStatus', 'st-ok', 'Terhubung');
    setPill('connPill', 'connText', 'st-warn', 'MQTT · CEK ESP32...');
    mqttClient.subscribe([
      `solartracker/${mqttDevId}/status`,
      `solartracker/${mqttDevId}/telem`,
      `solartracker/${mqttDevId}/log`
    ], { qos: 0 });
    pushClientLog(2, `[MQTT] Terhubung ke ${cfg.url} (device: ${mqttDevId}) · verifikasi sinyal live ESP32`);
  });

  mqttClient.on('reconnect', () => {
    espCurrentlyOnline = false;
    mqttDeviceOnline = false;
    setPill('mqttModalPill', 'mqttModalStatus', 'st-warn', 'Menghubungkan ulang...');
    setPill('connPill', 'connText', 'st-warn', 'MQTT RECONNECT...');
  });

  mqttClient.on('message', (topic, payload, packet) => {
    const txt = payload.toString();
    const isRetained = !!(packet && packet.retain);
    const evalFn = window.SolarEnergyMath && window.SolarEnergyMath.evaluateMqttConnMessage;
    const decision = evalFn
      ? evalFn({ topic, payload: txt, retain: isRetained, hasFreshTelem: lastTelemRxAt > 0 })
      : null;

    if (topic.endsWith('/status')) {
      const action = decision ? decision.action : (txt.trim() === 'online' ? (isRetained && lastTelemRxAt === 0 ? 'verify' : 'online') : 'offline');
      if (action === 'online') {
        mqttDeviceOnline = true;
        espCurrentlyOnline = true;
        setPill('connPill', 'connText', 'st-ok', `MQTT ONLINE (${mqttDevId})`);
        pushEvent('INFO', 'CONN', `ESP32 ONLINE (MQTT status: online · ${mqttDevId})`);
      } else if (action === 'verify') {
        // Retained "online" from broker may be stale when ESP32 lost power abruptly;
        // keep amber verifying state until a fresh non-retained /telem packet arrives.
        mqttDeviceOnline = false;
        espCurrentlyOnline = false;
        setPill('connPill', 'connText', 'st-warn', 'MQTT · CEK ESP32...');
      } else {
        markEspOffline(decision ? decision.reason : `Status MQTT LWT = "${txt.trim() || 'offline'}"`);
      }
      pushClientLog(action === 'online' ? 2 : 1, `[MQTT STATUS${isRetained ? ' RETAINED' : ''}] ESP32 ${txt.trim().toUpperCase()}`);
    } else if (topic.endsWith('/telem')) {
      const action = decision ? decision.action : (isRetained ? 'ignore_retained_telem' : 'live_telem');
      if (action === 'ignore_retained_telem') {
        pushClientLog(1, '[MQTT TELEM RETAINED] Diabaikan — menunggu paket live ESP32');
        return;
      }
      try { handleDirectTelem(JSON.parse(txt), 'MQTT'); } catch {}
    } else if (topic.endsWith('/log')) {
      if (isRetained) return;
      const m = txt.match(/\[PONG\]\s+(\d+)/);
      if (m) {
        const rtt = Date.now() - Number(m[1]);
        const btn = document.getElementById('btnPingRtt');
        if (btn && rtt >= 0 && rtt < 30000) btn.textContent = `Ping: ${rtt} ms`;
      }
      pushClientLog(txt.includes('[ERROR]') ? 0 : (txt.includes('[WARN') ? 1 : 2), txt);
    }
  });

  mqttClient.on('error', (err) => {
    setPill('mqttModalPill', 'mqttModalStatus', 'st-err', 'Error: ' + (err.message || 'auth/url'));
    pushClientLog(0, `[MQTT ERROR] ${err.message || err}`);
  });

  mqttClient.on('close', () => {
    mqttConnected = false;
    mqttDeviceOnline = false;
    espCurrentlyOnline = false;
    setPill('connPill', 'connText', 'st-err', 'ESP32 OFFLINE');
    pushEvent('WARN', 'CONN', 'Koneksi broker MQTT terputus, mencoba reconnect...');
  });
}

// Offline staleness watchdog for MQTT & Web Serial direct transports
setInterval(() => {
  const now = Date.now();
  if (mqttConnected) {
    if (lastTelemRxAt > 0 && (now - lastTelemRxAt) > ESP_OFFLINE_TIMEOUT_MS) {
      if (espCurrentlyOnline || mqttDeviceOnline) {
        markEspOffline(`Tidak ada telemetri MQTT > ${ESP_OFFLINE_TIMEOUT_MS / 1000} dtk`);
      } else {
        const rx = document.getElementById('lastRxLabel');
        if (rx) rx.textContent = `RX: ${Math.round((now - lastTelemRxAt) / 1000)} dtk lalu (OFFLINE)`;
      }
    } else if (lastTelemRxAt === 0 && mqttConnectedAt > 0 && (now - mqttConnectedAt) > ESP_INITIAL_VERIFY_TIMEOUT_MS) {
      if (espCurrentlyOnline || document.getElementById('connText')?.textContent !== 'ESP32 OFFLINE') {
        markEspOffline(`ESP32 tidak merespons dalam ${(ESP_INITIAL_VERIFY_TIMEOUT_MS / 1000).toFixed(1)} dtk`);
      }
    }
  } else if (webSerialActive && lastTelemRxAt > 0 && (now - lastTelemRxAt) > ESP_OFFLINE_TIMEOUT_MS) {
    if (espCurrentlyOnline) {
      markEspOffline(`Tidak ada data Web Serial > ${ESP_OFFLINE_TIMEOUT_MS / 1000} dtk`);
    }
  }
}, 500);

// ==================== ADMIN AUTH (Cloudflare Workers) & HISTORY (D1) ====================
function setAdminRole(flag) {
  isAdmin = !!flag;
  document.body.classList.toggle('role-admin', isAdmin);
  document.body.classList.toggle('role-public', !isAdmin);
  const dbgLbl = document.getElementById('debugTabLabel');
  if (dbgLbl) dbgLbl.textContent = isAdmin ? '3. Serial & Diagnostik' : '3. Serial & Log';
  const btn = document.getElementById('btnAdminAuth');
  if (btn) {
    btn.textContent = isAdmin ? 'Admin · Keluar' : 'Login Admin';
    btn.className = isAdmin ? 'btn btn-primary' : 'btn btn-secondary';
  }
  renderLogs();
}

async function verifySavedAdminToken() {
  if (IS_LOCAL) { setAdminRole(true); return; }
  const tok = localStorage.getItem(ADMIN_TOKEN_KEY);
  if (!tok) { setAdminRole(false); return; }
  try {
    const r = await fetch(`${CF_API_BASE}/api/auth/verify`, {
      headers: { Authorization: `Bearer ${tok}` },
      cache: 'no-store'
    });
    if (r.ok) setAdminRole(true);
    else { localStorage.removeItem(ADMIN_TOKEN_KEY); setAdminRole(false); }
  } catch {
    setAdminRole(false);
  }
}

async function loadCloudflareHistory(range) {
  const titleEl = document.getElementById('chartTitleLbl');
  const pktEl = document.getElementById('pktChip');
  const rangeNames = { '1h': '1 JAM', '24h': '24 JAM', '7d': '7 HARI', '30d': '1 BULAN' };
  if (titleEl) titleEl.textContent = `GRAFIK CAHAYA · ${rangeNames[range] || range}`;
  if (pktEl) pktEl.textContent = 'Memuat...';
  const q = `dev=${encodeURIComponent(mqttDevId)}&range=${encodeURIComponent(range)}`;
  let loaded = null;
  if (IS_LOCAL) {
    try {
      const rLoc = await fetch(`${API_BASE}/api/history?${q}`, { cache: 'no-store' });
      if (rLoc.ok) loaded = await rLoc.json();
    } catch {}
  }
  if (!loaded || (IS_LOCAL && (!Array.isArray(loaded.points) || loaded.points.length === 0) && navigator.onLine)) {
    try {
      const rCf = await fetch(`${CF_API_BASE}/api/history?${q}`, { cache: 'no-store' });
      if (rCf.ok) {
        const cfData = await rCf.json();
        if (!loaded || (Array.isArray(cfData.points) && cfData.points.length > 0)) loaded = cfData;
      }
    } catch {}
  }
  if (loaded && loaded.ok) {
    historyPts = Array.isArray(loaded.points) ? loaded.points : [];
    const s = loaded.summary || {};
    historySummaryTxt = `${loaded.total || 0} data · ${s.maxTemp || 0}°C`;
    if (pktEl) pktEl.textContent = historySummaryTxt;
    drawChart();
  } else {
    historyPts = [];
    historySummaryTxt = 'Gagal muat';
    if (pktEl) pktEl.textContent = historySummaryTxt;
    drawChart();
  }
}

document.querySelectorAll('.chart-series-btn[data-series]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.series;
    if (!key || !(key in chartOverlays)) return;
    chartOverlays[key] = !chartOverlays[key];
    btn.classList.toggle('active', chartOverlays[key]);
    const noteEl = document.getElementById('chartAxisNote');
    if (noteEl) {
      const hasLeft = chartOverlays.ldr1 || chartOverlays.ldr2 || chartOverlays.cosEff;
      const parts = [];
      if (hasLeft) parts.push('Kiri: %');
      if (chartOverlays.pvW) parts.push('Kanan: W');
      noteEl.textContent = parts.join(' · ') || 'Semua seri tersembunyi';
    }
    drawChart();
  });
});

document.querySelectorAll('.range-btn[data-range]').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.range-btn[data-range]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    activeChartRange = btn.dataset.range || 'live';
    tlZoom = 1;
    tlPan = 1;
    tlHoverX = null;
    tlPinnedIdx = null;
    renderChartInspector();
    clampTimeline();
    const titleEl = document.getElementById('chartTitleLbl');
    if (activeChartRange === 'live') {
      if (titleEl) titleEl.textContent = 'GRAFIK CAHAYA · LIVE';
      drawChart();
    } else {
      loadCloudflareHistory(activeChartRange);
    }
  });
});

// Interactive Timeline Controls (Mouse Wheel Zoom, Drag Pan, Touch Pinch-Zoom & Scrub)
const chartCanvas = document.getElementById('chart');
function canvasXFromClient(clientX) {
  const rect = chartCanvas.getBoundingClientRect();
  return clientX - rect.left;
}

if (chartCanvas) {
  window.addEventListener('resize', () => {
    drawChart();
    if (lastRenderedStatus?.servo) drawServoGauge(lastRenderedStatus.servo.deg, lastRenderedStatus.servo.target);
  });
  // Mouse wheel zoom centered on cursor
  chartCanvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.25 : 0.8;
    const prevZoom = tlZoom;
    tlZoom *= factor;
    clampTimeline();
    if (tlZoom !== prevZoom && tlZoom > 1) {
      const rect = chartCanvas.getBoundingClientRect();
      const cx = canvasXFromClient(e.clientX);
      const rPad = chartOverlays.pvW ? 44 : 12;
      const frac = Math.max(0, Math.min(1, (cx - 40) / Math.max(1, rect.width - 40 - rPad)));
      tlPan = Math.max(0, Math.min(1, tlPan + (frac - 0.5) * (1 - prevZoom / tlZoom)));
      clampTimeline();
    }
    drawChart();
  }, { passive: false });

  // Mouse drag pan & click-to-pin inspector
  chartCanvas.addEventListener('mousedown', (e) => {
    tlDragging = true;
    tlDragMoved = false;
    tlDragStartX = e.clientX;
    tlDragStartPan = tlPan;
  });
  window.addEventListener('mousemove', (e) => {
    if (tlDragging) {
      const rect = chartCanvas.getBoundingClientRect();
      if (Math.abs(e.clientX - tlDragStartX) > 4) tlDragMoved = true;
      const dxFrac = (e.clientX - tlDragStartX) / Math.max(1, rect.width);
      if (tlZoom > 1) {
        tlPan = tlDragStartPan - dxFrac / (tlZoom - 1) * tlZoom;
        clampTimeline();
      }
      tlHoverX = e.clientX - rect.left;
      scheduleChartDraw();
    }
  });
  window.addEventListener('mouseup', (e) => {
    if (tlDragging && !tlDragMoved) {
      const allPts = getActiveChartPts();
      if (allPts.length >= 2) {
        const rect = chartCanvas.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const rPad = chartOverlays.pvW ? 44 : 12;
        const plotW = Math.max(1, rect.width - 40 - rPad);
        const visCount = Math.max(2, Math.round(allPts.length / tlZoom));
        const maxStart = Math.max(0, allPts.length - visCount);
        const startIdx = Math.round(tlPan * maxStart);
        const endIdx = Math.min(allPts.length - 1, startIdx + visCount - 1);
        const ratio = Math.max(0, Math.min(1, (cx - 40) / plotW));
        tlPinnedIdx = Math.max(startIdx, Math.min(endIdx, Math.round(startIdx + ratio * Math.max(1, endIdx - startIdx))));
        renderChartInspector();
        scheduleChartDraw();
      }
    }
    tlDragging = false;
  });

  const btnInspClose = document.getElementById('btnInspClose');
  if (btnInspClose) {
    btnInspClose.addEventListener('click', () => {
      tlPinnedIdx = null;
      renderChartInspector();
      scheduleChartDraw();
    });
  }

  chartCanvas.addEventListener('mousemove', (e) => {
    if (!tlDragging) {
      tlHoverX = canvasXFromClient(e.clientX);
      scheduleChartDraw();
    }
  });
  chartCanvas.addEventListener('mouseleave', () => {
    if (!tlDragging) { tlHoverX = null; scheduleChartDraw(); }
  });
  chartCanvas.addEventListener('dblclick', () => {
    tlZoom = 1; tlPan = 1; clampTimeline(); scheduleChartDraw();
  });

  // Touch: 1-finger pan/scrub, 2-finger pinch-zoom
  chartCanvas.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      tlPinchDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      tlPinchStartZoom = tlZoom;
      tlDragging = false;
    } else if (e.touches.length === 1) {
      tlDragging = true;
      tlDragStartX = e.touches[0].clientX;
      tlDragStartPan = tlPan;
      tlHoverX = canvasXFromClient(e.touches[0].clientX);
      scheduleChartDraw();
    }
  }, { passive: true });

  chartCanvas.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && tlPinchDist > 0) {
      e.preventDefault();
      const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      tlZoom = tlPinchStartZoom * (d / tlPinchDist);
      clampTimeline();
      scheduleChartDraw();
    } else if (e.touches.length === 1 && tlDragging) {
      e.preventDefault();
      const rect = chartCanvas.getBoundingClientRect();
      const dxFrac = (e.touches[0].clientX - tlDragStartX) / Math.max(1, rect.width);
      if (tlZoom > 1) {
        tlPan = tlDragStartPan - dxFrac / (tlZoom - 1) * tlZoom;
        clampTimeline();
      }
      tlHoverX = e.touches[0].clientX - rect.left;
      scheduleChartDraw();
    }
  }, { passive: false });

  chartCanvas.addEventListener('touchend', () => {
    tlDragging = false;
    tlPinchDist = 0;
  });
}

const btnZoomIn = document.getElementById('btnZoomIn');
const btnZoomOut = document.getElementById('btnZoomOut');
const btnZoomReset = document.getElementById('btnZoomReset');
if (btnZoomIn) btnZoomIn.addEventListener('click', () => { tlZoom *= 1.5; clampTimeline(); drawChart(); });
if (btnZoomOut) btnZoomOut.addEventListener('click', () => { tlZoom /= 1.5; clampTimeline(); drawChart(); });
if (btnZoomReset) btnZoomReset.addEventListener('click', () => { tlZoom = 1; tlPan = 1; clampTimeline(); drawChart(); });

// Admin Login Modal Handlers
const adminModal = document.getElementById('adminModal');
const adminErrEl = document.getElementById('adminLoginErr');
const btnAdminAuth = document.getElementById('btnAdminAuth');
if (btnAdminAuth) {
  btnAdminAuth.addEventListener('click', () => {
    if (isAdmin && !IS_LOCAL) {
      localStorage.removeItem(ADMIN_TOKEN_KEY);
      setAdminRole(false);
      return;
    }
    if (adminErrEl) adminErrEl.style.display = 'none';
    if (adminModal) adminModal.style.display = 'flex';
    const u = document.getElementById('adminUserInp');
    if (u) u.focus();
  });
}
const btnAdminCancel = document.getElementById('btnAdminCancel');
if (btnAdminCancel) btnAdminCancel.addEventListener('click', () => { if (adminModal) adminModal.style.display = 'none'; });

async function submitAdminLogin() {
  const username = (document.getElementById('adminUserInp')?.value || '').trim();
  const password = document.getElementById('adminPassInp')?.value || '';
  const submitBtn = document.getElementById('btnAdminSubmit');
  if (!username || !password) {
    if (adminErrEl) { adminErrEl.textContent = 'Isi username dan password.'; adminErrEl.style.display = 'block'; }
    return;
  }
  if (submitBtn) submitBtn.textContent = 'Memeriksa...';
  try {
    const r = await fetch(`${CF_API_BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const d = await r.json();
    if (r.ok && d.ok && d.token) {
      localStorage.setItem(ADMIN_TOKEN_KEY, d.token);
      setAdminRole(true);
      if (adminModal) adminModal.style.display = 'none';
      const p = document.getElementById('adminPassInp');
      if (p) p.value = '';
    } else {
      if (adminErrEl) { adminErrEl.textContent = d.error || 'Login gagal.'; adminErrEl.style.display = 'block'; }
    }
  } catch {
    if (adminErrEl) { adminErrEl.textContent = 'Gagal menghubungi Cloudflare Auth API.'; adminErrEl.style.display = 'block'; }
  } finally {
    if (submitBtn) submitBtn.textContent = 'Masuk';
  }
}
const btnAdminSubmit = document.getElementById('btnAdminSubmit');
if (btnAdminSubmit) btnAdminSubmit.addEventListener('click', submitAdminLogin);
const adminPassInp = document.getElementById('adminPassInp');
if (adminPassInp) adminPassInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitAdminLogin(); });

const btnAuditLog = document.getElementById('btnAuditLog');
if (btnAuditLog) {
  btnAuditLog.addEventListener('click', async () => {
    const tok = localStorage.getItem(ADMIN_TOKEN_KEY);
    if (!tok) { showMacToast('Masuk sebagai Admin dulu untuk melihat riwayat login & aksi.', 'warn'); return; }
    try {
      const r = await fetch(`${CF_API_BASE}/api/events?limit=40`, { headers: { Authorization: `Bearer ${tok}` }, cache: 'no-store' });
      const d = await r.json();
      if (!r.ok || !d.ok) { showMacToast('Gagal memuat riwayat audit dari Cloud.', 'err'); return; }
      pushClientLog(2, `=== AUDIT CLOUDFLARE D1 (${(d.events || []).length} event terakhir) ===`);
      for (const ev of (d.events || []).slice().reverse()) {
        const dt = new Date(ev.ts).toLocaleString('id-ID', { hour12: false });
        const lvl = ev.detail.includes('FAILED') || ev.category === 'FAULT' ? 1 : 2;
        pushClientLog(lvl, `[${dt}][${ev.category}][${ev.actor}@${ev.ip}] ${ev.detail}`);
      }
      showMacToast(`Riwayat audit dimuat (${(d.events || []).length} catatan)`, 'ok');
    } catch {
      showMacToast('Tidak dapat menghubungi server audit Cloud.', 'err');
    }
  });
}

if (IS_LOCAL) {
  setAdminRole(true);
  if (btnAdminAuth) btnAdminAuth.style.display = 'none';
  setInterval(pollStatus, 250);
  setInterval(pollLogs, 500);
  pollStatus();
  pollLogs();
} else {
  // On GitHub Pages: pure zero-setup MQTT mode + Public Read-Only until Admin logs in
  ['btnHeaderFlash', 'btnReconnect', 'btnWebSerial', 'btnJsonl', 'presetSelect'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
  verifySavedAdminToken();
  connectMqtt(DEFAULT_MQTT_CFG);
}

// ==================== MULTI-HORIZON ENERGY FLOW & COMPONENT ANALYTICS ====================
const EM = window.SolarEnergyMath;
let activeEnergyHorizon = '1s'; // '1s' | '1m' | '1h' | '24h' | '7d' | '30d'
let activeWattMeterChannel = 'pv'; // 'pv' (Panel Surya) | 'load' (Beban Aki 12V)
const WM_QUEUE_ORDER = ['wh', 'ah', 'ap', 'vm', 'wp'];
const WM_QUEUE_MODES = ['auto', 'ah', 'wh', 'ap', 'vm', 'wp'];
let activeWattMeterQueueMode = 'auto'; // 'auto' rotates every 2.5s like the real 0-60V/100A blue LCD
let activeWattMeterQueueIdx = 0;
let wmQueueTimerId = null;
let activeEnergyChartMode = 'flow'; // 'flow' | 'components' | 'battery' | 'waste' | 'raw'
let activeEffCalcMode = 'live'; // 'live' | 'manual'
let manualEffSyncedOnce = false;
let serverEnergyReport = null;
let energyHoverX = null;
let energyPinnedIdx = null;
let energyKeyIdx = null;
let lastEnergyRenderedSeries = [];
const clientRawSamples = [];
let lastRawPushMs = 0;
let lastRawRenderKey = '';

function setTxt(id, v) {
  const el = document.getElementById(id);
  if (el) el.textContent = v;
}

const clientEnergyLedger = {
  lastMs: 0,
  secSamples: [], // last 150s @ 1s buckets
  minBuckets: [], // last 180m @ 1m buckets
  hourBuckets: [] // last 744h @ 1h buckets
};

function makeClientEmptyAcc() {
  return EM.makeEmptyEnergyAcc();
}

function computeFlowsFromStatus(d) {
  return EM.computeInstantPowerFlows(d);
}

function accumulateClientFlows(b, flows, dtH) {
  return EM.addFlowsToBucket(b, flows, dtH);
}

function sumClientSince(list, sinceMs, untilMs = Infinity) {
  return EM.sumBucketsSince(list, sinceMs, untilMs);
}

function recordClientEnergySample(d) {
  const now = Date.now();
  const dtSec = (clientEnergyLedger.lastMs > 0 && now > clientEnergyLedger.lastMs)
    ? Math.min(10, (now - clientEnergyLedger.lastMs) / 1000)
    : (IS_LOCAL ? 0.25 : 1.0);
  clientEnergyLedger.lastMs = now;
  const dtH = dtSec / 3600;
  const flows = computeFlowsFromStatus(d);

  const secKey = Math.floor(now / 1000) * 1000;
  let lastSec = clientEnergyLedger.secSamples[clientEnergyLedger.secSamples.length - 1];
  if (!lastSec || lastSec.ts !== secKey) {
    lastSec = { ts: secKey, ...makeClientEmptyAcc() };
    clientEnergyLedger.secSamples.push(lastSec);
    if (clientEnergyLedger.secSamples.length > 150) clientEnergyLedger.secSamples.shift();
  }
  accumulateClientFlows(lastSec, flows, dtH);

  const minKey = Math.floor(now / 60000) * 60000;
  let lastMin = clientEnergyLedger.minBuckets[clientEnergyLedger.minBuckets.length - 1];
  if (!lastMin || lastMin.ts !== minKey) {
    lastMin = { ts: minKey, ...makeClientEmptyAcc() };
    clientEnergyLedger.minBuckets.push(lastMin);
    if (clientEnergyLedger.minBuckets.length > 180) clientEnergyLedger.minBuckets.shift();
  }
  accumulateClientFlows(lastMin, flows, dtH);

  const hrKey = Math.floor(now / 3600000) * 3600000;
  let lastHr = clientEnergyLedger.hourBuckets[clientEnergyLedger.hourBuckets.length - 1];
  if (!lastHr || lastHr.ts !== hrKey) {
    lastHr = { ts: hrKey, ...makeClientEmptyAcc() };
    clientEnergyLedger.hourBuckets.push(lastHr);
    if (clientEnergyLedger.hourBuckets.length > 744) clientEnergyLedger.hourBuckets.shift();
  }
  accumulateClientFlows(lastHr, flows, dtH);

  if ((now - lastRawPushMs) >= 950 || clientRawSamples.length === 0) {
    lastRawPushMs = now;
    clientRawSamples.unshift({
      tsMs: now,
      tsIso: new Date(now).toISOString(),
      raw1: d.ldr1?.raw ?? 0,
      mv1: d.ldr1?.mv ?? 0,
      pct1: d.ldr1?.pct ?? 0,
      raw2: d.ldr2?.raw ?? 0,
      mv2: d.ldr2?.mv ?? 0,
      pct2: d.ldr2?.pct ?? 0,
      loadV: Number(d.ina?.busV || 0),
      shuntMv: Number(d.ina?.shuntMv || 0),
      loadMa: Number(d.ina?.ma || 0),
      loadW: Number(d.ina?.w || 0),
      pvOk: !!(d.pv && d.pv.ok),
      pvV: Number(d.pv?.busV || 0),
      pvShuntMv: Number(d.pv?.shuntMv || 0),
      pvW: Number(d.pv?.ok ? (d.pv.w || 0) : (d.pv?.w ?? d.ina?.sunW ?? 0)),
      v33BaseMv: Number(d.pwr?.baseMv || 0),
      sag3v3: Number(d.pwr?.sagMv || 0),
      deg: Number(d.servo?.deg ?? 90),
      aoi: Number(d.astro?.aoi ?? 0)
    });
    if (clientRawSamples.length > 120) clientRawSamples.pop();
  }

  if (activeViewName === 'energy') renderEnergyAnalytics();
}

function fmtEnergyVal(wh) {
  const v = Number(wh || 0);
  const av = Math.abs(v);
  if (av === 0) return '0.00 Wh';
  if (av < 0.1) return `${(v * 1000).toFixed(1)} mWh`;
  if (av < 10) return `${v.toFixed(2)} Wh`;
  return `${v.toFixed(1)} Wh`;
}

function getMergedEnergyView() {
  const now = Date.now();
  const activeSt = lastSmoothedStatus || lastRenderedStatus;
  const inst = activeSt ? computeFlowsFromStatus(activeSt) : computeFlowsFromStatus({});
  const srv = serverEnergyReport;

  const c1m = sumClientSince(clientEnergyLedger.secSamples, now - 60000);
  const c1mPrev = sumClientSince(clientEnergyLedger.secSamples, now - 120000, now - 60000);
  const c1h = sumClientSince(clientEnergyLedger.minBuckets, now - 3600000);
  const c24h = sumClientSince(clientEnergyLedger.hourBuckets, now - 86400000);
  const c7d = sumClientSince(clientEnergyLedger.hourBuckets, now - 7 * 86400000);
  const c30d = sumClientSince(clientEnergyLedger.hourBuckets, now - 30 * 86400000);

  const pickBetter = (sVal, cVal) => {
    if (!sVal) return cVal;
    return (sVal.activeHours >= cVal.activeHours || sVal.pvWh > cVal.pvWh) ? sVal : cVal;
  };

  const horizons = {
    '1m': pickBetter(srv?.horizons?.['1m'], c1m),
    '1mPrev': pickBetter(srv?.horizons?.['1mPrev'], c1mPrev),
    '1h': pickBetter(srv?.horizons?.['1h'], c1h),
    '24h': pickBetter(srv?.horizons?.['24h'], c24h),
    '7d': pickBetter(srv?.horizons?.['7d'], c7d),
    '30d': pickBetter(srv?.horizons?.['30d'], c30d)
  };

  const lastSec = clientEnergyLedger.secSamples[clientEnergyLedger.secSamples.length - 1];
  const fallback1s = {
    ...makeClientEmptyAcc(),
    pvWh: inst.pvW / 3600,
    pvPotentialWh: inst.pvPotentialW / 3600,
    load12vWh: inst.load12vW / 3600,
    servoWh: inst.servoW / 3600,
    idle12vWh: inst.idle12vW / 3600,
    esp32Wh: inst.esp32W / 3600,
    sensorsWh: inst.sensorsW / 3600,
    upsOutWh: inst.upsOutW / 3600,
    trackerWh: inst.trackerTotalW / 3600,
    battInWh: inst.battInW / 3600,
    battOutWh: inst.battOutW / 3600,
    lossAoiWh: inst.lossAoiW / 3600,
    lossBuckWh: inst.lossBuckW / 3600,
    lossSccWh: inst.lossSccW / 3600,
    lossBattWh: inst.lossBattW / 3600,
    lossUpsWh: inst.lossUpsW / 3600,
    wasteWh: inst.wasteW / 3600,
    activeHours: 1 / 3600
  };
  horizons['1s'] = srv?.horizons?.['1s'] ? pickBetter(srv.horizons['1s'], lastSec || fallback1s) : (lastSec || fallback1s);

  let series = [];
  if (activeEnergyHorizon === '1s' || activeEnergyHorizon === '1m') {
    const clientSec = clientEnergyLedger.secSamples.filter((b) => b.ts >= now - 60000);
    const useSrv = srv && (srv.horizon === '1s' || srv.horizon === '1m') && Array.isArray(srv.series) && srv.series.length >= clientSec.length;
    series = useSrv ? srv.series : clientSec;
  } else if (srv && srv.horizon === activeEnergyHorizon && Array.isArray(srv.series) && srv.series.length > 0) {
    series = srv.series;
  } else if (activeEnergyHorizon === '1h') {
    series = clientEnergyLedger.minBuckets.filter((b) => b.ts >= now - 3600000);
  } else if (activeEnergyHorizon === '24h') {
    const endHr = Math.floor(now / 3600000) * 3600000;
    const map = new Map(clientEnergyLedger.hourBuckets.map((b) => [b.ts, b]));
    for (let t = endHr - 23 * 3600000; t <= endHr; t += 3600000) {
      series.push(map.get(t) || { ts: t, ...makeClientEmptyAcc() });
    }
  } else {
    const days = activeEnergyHorizon === '30d' ? 30 : 7;
    const cutoff = now - days * 86400000;
    const dayMap = new Map();
    for (const b of clientEnergyLedger.hourBuckets) {
      if (b.ts < cutoff) continue;
      const dKey = new Date(b.ts + 7 * 3600000).toISOString().slice(0, 10);
      const cur = dayMap.get(dKey) || { ts: b.ts, label: dKey, ...makeClientEmptyAcc() };
      for (const k of Object.keys(makeClientEmptyAcc())) {
        if (k === 'peakPvW') cur[k] = Math.max(cur[k], b[k] || 0);
        else cur[k] += (b[k] || 0);
      }
      dayMap.set(dKey, cur);
    }
    series = [...dayMap.values()];
  }

  const rates = (srv?.rates && typeof srv.rates.loadPerDayWh === 'number') ? srv.rates : EM.computeEnergyRates(horizons);
  return { inst, horizons, rates, series };
}

function renderLedgerRows(containerId, items, totalRefWh, isInstantMode) {
  const box = document.getElementById(containerId);
  if (!box) return;
  const denom = Math.max(0.0001, totalRefWh);
  const existingByKey = new Map();
  Array.from(box.children).forEach((child) => {
    const k = child.dataset && child.dataset.rowkey;
    if (k) existingByKey.set(k, child);
  });

  const orderedNodes = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const rowKey = it.helpKey || it.label || String(i);
    const wVal = Number(it.w || 0);
    const wStr = `${wVal.toFixed(wVal < 0.1 && wVal > 0 ? 3 : 2)} W`;
    const numTxt = isInstantMode ? `${wStr}` : `${fmtEnergyVal(it.wh)} · ${wStr}`;
    const pct = Math.min(100, Math.max(0, (Math.abs(isInstantMode ? wVal : it.wh) / denom) * 100));
    const shareTxt = `${pct.toFixed(1)}%`;
    const fillW = `${Math.min(100, pct).toFixed(1)}%`;

    let row = existingByKey.get(rowKey);
    if (!row) {
      row = document.createElement('div');
      row.className = 'ledger-row';
      row.dataset.rowkey = rowKey;

      const top = document.createElement('div');
      top.className = 'ledger-row-top';
      const nameEl = document.createElement('span');
      nameEl.className = 'ledger-name';
      const dot = document.createElement('span');
      dot.className = 'ledger-dot';
      dot.style.background = it.color;
      nameEl.appendChild(dot);
      const lblSpan = document.createElement('span');
      lblSpan.className = 'ledger-label-txt';
      lblSpan.textContent = it.label;
      nameEl.appendChild(lblSpan);
      if (it.helpKey) {
        const infoBtn = document.createElement('button');
        infoBtn.type = 'button';
        infoBtn.className = 'ina-info-btn ina-info-btn-sm';
        infoBtn.dataset.help = it.helpKey;
        infoBtn.setAttribute('aria-expanded', 'false');
        infoBtn.setAttribute('aria-label', `Penjelasan cara hitung ${it.label}`);
        infoBtn.textContent = 'i';
        nameEl.appendChild(infoBtn);
      }

      const numEl = document.createElement('span');
      numEl.className = 'ledger-nums mono';
      numEl.textContent = numTxt;
      top.appendChild(nameEl);
      top.appendChild(numEl);

      const mid = document.createElement('div');
      mid.className = 'ledger-row-mid';
      const descEl = document.createElement('span');
      descEl.className = 'ledger-desc';
      descEl.textContent = it.desc;
      const shareEl = document.createElement('span');
      shareEl.className = 'ledger-share mono';
      shareEl.textContent = shareTxt;
      mid.appendChild(descEl);
      mid.appendChild(shareEl);

      const track = document.createElement('div');
      track.className = 'ledger-bar-track';
      const fill = document.createElement('div');
      fill.className = 'ledger-bar-fill';
      fill.style.width = fillW;
      fill.style.background = it.color;
      track.appendChild(fill);

      row.appendChild(top);
      row.appendChild(mid);
      row.appendChild(track);
      row._refs = { dot, lblSpan, numEl, descEl, shareEl, fill };
    } else {
      // Patch values in-place so <button class="ina-info-btn"> is NEVER destroyed between mousedown & mouseup!
      existingByKey.delete(rowKey);
      const r = row._refs;
      if (r) {
        if (r.lblSpan.textContent !== it.label) r.lblSpan.textContent = it.label;
        if (r.numEl.textContent !== numTxt) r.numEl.textContent = numTxt;
        if (r.descEl.textContent !== it.desc) r.descEl.textContent = it.desc;
        if (r.shareEl.textContent !== shareTxt) r.shareEl.textContent = shareTxt;
        if (r.fill.style.width !== fillW) r.fill.style.width = fillW;
      }
    }
    orderedNodes.push(row);
  }

  // Remove any stale rows no longer in items
  existingByKey.forEach((stale) => stale.remove());
  // Only append/reorder if DOM order differs (avoids disturbing active focus/click target)
  for (let i = 0; i < orderedNodes.length; i++) {
    const node = orderedNodes[i];
    if (box.children[i] !== node) {
      box.insertBefore(node, box.children[i] || null);
    }
  }
}

function fmtBucketLabel(b) {
  const pad2 = (n) => String(n).padStart(2, '0');
  if (b.label && (activeEnergyHorizon === '7d' || activeEnergyHorizon === '30d')) return b.label.slice(5);
  const dt = new Date(b.ts || Date.now());
  if (activeEnergyHorizon === '1s' || activeEnergyHorizon === '1m') {
    return `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`;
  }
  return `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

function updateEnergyInspectorBar(p, unit) {
  const bar = document.getElementById('energyChartInspector');
  if (!bar) return;
  if (!p) {
    bar.style.display = 'none';
    return;
  }
  bar.style.display = 'flex';
  const b = p.raw;
  const scale = p.scale;
  const fmtV = (v) => `${(v >= 10 ? v.toFixed(1) : v.toFixed(2))} ${unit}`;
  const pvV = (b.pvWh || 0) * scale;
  const load12V = ((b.servoWh || 0) + (b.idle12vWh || 0)) * scale;
  const ups5V = ((b.esp32Wh || 0) + (b.sensorsWh || 0)) * scale;
  const bIn = (b.battInWh || 0) * scale;
  const bOut = (b.battOutWh || 0) * scale;
  const wst = (b.wasteWh || 0) * scale;
  setTxt('enInspTime', fmtBucketLabel(b));
  setTxt('enInspPv', `PV: ${fmtV(pvV)}`);
  setTxt('enInspLoad', `Beban 12V: ${fmtV(load12V)} · UPS 5V (ESP): ${fmtV(ups5V)}`);
  setTxt('enInspBatt', bIn >= bOut ? `Aki +${fmtV(bIn)}` : `Aki -${fmtV(bOut)}`);
  setTxt('enInspWaste', `Terbuang: ${fmtV(wst)}`);
}

function drawEnergyDetailChart(series) {
  const c = document.getElementById('energyDetailChart');
  if (!c) return;
  const { ctx, w, h } = setupHiDpiCanvas(c);
  ctx.clearRect(0, 0, w, h);

  const leftPad = 52, rightPad = 14, topPad = 14, botPad = 26;
  const plotW = Math.max(40, w - leftPad - rightPad);
  const plotH = Math.max(40, h - topPad - botPad);
  const isSecMode = activeEnergyHorizon === '1s';

  const getBucketVals = (b) => {
    const scale = isSecMode
      ? ((b.activeHours && b.activeHours > 0.00006) ? (1 / b.activeHours) : 3600)
      : (activeEnergyHorizon === '1m' ? 1000 : 1);
    const val = (k) => (Number(b[k] || 0) * scale);

    if (activeEnergyChartMode === 'components') {
      return {
        scale,
        items: [
          { key: 'servo', label: 'Servo MG996R', v: val('servoWh'), color: '#007aff' },
          { key: 'idle12v', label: 'Standby XL4015', v: val('idle12vWh'), color: '#60a5fa' },
          { key: 'esp32', label: 'ESP32 MCU', v: val('esp32Wh'), color: '#7c3aed' },
          { key: 'sensors', label: 'Komponen Sensor', v: val('sensorsWh'), color: '#14b8a6' },
          { key: 'scc', label: 'Panel/SCC Drop', v: val('lossSccWh'), color: '#f97316' },
          { key: 'waste', label: 'Terbuang Lain', v: val('lossAoiWh') + val('lossBuckWh') + val('lossBattWh') + val('lossUpsWh'), color: '#9ca3af' }
        ]
      };
    }
    if (activeEnergyChartMode === 'battery') {
      return {
        scale,
        items: [
          { key: 'pv', label: 'PV Masuk', v: val('pvWh'), color: '#f59e0b' },
          { key: 'battIn', label: 'Masuk Cas Aki (+)', v: val('battInWh'), color: '#16a34a' },
          { key: 'battOut', label: 'Dari Aki 12V (-)', v: val('battOutWh'), color: '#ef4444' },
          { key: 'upsOut', label: 'Dari UPS 5V', v: val('upsOutWh') || (val('esp32Wh') + val('sensorsWh') + val('lossUpsWh')), color: '#8b5cf6' },
          { key: 'tracker', label: 'Dipakai Tracker', v: val('servoWh') + val('idle12vWh') + val('esp32Wh') + val('sensorsWh'), color: '#007aff' }
        ]
      };
    }
    if (activeEnergyChartMode === 'waste') {
      return {
        scale,
        items: [
          { key: 'aoi', label: 'Rugi Sudut AOI', v: val('lossAoiWh'), color: '#f59e0b' },
          { key: 'buck', label: 'Buck XL4015', v: val('lossBuckWh'), color: '#ef4444' },
          { key: 'scc', label: 'SCC & PV Drop', v: val('lossSccWh'), color: '#f97316' },
          { key: 'batt', label: 'Cas Aki VRLA', v: val('lossBattWh'), color: '#8b5cf6' },
          { key: 'ups', label: 'Boost UPS 5V', v: val('lossUpsWh'), color: '#64748b' }
        ]
      };
    }
    return {
      scale,
      items: [
        { key: 'pv', label: 'PV Masuk', v: val('pvWh'), color: '#f59e0b' },
        { key: 'load', label: 'Dipakai Tracker', v: val('servoWh') + val('idle12vWh') + val('esp32Wh') + val('sensorsWh'), color: '#007aff' },
        { key: 'batt', label: (b.battInWh || 0) >= (b.battOutWh || 0) ? 'Masuk Aki (+)' : 'Dari Aki (-)', v: (b.battInWh || 0) >= (b.battOutWh || 0) ? val('battInWh') : val('battOutWh'), color: (b.battInWh || 0) >= (b.battOutWh || 0) ? '#16a34a' : '#ef4444' },
        { key: 'waste', label: 'Terbuang', v: val('wasteWh'), color: '#6b7280' }
      ]
    };
  };

  const rawUnit = isSecMode ? 'W' : (activeEnergyHorizon === '1m' ? 'mWh' : 'Wh');
  const isGrouped = activeEnergyChartMode === 'flow' || activeEnergyChartMode === 'battery';
  let rawMax = 0;
  const rawParsed = series.map((b) => {
    const { scale, items } = getBucketVals(b);
    const total = isGrouped
      ? Math.max(...items.map((x) => x.v), 0)
      : items.reduce((s, x) => s + x.v, 0);
    if (total > rawMax) rawMax = total;
    return { raw: b, scale, items, total };
  });

  // Auto-promote Wh -> mWh when hourly/minute bars are < 0.25 Wh so bars stay tall & readable
  const promoteToMwh = !isSecMode && rawUnit === 'Wh' && rawMax > 0 && rawMax < 0.25;
  const unitMul = promoteToMwh ? 1000 : 1;
  const unit = promoteToMwh ? 'mWh' : rawUnit;
  const parsed = promoteToMwh
    ? rawParsed.map((p) => ({
        raw: p.raw,
        scale: p.scale * 1000,
        items: p.items.map((it) => ({ ...it, v: it.v * 1000 })),
        total: p.total * 1000
      }))
    : rawParsed;

  let maxY = isSecMode ? 1.5 : (unit === 'mWh' ? 10 : 0.5);
  for (const p of parsed) {
    if (p.total > maxY) maxY = p.total;
  }
  lastEnergyRenderedSeries = parsed;
  maxY = maxY <= 1 ? Math.ceil(maxY * 4) / 4 : (maxY <= 10 ? Math.ceil(maxY * 2) / 2 : Math.ceil(maxY * 1.15));
  if (maxY <= 0) maxY = 1;

  ctx.strokeStyle = 'rgba(0, 0, 0, 0.065)';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#86868b';
  ctx.font = '10px "SF Mono", "JetBrains Mono", monospace';
  [maxY, maxY / 2, 0].forEach((yv, idx) => {
    const py = topPad + plotH * (idx / 2);
    ctx.beginPath();
    ctx.moveTo(leftPad, py);
    ctx.lineTo(w - rightPad, py);
    ctx.stroke();
    const lbl = yv >= 10 ? `${Math.round(yv)}${unit}` : `${yv.toFixed(1)}${unit}`;
    ctx.fillText(lbl, 4, py + 4);
  });

  if (parsed.length === 0) {
    ctx.fillStyle = '#86868b';
    ctx.font = '12.5px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText('Mengumpulkan sampel energi...', leftPad + 12, topPad + plotH / 2);
    updateEnergyInspectorBar(null, unit);
    updateEnChartTooltip(null);
    return;
  }

  const slotW = plotW / parsed.length;
  const barGroupW = Math.max(4, Math.min(30, slotW * 0.72));

  parsed.forEach((p, idx) => {
    const cx = leftPad + (idx + 0.5) * slotW;
    if (energyPinnedIdx === idx) {
      ctx.fillStyle = 'rgba(0, 122, 255, 0.08)';
      ctx.fillRect(leftPad + idx * slotW, topPad, slotW, plotH);
    }
    if (isGrouped) {
      const subW = Math.max(2, Math.min(7, (barGroupW - p.items.length) / p.items.length));
      const totalBarW = subW * p.items.length + (p.items.length - 1);
      let x0 = cx - totalBarW / 2;
      for (const it of p.items) {
        const bh = Math.max(0, (it.v / maxY) * plotH);
        if (bh > 0.4) {
          ctx.fillStyle = it.color;
          ctx.fillRect(x0, topPad + plotH - bh, subW, bh);
        }
        x0 += subW + 1;
      }
    } else {
      let curY = topPad + plotH;
      for (const it of p.items) {
        const bh = Math.max(0, (it.v / maxY) * plotH);
        if (bh > 0.4) {
          ctx.fillStyle = it.color;
          ctx.fillRect(cx - barGroupW / 2, curY - bh, barGroupW, bh);
          curY -= bh;
        }
      }
    }
  });

  // Draw smooth PV line overlay in grouped modes
  if (isGrouped && parsed.length > 1) {
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    parsed.forEach((p, idx) => {
      const cx = leftPad + (idx + 0.5) * slotW;
      const pvVal = (p.raw.pvWh || 0) * p.scale;
      const py = topPad + plotH - Math.max(0, Math.min(plotH, (pvVal / maxY) * plotH));
      if (idx === 0) ctx.moveTo(cx, py);
      else ctx.lineTo(cx, py);
    });
    ctx.stroke();
  }

  // X-axis time labels
  ctx.fillStyle = '#86868b';
  ctx.font = '10px "SF Mono", "JetBrains Mono", monospace';
  const tickCount = Math.min(6, parsed.length);
  for (let m = 0; m < tickCount; m++) {
    const idx = tickCount === 1 ? 0 : Math.round((parsed.length - 1) * (m / (tickCount - 1)));
    const cx = leftPad + (idx + 0.5) * slotW;
    const lbl = fmtBucketLabel(parsed[idx].raw);
    const drawX = m === tickCount - 1 ? Math.min(cx - 22, w - rightPad - 46) : Math.max(leftPad, cx - 18);
    ctx.fillText(lbl, drawX, topPad + plotH + 15);
  }

  let activeIdx = null;
  if (energyHoverX !== null && energyHoverX >= leftPad && energyHoverX <= w - rightPad) {
    activeIdx = Math.max(0, Math.min(parsed.length - 1, Math.floor((energyHoverX - leftPad) / slotW)));
  } else if (energyKeyIdx !== null && parsed[energyKeyIdx]) {
    activeIdx = energyKeyIdx;
  } else if (energyPinnedIdx !== null && parsed[energyPinnedIdx]) {
    activeIdx = energyPinnedIdx;
  }

  if (activeIdx !== null) {
    const p = parsed[activeIdx];
    const cx = leftPad + (activeIdx + 0.5) * slotW;
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(29, 29, 31, 0.38)';
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(cx, topPad);
    ctx.lineTo(cx, topPad + plotH);
    ctx.stroke();
    ctx.restore();

    updateEnChartTooltip(p, unit, cx, w, energyPinnedIdx === activeIdx);
    updateEnergyInspectorBar(p, unit);
  } else {
    updateEnChartTooltip(null);
    updateEnergyInspectorBar(null, unit);
  }
}

function updateEnChartTooltip(p, unit, cx, wCss, isPinned) {
  const tip = document.getElementById('enChartTooltip');
  const wrap = document.getElementById('energyCanvasWrap');
  if (!tip || !wrap || !p) {
    if (tip) tip.hidden = true;
    return;
  }
  const timeTxt = `${fmtBucketLabel(p.raw)}${isPinned ? ' · PIN' : ''}`;
  const rows = p.items.map((it) => {
    const valTxt = it.v >= 10 ? it.v.toFixed(1) : it.v.toFixed(2);
    return `<div class="ina-tip-row"><span class="ina-tip-key"><span class="ina-swatch" style="background:${it.color}"></span>${it.label}</span><span class="ina-tip-val mono">${valTxt} ${unit}</span></div>`;
  });
  tip.innerHTML = `<div class="ina-tip-time mono">${timeTxt}</div>${rows.join('')}`;
  tip.hidden = false;

  const wrapW = wrap.clientWidth || wCss || 640;
  const tipW = tip.offsetWidth || 205;
  const preferRight = cx + 16 + tipW <= wrapW - 10;
  const left = preferRight ? (cx + 16) : Math.max(10, cx - tipW - 16);
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = '12px';
}

function getManualEffInputs() {
  return {
    pvWh: Math.max(0, Number(document.getElementById('effInPv')?.value || 0)),
    servoWh: Math.max(0, Number(document.getElementById('effInServo')?.value || 0)),
    esp32Wh: Math.max(0, Number(document.getElementById('effInEsp')?.value || 0)),
    sensorsWh: Math.max(0, Number(document.getElementById('effInSensor')?.value || 0))
  };
}

function syncManualInputsFromLive(liveEff) {
  if (!liveEff) return;
  const setVal = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = Number(v || 0).toFixed(3);
  };
  setVal('effInPv', liveEff.pvWh);
  setVal('effInServo', liveEff.servoTotalWh);
  setVal('effInEsp', liveEff.esp32Wh);
  setVal('effInSensor', liveEff.sensorsWh);
}

function getCurrentLiveEfficiency() {
  const view = getMergedEnergyView();
  const isInst = activeEnergyHorizon === '1s';
  const curH = view.horizons[activeEnergyHorizon] || view.horizons['1h'] || makeClientEmptyAcc();
  return EM.computePvLoadEfficiency({
    pvWh: isInst ? view.inst.pvW : curH.pvWh,
    servoWh: isInst ? view.inst.servoW : curH.servoWh,
    idle12vWh: isInst ? view.inst.idle12vW : curH.idle12vWh,
    esp32Wh: isInst ? view.inst.esp32W : curH.esp32Wh,
    sensorsWh: isInst ? view.inst.sensorsW : curH.sensorsWh,
    wasteWh: isInst ? view.inst.wasteW : curH.wasteWh,
    isInstant: isInst
  });
}

function renderEfficiencyCalculator(view, isInst, pvOk, hShortLbl) {
  const curH = view.horizons[activeEnergyHorizon] || view.horizons['1h'] || makeClientEmptyAcc();
  const liveEff = EM.computePvLoadEfficiency({
    pvWh: isInst ? view.inst.pvW : curH.pvWh,
    servoWh: isInst ? view.inst.servoW : curH.servoWh,
    idle12vWh: isInst ? view.inst.idle12vW : curH.idle12vWh,
    esp32Wh: isInst ? view.inst.esp32W : curH.esp32Wh,
    sensorsWh: isInst ? view.inst.sensorsW : curH.sensorsWh,
    wasteWh: isInst ? view.inst.wasteW : curH.wasteWh,
    isInstant: isInst
  });

  if (!manualEffSyncedOnce && (liveEff.pvWh >= 0.01 || liveEff.loadTotalWh >= 0.01)) {
    syncManualInputsFromLive(liveEff);
    manualEffSyncedOnce = true;
  }

  const eff = activeEffCalcMode === 'manual'
    ? EM.computePvLoadEfficiency({
        ...getManualEffInputs(),
        idle12vWh: 0,
        isInstant: isInst
      })
    : liveEff;

  const fmtMeasure = (val) => isInst ? `${Number(val || 0).toFixed(2)} W` : fmtEnergyVal(val);
  setTxt('effHorizonChip', activeEffCalcMode === 'manual' ? `Simulasi (${hShortLbl})` : hShortLbl);
  setTxt('effManualUnitLbl', isInst ? 'W (Watt)' : 'Wh (Watt-jam)');

  const pillClsMap = { ok: 'st-ok', warn: 'st-warn', err: 'st-err', neutral: 'st-neutral' };
  setPill('effHealthPill', 'effHealthText', pillClsMap[eff.statusTone] || 'st-neutral', eff.statusLabel);

  const verdictBanner = document.getElementById('enVerdictBanner');
  if (verdictBanner) {
    const toneCls = { ok: 'is-ok', warn: 'is-warn', err: 'is-err', neutral: 'is-neutral' }[eff.statusTone] || 'is-neutral';
    verdictBanner.className = `ina-v2-verdict en-v2-verdict ${toneCls}`;
  }

  const pctEl = document.getElementById('effPctBig');
  if (pctEl) pctEl.textContent = `${eff.harvestToLoadPct.toFixed(1)}%`;

  const netPrefix = eff.netBalanceWh >= 0 ? '+' : '';
  const netStr = `${netPrefix}${fmtMeasure(eff.netBalanceWh)}`;
  setTxt('effLoadShareTxt', eff.pvWh > 0.00001
    ? `Dipakai: ${eff.loadOfPvPct.toFixed(1)}% dari Panel · Sisa ${netStr}`
    : `Kurang: ${netStr} (Panel 0)`);

  const barEl = document.getElementById('effBarFill');
  const progEl = document.getElementById('effProgress');
  if (barEl) {
    barEl.style.width = `${eff.barFillPct.toFixed(1)}%`;
    const bgMap = {
      ok: 'linear-gradient(90deg, #34c759, #16a34a)',
      warn: 'linear-gradient(90deg, #f59e0b, #fbbf24)',
      err: 'linear-gradient(90deg, #ef4444, #f87171)',
      neutral: 'linear-gradient(90deg, #94a3b8, #cbd5e1)'
    };
    barEl.style.background = bgMap[eff.statusTone] || bgMap.neutral;
  }
  if (progEl) progEl.setAttribute('aria-valuenow', String(Math.round(Math.min(200, eff.harvestToLoadPct))));

  setTxt('effHealthDesc', eff.statusSummary);

  const srcBadge = document.getElementById('effPvSrcBadge');
  if (srcBadge) {
    if (activeEffCalcMode === 'manual') {
      srcBadge.textContent = 'Coba Hitung';
      srcBadge.className = 'eff-mini-tag';
    } else if (pvOk) {
      srcBadge.textContent = 'Sensor Panel';
      srcBadge.className = 'eff-mini-tag measured';
    } else {
      srcBadge.textContent = 'Perkiraan Cahaya';
      srcBadge.className = 'eff-mini-tag';
    }
  }

  setTxt('effPvVal', fmtMeasure(eff.pvWh));
  setTxt('effLoadVal', fmtMeasure(eff.servoTotalWh));
  setTxt('effServoVal', fmtMeasure(eff.servoTotalWh));
  setTxt('effEspVal', fmtMeasure(eff.esp32Wh));
  setTxt('effSensorVal', fmtMeasure(eff.sensorsWh));

  const pvBar = document.getElementById('effPvBar');
  const loadBar = document.getElementById('effLoadBar');
  const load12BarPct = Math.max(0, Math.min(100, eff.pvWh > 0 ? (eff.servoTotalWh / Math.max(eff.pvWh, eff.servoTotalWh)) * 100 : (eff.servoTotalWh > 0 ? 100 : 0)));
  if (pvBar) pvBar.style.width = `${eff.pvBarPct.toFixed(1)}%`;
  if (loadBar) loadBar.style.width = `${load12BarPct.toFixed(1)}%`;

  const drawer = document.getElementById('effManualDrawer');
  if (drawer) drawer.style.display = activeEffCalcMode === 'manual' ? 'flex' : 'none';
}

function renderEnergyAnalytics() {
  const view = getMergedEnergyView();
  const { inst, horizons, rates, series } = view;
  const activeSt = lastSmoothedStatus || lastRenderedStatus;
  const pvOk = (activeSt && activeSt.pv && typeof activeSt.pv.ok === 'boolean')
    ? activeSt.pv.ok
    : !!(serverEnergyReport?.pvOk || serverEnergyReport?.source === 'INA219_0x41');
  const isSim = activeSt?.sourceMode === 'sim';
  const dbNote = IS_LOCAL ? 'Riwayat tersimpan otomatis (Lokal)' : 'Riwayat tersimpan otomatis (Cloud 30 hari)';
  const srcMetaEl = document.getElementById('enSourceMeta');
  if (srcMetaEl) {
    const sensorSummary = isSim
      ? 'Data Simulator'
      : (pvOk ? 'Sensor Panel Surya & Aki 12V Aktif' : 'Sensor Aki 12V Aktif · Panel Perkiraan Cahaya');
    srcMetaEl.textContent = `${sensorSummary} · ${dbNote}`;
  }

  renderWattMeterDisplays(activeSt);

  // Projection Rate Ribbon (PV & Load per hour / day / week / month)
  setTxt('enRateHour', `${Number(rates.perHourWh || 0).toFixed(2)} Wh/jam`);
  setTxt('enRateHourSub', `Pakai: ${Number(rates.loadPerHourWh || 0).toFixed(2)} Wh/jam`);
  setTxt('enRateDay', `${Number(rates.perDayWh || 0).toFixed(1)} Wh/hari`);
  setTxt('enRateDaySub', `Pakai: ${Number(rates.loadPerDayWh || 0).toFixed(1)} · Sisa ${Number(rates.netPerDayWh || 0) >= 0 ? '+' : ''}${Number(rates.netPerDayWh || 0).toFixed(1)}`);
  setTxt('enRateWeek', `${Number(rates.perWeekWh || 0).toFixed(1)} Wh/minggu`);
  setTxt('enRateWeekSub', `Pakai: ${Number(rates.loadPerWeekWh || 0).toFixed(1)} Wh/mgg`);
  setTxt('enRateMonth', `${Number(rates.perMonthWh || 0).toFixed(0)} Wh/bulan`);
  setTxt('enRateMonthSub', `Pakai: ${Number(rates.loadPerMonthWh || 0).toFixed(0)} Wh/bln`);

  const curH = horizons[activeEnergyHorizon] || horizons['1h'];
  const isInst = activeEnergyHorizon === '1s';
  const usefulOutWh = curH.servoWh + curH.idle12vWh + curH.esp32Wh + curH.sensorsWh + curH.battInWh;
  const usefulOutW = inst.usefulW;
  const upsTotalWh = curH.upsOutWh || (curH.esp32Wh + curH.sensorsWh + curH.lossUpsWh);
  const totalPotWh = Math.max(0.0001, curH.pvPotentialWh || curH.pvWh + curH.lossAoiWh || (usefulOutWh + curH.wasteWh));
  const effNum = isInst ? usefulOutW : usefulOutWh;
  const effLoss = isInst ? inst.wasteW : curH.wasteWh;
  const effDenom = effNum + effLoss;
  const sysEffPct = effDenom > 0 ? Math.min(100, (effNum / effDenom) * 100) : 0;
  setTxt('enSysEff', `${sysEffPct.toFixed(1)}%`);
  setTxt('enSysEffSub', isInst
    ? `Manfaat ${usefulOutW.toFixed(2)} W (Panel+UPS) · Hilang ${inst.wasteW.toFixed(2)} W`
    : `Manfaat ${fmtEnergyVal(usefulOutWh)} (Panel+UPS) · Hilang ${fmtEnergyVal(curH.wasteWh)}`);

  const hLabelMap = {
    '1s': 'Saat Ini (Live)',
    '1m': '1 Menit Terakhir',
    '1h': '1 Jam Terakhir',
    '24h': 'Hari Ini (24 Jam)',
    '7d': '1 Minggu (7 Hari)',
    '30d': '1 Bulan (30 Hari)'
  };
  const hShortMap = {
    '1s': 'Saat Ini (W)',
    '1m': '1 Menit',
    '1h': '1 Jam',
    '24h': 'Hari Ini',
    '7d': '1 Minggu',
    '30d': '1 Bulan'
  };
  const hLbl = hLabelMap[activeEnergyHorizon] || 'Saat Ini (Live)';
  setTxt('enChartTitle', `Aliran Listrik · ${hLbl}`);
  setTxt('enCompLedgerTitle', `Aliran Listrik & Pemakaian Alat (${hLbl})`);
  setTxt('enWasteLedgerTitle', `Listrik yang Hilang / Hangat (${hLbl})`);

  renderEfficiencyCalculator(view, isInst, pvOk, hShortMap[activeEnergyHorizon] || 'Saat Ini (W)');

  const legendMap = {
    flow: 'Kuning: Panel · Biru: Alat · Hijau/Merah: Aki · Abu: Hilang · Arahkan kursor, sentuh, atau panah keyboard',
    components: 'Susunan: Biru Motor · Biru Muda Siaga · Ungu ESP32 · Toska Sensor · Oranye Pengatur Cas · Abu Hilang',
    battery: 'Kuning: Panel · Hijau: Isi Aki (+) · Merah: Pakai Aki (-) · Ungu: Baterai 5V · Biru: Dipakai Alat',
    waste: 'Susunan Hilang: Kuning Sudut Miring · Merah Penurun Tegangan · Oranye Pengatur Cas · Ungu Isi Aki · Abu Baterai 5V',
    raw: 'Tabel angka mentah langsung dari sensor cahaya, sensor daya, dan jalur 3.3V ESP32'
  };
  if (activeEnergyChartMode === 'raw') {
    setTxt('enChartTitle', `Data Mentah Sensor · ${hLbl}`);
  }
  setTxt('enChartLegendTxt', legendMap[activeEnergyChartMode] || legendMap.flow);
  const modeHelpKey = `en_mode_${activeEnergyChartMode || 'flow'}`;
  const chartInfoBtn = document.getElementById('enChartInfoBtn');
  if (chartInfoBtn) chartInfoBtn.dataset.help = modeHelpKey;
  const modeInfoBtn = document.getElementById('enModeInfoBtn');
  if (modeInfoBtn) modeInfoBtn.dataset.help = modeHelpKey;

  const load12vWh = curH.servoWh + curH.idle12vWh;
  const load12vW = inst.servoW + inst.idle12vW;
  const ups5vWh = curH.esp32Wh + curH.sensorsWh;
  const ups5vW = inst.esp32W + inst.sensorsW;
  const compLoadWh = load12vWh + ups5vWh;
  const compLoadW = inst.trackerTotalW;
  const comp12vTxt = isInst ? `${load12vW.toFixed(2)} W` : fmtEnergyVal(load12vWh);
  const compUpsTxt = isInst ? `${ups5vW.toFixed(2)} W` : fmtEnergyVal(ups5vWh);
  const wasteTxt = isInst ? `${inst.wasteW.toFixed(2)} W` : fmtEnergyVal(curH.wasteWh);
  setTxt('enCompTotalBadge', `Beban 12V: ${comp12vTxt} · UPS 5V: ${compUpsTxt}`);
  setTxt('enWasteTotalBadge', `Total Hilang: ${wasteTxt}`);
  setTxt('enSimPreview', `Perkiraan: ${Number(rates.perDayWh || 0).toFixed(1)} Wh/hari · ${activeEffCalcMode === 'manual' ? 'Coba Hitung' : 'Data Live'}`);
  setTxt('enLedgerPreview', `Beban 12V: ${comp12vTxt} · UPS 5V: ${compUpsTxt} · Hilang: ${wasteTxt}`);

  const battGrossInW = inst.battChargeGrossW || (inst.battInW + inst.lossBattW);
  const battGrossInWh = curH.battInWh + curH.lossBattWh;
  const refFlow = isInst
    ? Math.max(inst.pvW, compLoadW, battGrossInW, inst.battOutW, inst.upsOutW, 0.1)
    : Math.max(curH.pvWh, compLoadWh, battGrossInWh, curH.battOutWh, upsTotalWh, 0.00001);

  renderLedgerRows('enComponentRows', [
    { helpKey: 'en_item_pv', label: 'Listrik Masuk Panel Surya', w: inst.pvW, wh: curH.pvWh, color: '#f59e0b', desc: pvOk ? 'Dibaca langsung dari sensor Panel Surya' : 'Diperkirakan dari terang cahaya matahari', tip: pvOk ? 'Dibaca langsung dari sensor di jalur Panel Surya.' : 'Diperkirakan dari terang cahaya matahari di sensor cahaya.' },
    { helpKey: 'en_item_load', label: 'Beban Jalur 12V (Dari Panel/Aki)', w: load12vW, wh: load12vWh, color: '#0284c7', desc: 'Hanya motor penggerak & penurun tegangan 12V (ESP32 terpisah di UPS 5V)', tip: 'Listrik yang benar-benar ditarik dari jalur Panel/Aki 12V.' },
    { helpKey: 'en_item_servo', label: 'Motor Penggerak Panel (12V → 6.5V)', w: inst.servoW, wh: curH.servoWh, color: '#007aff', desc: 'Tenaga gerak saat panel memutar arah', tip: 'Listrik tambahan saat motor menggeser panel mengikuti matahari.' },
    { helpKey: 'en_item_idle', label: 'Siaga Penurun Tegangan & Motor (12V)', w: inst.idle12vW, wh: curH.idle12vWh, color: '#60a5fa', desc: 'Listrik kecil saat motor diam menunggu', tip: 'Listrik siaga kecil saat motor dalam posisi diam.' },
    { helpKey: 'en_item_esp', label: 'Otak Alat (ESP32 & WiFi · UPS 5V)', w: inst.esp32W, wh: curH.esp32Wh, color: '#7c3aed', desc: 'Diambil dari Baterai Cadangan UPS 5V (tidak ambil dari Panel/Aki)', tip: 'Listrik untuk otak alat ESP32 dan koneksi WiFi dari UPS 5V.' },
    { helpKey: 'en_item_sensor', label: 'Sensor Cahaya, Jam & Daya (UPS 5V)', w: inst.sensorsW, wh: curH.sensorsWh, color: '#14b8a6', desc: 'Disuplai 3.3V dari ESP32 / UPS 5V', tip: 'Pemakaian listrik sangat kecil untuk sensor cahaya, jam, dan daya.' },
    { helpKey: 'en_item_batt_in', label: 'Mengalir Mengisi Aki 12V (+)', w: battGrossInW, wh: battGrossInWh, color: '#16a34a', desc: `Tersimpan bersih ${isInst ? inst.battInW.toFixed(2) + 'W' : fmtEnergyVal(curH.battInWh)} ke aki`, tip: 'Kelebihan listrik panel yang masuk menabung ke aki 12V.' },
    { helpKey: 'en_item_batt_out', label: 'Keluar dari Aki 12V (-)', w: inst.battOutW, wh: curH.battOutWh, color: '#ef4444', desc: 'Cadangan aki dipakai saat mendung/malam', tip: 'Listrik yang diambil dari aki 12V saat matahari tidak mencukupi.' },
    { helpKey: 'en_item_scc', label: 'Dipakai Pengatur Cas & Kabel', w: inst.lossSccW, wh: curH.lossSccWh, color: '#f97316', desc: 'Pemakaian pengatur cas aki & susut kabel', tip: 'Listrik kecil untuk pengatur cas aki dan susut alami kabel.' },
    { helpKey: 'en_item_ups', label: 'Dari Baterai Cadangan 5V', w: inst.upsOutW, wh: upsTotalWh, color: '#a855f7', desc: 'Penopang daya khusus otak ESP32 & sensor', tip: 'Total tarikan dari baterai cadangan 5V untuk ESP32 dan sensor.' }
  ], refFlow, isInst);

  const refWaste = isInst ? Math.max(inst.pvPotentialW || inst.pvW, inst.wasteW, 0.1) : Math.max(totalPotWh, curH.wasteWh, 0.00001);
  renderLedgerRows('enWasteRows', [
    { helpKey: 'en_waste_aoi', label: 'Hilang Karena Sudut Panel Miring', w: inst.lossAoiW, wh: curH.lossAoiWh, color: '#f59e0b', desc: 'Cahaya terlewat saat posisi panel belum tegak lurus', tip: 'Makin lurus panel menghadap matahari, bagian ini makin kecil.' },
    { helpKey: 'en_waste_buck', label: 'Hangat Penurun Tegangan Motor', w: inst.lossBuckW, wh: curH.lossBuckWh, color: '#ef4444', desc: 'Hangat wajar saat menurunkan 12V ke ~6.5V untuk motor', tip: 'Sekitar 12% dari listrik 12V wajar berubah menjadi hangat ringan.' },
    { helpKey: 'en_waste_scc', label: 'Susut Pengatur Cas & Kabel Panel', w: inst.lossSccW, wh: curH.lossSccWh, color: '#f97316', desc: 'Susut alami di kabel panel & pengatur cas', tip: 'Susut ringan di kabel panel dan pengatur cas aki.' },
    { helpKey: 'en_waste_batt', label: 'Hangat Saat Mengisi Aki 12V', w: inst.lossBattW, wh: curH.lossBattWh, color: '#8b5cf6', desc: 'Hangat ringan alami saat aki sedang diisi', tip: 'Sekitar 12% dari listrik cas wajar berubah menjadi hangat ringan di aki.' },
    { helpKey: 'en_waste_ups', label: 'Hangat Penaik Tegangan Baterai 5V', w: inst.lossUpsW, wh: curH.lossUpsWh, color: '#64748b', desc: 'Hangat wajar saat menaikkan daya baterai ke 5V', tip: 'Hangat ringan saat menaikkan tegangan baterai cadangan ke 5V.' }
  ], refWaste, isInst);

  const canvasWrap = document.getElementById('energyCanvasWrap');
  const inspBar = document.getElementById('energyChartInspector');
  const rawWrap = document.getElementById('energyRawTableWrap');
  if (activeEnergyChartMode === 'raw') {
    if (canvasWrap) canvasWrap.style.display = 'none';
    if (inspBar) inspBar.style.display = 'none';
    if (rawWrap) rawWrap.style.display = 'flex';
    updateEnChartTooltip(null);
    renderEnergyRawTable();
  } else {
    if (rawWrap) rawWrap.style.display = 'none';
    if (canvasWrap) canvasWrap.style.display = 'block';
    drawEnergyDetailChart(series);
  }

  renderSimpleEnergyGuide(view, pvOk, hLbl, isInst);
}

function getActiveRawRows() {
  const srvRaw = (serverEnergyReport && serverEnergyReport.horizon === activeEnergyHorizon && Array.isArray(serverEnergyReport.rawSeries))
    ? serverEnergyReport.rawSeries
    : [];
  const rows = srvRaw.length > 0 ? srvRaw : clientRawSamples;
  // Filter clientRawSamples by horizon if server rawSeries isn't available yet
  if (srvRaw.length > 0) return srvRaw;
  const now = Date.now();
  const winMs = activeEnergyHorizon === '1s' ? 15000 : (activeEnergyHorizon === '1m' ? 60000 : 3600000);
  const sliced = rows.filter((r) => (r.tsMs || now) >= now - winMs);
  return (sliced.length > 0 ? sliced : rows).slice(0, 80);
}

function renderEnergyRawTable() {
  const rows = getActiveRawRows();
  const sum = EM.summarizeRawTelemetry(rows);
  setTxt('rawSumCount', String(sum.count));
  setTxt('rawSumL1', sum.count ? `${sum.avgRaw1} · ${sum.avgMv1} mV` : '-- / -- mV');
  setTxt('rawSumL2', sum.count ? `${sum.avgRaw2} · ${sum.avgMv2} mV` : '-- / -- mV');
  setTxt('rawSumBus', sum.count ? `${sum.minBusV.toFixed(2)}–${sum.maxBusV.toFixed(2)} V` : '-- V');
  setTxt('rawSumShunt', sum.count ? `${sum.peakShuntMv.toFixed(1)} mV` : '-- mV');
  setTxt('rawSumSag', sum.count ? `${sum.maxSagMv} mV` : '-- mV');

  const firstTs = rows[0]?.tsMs || rows[0]?.tsIso || 0;
  const key = `${activeEnergyHorizon}|${rows.length}|${firstTs}`;
  if (key === lastRawRenderKey) return;
  lastRawRenderKey = key;

  const tbody = document.getElementById('energyRawTbody');
  if (!tbody) return;
  if (!rows.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 12;
    td.className = 'raw-empty-cell';
    td.textContent = 'Menunggu sampel telemetri mentah...';
    tr.appendChild(td);
    tbody.replaceChildren(tr);
    return;
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  const frag = document.createDocumentFragment();
  for (const r of rows) {
    const tr = document.createElement('tr');
    const dt = new Date(r.tsMs || Date.parse(r.tsIso || '') || Date.now());
    const tStr = `${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`;
    const r1 = Number(r.raw1 ?? 0);
    const m1 = Number(r.mv1 ?? 0);
    const r2 = Number(r.raw2 ?? 0);
    const m2 = Number(r.mv2 ?? 0);
    const dAdc = r1 - r2;
    const loadV = Number(r.loadV ?? 0);
    const shuntMv = Number(r.shuntMv ?? 0);
    const loadMa = Math.round(Number(r.loadMa ?? 0));
    const loadW = Number(r.loadW ?? 0);
    const pvStr = r.pvOk
      ? `${Number(r.pvV || 0).toFixed(2)}V · ${Number(r.pvShuntMv || 0).toFixed(1)}mV`
      : `Est ${Number(r.pvW || 0).toFixed(2)}W`;
    const v33 = Math.round(Number(r.v33BaseMv || 0));
    const sag = Math.round(Number(r.sag3v3 || 0));
    const deg = Math.round(Number(r.deg ?? 90));
    const aoi = Number(r.aoi ?? 0).toFixed(1);

    const cells = [
      { txt: tStr },
      { txt: `${r1} / 4095` },
      { txt: `${m1} mV` },
      { txt: `${r2} / 4095` },
      { txt: `${m2} mV` },
      { txt: `${dAdc >= 0 ? '+' : ''}${dAdc}`, cls: Math.abs(dAdc) > 150 ? 'raw-warn' : '' },
      { txt: `${loadV.toFixed(3)} V`, cls: loadV >= 12.4 ? 'raw-pos' : (loadV > 0 && loadV < 11.8 ? 'raw-neg' : '') },
      { txt: `${shuntMv.toFixed(2)} mV` },
      { txt: `${loadMa} mA · ${loadW.toFixed(2)} W` },
      { txt: pvStr },
      { txt: `${v33 > 0 ? v33 + 'mV' : '--'} · Sag ${sag}mV`, cls: sag >= 150 ? 'raw-neg' : '' },
      { txt: `${deg}° · ${aoi}°` }
    ];
    for (const c of cells) {
      const td = document.createElement('td');
      if (c.cls) td.className = c.cls;
      td.textContent = c.txt;
      tr.appendChild(td);
    }
    frag.appendChild(tr);
  }
  tbody.replaceChildren(frag);
}

async function fetchServerEnergy() {
  if (energyFetchInFlight) return;
  energyFetchInFlight = true;
  const url = IS_LOCAL
    ? `${API_BASE}/api/energy?horizon=${encodeURIComponent(activeEnergyHorizon)}`
    : `${CF_API_BASE}/api/energy?dev=${encodeURIComponent(mqttDevId)}&horizon=${encodeURIComponent(activeEnergyHorizon)}`;
  try {
    const r = await fetchWithTimeout(url, IS_LOCAL ? { cache: 'no-store' } : {}, 4500);
    if (!r.ok) return;
    const data = await r.json();
    if (data && data.ok) {
      serverEnergyReport = data;
      if (activeViewName === 'energy') renderEnergyAnalytics();
    }
  } catch {} finally {
    energyFetchInFlight = false;
  }
}

function setEnergyHorizon(h) {
  activeEnergyHorizon = h;
  energyPinnedIdx = null;
  energyKeyIdx = null;
  document.querySelectorAll('[data-ehorizon]').forEach((b) => b.classList.toggle('active', b.dataset.ehorizon === h));
  renderEnergyAnalytics();
  fetchServerEnergy();
}

document.querySelectorAll('[data-ehorizon]').forEach((btn) => {
  btn.addEventListener('click', () => setEnergyHorizon(btn.dataset.ehorizon));
});
document.querySelectorAll('[data-echartmode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeEnergyChartMode = btn.dataset.echartmode || 'flow';
    energyKeyIdx = null;
    document.querySelectorAll('[data-echartmode]').forEach((b) => b.classList.toggle('active', b.dataset.echartmode === activeEnergyChartMode));
    renderEnergyAnalytics();
  });
});

function wireCollapsibleAccordion(btnId, bodyId) {
  const btn = document.getElementById(btnId);
  const body = document.getElementById(bodyId);
  if (!btn || !body) return;
  btn.addEventListener('click', () => {
    const nextOpen = body.hidden;
    body.hidden = !nextOpen;
    btn.setAttribute('aria-expanded', String(nextOpen));
  });
}
wireCollapsibleAccordion('btnEnSimToggle', 'enSimBody');
wireCollapsibleAccordion('btnEnLedgerToggle', 'enLedgerBody');
{
  const gBtn = document.getElementById('btnEnGuideToggle');
  const gBody = document.getElementById('enGuideBody');
  if (gBtn && gBody) {
    gBtn.addEventListener('click', () => {
      const nextOpen = gBody.hidden;
      gBody.hidden = !nextOpen;
      gBtn.setAttribute('aria-expanded', String(nextOpen));
      if (nextOpen) {
        lastEnGuideHtml = '';
        renderSimpleEnergyGuide();
      }
    });
  }
  document.querySelectorAll('[data-wmchan]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextChan = btn.dataset.wmchan === 'load' ? 'load' : 'pv';
      activeWattMeterChannel = nextChan;
      document.querySelectorAll('[data-wmchan]').forEach((b) => {
        const isAct = b.dataset.wmchan === activeWattMeterChannel;
        b.classList.toggle('active', isAct);
        b.setAttribute('aria-pressed', String(isAct));
      });
      renderWattMeterDisplays(lastSmoothedStatus || lastRenderedStatus || latestInaCardStatus || {});
    });
  });

  function cycleWattMeterQueueMode() {
    const curPos = WM_QUEUE_MODES.indexOf(activeWattMeterQueueMode);
    activeWattMeterQueueMode = WM_QUEUE_MODES[(curPos + 1) % WM_QUEUE_MODES.length];
    if (activeWattMeterQueueMode === 'auto') activeWattMeterQueueIdx = 0;
    renderWattMeterDisplays(lastSmoothedStatus || lastRenderedStatus || latestInaCardStatus || {});
  }
  document.querySelectorAll('[data-wmqueue-btn]').forEach((cell) => {
    cell.addEventListener('click', cycleWattMeterQueueMode);
    cell.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        cycleWattMeterQueueMode();
      }
    });
  });
  if (!wmQueueTimerId) {
    wmQueueTimerId = setInterval(() => {
      if (activeWattMeterQueueMode !== 'auto') return;
      activeWattMeterQueueIdx = (activeWattMeterQueueIdx + 1) % WM_QUEUE_ORDER.length;
      renderWattMeterDisplays(lastSmoothedStatus || lastRenderedStatus || latestInaCardStatus || {});
    }, 2500);
  }
}

document.querySelectorAll('[data-effmode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextMode = btn.dataset.effmode === 'manual' ? 'manual' : 'live';
    if (nextMode === 'manual') {
      const simBody = document.getElementById('enSimBody');
      const simBtn = document.getElementById('btnEnSimToggle');
      if (simBody && simBody.hidden) {
        simBody.hidden = false;
        if (simBtn) simBtn.setAttribute('aria-expanded', 'true');
      }
      if (activeEffCalcMode !== 'manual') {
        const curIn = getManualEffInputs();
        const allZero = curIn.pvWh === 0 && curIn.servoWh === 0 && curIn.esp32Wh === 0 && curIn.sensorsWh === 0;
        if (allZero || !manualEffSyncedOnce) {
          syncManualInputsFromLive(getCurrentLiveEfficiency());
          manualEffSyncedOnce = true;
        }
      }
    }
    activeEffCalcMode = nextMode;
    document.querySelectorAll('[data-effmode]').forEach((b) => b.classList.toggle('active', b.dataset.effmode === activeEffCalcMode));
    renderEnergyAnalytics();
  });
});

['effInPv', 'effInServo', 'effInEsp', 'effInSensor'].forEach((id) => {
  const el = document.getElementById(id);
  if (el) {
    el.addEventListener('input', () => {
      manualEffSyncedOnce = true;
      if (activeEffCalcMode !== 'manual') {
        activeEffCalcMode = 'manual';
        document.querySelectorAll('[data-effmode]').forEach((b) => b.classList.toggle('active', b.dataset.effmode === 'manual'));
      }
      renderEnergyAnalytics();
    });
  }
});

const btnEffSyncLive = document.getElementById('btnEffSyncLive');
if (btnEffSyncLive) {
  btnEffSyncLive.addEventListener('click', () => {
    syncManualInputsFromLive(getCurrentLiveEfficiency());
    manualEffSyncedOnce = true;
    renderEnergyAnalytics();
  });
}

const energyCanvas = document.getElementById('energyDetailChart');
if (energyCanvas) {
  const pickIdxFromClientX = (clientX) => {
    if (!lastEnergyRenderedSeries.length) return null;
    const rect = energyCanvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const leftPad = 52, rightPad = 14;
    const plotW = Math.max(40, rect.width - leftPad - rightPad);
    if (x < leftPad || x > rect.width - rightPad) return null;
    const slotW = plotW / lastEnergyRenderedSeries.length;
    return Math.max(0, Math.min(lastEnergyRenderedSeries.length - 1, Math.floor((x - leftPad) / slotW)));
  };
  energyCanvas.addEventListener('pointermove', (e) => {
    const rect = energyCanvas.getBoundingClientRect();
    energyHoverX = e.clientX - rect.left;
    energyKeyIdx = null;
    renderEnergyAnalytics();
  });
  energyCanvas.addEventListener('pointerdown', (e) => {
    const rect = energyCanvas.getBoundingClientRect();
    energyHoverX = e.clientX - rect.left;
    const idx = pickIdxFromClientX(e.clientX);
    if (idx !== null) {
      energyPinnedIdx = (energyPinnedIdx === idx) ? null : idx;
      renderEnergyAnalytics();
    }
  });
  energyCanvas.addEventListener('pointerleave', () => {
    energyHoverX = null;
    renderEnergyAnalytics();
  });
  energyCanvas.addEventListener('keydown', (e) => {
    const len = lastEnergyRenderedSeries.length;
    if (len === 0) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      energyHoverX = null;
      energyKeyIdx = energyKeyIdx === null ? len - 1 : Math.max(0, energyKeyIdx - 1);
      renderEnergyAnalytics();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      energyHoverX = null;
      energyKeyIdx = energyKeyIdx === null ? len - 1 : Math.min(len - 1, energyKeyIdx + 1);
      renderEnergyAnalytics();
    } else if (e.key === 'Escape') {
      energyKeyIdx = null;
      energyPinnedIdx = null;
      renderEnergyAnalytics();
    }
  });
  energyCanvas.addEventListener('blur', () => {
    if (energyKeyIdx !== null) {
      energyKeyIdx = null;
      renderEnergyAnalytics();
    }
  });
  const enWrap = document.getElementById('energyCanvasWrap');
  if (enWrap && typeof ResizeObserver !== 'undefined') {
    const enRo = new ResizeObserver(() => {
      if (activeViewName === 'energy' && activeEnergyChartMode !== 'raw') renderEnergyAnalytics();
    });
    enRo.observe(enWrap);
  }
  window.addEventListener('resize', () => {
    if (activeViewName === 'energy') renderEnergyAnalytics();
  });
}

const btnEnInspClose = document.getElementById('btnEnInspClose');
if (btnEnInspClose) {
  btnEnInspClose.addEventListener('click', () => {
    energyPinnedIdx = null;
    renderEnergyAnalytics();
  });
}

const btnExportRawCsv = document.getElementById('btnExportRawCsv');
if (btnExportRawCsv) {
  btnExportRawCsv.addEventListener('click', () => {
    const rows = getActiveRawRows();
    const csv = EM.buildRawTelemetryCsv(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `solartracker-raw-adc-${activeEnergyHorizon}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });
}

fetchServerEnergy();
setInterval(() => {
  if (IS_LOCAL || (!document.hidden && activeViewName === 'energy')) {
    fetchServerEnergy();
  }
}, IS_LOCAL ? 2000 : 60000);

// ==================== SIMPLIFIED #inaPowerCard MODULE ====================
// Interactive PV vs 12V Load Area Chart (Crosshair + Tooltip + A11y),
// Collapsible Technical Accordion, and Plain-Indonesian Info Popovers.

const INA_HELP_CATALOG = {
  ldr_sensor: {
    title: 'Sensor Cahaya Timur & Barat',
    desc: 'Dua sensor cahaya (LDR) di sisi kiri dan kanan panel yang membandingkan mana sisi matahari yang lebih terang. Jika sisi Timur lebih terang, motor akan memiringkan panel ke Timur hingga kedua sensor seimbang.',
    range: 'Normal: persentase naik mulus saat terkena cahaya terang, status NORMAL.'
  },
  ldr_voltage: {
    title: 'Tegangan Sensor Cahaya (mV)',
    desc: 'Besar tegangan listrik (milivolt) pada pin sensor cahaya (LDR) yang dibaca ESP32 antara 0 hingga 3300 mV. Makin terang cahaya, tegangannya makin berubah.',
    range: 'Normal: 150 – 3100 mV.'
  },
  ldr_stability: {
    title: 'Rentang Stabil Sensor (Min / Maks & SD)',
    desc: 'Angka terendah dan tertinggi dalam beberapa detik terakhir beserta goyangannya (SD). Makin kecil SD, makin tenang dan bersih sinyal sensor.',
    range: 'Stabil: SD di bawah 25.'
  },
  ldr_polarity: {
    title: 'Respon Cahaya (Normal / Terbalik)',
    desc: 'Menunjukkan apakah angka sensor naik saat terkena terang (Normal) atau turun saat terkena terang (Terbalik). Alat menyesuaikan otomatis agar panel selalu mengejar matahari.',
    range: 'Normal: ADC naik saat terang.'
  },
  light_chart: {
    title: 'Grafik Cahaya Live',
    desc: 'Menampilkan pergerakan cahaya sisi Timur, sisi Barat, listrik yang masuk dari Panel Surya (W), dan ketepatan arah panel secara langsung dari waktu ke waktu. Klik tombol di atas grafik untuk menyalakan/mematikan garis tertentu.',
    range: 'Normal siang hari: garis Timur dan Barat saling berdekatan karena panel mengikuti matahari.'
  },
  dev_summary: {
    title: 'Kesehatan Perangkat ESP32',
    desc: 'Ringkasan cepat kondisi otak alat (ESP32): suhu chip, kekuatan sinyal WiFi, lama menyala, kestabilan listrik 3.3V, jumlah gerak motor, dan waktu aktif mengikuti matahari.',
    range: 'Sehat: suhu di bawah 55°C, Stabilitas Listrik "Aman" (0× drop).'
  },
  dev_temp: {
    title: 'Suhu Chip ESP32 (°C)',
    desc: 'Suhu internal prosesor utama ESP32 yang memantau sensor dan mengirim data dashboard.',
    range: 'Normal: 32°C – 55°C.'
  },
  dev_wifi: {
    title: 'Kekuatan Sinyal WiFi (dBm)',
    desc: 'Kualitas sinyal WiFi antara ESP32 dan router. Semakin dekat ke 0 (misal -50 dBm), semakin kuat.',
    range: 'Ideal: di atas -72 dBm.'
  },
  dev_uptime: {
    title: 'Waktu Nyala & Mulai Ulang',
    desc: 'Lama ESP32 hidup tanpa mati dan jumlah restart (Mulai #).',
    range: 'Sehat: waktu nyala terus berjalan tanpa restart mendadak.'
  },
  dev_power: {
    title: 'Stabilitas Listrik 3.3V',
    desc: 'Memantau apakah tegangan 3.3V ESP32 tetap stabil atau sempat drop saat motor bergerak.',
    range: 'Sehat: 0× drop dan penurunan di bawah 40 mV.'
  },
  dev_moves: {
    title: 'Gerak Motor Penggerak',
    desc: 'Total jumlah gerakan motor servo dan lama motor aktif menarik daya.',
    range: 'Normal: bergerak halus mengikuti matahari tanpa bolak-balik.'
  },
  dev_track: {
    title: 'Waktu Ikut Matahari',
    desc: 'Total waktu panel aktif mengikuti matahari dibanding waktu diam (sudah pas) dan redup.',
    range: 'Siang cerah normalnya banyak waktu di posisi Diam (pas).'
  },
  ups_state: {
    title: 'Status Cas / Dipakai Baterai 5V',
    desc: 'Menunjukkan apakah baterai cadangan 2×18650 sedang diisi (Cas USB 5V), penuh, atau sedang dipakai (Discharge) menopang ESP32.',
    range: 'Colok charger USB 5V bila sisa turun di bawah 25%.'
  },
  ups_last_chg: {
    title: 'Terakhir Cas & Terakhir Penuh',
    desc: 'Waktu terakhir baterai cadangan 5V menerima pengisian daya dan terakhir penuh 100%.',
    range: 'Isi ulang tiap 18–24 jam bila tanpa suplai USB permanen.'
  },
  ups_daily_used: {
    title: 'Pemakaian Baterai 5V Hari Ini',
    desc: 'Total mAh dan Wh yang sudah keluar dari baterai cadangan 5V hari ini untuk menyalakan ESP32 & sensor.',
    range: 'Pemakaian 24 jam penuh ESP32 sekitar ~20.5 Wh.'
  },
  ups_chg_time: {
    title: 'Lama Cas & Perkiraan Penuh',
    desc: 'Durasi pengisian baterai cadangan 5V dan perkiraan jam tersisa hingga 100%.',
    range: 'Cas dari 0% ke 100% sekitar 6–8 jam.'
  },
  ups_usage_rates: {
    title: 'Energi Dipakai (Jam / Hari / Minggu)',
    desc: 'Perkiraan pemakaian listrik baterai 5V per jam, per hari (24 jam), dan per minggu (7 hari).',
    range: 'Stabil ~0.85 Wh/jam · ~20.5 Wh/hari · ~143 Wh/minggu.'
  },
  ups_chg_rates: {
    title: 'Cas Masuk & Kebutuhan Cas per Hari',
    desc: 'Total Wh cas masuk hari ini dibanding kebutuhan cas harian agar baterai cadangan 5V tidak habis.',
    range: 'Kebutuhan cas ~24.1 Wh/hari (~169 Wh/minggu).'
  },
  servo_ctrl: {
    title: 'Penggerak Panel (Motor Servo)',
    desc: 'Mengatur kemiringan panel surya antara batas Timur dan Barat. Gunakan mode Otomatis untuk mengikuti cahaya, Ikut Jam saat banyak awan, Gabungan untuk hasil paling stabil, atau Manual untuk uji gerak. Buka "Pengaturan Lanjutan" untuk mengatur batas aman, geser sudut, dan jadwal terbit/terbenam.',
    range: 'Rentang aman bawaan: 15° (Timur) sampai 165° (Barat), 90° = posisi datar tengah.'
  },
  diag_status: {
    title: 'Status & Diagnosis Alat',
    desc: 'Memeriksa kondisi sensor, arah gerak motor, dan listrik secara otomatis. Jika ada kabel lepas, arah motor terbalik, atau listrik sempat drop, penjelasannya langsung muncul di sini beserta langkah perbaikannya.',
    range: 'Sehat: status "Semua Normal" dan kondisi cahaya "Seimbang" atau "Mengikuti".'
  },
  cal_quick: {
    title: 'Uji & Kalibrasi Cepat',
    desc: 'Gunakan "Tes Terpandu" untuk mengecek kedua sensor cahaya langkah demi langkah, atau tekan "Set Gelap 0%" saat sensor ditutup dan "Set Terang 100%" saat terkena cahaya terang agar pembacaan akurat sesuai kondisi ruangan/lapangan.',
    range: 'Cukup dilakukan sekali saat pemasangan baru atau pindah lokasi.'
  },
  dbg_tools: {
    title: 'Alat Ekspor & Uji Mandiri',
    desc: 'Salin laporan lengkap untuk dibagikan saat mengecek masalah, unduh tabel Excel (CSV) untuk laporan, atau jalankan Tes Mandiri 8 Titik guna memeriksa seluruh sensor dan koneksi secara otomatis.',
    range: 'Aman dijalankan kapan saja tanpa mengubah setelan kalibrasi.'
  },
  dbg_terminal: {
    title: 'Catatan Sistem & Perintah Langsung',
    desc: 'Menampilkan rekaman pesan langsung dari otak alat (ESP32) secara berurutan. Kamu bisa menyaring berdasarkan tingkat kepentingan atau mengirim perintah singkat lewat kotak di bagian bawah.',
    range: 'Normal: sisa memori ESP32 stabil di atas 120 KB dan tanpa pesan Error berulang.'
  },
  chk_readiness: {
    title: 'Checklist Kesiapan Alat (7 Titik)',
    desc: 'Daftar periksa otomatis yang memastikan kabel USB, kestabilan listrik, versi program, kedua sensor cahaya, motor penggerak, dan jam alat semuanya siap sebelum alat dipakai di luar ruangan.',
    range: 'Target siap lapangan: minimal 6–7 titik berstatus hijau (Aman/Normal).'
  },
  chk_matrix: {
    title: 'Tabel Pembacaan Sensor Cahaya',
    desc: 'Membandingkan angka mentah, tegangan (mV), persentase cahaya, kestabilan sinyal, dan rentang kalibrasi antara sensor sisi Timur dan Barat secara berdampingan.',
    range: 'Sehat: tegangan 150–3100 mV, kestabilan sinyal < 25, dan kondisi OK.'
  },
  chk_hardware: {
    title: 'Info Perangkat & Jalur Kabel (Pin ESP32)',
    desc: 'Panduan cepat pin yang terpasang di alat asli sesuai tampilan 3D: jam RTC (0x68), sensor daya beban INA #1 (0x40), dan sensor daya panel INA #2 (0x41, pad A0 disambung) berbagi jalur I2C bersama di Pin 21 (SDA) dan Pin 22 (SCL), dengan jalur cadangan opsional Pin 25/26.',
    range: 'Pastikan kabel minus (GND) keempat bagian terhubung bersama dan Error I2C = 0.'
  },
  rig3d_hud: {
    title: 'Data Langsung di Tampilan 3D',
    desc: 'Sudut panel, persentase cahaya Timur/Barat, daya masuk Panel Surya, dan Total Pemakaian Alat (+ESP32) diambil dari sumber hitung yang sama dengan Tab 1 dan Tab 2.',
    range: 'Klik komponen atau kabel mana saja di 3D untuk melihat jalur sambungannya.'
  },
  servo_target_range: {
    title: 'Target Sudut & Batas Aman Motor',
    desc: 'Target adalah sudut tujuan yang sedang dituju panel, sedangkan Batas Aman membatasi gerakan Timur–Barat agar panel tidak menabrak rangka atau menarik kabel.',
    range: 'Bawaan aman: 15° – 165° (90° = datar tepat ke atas).'
  },
  servo_motion: {
    title: 'Status Gerak & Selisih Cahaya (%)',
    desc: 'Menunjukkan apakah panel sedang diam karena cahaya sudah seimbang (selisih dalam ±5%) atau sedang memutar mengejar sisi yang lebih terang.',
    range: 'Ideal saat matahari pas: selisih -5% sampai +5%.'
  },
  servo_light_vec: {
    title: 'Arah & Intensitas Cahaya (Lux & W/m²)',
    desc: 'Memperkirakan arah datang cahaya utama, tingkat terang (Lux), dan intensitas energi surya (W/m²) dari sensor cahaya Timur & Barat.',
    range: 'Berawan: 10.000–35.000 lux · Terik langsung: > 50.000 lux.'
  },
  servo_clock_sched: {
    title: 'Target Jadwal Jam Matahari',
    desc: 'Sudut acuan panel berdasarkan jam real-time dari Terbit sampai Terbenam, atau sudut Parkir Malam saat di luar jadwal siang.',
    range: 'Pastikan jam WIB sesuai agar jadwal matahari tepat.'
  },
  servo_modes: {
    title: 'Mode Operasi Penggerak & Tombol Hentikan',
    desc: 'Otomatis ikut sensor cahaya, Ikut Jam ikut jadwal matahari, Gabungan menggabungkan keduanya, Manual diatur lewat slider, dan Hentikan langsung mengunci motor.',
    range: 'Rekomendasi harian: Gabungan atau Otomatis.'
  },
  servo_astro: {
    title: 'Posisi Matahari & Ketepatan Arah Panel',
    desc: 'Menampilkan tinggi matahari di atas cakrawala, arah (azimut), serta ketepatan persentase cahaya matahari yang tertangkap lurus oleh panel.',
    range: 'Sangat baik di siang hari: Ketepatan di atas 95%.'
  },
  servo_adv_state: {
    title: 'Trim, Arah Motor & Status Motor',
    desc: 'Trim adalah koreksi geser halus dudukan servo, Arah Motor mengatur arah putar Normal/Dibalik, dan Status Motor menunjukkan motor Aktif atau Siaga hemat daya.',
    range: 'Normal saat panel diam: Status Motor = Siaga.'
  },
  servo_limits: {
    title: 'Tombol Posisi & Batas Aman Rangka',
    desc: 'Atur posisi cepat (Ke Tengah, Parkir Malam), simpan pagar sudut Timur/Barat & sudut parkir ke memori ESP32, atau balik arah putar jika terbalik.',
    range: 'Uji pelan di mode Manual sebelum menyimpan batas.'
  },
  servo_trim_cal: {
    title: 'Kalibrasi Halus Sudut (Trim & Reset)',
    desc: 'Luruskan posisi datar 90° secara elektronik lewat Geser -2°/+2° atau Set Tengah tanpa membongkar horn servo, serta reset trim/batas ke bawaan.',
    range: 'Ideal: Trim antara -15° sampai +15°.'
  },
  servo_schedule_geo: {
    title: 'Jadwal Matahari, Koreksi, Langkah & Lokasi',
    desc: 'Atur jam Terbit/Terbenam, batas Koreksi sensor di mode Gabungan, Langkah minimal hemat aki, dan koordinat Lintang/Bujur lalu klik Simpan Jadwal.',
    range: 'Standar Jakarta (WIB): 06:00–18:00, Koreksi ±15°, Langkah 4°, (-6.20, 106.82).'
  },
  watt_meter: {
    title: 'Watt Meter Aktual (Spek Alat Fisik 0–60V 100A)',
    desc: 'Bagian atas menampilkan Arus (A) & Tegangan (V), kanan bawah Daya sesaat (W). Khusus kiri bawah (Data Queue) di alat fisik berputar otomatis tiap ~2 detik menampilkan 5 nilai selama durasi menyala (bukan per hari): Ah (total arus × durasi), Wh (total energi), Ap (arus puncak), Vm (tegangan terendah), dan Wp (daya puncak).',
    range: 'Kenapa alat fisik sering reset ke 0? Karena tidak punya RTC/memori dan mengambil daya dari SOURCE (min ~4.8V). Klik kotak kiri bawah untuk mengunci Ah/Wh/Ap/Vm/Wp.'
  },
  status: {
    title: 'Status Listrik & Sensor Utama',
    desc: 'Menampilkan kondisi listrik alat saat ini. Sensor beban mengukur listrik dari Aki 12V ke motor penggerak, sedangkan sensor panel mengukur langsung listrik masuk dari panel surya.',
    range: 'Normal siang hari: Cas Surya atau Aki Penuh. Malam hari: Pakai Aki.'
  },
  aki: {
    title: 'Sisa Tenaga & Tegangan Aki 12V',
    desc: 'Persentase sisa tenaga di aki utama 12V yang menggerakkan motor panel surya, beserta perkiraan berapa lama lagi aki bisa bertahan pada pemakaian saat ini.',
    range: 'Normal: 12.0 V – 13.8 V (Aman di atas 50%). Waspada jika di bawah 11.8 V.'
  },
  pv: {
    title: 'Listrik Masuk dari Panel Surya',
    desc: 'Jumlah tenaga listrik (Watt) yang sedang dihasilkan panel surya detik ini dan total tenaga terkumpul hari ini (Wh). Semakin cerah matahari dan pas arah panel, angkanya semakin besar.',
    range: 'Siang cerah: 5 W – 20 W · Mendung: 1 W – 5 W · Malam: 0 W.'
  },
  load: {
    title: 'Listrik Dipakai Alat 12V (Motor Penggerak)',
    desc: 'Listrik (Watt & mA) yang sedang dipakai oleh motor penggerak panel. Angka akan naik sebentar saat panel bergerak mengikuti matahari, lalu turun kembali saat diam.',
    range: 'Saat diam: 0.2 W – 1.2 W · Saat motor bergerak: 2 W – 8 W.'
  },
  net: {
    title: 'Selisih Listrik Hari Ini (Masuk − Pakai)',
    desc: 'Selisih antara total listrik yang masuk dari panel surya hari ini dikurangi total listrik yang dipakai alat. Tanda plus (+) berarti untung (aki terisi); tanda minus (−) berarti alat lebih banyak mengambil tenaga aki.',
    range: 'Sehat di siang hari: angka positif (+ Wh) dan aki sedang terisi.'
  },
  chart: {
    title: 'Cara Membaca Grafik Listrik (W)',
    desc: 'Area kuning menunjukkan listrik masuk dari Panel Surya, sedangkan area biru menunjukkan listrik yang dipakai alat. Jika kuning lebih tinggi dari biru, listrik sedang surplus dan mengisi aki. Arahkan kursor atau sentuh grafik untuk melihat angka tiap detik.',
    range: 'Ideal siang hari: grafik kuning konsisten di atas grafik biru.'
  },
  car: {
    title: 'Detail Pengisian & Kondisi Aki',
    desc: 'Menunjukkan seberapa baik tenaga dari panel surya tersimpan ke dalam aki berdasarkan kenaikan tegangan aki, arus tertinggi yang tercatat, serta sisa tenaga yang dibutuhkan agar aki penuh.',
    range: 'Pengisian baik: di atas 80% · Sedang: 50% – 80%.'
  },
  tracking: {
    title: 'Ketepatan Arah Panel ke Matahari',
    desc: 'Menunjukkan seberapa pas permukaan panel menghadap arah cahaya matahari. Semakin mendekati 100%, semakin banyak cahaya matahari yang bisa diubah menjadi listrik.',
    range: 'Arah sangat baik: 90% – 100%.'
  },
  ups: {
    title: 'Baterai Cadangan 5V (Otak ESP32)',
    desc: 'Sisa baterai cadangan 2×18650 yang khusus menyalakan ESP32, WiFi, dan sensor supaya alat tetap online meskipun aki 12V sedang dimatikan.',
    range: 'Aman: di atas 30% (lebih dari 5 jam). Penuh: sekitar 4.15–4.20 V.'
  },
  en_overview: {
    title: 'Ringkasan Listrik Masuk & Pemakaian Alat',
    desc: 'Membandingkan listrik yang masuk dari panel surya dengan seluruh listrik yang dipakai motor penggerak, ESP32, dan sensor pada rentang waktu yang dipilih. Data riwayat tersimpan otomatis ke database.',
    range: 'Mandiri listrik: Masuk vs Pakai minimal 100% di siang hari.'
  },
  en_ratio: {
    title: 'Perbandingan Masuk vs Pakai',
    desc: 'Rumus: (Listrik Masuk Panel dibagi Total Listrik Dipakai) × 100%. Garis tengah 100% artinya pas. Di atas 100% berarti listrik lebih banyak masuk daripada dipakai, sehingga sisanya mengisi aki.',
    range: 'Surplus sehat: ≥ 125% · Pas: 95% – 124% · Kurang: < 95%.'
  },
  en_pv: {
    title: 'Listrik dari Panel Surya',
    desc: 'Pada pilihan "Saat Ini", angka tampil dalam Watt (W) seperti layar Watt Meter fisik. Pada pilihan 1 Menit hingga 1 Bulan, angka dijumlahkan tiap detik menjadi Watt-jam (Wh) dan disimpan otomatis.',
    range: 'Siang cerah: sekitar 4 – 18 W (atau 4 – 18 Wh setiap 1 jam).'
  },
  en_load: {
    title: 'Total Listrik Dipakai Alat',
    desc: 'Gabungan pemakaian listrik dari motor penggerak panel, otak alat ESP32 + WiFi, serta sensor cahaya dan jam. Diambil dari sensor beban alat ditambah perkiraan pemakaian ESP32.',
    range: 'Pemakaian normal: sekitar 1.1 – 2.2 W (hemat listrik).'
  },
  en_conv: {
    title: 'Efisiensi Pemakaian Listrik',
    desc: 'Persentase listrik dari panel yang benar-benar bermanfaat (dipakai alat dan masuk ke aki) dibandingkan total listrik yang hilang karena arah panel miring atau panas wajar rangkaian.',
    range: 'Baik: 65% – 85%. Menurun bila panel belum menghadap tepat ke matahari.'
  },
  en_chart: {
    title: 'Cara Membaca Grafik Listrik',
    desc: 'Gunakan tombol mode di kanan untuk melihat Ringkasan, rincian Per Bagian, aliran Aki & Panel, Listrik Hilang, atau Data Sensor. Arahkan kursor atau sentuh grafik untuk melihat angka detailnya.',
    range: 'Klik batang grafik untuk mengunci angka yang sedang dilihat.'
  },
  en_sim: {
    title: 'Coba Hitung Manual & Perkiraan Pemakaian',
    desc: 'Pilih "Coba Hitung" untuk mencoba angka simulasi (misalnya cuaca mendung atau menambah beban) tanpa mengubah data sensor asli. Di bawahnya tampil perkiraan per jam, hari, minggu, dan bulan.',
    range: 'Perkiraan harian memakai patokan sekitar 10 jam matahari efektif per hari.'
  },
  en_ledger: {
    title: 'Rincian Pemakaian Bagian Alat & Listrik Hilang',
    desc: 'Kolom kiri merinci ke mana listrik dipakai di tiap bagian alat. Kolom kanan menjelaskan listrik yang hilang karena arah panel sedikit miring atau berubah jadi panas wajar pada rangkaian.',
    range: 'Panas wajar rangkaian sekitar 10–15% adalah hal normal.'
  },
  en_comp_ledger: {
    title: 'Aliran Listrik & Pemakaian Alat',
    desc: 'Merinci sumber listrik masuk dari panel surya, pemakaian tiap bagian alat (motor, siaga 12V, ESP32, sensor), serta aliran mengisi atau menarik dari Aki 12V dan Baterai 5V.',
    range: 'Saat siang cerah, listrik masuk panel idealnya lebih besar dari total pemakaian alat.'
  },
  en_waste_ledger: {
    title: 'Listrik yang Hilang / Hangat',
    desc: 'Memecah energi yang tidak jadi kerja berguna: karena sudut panel masih miring terhadap matahari dan panas wajar di penurun tegangan 12V→6V, pengatur cas, pengisian aki, dan konverter baterai 5V.',
    range: 'Panas wajar komponen elektronik biasanya sekitar 10–20% dari daya yang lewat.'
  },
  en_mode_flow: {
    title: 'Tab Ringkasan (Aliran Listrik)',
    desc: 'Menampilkan gambaran besar 4 garis utama sekaligus: listrik masuk Panel Surya, total pemakaian semua alat, aliran Aki 12V (positif mengisi / negatif dipakai), dan total listrik hilang.',
    range: 'Bagus: garis kuning (Panel) berada di atas garis biru (Alat) sehingga aki terisi.'
  },
  en_mode_components: {
    title: 'Tab Per Bagian (Rincian Pemakaian)',
    desc: 'Memecah beban alat menjadi 4 bagian terpisah: gerak Motor Servo, siaga jalur 12V, otak ESP32 + WiFi, dan sensor kecil agar mudah melihat bagian mana yang paling boros.',
    range: 'Normal: motor hanya melonjak sebentar saat menggeser panel, selebihnya datar.'
  },
  en_mode_battery: {
    title: 'Tab Aki & Panel (Tabungan Listrik)',
    desc: 'Fokus memantau kesehatan tabungan listrik: persentase isi Aki 12V dan Baterai Cadangan 5V dibandingkan dengan daya masuk panel surya sepanjang waktu.',
    range: 'Aman: Aki 12V terjaga di atas 50% dan tren naik selama siang hari.'
  },
  en_mode_waste: {
    title: 'Tab Listrik Hilang (Panas & Sudut)',
    desc: 'Grafik tumpuk yang memisahkan 5 penyebab hilangnya listrik: sudut panel meleset, panas penurun tegangan 12V→6V, pengatur cas, efisiensi kimia aki, dan konverter baterai 5V.',
    range: 'Jika lapisan kuning (Sudut Miring) paling tebal, cek arah servo atau kalibrasi sensor cahaya.'
  },
  en_mode_raw: {
    title: 'Tab Data Mentah Sensor',
    desc: 'Tabel angka asli langsung dari chip ESP32 dan sensor daya (ADC LDR1/LDR2, mV, tegangan Aki 12V, shunt arus, drop 3.3V, dan sudut panel) yang bisa diunduh sebagai CSV.',
    range: 'Normal: tegangan 3.3V stabil dan sensor cahaya tidak mentok di 0 atau 4095.'
  },
  en_raw: {
    title: 'Tabel Data Sensor Mentah',
    desc: 'Menampilkan angka asli langsung dari pembacaan chip ESP32 dan sensor listrik untuk mengecek apakah kabel dan sensor bekerja dengan normal.',
    range: 'Normal: tegangan 3.3V stabil dan sensor cahaya tidak mentok di 0 atau 4095.'
  }
};

let latestInaCardStatus = null;
let lastInaGuideHtml = '';

function escInaHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getInaLaymanData(status, includeEnergyCtx = false) {
  if (!window.SolarEnergyMath || typeof window.SolarEnergyMath.buildInaLaymanExplanations !== 'function') {
    return null;
  }
  const st = status || latestInaCardStatus || lastRenderedStatus || {};
  let energyCtx = null;
  if (includeEnergyCtx && typeof getMergedEnergyView === 'function') {
    try {
      const view = getMergedEnergyView();
      const hLabelMap = {
        '1s': 'Saat Ini (Live)',
        '1m': '1 Menit Terakhir',
        '1h': '1 Jam Terakhir',
        '24h': 'Hari Ini (24 Jam)',
        '7d': '1 Minggu (7 Hari)',
        '30d': '1 Bulan (30 Hari)'
      };
      const pvOk = (st && st.pv && typeof st.pv.ok === 'boolean')
        ? st.pv.ok
        : !!(serverEnergyReport?.pvOk || serverEnergyReport?.source === 'INA219_0x41');
      energyCtx = {
        inst: view.inst,
        curH: (view.horizons && view.horizons[activeEnergyHorizon]) || view.horizons?.['1h'],
        rates: view.rates,
        horizonLabel: hLabelMap[activeEnergyHorizon] || '1 Jam Terakhir',
        isInstant: activeEnergyHorizon === '1s',
        pvOk
      };
    } catch {}
  }
  return window.SolarEnergyMath.buildInaLaymanExplanations(st, energyCtx);
}

function renderInaLaymanGuideGrid(status) {
  const data = getInaLaymanData(status);
  if (!data) return;
  setTxt('inaGuidePreview', data.previewBadge);
  const body = document.getElementById('inaGuideBody');
  const grid = document.getElementById('inaGuideGrid');
  if (!grid || (body && body.hidden)) return;
  const html = data.items.map((item) => {
    const srcCls = item.sourceKind === 'measured'
      ? 'is-measured'
      : (item.sourceKind === 'estimated' ? 'is-estimated' : 'is-offline');
    return [
      `<article class="ina-guide-item" role="listitem">`,
      `  <div class="ina-guide-item-head">`,
      `    <h3 class="ina-guide-item-title">${escInaHtml(item.title)}</h3>`,
      `    <span class="ina-guide-src mono ${srcCls}">${escInaHtml(item.sourceTag)}</span>`,
      `  </div>`,
      `  <div class="ina-guide-row"><span class="ina-guide-k">Dari Mana Asalnya</span><span>${escInaHtml(item.origin)}</span></div>`,
      `  <div class="ina-guide-row"><span class="ina-guide-k">Perumpamaan Gampang</span><span>${escInaHtml(item.analogy)}</span></div>`,
      `  <div class="ina-guide-formula"><span class="ina-guide-k" style="display:block;margin-bottom:2px">Cara Hitungnya</span><span>${escInaHtml(item.formula)}</span></div>`,
      `  <div class="ina-guide-live"><span class="ina-guide-live-lbl">Hitungan Detik Ini</span><span class="mono">${escInaHtml(item.liveCalc)}</span></div>`,
      `  <div class="ina-guide-range"><strong>Patokan Normal:</strong> ${escInaHtml(item.normalRange)}</div>`,
      `</article>`
    ].join('');
  }).join('');
  if (html !== lastInaGuideHtml) {
    lastInaGuideHtml = html;
    grid.innerHTML = html;
  }
}

let lastEnGuideHtml = '';

function renderWattMeterDisplays(status) {
  if (!window.SolarEnergyMath || typeof window.SolarEnergyMath.computeWattMeterReadout !== 'function') return;
  const st = status || lastRenderedStatus || latestInaCardStatus || {};
  const wm = window.SolarEnergyMath.computeWattMeterReadout(st, activeWattMeterChannel);
  const qKey = activeWattMeterQueueMode === 'auto'
    ? WM_QUEUE_ORDER[activeWattMeterQueueIdx % WM_QUEUE_ORDER.length]
    : activeWattMeterQueueMode;
  const qItem = (wm.queue && wm.queue[qKey]) || { text: wm.whText, label: 'Energi Sesi (Wh)' };
  const qLbl = activeWattMeterQueueMode === 'auto'
    ? `${qItem.label} ↻`
    : `${qItem.label} · Kunci`;
  for (const pfx of ['wm1', 'wm2']) {
    setTxt(`${pfx}Amps`, wm.ampsText);
    setTxt(`${pfx}Volts`, wm.voltsText);
    setTxt(`${pfx}Wh`, qItem.text);
    setTxt(`${pfx}QueueLbl`, qLbl);
    setTxt(`${pfx}Watts`, wm.wattsText);
    setTxt(`${pfx}Status`, `${wm.channelLabel} · ${wm.statusText}`);
    setTxt(`${pfx}Peak`, wm.peakText);
  }
}

function renderSimpleEnergyGuide(viewOpt, pvOkOpt, hLblOpt, isInstOpt) {
  if (!window.SolarEnergyMath || typeof window.SolarEnergyMath.buildSimpleEnergyGuide !== 'function') return;
  const st = lastRenderedStatus || latestInaCardStatus || {};
  const view = viewOpt || (typeof getMergedEnergyView === 'function' ? getMergedEnergyView() : null);
  const hLabelMap = {
    '1s': 'Saat Ini (Live)',
    '1m': '1 Menit Terakhir',
    '1h': '1 Jam Terakhir',
    '24h': 'Hari Ini (24 Jam)',
    '7d': '1 Minggu (7 Hari)',
    '30d': '1 Bulan (30 Hari)'
  };
  const pvOk = (typeof pvOkOpt === 'boolean')
    ? pvOkOpt
    : ((st && st.pv && typeof st.pv.ok === 'boolean')
      ? st.pv.ok
      : !!(serverEnergyReport?.pvOk || serverEnergyReport?.source === 'INA219_0x41'));
  const energyCtx = view ? {
    inst: view.inst,
    curH: (view.horizons && view.horizons[activeEnergyHorizon]) || view.horizons?.['1h'],
    rates: view.rates,
    horizonLabel: hLblOpt || hLabelMap[activeEnergyHorizon] || 'Saat Ini (Live)',
    isInstant: (typeof isInstOpt === 'boolean') ? isInstOpt : (activeEnergyHorizon === '1s'),
    pvOk
  } : null;

  const guide = window.SolarEnergyMath.buildSimpleEnergyGuide(st, energyCtx);
  setTxt('enGuidePreview', guide.previewBadge);

  const body = document.getElementById('enGuideBody');
  const container = document.getElementById('enGuideContent');
  if (!container || (body && body.hidden)) return;

  const html = `<div class="ina-guide-grid" role="list">` + guide.cards.map((item) => {
    const srcCls = item.sourceKind === 'measured'
      ? 'is-measured'
      : (item.sourceKind === 'estimated' ? 'is-estimated' : 'is-offline');
    return [
      `<article class="ina-guide-item" role="listitem">`,
      `  <div class="ina-guide-item-head">`,
      `    <h3 class="ina-guide-item-title">${escInaHtml(item.title)}</h3>`,
      `    <span class="ina-guide-src mono ${srcCls}">${escInaHtml(item.sourceTag)}</span>`,
      `  </div>`,
      `  <div class="ina-guide-row"><span class="ina-guide-k">Dari Mana Asalnya</span><span>${escInaHtml(item.origin)}</span></div>`,
      `  <div class="ina-guide-row"><span class="ina-guide-k">Perumpamaan Gampang</span><span>${escInaHtml(item.analogy)}</span></div>`,
      `  <div class="ina-guide-formula"><span class="ina-guide-k" style="display:block;margin-bottom:2px">Cara Hitungnya</span><span>${escInaHtml(item.formula)}</span></div>`,
      `  <div class="ina-guide-live"><span class="ina-guide-live-lbl">Hitungan Sekarang (${escInaHtml(guide.horizonLabel)})</span><span class="mono">${escInaHtml(item.liveCalc)}</span></div>`,
      `  <div class="ina-guide-range"><strong>Catatan:</strong> ${escInaHtml(item.normalRange)}</div>`,
      `</article>`
    ].join('');
  }).join('') + `</div>`;

  if (html !== lastEnGuideHtml) {
    lastEnGuideHtml = html;
    container.innerHTML = html;
  }
}

function updateInaLaymanGuide(status) {
  latestInaCardStatus = status || latestInaCardStatus;
  renderInaLaymanGuideGrid(latestInaCardStatus);
}

function updateInaVerdictBanner(tone, msg) {
  const banner = document.getElementById('inaVerdictBanner');
  const txt = document.getElementById('inaVerdictText');
  if (txt) txt.textContent = msg;
  if (banner) banner.className = `ina-v2-verdict ${tone || 'is-neutral'}`;
}

function updateInaChartLiveDelta(pvW, loadW, inaOk) {
  const el = document.getElementById('inaChartLiveDelta');
  if (!el) return;
  if (!inaOk && pvW <= 0) {
    el.textContent = 'Selisih: -- W';
    el.className = 'ina-v2-delta mono';
    return;
  }
  const diff = pvW - loadW;
  if (Math.abs(diff) < 0.02) {
    el.textContent = 'Seimbang 0.00 W';
    el.className = 'ina-v2-delta mono';
  } else if (diff > 0) {
    el.textContent = `Surplus +${diff.toFixed(2)} W`;
    el.className = 'ina-v2-delta mono is-pos';
  } else {
    el.textContent = `Defisit ${diff.toFixed(2)} W`;
    el.className = 'ina-v2-delta mono is-neg';
  }
}

const inaPowerTrendHistory = [];
const INA_TREND_MAX_PTS = 120;
let lastInaTrendSampleAt = 0;
let inaAreaChartRafId = 0;
const inaAreaSeries = { pv: true, load: true };
let inaAreaHoverIdx = null;
let inaAreaLayout = null;

function pushInaPowerTrendSample(sample) {
  const now = sample.ts || Date.now();
  if (inaPowerTrendHistory.length > 0 && (now - lastInaTrendSampleAt) < 950) return;
  lastInaTrendSampleAt = now;
  inaPowerTrendHistory.push({
    ts: now,
    pvW: Math.max(0, Number(sample.pvW || 0)),
    loadW: Math.max(0, Number(sample.loadW || 0)),
    busV: sample.busV,
    soc: sample.soc,
    pvMeasured: !!sample.pvMeasured
  });
  if (inaPowerTrendHistory.length > INA_TREND_MAX_PTS) {
    inaPowerTrendHistory.shift();
    if (inaAreaHoverIdx !== null) {
      inaAreaHoverIdx = Math.max(0, inaAreaHoverIdx - 1);
    }
  }
}

function scheduleInaAreaChartDraw() {
  if (activeViewName !== 'live') return;
  if (inaAreaChartRafId) return;
  inaAreaChartRafId = requestAnimationFrame(() => {
    inaAreaChartRafId = 0;
    drawInaPowerAreaChart();
  });
}

function fmtClockShort(tsMs) {
  const d = new Date(tsMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function updateInaChartTooltip(idx) {
  const tip = document.getElementById('inaChartTooltip');
  const wrap = document.getElementById('inaPowerChartWrap');
  if (!tip || !wrap || idx === null || !inaAreaLayout || !inaPowerTrendHistory[idx]) {
    if (tip) tip.hidden = true;
    return;
  }
  const pt = inaPowerTrendHistory[idx];
  const diff = pt.pvW - pt.loadW;
  const diffSign = diff >= 0 ? '+' : '';
  const diffLabel = diff >= 0 ? 'Surplus' : 'Defisit';
  const diffCls = diff >= 0 ? 'ina-tip-pos' : 'ina-tip-neg';
  const pvPrefix = pt.pvMeasured ? '' : '~';
  const akiTxt = (pt.busV !== null && pt.busV !== undefined)
    ? `${pt.busV.toFixed(2)} V${pt.soc !== null ? ` (${pt.soc}%)` : ''}`
    : 'Belum aktif';

  tip.innerHTML = [
    `<div class="ina-tip-time mono">${fmtClockShort(pt.ts)}</div>`,
    `<div class="ina-tip-row"><span class="ina-tip-key"><span class="ina-swatch sw-pv"></span>Panel Surya</span><span class="ina-tip-val mono">${pvPrefix}${pt.pvW.toFixed(2)} W</span></div>`,
    `<div class="ina-tip-row"><span class="ina-tip-key"><span class="ina-swatch sw-load"></span>Beban 12V</span><span class="ina-tip-val mono">${pt.loadW.toFixed(2)} W</span></div>`,
    `<div class="ina-tip-row ina-tip-sep"><span class="ina-tip-key">${diffLabel}</span><span class="ina-tip-val mono ${diffCls}">${diffSign}${diff.toFixed(2)} W</span></div>`,
    `<div class="ina-tip-row"><span class="ina-tip-key">Aki 12V</span><span class="ina-tip-val mono">${akiTxt}</span></div>`
  ].join('');
  tip.hidden = false;

  const { xAt, wCss } = inaAreaLayout;
  const px = xAt(idx);
  const tipW = tip.offsetWidth || 190;
  const preferRight = px + 14 + tipW <= wCss - 8;
  const left = preferRight ? (px + 14) : Math.max(8, px - tipW - 14);
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = '10px';
}

function drawInaPowerAreaChart() {
  const c = document.getElementById('inaPowerAreaChart');
  const wrap = document.getElementById('inaPowerChartWrap');
  if (!c || !wrap) return;
  const wCss = Math.max(220, Math.floor(wrap.clientWidth || c.clientWidth || 640));
  const hCss = Math.max(140, Math.floor(wrap.clientHeight || 176));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (c.width !== wCss * dpr || c.height !== hCss * dpr) {
    c.width = wCss * dpr;
    c.height = hCss * dpr;
  }

  const ctx = c.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, wCss, hCss);

  const lPad = 42;
  const rPad = 14;
  const tPad = 14;
  const bPad = 24;
  const plotW = Math.max(40, wCss - lPad - rPad);
  const plotH = Math.max(40, hCss - tPad - bPad);

  const pts = inaPowerTrendHistory;
  const showPv = !!inaAreaSeries.pv;
  const showLoad = !!inaAreaSeries.load;

  // Empty / waiting state
  if (pts.length < 2) {
    ctx.strokeStyle = 'rgba(60, 60, 67, 0.08)';
    ctx.lineWidth = 1;
    [0, 0.5, 1].forEach((frac) => {
      const y = tPad + frac * plotH;
      ctx.beginPath();
      ctx.moveTo(lPad, y);
      ctx.lineTo(wCss - rPad, y);
      ctx.stroke();
    });
    ctx.fillStyle = '#86868b';
    ctx.font = '500 12px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Menunggu sampel daya live (terisi otomatis setiap 1 detik)...', lPad + plotW / 2, tPad + plotH / 2 + 4);
    ctx.restore();
    inaAreaLayout = null;
    updateInaChartTooltip(null);
    return;
  }

  if (!showPv && !showLoad) {
    ctx.fillStyle = '#86868b';
    ctx.font = '500 12px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Aktifkan minimal satu seri (Panel PV atau Beban 12V) di atas.', wCss / 2, hCss / 2 + 4);
    ctx.restore();
    inaAreaLayout = null;
    updateInaChartTooltip(null);
    return;
  }

  let peakW = 1.0;
  for (let i = 0; i < pts.length; i++) {
    if (showPv && pts[i].pvW > peakW) peakW = pts[i].pvW;
    if (showLoad && pts[i].loadW > peakW) peakW = pts[i].loadW;
  }
  const niceStep = peakW <= 2 ? 0.5 : (peakW <= 5 ? 1 : (peakW <= 12 ? 3 : 5));
  const maxY = Math.ceil((peakW * 1.18) / niceStep) * niceStep;

  const n = pts.length;
  const xAt = (i) => lPad + (i / Math.max(1, n - 1)) * plotW;
  const yAt = (val) => tPad + plotH - (Math.max(0, Math.min(maxY, val)) / maxY) * plotH;
  inaAreaLayout = { lPad, rPad, tPad, bPad, plotW, plotH, wCss, hCss, xAt, yAt, n };

  // Subtle horizontal gridlines + Y labels (Watts)
  const ticks = 4;
  ctx.font = '500 10.5px "JetBrains Mono", ui-monospace, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let t = 0; t <= ticks; t++) {
    const frac = t / ticks;
    const val = maxY * (1 - frac);
    const y = tPad + frac * plotH;
    ctx.strokeStyle = t === ticks ? 'rgba(60, 60, 67, 0.14)' : 'rgba(60, 60, 67, 0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(lPad, y);
    ctx.lineTo(wCss - rPad, y);
    ctx.stroke();

    ctx.fillStyle = '#86868b';
    const lbl = maxY < 4 ? `${val.toFixed(1)}W` : `${Math.round(val)}W`;
    ctx.fillText(lbl, lPad - 6, y);
  }

  // X-axis time labels (start, middle, end)
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#86868b';
  const xIdxs = n >= 6 ? [0, Math.floor((n - 1) / 2), n - 1] : [0, n - 1];
  xIdxs.forEach((idx, pos) => {
    ctx.textAlign = pos === 0 ? 'left' : (pos === xIdxs.length - 1 ? 'right' : 'center');
    ctx.fillText(fmtClockShort(pts[idx].ts), xAt(idx), tPad + plotH + 7);
  });

  // Helper to draw filled area + stroke
  const drawAreaSeries = (accessor, strokeColor, topFill, botFill) => {
    const grad = ctx.createLinearGradient(0, tPad, 0, tPad + plotH);
    grad.addColorStop(0, topFill);
    grad.addColorStop(1, botFill);

    ctx.beginPath();
    ctx.moveTo(xAt(0), tPad + plotH);
    for (let i = 0; i < n; i++) {
      ctx.lineTo(xAt(i), yAt(accessor(pts[i])));
    }
    ctx.lineTo(xAt(n - 1), tPad + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = xAt(i);
      const y = yAt(accessor(pts[i]));
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();
  };

  if (showPv) {
    drawAreaSeries((p) => p.pvW, '#d97706', 'rgba(245, 158, 11, 0.24)', 'rgba(245, 158, 11, 0.02)');
  }
  if (showLoad) {
    drawAreaSeries((p) => p.loadW, '#007aff', 'rgba(0, 122, 255, 0.16)', 'rgba(0, 122, 255, 0.01)');
  }

  // Vertical crosshair & snapped markers
  if (inaAreaHoverIdx !== null && pts[inaAreaHoverIdx]) {
    const idx = inaAreaHoverIdx;
    const cx = xAt(idx);
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(29, 29, 31, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx, tPad);
    ctx.lineTo(cx, tPad + plotH);
    ctx.stroke();
    ctx.restore();

    const drawMarker = (y, fill) => {
      ctx.beginPath();
      ctx.arc(cx, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = fill;
      ctx.stroke();
    };
    if (showPv) drawMarker(yAt(pts[idx].pvW), '#d97706');
    if (showLoad) drawMarker(yAt(pts[idx].loadW), '#007aff');
    updateInaChartTooltip(idx);
  } else {
    updateInaChartTooltip(null);
  }

  ctx.restore();
}

function initInaPowerCardInteractions() {
  // 1. Series filter toggles
  document.querySelectorAll('.ina-series-btn[data-inaseries]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.inaseries;
      if (!key || !(key in inaAreaSeries)) return;
      inaAreaSeries[key] = !inaAreaSeries[key];
      btn.classList.toggle('active', inaAreaSeries[key]);
      btn.setAttribute('aria-pressed', String(inaAreaSeries[key]));
      drawInaPowerAreaChart();
    });
  });

  // 2. Interactive crosshair (pointer, touch & keyboard Left/Right/Escape)
  const canvas = document.getElementById('inaPowerAreaChart');
  if (canvas) {
    const pickIdxFromClientX = (clientX) => {
      if (!inaAreaLayout || inaPowerTrendHistory.length < 2) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const clamped = Math.max(inaAreaLayout.lPad, Math.min(inaAreaLayout.lPad + inaAreaLayout.plotW, x));
      const frac = (clamped - inaAreaLayout.lPad) / Math.max(1, inaAreaLayout.plotW);
      return Math.round(frac * (inaPowerTrendHistory.length - 1));
    };

    canvas.addEventListener('pointermove', (e) => {
      const idx = pickIdxFromClientX(e.clientX);
      if (idx !== inaAreaHoverIdx) {
        inaAreaHoverIdx = idx;
        drawInaPowerAreaChart();
      }
    });

    canvas.addEventListener('pointerdown', (e) => {
      const idx = pickIdxFromClientX(e.clientX);
      inaAreaHoverIdx = idx;
      drawInaPowerAreaChart();
    });

    canvas.addEventListener('pointerleave', () => {
      if (inaAreaHoverIdx !== null) {
        inaAreaHoverIdx = null;
        drawInaPowerAreaChart();
      }
    });

    canvas.addEventListener('keydown', (e) => {
      const len = inaPowerTrendHistory.length;
      if (len < 2) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        inaAreaHoverIdx = inaAreaHoverIdx === null ? len - 1 : Math.max(0, inaAreaHoverIdx - 1);
        drawInaPowerAreaChart();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        inaAreaHoverIdx = inaAreaHoverIdx === null ? len - 1 : Math.min(len - 1, inaAreaHoverIdx + 1);
        drawInaPowerAreaChart();
      } else if (e.key === 'Escape') {
        inaAreaHoverIdx = null;
        drawInaPowerAreaChart();
      }
    });

    canvas.addEventListener('blur', () => {
      if (inaAreaHoverIdx !== null) {
        inaAreaHoverIdx = null;
        drawInaPowerAreaChart();
      }
    });

    const wrap = document.getElementById('inaPowerChartWrap');
    if (wrap && typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (activeViewName === 'live') scheduleInaAreaChartDraw();
      });
      ro.observe(wrap);
    }
    window.addEventListener('resize', () => {
      if (activeViewName === 'live') scheduleInaAreaChartDraw();
    });
  }

  // 3. Collapsible Technical Details Accordion
  const accBtn = document.getElementById('btnInaDetailsToggle');
  const accBody = document.getElementById('inaDetailsBody');
  if (accBtn && accBody) {
    accBtn.addEventListener('click', () => {
      const nextOpen = accBody.hidden;
      accBody.hidden = !nextOpen;
      accBtn.setAttribute('aria-expanded', String(nextOpen));
      if (nextOpen) {
        requestAnimationFrame(() => drawUpsPowerChart());
      }
    });
  }

  // 3b. Collapsible Layman Data Provenance & Live Formula Guide inside #inaPowerCard
  const guideBtn = document.getElementById('btnInaGuideToggle');
  const guideBody = document.getElementById('inaGuideBody');
  if (guideBtn && guideBody) {
    guideBtn.addEventListener('click', () => {
      const nextOpen = guideBody.hidden;
      guideBody.hidden = !nextOpen;
      guideBtn.setAttribute('aria-expanded', String(nextOpen));
      if (nextOpen) {
        lastInaGuideHtml = '';
        renderInaLaymanGuideGrid(latestInaCardStatus);
      }
    });
  }
  // 3c. Collapsible Servo Advanced Controls & Solar Schedule Accordion (macOS Progressive Disclosure)
  const servoAdvBtn = document.getElementById('btnServoAdvToggle');
  const servoAdvBody = document.getElementById('servoAdvBody');
  if (servoAdvBtn && servoAdvBody) {
    servoAdvBtn.addEventListener('click', () => {
      const nextOpen = servoAdvBody.hidden;
      servoAdvBody.hidden = !nextOpen;
      servoAdvBtn.setAttribute('aria-expanded', String(nextOpen));
    });
  }

  renderInaLaymanGuideGrid(latestInaCardStatus);

  // 4. Aesthetic macOS Light Frosted-Glass Quick-Look Popover + Right-Edge Inspector Sheet
  let pop = document.getElementById('inaInfoPopover');
  if (!pop) {
    pop = document.createElement('div');
    pop.id = 'inaInfoPopover';
    pop.className = 'ina-info-popover';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-modal', 'false');
    pop.hidden = true;
    document.body.appendChild(pop);
  }

  let drawer = document.getElementById('macInfoDrawer');
  if (!drawer) {
    drawer = document.createElement('aside');
    drawer.id = 'macInfoDrawer';
    drawer.className = 'mac-info-drawer';
    drawer.setAttribute('aria-label', 'Panel Panduan Singkat');
    drawer.hidden = true;
    document.body.appendChild(drawer);
  }

  const TAB_INFO_GROUPS = {
    live: {
      eyebrow: 'Tab 1 · Monitor & Servo',
      keys: [
        'watt_meter', 'aki', 'pv', 'load', 'net',
        'ups', 'ups_state', 'ups_daily_used', 'ups_chg_time', 'ups_usage_rates', 'ups_chg_rates',
        'ldr_sensor', 'ldr_voltage', 'ldr_stability', 'ldr_polarity',
        'light_chart', 'servo_ctrl', 'servo_target_range', 'servo_motion', 'servo_light_vec', 'servo_clock_sched',
        'servo_modes', 'servo_astro', 'servo_adv_state', 'servo_limits', 'servo_trim_cal', 'servo_schedule_geo',
        'diag_status', 'cal_quick',
        'dev_summary', 'dev_temp', 'dev_wifi', 'dev_uptime', 'dev_power', 'dev_moves', 'dev_track'
      ]
    },
    energy: {
      eyebrow: 'Tab 2 · Energi & Efisiensi',
      keys: [
        'en_overview', 'watt_meter', 'en_ratio', 'en_pv', 'en_load', 'en_conv',
        'en_mode_flow', 'en_mode_components', 'en_mode_battery', 'en_mode_waste', 'en_mode_raw',
        'en_comp_ledger', 'en_waste_ledger', 'en_horizon', 'en_sim'
      ]
    },
    debug: {
      eyebrow: 'Tab 3 · Serial & Diagnostik',
      keys: ['dbg_tools', 'dbg_terminal']
    },
    check: {
      eyebrow: 'Tab 4 · Checklist & Matriks',
      keys: ['chk_readiness', 'chk_matrix', 'chk_hardware']
    },
    twin3d: {
      eyebrow: 'Tab 5 · Rendering 3D',
      keys: ['rig3d_hud']
    }
  };

  let activeBtn = null;
  let activeDrawerKey = null;

  const resolveHelpItem = (key) => {
    const isEnergyKey = String(key || '').startsWith('en_');
    const layman = getInaLaymanData(latestInaCardStatus || lastRenderedStatus, isEnergyKey);
    const liveItem = (layman && layman.byKey && layman.byKey[key]) ? layman.byKey[key] : null;
    const baseItem = INA_HELP_CATALOG[key] || null;
    if (!liveItem && !baseItem) return null;
    return {
      title: (liveItem && liveItem.title) || (baseItem && baseItem.title) || 'Info',
      desc: (baseItem && baseItem.desc) || (liveItem && liveItem.desc) || '',
      origin: (liveItem && liveItem.origin) || '',
      formula: (liveItem && liveItem.formula) || '',
      liveCalc: (liveItem && liveItem.liveCalc) || '',
      analogy: (liveItem && liveItem.analogy) || '',
      range: (liveItem && liveItem.range) || (baseItem && baseItem.range) || ''
    };
  };

  const hidePopover = () => {
    if (activeBtn) {
      activeBtn.setAttribute('aria-expanded', 'false');
      activeBtn = null;
    }
    pop.classList.remove('is-open');
    pop.hidden = true;
  };

  const hideDrawer = () => {
    activeDrawerKey = null;
    drawer.classList.remove('is-open');
    setTimeout(() => {
      if (!activeDrawerKey) drawer.hidden = true;
    }, 180);
  };

  const renderDrawer = (key) => {
    const item = resolveHelpItem(key);
    if (!item) return;
    activeDrawerKey = key;
    const grp = TAB_INFO_GROUPS[activeViewName] || TAB_INFO_GROUPS.live;
    const listKeys = grp.keys.includes(key) ? grp.keys : [key, ...grp.keys];

    const detailRows = [];
    if (item.origin) detailRows.push(`<div class="ina-pop-more-row"><strong>Asal Data</strong>${escInaHtml(item.origin)}</div>`);
    if (item.formula) detailRows.push(`<div class="ina-pop-more-row"><strong>Rumus Sederhana</strong>${escInaHtml(item.formula)}</div>`);
    if (item.analogy) detailRows.push(`<div class="ina-pop-more-row"><strong>Perumpamaan</strong>${escInaHtml(item.analogy)}</div>`);

    const listHtml = listKeys.map((k) => {
      const it = resolveHelpItem(k);
      if (!it) return '';
      const activeCls = k === key ? ' is-active' : '';
      return `<button type="button" class="mac-drawer-item${activeCls}" data-drawer-key="${escInaHtml(k)}"><span>${escInaHtml(it.title)}</span><span class="mac-drawer-chev">›</span></button>`;
    }).join('');

    drawer.innerHTML = [
      `<div class="mac-drawer-head">`,
      `  <div><span class="mac-drawer-eyebrow">${escInaHtml(grp.eyebrow)}</span><h3 class="mac-drawer-title">Panduan Singkat</h3></div>`,
      `  <button type="button" class="ina-pop-close" id="btnCloseMacDrawer" aria-label="Tutup panel panduan">×</button>`,
      `</div>`,
      `<div class="mac-drawer-body">`,
      `  <div class="mac-drawer-spotlight">`,
      `    <div class="mac-drawer-spot-title">${escInaHtml(item.title)}</div>`,
      `    <p class="mac-drawer-spot-desc">${escInaHtml(item.desc)}</p>`,
      item.liveCalc ? `<div class="ina-pop-live-chip"><strong>Angka Saat Ini</strong><span class="mono">${escInaHtml(item.liveCalc)}</span></div>` : '',
      item.range ? `<div class="ina-pop-range"><strong>Patokan:</strong> ${escInaHtml(item.range)}</div>` : '',
      detailRows.length ? `<div class="ina-pop-more-body">${detailRows.join('')}</div>` : '',
      `  </div>`,
      `  <div>`,
      `    <div class="mac-drawer-group-lbl">Topik Lain di Halaman Ini</div>`,
      `    <div class="mac-drawer-list">${listHtml}</div>`,
      `  </div>`,
      `</div>`
    ].join('');

    drawer.querySelector('#btnCloseMacDrawer')?.addEventListener('click', hideDrawer);
    drawer.querySelectorAll('[data-drawer-key]').forEach((b) => {
      b.addEventListener('click', () => renderDrawer(b.dataset.drawerKey));
    });

    drawer.hidden = false;
    requestAnimationFrame(() => drawer.classList.add('is-open'));
  };

  const positionPopover = (btn) => {
    const rect = btn.getBoundingClientRect();
    const popW = pop.offsetWidth || 312;
    const popH = pop.offsetHeight || 160;
    const margin = 12;
    let left = rect.left + rect.width / 2 - popW / 2;
    left = Math.max(margin, Math.min(window.innerWidth - popW - margin, left));
    let top = rect.bottom + 8;
    if (top + popH > window.innerHeight - margin) {
      top = rect.top - popH - 8;
    }
    top = Math.max(margin, Math.min(window.innerHeight - popH - margin, top));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  };

  const showPopover = (btn) => {
    const key = btn.dataset.help;
    const item = resolveHelpItem(key);
    if (!item) return;

    if (activeDrawerKey) {
      hidePopover();
      renderDrawer(key);
      return;
    }

    if (activeBtn && activeBtn !== btn) {
      activeBtn.setAttribute('aria-expanded', 'false');
    }
    activeBtn = btn;
    btn.setAttribute('aria-expanded', 'true');

    const moreRows = [];
    if (item.origin) moreRows.push(`<div class="ina-pop-more-row"><strong>Asal Data</strong>${escInaHtml(item.origin)}</div>`);
    if (item.formula) moreRows.push(`<div class="ina-pop-more-row"><strong>Rumus</strong>${escInaHtml(item.formula)}</div>`);
    if (item.analogy) moreRows.push(`<div class="ina-pop-more-row"><strong>Analogi</strong>${escInaHtml(item.analogy)}</div>`);
    const hasMore = moreRows.length > 0;

    // Keep initial summary concise (1-2 plain sentences) so popover stays sleek like macOS Quick Look
    const shortDesc = item.desc.length > 240 ? (item.desc.split('. ')[0] + '.') : item.desc;

    pop.innerHTML = [
      `<div class="ina-pop-head"><span class="ina-pop-title">${escInaHtml(item.title)}</span><button type="button" class="ina-pop-close" aria-label="Tutup penjelasan">×</button></div>`,
      `<p class="ina-pop-desc">${escInaHtml(shortDesc)}</p>`,
      item.liveCalc ? `<div class="ina-pop-live-chip"><strong>Saat Ini</strong><span class="mono">${escInaHtml(item.liveCalc)}</span></div>` : '',
      item.range ? `<div class="ina-pop-range"><strong>Patokan:</strong> ${escInaHtml(item.range)}</div>` : '',
      hasMore ? `<div class="ina-pop-more-body" id="inaPopMoreBody" hidden>${moreRows.join('')}</div>` : '',
      `<div class="ina-pop-foot">`,
      hasMore ? `<button type="button" class="ina-pop-link" id="btnPopToggleMore" aria-expanded="false">Detail rumus ⌄</button>` : `<span class="muted-sm">Klik luar / Esc tutup</span>`,
      `  <button type="button" class="ina-pop-link is-muted" id="btnPopOpenDrawer" title="Buka di panel samping agar tidak menutupi grafik">Panel samping ◫</button>`,
      `</div>`
    ].join('');

    pop.querySelector('.ina-pop-close')?.addEventListener('click', hidePopover);
    const moreBtn = pop.querySelector('#btnPopToggleMore');
    const moreBody = pop.querySelector('#inaPopMoreBody');
    if (moreBtn && moreBody) {
      moreBtn.addEventListener('click', () => {
        const nextOpen = moreBody.hidden;
        moreBody.hidden = !nextOpen;
        moreBtn.setAttribute('aria-expanded', String(nextOpen));
        moreBtn.textContent = nextOpen ? 'Sembunyikan ⌃' : 'Detail rumus ⌄';
        positionPopover(btn);
      });
    }
    pop.querySelector('#btnPopOpenDrawer')?.addEventListener('click', () => {
      hidePopover();
      renderDrawer(key);
    });

    pop.hidden = false;
    positionPopover(btn);
    pop.classList.add('is-open');
  };

  document.querySelectorAll('.ina-info-btn[data-help]').forEach((btn) => {
    btn.setAttribute('aria-expanded', 'false');
    if (!btn.getAttribute('title')) btn.setAttribute('title', 'Klik untuk info singkat');
  });

  // Clean click-only macOS Quick-Look trigger (zero jarring hover wall-of-text!)
  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('.ina-info-btn[data-help]') : null;
    if (btn) {
      e.stopPropagation();
      if (activeBtn === btn) {
        hidePopover();
      } else {
        showPopover(btn);
      }
      return;
    }
    if (activeBtn && !pop.contains(e.target) && !activeBtn.contains(e.target)) {
      hidePopover();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (activeBtn) {
        const btnToFocus = activeBtn;
        hidePopover();
        btnToFocus.focus();
      } else if (activeDrawerKey) {
        hideDrawer();
      }
    }
  });

  window.addEventListener('scroll', (e) => {
    if (activeBtn && e.target !== pop && !pop.contains(e.target)) hidePopover();
  }, true);

  drawInaPowerAreaChart();
}

initInaPowerCardInteractions();


