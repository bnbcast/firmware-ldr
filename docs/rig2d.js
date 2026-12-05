'use strict';

/**
 * Interactive IKEA-Style Assembly Instructions, Parts Inventory, Operation Manual,
 * and Tinkercad/Wokwi-Style Assembly Simulator for SolarTracker ESP32.
 * Pure builders have zero DOM/WebGL dependencies so all modes and stages are unit-tested.
 */

import {
  MIN_BUILD_STAGE,
  FULL_BUILD_STAGE,
  clampBuildStage,
  getBuildStageMeta
} from './rig3d-stages.js';
import {
  getSimStageSpec,
  evaluateSimWireAttempt,
  computeSimLiveState
} from './rig-sim.js';

export const RIG2D_MODES = ['ikea', 'parts', 'ops', 'sim'];

const ZOOM_CALLOUTS = {
  1: { badge: 'USB + I2C', sub: 'LDR1=34 · LDR2=35 · RTC=21/22' },
  2: { badge: '6.5 V ±0.3V', sub: 'Ukur Multimeter sebelum Servo' },
  3: { badge: '0x40 · 12V', sub: 'SCC LOAD+ → VIN+ → VIN−' },
  4: { badge: '5.0 V UPS', sub: 'Cek +/− 2×18650 · Lepas USB' },
  5: { badge: 'O (OFF) FLASH', sub: 'Matikan KCD11 saat Upload' },
  6: { badge: '4× 10kΩ 1:1', sub: 'Wajib < 3.3V ke GPIO32/33' },
  7: { badge: 'PCB SOLDER', sub: 'Common GND Bus · Cek Short' },
  8: { badge: '17.0V · 0x41', sub: 'Pad A0 Disolder · Isolasi PV−' }
};

export const PARTS_INVENTORY = [
  { file: 'part_watt_scc.webp', hotspotId: 'wattmeter', code: 'ST-101', qty: '1x + 1x', name: 'Watt Meter & SCC PWM' },
  { file: 'part_esp32.webp',    hotspotId: 'esp32',     code: 'ST-102', qty: '1x',      name: 'ESP32 GOOUUU V4' },
  { file: 'part_xl4015.webp',   hotspotId: 'xl4015',    code: 'ST-103', qty: '2x',      name: 'XL4015 Buck (6.5V / 17V)' },
  { file: 'part_ina219.webp',   hotspotId: 'ina219',    code: 'ST-104', qty: '2x',      name: 'INA219 (0x40 & 0x41)' },
  { file: 'part_ups.webp',      hotspotId: 'ups',       code: 'ST-105', qty: '1x',      name: 'UPS QF-M6001-2 + 4×10kΩ' },
  { file: 'part_switch.webp',   hotspotId: 'ups_switch',code: 'ST-106', qty: '1x',      name: 'Saklar KCD11 (I/O)' },
  { file: 'part_ldr.webp',      hotspotId: 'ldr',       code: 'ST-107', qty: '2x',      name: 'Modul LDR Timur & Barat' },
  { file: 'part_battery.webp',  hotspotId: 'battery',   code: 'ST-108', qty: '1x',      name: 'Aki VRLA 12V INCOE SA-20' },
  { file: 'part_servo.webp',    hotspotId: 'servo',     code: 'ST-109', qty: '1x',      name: 'Servo MG996R + Engsel' }
];

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Pure model builder for any stage (1..8) and mode ('ikea' | 'parts' | 'ops' | 'sim').
 */
export function buildRig2DModel(stage = FULL_BUILD_STAGE, mode = 'ikea') {
  const s = clampBuildStage(stage);
  const safeMode = RIG2D_MODES.includes(mode) ? mode : 'ikea';
  const stageMeta = getBuildStageMeta(s);
  const spec = getSimStageSpec(s);

  return {
    stage: s,
    stageMeta,
    mode: safeMode,
    spec,
    nodes: spec.modules,
    wires: spec.requiredWires,
    pins: spec.pins,
    zoomCallout: ZOOM_CALLOUTS[s] || ZOOM_CALLOUTS[1]
  };
}

const TOOLS_SVG = `<svg viewBox="0 0 680 112" width="100%" height="84" xmlns="http://www.w3.org/2000/svg">
  <g transform="translate(55,4)" stroke="#111827" stroke-width="2" fill="none" stroke-linecap="round">
    <rect x="16" y="0" width="16" height="30" rx="6" fill="#ffffff"/>
    <line x1="24" y1="30" x2="24" y2="62"/>
    <path d="M 20 62 L 28 62 L 24 71 Z" fill="#111827"/>
    <circle cx="24" cy="83" r="6.5" fill="#111827"/>
    <path d="M 21 83 L 27 83 M 24 80 L 24 86" stroke="#ffffff" stroke-width="1.6"/>
  </g>
  <text x="79" y="106" text-anchor="middle" font-family="Helvetica, sans-serif" font-size="10" font-weight="700" fill="#111827">Obeng + / −</text>

  <g transform="translate(205,6)" stroke="#111827" stroke-width="2" fill="none">
    <rect x="0" y="0" width="48" height="70" rx="7" fill="#ffffff"/>
    <rect x="7" y="8" width="34" height="18" rx="2" fill="#f1f5f9"/>
    <text x="24" y="21" text-anchor="middle" font-family="Consolas, monospace" font-size="10" font-weight="700" fill="#111827" stroke="none">6.5V</text>
    <circle cx="24" cy="43" r="10"/>
    <line x1="24" y1="43" x2="31" y2="37"/>
    <circle cx="14" cy="61" r="3" fill="#111827"/>
    <circle cx="34" cy="61" r="3" fill="#ffffff"/>
  </g>
  <text x="229" y="106" text-anchor="middle" font-family="Helvetica, sans-serif" font-size="10" font-weight="700" fill="#111827">Multimeter DC</text>

  <g transform="translate(365,8)" stroke="#111827" stroke-width="2" fill="none" stroke-linecap="round">
    <path d="M 6 68 L 26 48 L 34 56 L 14 76 Z" fill="#e2e8f0"/>
    <line x1="30" y1="52" x2="54" y2="18" stroke-width="3"/>
    <path d="M 54 18 L 62 8" stroke-width="2"/>
    <circle cx="64" cy="5" r="2.5" fill="#111827"/>
    <ellipse cx="62" cy="68" rx="14" ry="8" fill="#ffffff"/>
  </g>
  <text x="398" y="106" text-anchor="middle" font-family="Helvetica, sans-serif" font-size="10" font-weight="700" fill="#111827">Solder &amp; Timah</text>

  <g transform="translate(530,8)" stroke="#111827" stroke-width="2" fill="none" stroke-linecap="round">
    <rect x="10" y="6" width="26" height="14" rx="2" fill="#ffffff"/>
    <rect x="15" y="20" width="16" height="22" rx="3" fill="#f1f5f9"/>
    <path d="M 23 42 C 23 62, 52 54, 52 74" stroke-width="2.5"/>
    <rect x="44" y="74" width="16" height="10" rx="2" fill="#ffffff"/>
  </g>
  <text x="560" y="106" text-anchor="middle" font-family="Helvetica, sans-serif" font-size="10" font-weight="700" fill="#111827">Kabel Micro-USB</text>
</svg>`;

const SAFETY_SVG = `<svg viewBox="0 0 680 124" width="100%" height="100" xmlns="http://www.w3.org/2000/svg">
  <g transform="translate(28,14)" stroke="#111827" stroke-width="2" fill="none">
    <polygon points="24,4 46,42 2,42" fill="#ffffff"/>
    <text x="24" y="36" text-anchor="middle" font-family="Helvetica, sans-serif" font-size="22" font-weight="900" fill="#111827" stroke="none">!</text>
    <rect x="66" y="6" width="198" height="82" rx="10" fill="#f8fafc"/>
    <text x="165" y="31" text-anchor="middle" font-family="Helvetica, sans-serif" font-size="11.5" font-weight="800" fill="#111827" stroke="none">CEK TEGANGAN DULU</text>
    <text x="165" y="51" text-anchor="middle" font-family="Consolas, monospace" font-size="11" fill="#111827" stroke="none">XL4015 #1 = 6.5V (±0.3V)</text>
    <text x="165" y="70" text-anchor="middle" font-family="Consolas, monospace" font-size="11" fill="#111827" stroke="none">XL4015 #2 = 17.0V (±0.5V)</text>
  </g>
  <line x1="336" y1="12" x2="336" y2="110" stroke="#cbd5e1" stroke-width="1.5"/>
  <g transform="translate(362,12)" stroke="#111827" stroke-width="2" fill="none">
    <rect x="20" y="14" width="76" height="48" rx="4" fill="#ffffff"/>
    <line x1="12" y1="62" x2="104" y2="62" stroke-width="3"/>
    <rect x="134" y="20" width="66" height="36" rx="4" fill="#ffffff"/>
    <text x="167" y="42" text-anchor="middle" font-family="Helvetica, sans-serif" font-size="10" font-weight="800" fill="#111827" stroke="none">UPS ON</text>
    <line x1="96" y1="38" x2="134" y2="38" stroke-width="2.5" stroke-dasharray="4,3"/>
    <line x1="76" y1="6" x2="152" y2="76" stroke="#111827" stroke-width="4.5" stroke-linecap="round"/>
    <line x1="152" y1="6" x2="76" y2="76" stroke="#111827" stroke-width="4.5" stroke-linecap="round"/>
    <text x="134" y="98" text-anchor="middle" font-family="Helvetica, sans-serif" font-size="10.5" font-weight="800" fill="#111827" stroke="none">Matikan Switch KCD11 (O) saat colok USB!</text>
  </g>
</svg>`;

/**
 * Pure interactive Assembly Simulator HTML renderer (Tinkercad/Wokwi style with IKEA rules).
 * Zero DOM dependencies so it can be unit-tested cleanly via node:test.
 */
export function renderRig2DSimHtml(stage = 1, simUiState = {}) {
  const s = clampBuildStage(stage);
  const spec = getSimStageSpec(s);
  const connectedIds = new Set(Array.isArray(simUiState.connectedWireIds) ? simUiState.connectedWireIds : []);
  const live = computeSimLiveState(s, [...connectedIds], simUiState);
  const nextWire = spec.requiredWires.find(w => !connectedIds.has(w.id)) || null;
  const hintPair = simUiState.hintActive && nextWire ? new Set([nextWire.from, nextWire.to]) : new Set();

  const pinMap = new Map(spec.pins.map(p => [p.id, p]));
  const wirePaths = [];
  for (const w of spec.requiredWires) {
    if (!connectedIds.has(w.id)) continue;
    const p1 = pinMap.get(w.from);
    const p2 = pinMap.get(w.to);
    if (!p1 || !p2) continue;
    const dx = Math.abs(p2.x - p1.x);
    const dy = Math.abs(p2.y - p1.y);
    const bend = Math.max(24, Math.min(70, (dx + dy) * 0.22));
    const cx = (p1.x + p2.x) / 2;
    const cy = Math.min(p1.y, p2.y) - bend * 0.45;
    wirePaths.push(
      `<path class="sim-wire" d="M ${p1.x} ${p1.y} Q ${cx} ${cy} ${p2.x} ${p2.y}" fill="none" stroke="${escapeXml(w.color)}" stroke-width="3.2" stroke-linecap="round">` +
      `<title>${escapeXml(w.label)}</title></path>`
    );
  }

  const modEls = spec.modules.map(m => {
    const ledColor = live.powerOn ? '#16a34a' : (live.complete ? '#f59e0b' : '#cbd5e1');
    return `
      <g class="sim-module" data-hotspot-id="${escapeXml(m.hotspotId)}">
        <rect x="${m.x}" y="${m.y}" width="${m.w}" height="${m.h}" rx="9" fill="#ffffff" stroke="#111827" stroke-width="1.6"/>
        <circle cx="${m.x + m.w - 11}" cy="${m.y + 11}" r="3.8" fill="${ledColor}" stroke="#111827" stroke-width="0.9"/>
        <image href="${escapeXml(m.img)}" x="${m.x + 6}" y="${m.y + 7}" width="32" height="32" preserveAspectRatio="xMidYMid meet"/>
        <text x="${m.x + 42}" y="${m.y + 21}" font-family="Helvetica, Segoe UI, sans-serif" font-size="10.2" font-weight="800" fill="#111827">${escapeXml(m.label)}</text>
        <text x="${m.x + 42}" y="${m.y + 34}" font-family="Consolas, monospace" font-size="8.2" fill="#475569">${escapeXml(m.sub)}</text>
      </g>`;
  }).join('');

  const pinEls = spec.pins.map(p => {
    const isSelected = simUiState.selectedPinId === p.id;
    const isHint = hintPair.has(p.id);
    const isWired = spec.requiredWires.some(w => connectedIds.has(w.id) && (w.from === p.id || w.to === p.id));
    let tx = p.x, ty = p.y - 8, anchor = 'middle';
    if (p.side === 'left') { tx = p.x - 9; ty = p.y + 3; anchor = 'end'; }
    else if (p.side === 'right') { tx = p.x + 9; ty = p.y + 3; anchor = 'start'; }
    else if (p.side === 'bottom') { tx = p.x; ty = p.y + 14; anchor = 'middle'; }
    else { tx = p.x; ty = p.y - 8; anchor = 'middle'; }

    return `
      <g class="sim-pin ${isSelected ? 'is-selected' : ''} ${isHint ? 'is-hint' : ''} ${isWired ? 'is-wired' : ''}" data-pin-id="${escapeXml(p.id)}">
        ${isHint ? `<circle cx="${p.x}" cy="${p.y}" r="11" fill="none" stroke="#f59e0b" stroke-width="2" class="sim-pin-hint-ring"/>` : ''}
        <circle cx="${p.x}" cy="${p.y}" r="${isSelected ? 7.5 : 5.6}" fill="${isSelected ? '#0284c7' : (isWired ? p.color : '#ffffff')}" stroke="#111827" stroke-width="1.8"/>
        <text x="${tx}" y="${ty}" text-anchor="${anchor}" font-family="Consolas, monospace" font-size="7.8" font-weight="700" fill="#0f172a" stroke="#ffffff" stroke-width="3" paint-order="stroke">${escapeXml(p.label)}</text>
        <title>${escapeXml(p.id + ' (' + p.voltage + ')')}</title>
      </g>`;
  }).join('');

  const fb = simUiState.feedback;
  const fbClass = fb?.kind === 'danger' ? 'sim-fb-danger' : fb?.kind === 'ok' ? 'sim-fb-ok' : (fb?.kind === 'warn' ? 'sim-fb-warn' : 'sim-fb-info');
  const fbText = fb?.message || (nextWire ? `Langkah berikut: klik pin "${nextWire.from}" lalu klik "${nextWire.to}" (${nextWire.label})` : live.statusBanner);

  const xl1V = Number(simUiState.xl1V ?? 12.0);
  const xl2V = Number(simUiState.xl2V ?? 24.0);
  const sunDeg = Number(simUiState.sunDeg ?? 90);
  const switchOn = simUiState.switchOn !== false;
  const usbPlugged = Boolean(simUiState.usbPlugged);
  const a0Bridged = Boolean(simUiState.a0Bridged);

  return `
    <div class="ikea-sheet sim-workbench" data-mode="sim" data-stage="${s}">
      <div class="ikea-step-head">
        <div class="ikea-step-num">${s}</div>
        <div class="ikea-step-titles">
          <div class="ikea-step-title">Assembly Simulator &middot; ${escapeXml(spec.stageMeta.shortLabel)}</div>
          <div class="ikea-step-sub">Klik dua pin untuk menyambung kabel seperti Tinkercad/Wokwi. Alat simulator memblokir pemasangan salah secara otomatis.</div>
        </div>
        <div class="ikea-step-nav">
          <button type="button" class="ikea-step-nav-btn" data-step-delta="-1" ${s <= MIN_BUILD_STAGE ? 'disabled' : ''}>‹ Tahap</button>
          <span class="ikea-step-badge">${live.done}/${live.total} kabel (${live.progressPct}%)</span>
          <button type="button" class="ikea-step-nav-btn" data-step-delta="1" ${s >= FULL_BUILD_STAGE ? 'disabled' : ''}>Lanjut ›</button>
        </div>
      </div>

      <div class="sim-guide-bar">
        <div class="sim-progress-track"><div class="sim-progress-fill" style="width:${live.progressPct}%"></div></div>
        <div class="sim-btn-row">
          <button type="button" class="sim-ctrl-btn ${simUiState.hintActive ? 'active' : ''}" data-sim-act="hint">Hint Pin</button>
          <button type="button" class="sim-ctrl-btn" data-sim-act="auto">Auto-Pasang</button>
          <button type="button" class="sim-ctrl-btn" data-sim-act="reset">Reset Kabel</button>
          <button type="button" class="sim-ctrl-btn sim-run-btn ${simUiState.simRunning ? 'active' : ''}" data-sim-act="toggle-run" ${!live.complete ? 'disabled title="Selesaikan semua kabel tahap ini terlebih dahulu"' : ''}>${simUiState.simRunning ? '■ Hentikan Simulasi' : '▶ Uji Simulasi'}</button>
        </div>
      </div>

      <div class="sim-feedback ${fbClass}">${escapeXml(fbText)}</div>

      <div class="sim-canvas-wrap">
        <svg id="simCircuitSvg" viewBox="0 0 ${spec.width} ${spec.height}" width="100%" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <pattern id="simGrid" width="20" height="20" patternUnits="userSpaceOnUse">
              <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#e2e8f0" stroke-width="0.7"/>
            </pattern>
          </defs>
          <rect x="0" y="0" width="${spec.width}" height="${spec.height}" fill="url(#simGrid)" stroke="#cbd5e1" stroke-width="1"/>
          ${modEls}
          ${wirePaths.join('')}
          <line id="simPreviewLine" x1="0" y1="0" x2="0" y2="0" stroke="#0284c7" stroke-width="2.4" stroke-dasharray="5,4" style="display:none;pointer-events:none"/>
          ${pinEls}
        </svg>
      </div>

      <div class="sim-instruments">
        ${spec.controls.requiresTrimpot === 'xl1' ? `
          <div class="sim-inst-card">
            <div class="sim-meter">XL4015 #1 OUT: <strong>${xl1V.toFixed(1)} V</strong> ${(xl1V >= 6.2 && xl1V <= 6.8) ? '✔ AMAN SERVO' : '⚠ HARUS 6.5V!'}</div>
            <label>Putar Trimpot XL4015 #1: <input type="range" min="4.0" max="12.6" step="0.1" value="${xl1V.toFixed(1)}" data-sim-input="xl1V"></label>
          </div>
        ` : ''}
        ${spec.controls.requiresTrimpot === 'xl2' ? `
          <div class="sim-inst-card">
            <div class="sim-meter">XL4015 #2 OUT: <strong>${xl2V.toFixed(1)} V</strong> ${(xl2V >= 16.0 && xl2V <= 18.0) ? '✔ AMAN (<26V)' : '⚠ SET ~17.0V!'}</div>
            <label>Putar Trimpot XL4015 #2: <input type="range" min="12.0" max="25.0" step="0.5" value="${xl2V.toFixed(1)}" data-sim-input="xl2V"></label>
          </div>
        ` : ''}
        ${spec.controls.requiresA0Bridge ? `
          <div class="sim-inst-card">
            <button type="button" class="sim-ctrl-btn ${a0Bridged ? 'active' : ''}" data-sim-act="toggle-a0">${a0Bridged ? '✔ Pad A0 INA219 #2 Disolder (0x41)' : 'Solder Pad A0 INA219 #2 → 0x41'}</button>
          </div>
        ` : ''}
        ${spec.controls.hasSwitch ? `
          <div class="sim-inst-card">
            <button type="button" class="sim-ctrl-btn ${switchOn ? 'active' : ''}" data-sim-act="toggle-switch">Switch KCD11: ${switchOn ? 'I (ON)' : 'O (OFF)'}</button>
          </div>
        ` : ''}
        ${spec.controls.hasUsbToggle ? `
          <div class="sim-inst-card">
            <button type="button" class="sim-ctrl-btn ${usbPlugged ? 'active' : ''}" data-sim-act="toggle-usb">${usbPlugged ? '🔌 USB Laptop Tercolok' : 'USB Laptop Dicabut'}</button>
          </div>
        ` : ''}
        <div class="sim-inst-card sim-telemetry-card">
          <label>Simulasi Posisi Matahari (${sunDeg}&deg;): <input type="range" min="15" max="165" step="1" value="${sunDeg}" data-sim-input="sunDeg"></label>
          <div class="sim-meter">${escapeXml(live.statusBanner)}</div>
        </div>
      </div>
    </div>
  `;
}

/**
 * Pure IKEA MALM-style manual sheet HTML renderer for Web UI ('ikea' | 'parts' | 'ops').
 * Zero DOM dependencies so it can be unit-tested via node:test.
 */
export function renderRig2DSheetHtml(stage = FULL_BUILD_STAGE, mode = 'ikea', simUiState = {}) {
  if (mode === 'sim') {
    return renderRig2DSimHtml(stage, simUiState);
  }
  const s = clampBuildStage(stage);
  const st = getBuildStageMeta(s);
  const zoom = ZOOM_CALLOUTS[s] || ZOOM_CALLOUTS[1];

  if (mode === 'parts') {
    return `
      <div class="ikea-sheet ikea-parts-sheet" data-mode="parts" data-stage="${s}">
        <div class="ikea-sheet-top">
          <div class="ikea-cover-mini">
            <img src="./manual/cover_hero.webp" alt="SolarTracker Hero">
            <div>
              <div class="ikea-title-lg">SOLARTRACKER</div>
              <div class="ikea-sub-sm">Alat Wajib, Keselamatan, &amp; Daftar Komponen (Klik komponen untuk fokus 3D)</div>
            </div>
          </div>
        </div>
        <div class="ikea-panel">${TOOLS_SVG}</div>
        <div class="ikea-panel">${SAFETY_SVG}</div>
        <div class="ikea-box-label">DAFTAR KOMPONEN (PARTS INVENTORY)</div>
        <div class="ikea-parts-grid">
          ${PARTS_INVENTORY.map(p => `
            <button type="button" class="ikea-part-card" data-hotspot-id="${escapeXml(p.hotspotId)}">
              <div class="ikea-part-img-row">
                <img src="./manual/${escapeXml(p.file)}" alt="${escapeXml(p.name)}">
                <span class="ikea-part-code">${escapeXml(p.code)}</span>
              </div>
              <div class="ikea-part-meta">
                <span class="ikea-part-qty">${escapeXml(p.qty)}</span>
                <span class="ikea-part-name">${escapeXml(p.name)}</span>
              </div>
            </button>
          `).join('')}
        </div>
      </div>
    `;
  }

  if (mode === 'ops') {
    return `
      <div class="ikea-sheet ikea-ops-sheet" data-mode="ops" data-stage="${s}">
        <div class="ikea-op-section">
          <div class="ikea-op-head">
            <span class="ikea-op-tag">OP 1</span>
            <div>
              <div class="ikea-step-title">MENYALAKAN PERTAMA KALI &amp; KONEKSI WIFI</div>
              <div class="ikea-step-sub">Urutan menyalakan sistem mandiri dan menyambungkan ESP32 ke router WiFi.</div>
            </div>
          </div>
          <div class="ikea-op-grid">
            <div class="ikea-op-card"><span class="ikea-op-num">1</span><h4>Cek Saklar UPS KCD11</h4><p>Cabut kabel Micro-USB laptop dulu, lalu tekan Switch KCD11 ke <strong>I (ON)</strong> agar UPS 5V menyuplai ESP32.</p></div>
            <div class="ikea-op-card"><span class="ikea-op-num">2</span><h4>Masuk Mode WiFi Setup</h4><p>Jika WiFi belum tersimpan, atau tahan tombol <strong>BOOT (GPIO0) 3 dtk</strong>, ESP32 membuka hotspot <code>SolarTracker-Setup</code>.</p></div>
            <div class="ikea-op-card"><span class="ikea-op-num">3</span><h4>Portal http://192.168.4.1/</h4><p>Sambungkan HP ke hotspot tersebut, buka <code>http://192.168.4.1/</code>, pilih SSID WiFi router, isi sandi, lalu simpan.</p></div>
            <div class="ikea-op-card"><span class="ikea-op-num">4</span><h4>Live MQTT &amp; Cloud D1</h4><p>Status Tab 1 berubah hijau (~1 detik via MQTT) dan histori dikirim ke Cloudflare D1 setiap 60 detik saat servo diam.</p></div>
          </div>
        </div>

        <div class="ikea-op-section">
          <div class="ikea-op-head">
            <span class="ikea-op-tag">OP 2</span>
            <div>
              <div class="ikea-step-title">KALIBRASI TEGANGAN, LDR, &amp; UJI MEKANIK</div>
              <div class="ikea-step-sub">Wajib diukur dengan multimeter dan uji gerak rentang 15&deg;&ndash;165&deg;.</div>
            </div>
          </div>
          <div class="ikea-op-split">
            <div class="ikea-mech-box">
              <img src="./manual/op_rear_mech.webp" alt="Konstruksi Servo Belakang">
              <div>Servo MG996R (GPIO18) &amp; batang dorong (15&deg;&ndash;165&deg;)</div>
            </div>
            <div class="ikea-cal-cards">
              <div class="ikea-cal-card"><strong>Buck Converter (Multimeter)</strong><p>Set <code>XL4015 #1 = 6.5V (&plusmn;0.3V)</code> untuk Servo dan <code>XL4015 #2 = 17.0V (&plusmn;0.5V)</code> untuk PV Clamp. Catat: <code>buck 6.5 17.0</code>.</p></div>
              <div class="ikea-cal-card"><strong>Kalibrasi Sensor LDR</strong><p>Tutup LDR lalu kirim <code>cal dark</code>, arahkan ke cahaya terang lalu kirim <code>cal bright</code>.</p></div>
              <div class="ikea-cal-card"><strong>Mode Operasi (Tab 1 / Serial)</strong><p><code>AUTO</code> (histeresis 5% masuk / 2% berhenti), <code>MANUAL</code> (<code>servo 90</code>), <code>CLOCK</code> (RTC), atau <code>HYBRID</code>.</p></div>
            </div>
          </div>
        </div>

        <div class="ikea-op-section">
          <div class="ikea-op-head">
            <span class="ikea-op-tag">OP 3</span>
            <div>
              <div class="ikea-step-title">PROSEDUR AMAN FLASH USB &amp; PEMULIHAN FAULT</div>
              <div class="ikea-step-sub">Matikan KCD11 (O) setiap kali menyambungkan kabel USB laptop ke ESP32.</div>
            </div>
          </div>
          <table class="ikea-table">
            <thead><tr><th>Kode Fault</th><th>Penyebab</th><th>Solusi Cepat</th></tr></thead>
            <tbody>
              <tr><td><code>BROWNOUT_RESET</code></td><td>Rel 5V ESP32 drop saat puncak beban</td><td>Pakai suplai UPS 5V terpisah. Safe-Lock lepas otomatis 60 dtk atau kirim <code>servo unlock</code>.</td></tr>
              <tr><td><code>SERVO_STALL</code></td><td>Arus 12V &ge; 1000 mA selama 1,5 dtk</td><td>Cek engsel/batang dorong yang macet, pastikan XL4015 #1 = 6.5V, kirim <code>servo unlock</code>.</td></tr>
              <tr><td><code>BATT_SAVE_PARK</code></td><td>Aki 12V &lt; 11.80 V selama 10 detik</td><td>Normal (parkir tengah 90&deg;). Pulih otomatis saat aki terisi &ge; 12.40 V.</td></tr>
              <tr><td><code>WIRING_FAULT</code></td><td>Kabel LDR GPIO34/35 lepas atau short</td><td>Periksa DuPont LDR1/2 lalu ulangi <code>cal dark</code> dan <code>cal bright</code>.</td></tr>
              <tr><td><code>I2C NO_RESPONSE</code></td><td>Kabel SDA 21 / SCL 22 longgar</td><td>Pastikan INA219 #1 = 0x40, INA219 #2 (A0 solder) = 0x41, RTC = 0x68.</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  return `
    <div class="ikea-sheet ikea-step-sheet" data-mode="ikea" data-stage="${s}">
      <div class="ikea-step-head">
        <div class="ikea-step-num">${st.index}</div>
        <div class="ikea-step-titles">
          <div class="ikea-step-title">${escapeXml(st.title)}</div>
          <div class="ikea-step-sub">${escapeXml(st.summary)}</div>
        </div>
        <div class="ikea-step-nav">
          <button type="button" class="ikea-step-nav-btn" data-step-delta="-1" ${s <= MIN_BUILD_STAGE ? 'disabled' : ''}>‹ Tahap</button>
          <span class="ikea-step-badge">${escapeXml(st.code)}/8 · ${escapeXml(st.wireDeltaLabel)}</span>
          <button type="button" class="ikea-step-nav-btn" data-step-delta="1" ${s >= FULL_BUILD_STAGE ? 'disabled' : ''}>Lanjut ›</button>
        </div>
      </div>

      <div class="ikea-stage-visual">
        <img class="ikea-main-img" src="./manual/step_${st.index}_main.webp" alt="Perakitan Tahap ${st.index}">
        <div class="ikea-loupe-wrap">
          <svg class="ikea-loupe-tail" viewBox="0 0 110 120" width="84" height="94">
            <path d="M 92 22 Q 42 36 12 88" fill="none" stroke="#111827" stroke-width="2.3" stroke-linecap="round"/>
            <polygon points="10,92 10,79 20,85" fill="#111827"/>
          </svg>
          <div class="ikea-loupe-circle">
            <img src="./manual/step_${st.index}_zoom.webp" alt="Detail Makro Tahap ${st.index}">
            <div class="ikea-loupe-caption">${escapeXml(zoom.badge)}</div>
          </div>
          <div class="ikea-loupe-sub">${escapeXml(zoom.sub)}</div>
        </div>
      </div>

      <div class="ikea-bottom-grid">
        <div class="ikea-wiring-box">
          <div class="ikea-box-label">JALUR KABEL TAHAP ${st.index}</div>
          <table class="ikea-table">
            <thead><tr><th>Dari (Asal)</th><th>Ke (Tujuan)</th></tr></thead>
            <tbody>
              ${st.wiringRows.map(r => `<tr><td>${escapeXml(r.from)}</td><td>${escapeXml(r.to)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="ikea-safety-box">
          <div class="ikea-safety-head">
            <span class="ikea-warn-tri">!</span>
            <strong>${escapeXml(st.safetyTitle)}</strong>
          </div>
          <p class="ikea-warn-text">${escapeXml(st.safetyWarning)}</p>
          <ol class="ikea-warn-steps">
            ${st.safetySteps.map(x => `<li>${escapeXml(x.replace(/^\d+\.\s*/, ''))}</li>`).join('')}
          </ol>
        </div>
      </div>
    </div>
  `;
}

export class SolarRig2DController {
  constructor(mountEl, { onSelectNode, onStepStage } = {}) {
    this.mountEl = mountEl;
    this.onSelectNode = onSelectNode || (() => {});
    this.onStepStage = onStepStage || (() => {});
    this.stage = FULL_BUILD_STAGE;
    this.mode = 'ikea';
    this.zoom = 1;
    this.simByStage = new Map();
    this.model = buildRig2DModel(this.stage, this.mode);
  }

  _getSimState(stage = this.stage) {
    const s = clampBuildStage(stage);
    if (!this.simByStage.has(s)) {
      this.simByStage.set(s, {
        connectedWireIds: [],
        selectedPinId: null,
        hintActive: true,
        simRunning: false,
        xl1V: 12.0,
        xl2V: 24.0,
        a0Bridged: false,
        switchOn: true,
        usbPlugged: false,
        sunDeg: 90,
        feedback: null
      });
    }
    return this.simByStage.get(s);
  }

  setStage(stage) {
    this.stage = clampBuildStage(stage);
    this.render();
  }

  setMode(mode) {
    if (!RIG2D_MODES.includes(mode)) return;
    this.mode = mode;
    this.render();
  }

  setZoom(nextZoom) {
    this.zoom = Math.max(0.65, Math.min(2.2, nextZoom));
    const sheet = this.mountEl?.querySelector('.ikea-sheet');
    if (sheet) sheet.style.transform = `scale(${this.zoom})`;
  }

  render() {
    if (!this.mountEl) return;
    this.model = buildRig2DModel(this.stage, this.mode);
    const simState = this._getSimState(this.stage);
    this.mountEl.innerHTML = renderRig2DSheetHtml(this.stage, this.mode, simState);

    const sheet = this.mountEl.querySelector('.ikea-sheet');
    if (!sheet) return;
    sheet.style.transformOrigin = 'center top';
    sheet.style.transform = `scale(${this.zoom})`;

    sheet.addEventListener('click', (ev) => {
      const navBtn = ev.target.closest?.('.ikea-step-nav-btn');
      if (navBtn && !navBtn.disabled) {
        const delta = Number(navBtn.dataset.stepDelta || 0);
        if (delta) this.onStepStage(delta);
        return;
      }

      const partCard = ev.target.closest?.('.ikea-part-card');
      if (partCard?.dataset?.hotspotId) {
        this.onSelectNode({ hotspotId: partCard.dataset.hotspotId });
        return;
      }

      const simActEl = ev.target.closest?.('[data-sim-act]');
      if (simActEl) {
        const act = simActEl.dataset.simAct;
        const spec = getSimStageSpec(this.stage);
        if (act === 'hint') {
          simState.hintActive = !simState.hintActive;
        } else if (act === 'auto') {
          if (spec.controls?.requiresTrimpot === 'xl1') simState.xl1V = 6.5;
          if (spec.controls?.requiresTrimpot === 'xl2') simState.xl2V = 17.0;
          if (spec.controls?.requiresA0Bridge) simState.a0Bridged = true;
          simState.connectedWireIds = spec.requiredWires.map(w => w.id);
          simState.selectedPinId = null;
          simState.feedback = { kind: 'ok', message: `✓ Semua ${spec.requiredWires.length} kabel Tahap ${this.stage} terpasang otomatis.` };
        } else if (act === 'reset') {
          simState.connectedWireIds = [];
          simState.selectedPinId = null;
          simState.simRunning = false;
          simState.feedback = { kind: 'info', message: 'Kabel direset. Klik dua pin untuk merangkai ulang.' };
        } else if (act === 'toggle-run') {
          simState.simRunning = !simState.simRunning;
        } else if (act === 'toggle-a0') {
          simState.a0Bridged = !simState.a0Bridged;
        } else if (act === 'toggle-switch') {
          simState.switchOn = !simState.switchOn;
        } else if (act === 'toggle-usb') {
          simState.usbPlugged = !simState.usbPlugged;
        }
        this.render();
        return;
      }

      const pinEl = ev.target.closest?.('.sim-pin');
      if (pinEl) {
        const pinId = pinEl.dataset.pinId;
        if (!simState.selectedPinId) {
          simState.selectedPinId = pinId;
          simState.feedback = { kind: 'info', message: `Pin sumber ${pinId} dipilih — sekarang klik pin tujuan.` };
          this.render();
          return;
        }
        if (simState.selectedPinId === pinId) {
          simState.selectedPinId = null;
          this.render();
          return;
        }
        const res = evaluateSimWireAttempt(this.stage, simState.selectedPinId, pinId, simState);
        simState.selectedPinId = null;
        simState.feedback = res;
        if (res.ok && res.wire && !simState.connectedWireIds.includes(res.wire.id)) {
          simState.connectedWireIds.push(res.wire.id);
        }
        this.render();
      }
    });

    // Rubber-band wire preview when a source pin is selected
    const svg = sheet.querySelector('#simCircuitSvg');
    const preview = sheet.querySelector('#simPreviewLine');
    if (svg && preview && simState.selectedPinId) {
      const srcPin = this.model.pins.find(p => p.id === simState.selectedPinId);
      if (srcPin) {
        svg.addEventListener('mousemove', (ev) => {
          const pt = svg.createSVGPoint();
          pt.x = ev.clientX;
          pt.y = ev.clientY;
          const loc = pt.matrixTransform(svg.getScreenCTM().inverse());
          preview.setAttribute('x1', String(srcPin.x));
          preview.setAttribute('y1', String(srcPin.y));
          preview.setAttribute('x2', String(Math.round(loc.x)));
          preview.setAttribute('y2', String(Math.round(loc.y)));
          preview.style.display = 'block';
        });
      }
    }

    sheet.querySelectorAll('[data-sim-input]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const key = inp.dataset.simInput;
        simState[key] = Number(inp.value);
        this.render();
      });
    });
  }
}
