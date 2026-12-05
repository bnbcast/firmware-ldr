'use strict';

/**
 * Interactive 2D IKEA-Style Assembly Manual, Parts Inventory, Operation Manual,
 * and Technical Blueprint Renderer for SolarTracker ESP32.
 * Shares exact data from rig3d-wiring.js and rig3d-stages.js.
 * Pure builders have zero DOM/WebGL dependencies so all modes and stages are unit-tested.
 */

import {
  BOARD_ORIGINS,
  buildPinAccurateWireSpecs,
  buildClickablePinRegistry,
  getWireNetMetaForStage
} from './rig3d-wiring.js';
import {
  MIN_BUILD_STAGE,
  FULL_BUILD_STAGE,
  clampBuildStage,
  getBuildStageMeta,
  isHotspotVisibleAtStage
} from './rig3d-stages.js';

export const RIG2D_MODES = ['ikea', 'parts', 'ops', 'layout'];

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

const BLUEPRINT_BOARDS = [
  { id: 'wattmeter',  originKey: 'watt',      hotspotId: 'wattmeter',  label: 'Watt Meter' },
  { id: 'scc',        originKey: 'scc',       hotspotId: 'scc',        label: 'SCC PWM 12V' },
  { id: 'battery',    originKey: 'bat',       hotspotId: 'battery',    label: 'Aki 12V' },
  { id: 'ldr',        originKey: 'ldr',       hotspotId: 'ldr',        label: 'Dual LDR' },
  { id: 'breadboard', originKey: 'bread',     hotspotId: 'breadboard', label: 'Breadboard GND' },
  { id: 'perfboard',  originKey: 'perfboard', hotspotId: 'perfboard',  label: 'PCB Solder Bus' },
  { id: 'esp32',      originKey: 'esp',       hotspotId: 'esp32',      label: 'ESP32 GOOUUU' },
  { id: 'rtc',        originKey: 'rtc',       hotspotId: 'rtc',        label: 'Tiny RTC' },
  { id: 'xl4015',     originKey: 'xl',        hotspotId: 'xl4015',     label: 'XL4015 #1 (6.5V)' },
  { id: 'ina219',     originKey: 'ina219',    hotspotId: 'ina219',     label: 'INA219 #1 (0x40)' },
  { id: 'ups',        originKey: 'ups',       hotspotId: 'ups',        label: 'UPS 5V' },
  { id: 'ups_switch', originKey: 'upsSwitch', hotspotId: 'ups_switch', label: 'Switch KCD11' },
  { id: 'xl4015_2',   originKey: 'xl2',       hotspotId: 'xl4015_2',   label: 'XL4015 #2 (17V)' },
  { id: 'ina219_pv',  originKey: 'ina219Pv',  hotspotId: 'ina219_pv',  label: 'INA219 #2 (0x41)' }
];

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function hexFromInt(color) {
  if (typeof color === 'string') return color;
  if (typeof color === 'number') return '#' + (color & 0xffffff).toString(16).padStart(6, '0');
  return '#2563eb';
}

function projectTopDown(pt) {
  const x = Array.isArray(pt) ? pt[0] : (pt?.x ?? 0);
  const z = Array.isArray(pt) ? pt[2] : (pt?.z ?? 0);
  return {
    x: Math.round((430 + x * 640) * 10) / 10,
    y: Math.round((245 + z * 640) * 10) / 10
  };
}

/**
 * Pure 2D data model builder for any stage (1..8) and mode ('ikea' | 'parts' | 'ops' | 'layout').
 */
export function buildRig2DModel(stage = FULL_BUILD_STAGE, mode = 'ikea') {
  const s = clampBuildStage(stage);
  const safeMode = RIG2D_MODES.includes(mode) ? mode : 'ikea';
  const stageMeta = getBuildStageMeta(s);

  const nodes = BLUEPRINT_BOARDS
    .filter(b => BOARD_ORIGINS[b.originKey] && isHotspotVisibleAtStage(b.hotspotId, s))
    .map(b => {
      const pt = projectTopDown(BOARD_ORIGINS[b.originKey]);
      return {
        id: b.id,
        hotspotId: b.hotspotId,
        label: b.label,
        x: pt.x - 42,
        y: pt.y - 18,
        w: 84,
        h: 36,
        fill: '#ffffff',
        stroke: '#111827'
      };
    });

  const wires = buildPinAccurateWireSpecs(s).map(w => {
    const pts = (w.points || []).map(projectTopDown);
    const netMeta = getWireNetMetaForStage(w.category, s);
    return {
      id: w.id,
      net: w.category || 'wire',
      label: w.fromPin && w.toPin ? `${w.fromPin} → ${w.toPin}` : (netMeta?.label || w.id),
      voltage: w.voltage || '',
      note: w.description || '',
      color: hexFromInt(w.baseColor ?? netMeta?.color ?? 0x2563eb),
      pts
    };
  }).filter(w => w.pts.length >= 2);

  const pins = buildClickablePinRegistry(s).map(p => {
    const pt = projectTopDown(p.pos);
    return {
      id: p.id,
      board: p.board,
      label: p.pinName || p.id,
      voltage: p.voltage || '',
      role: p.detail || '',
      x: pt.x,
      y: pt.y
    };
  });

  return {
    stage: s,
    stageMeta,
    mode: safeMode,
    width: 860,
    height: 500,
    nodes,
    wires,
    pins,
    zoomCallout: ZOOM_CALLOUTS[s] || ZOOM_CALLOUTS[1]
  };
}

/**
 * Pure Top-Down Technical Blueprint SVG serializer (used in 'layout' mode + SVG/PNG export).
 */
export function renderRig2DSvg(model, { selectedWireId = null, selectedNodeId = null } = {}) {
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${model.width} ${model.height}" width="${model.width}" height="${model.height}" data-mode="${escapeXml(model.mode)}" data-stage="${model.stage}">`);
  parts.push(`<defs>
    <pattern id="bpGrid" width="20" height="20" patternUnits="userSpaceOnUse">
      <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#e2e8f0" stroke-width="0.7"/>
    </pattern>
  </defs>`);
  parts.push(`<rect x="0" y="0" width="${model.width}" height="${model.height}" fill="#ffffff"/>`);
  parts.push(`<rect x="10" y="10" width="${model.width - 20}" height="${model.height - 20}" fill="url(#bpGrid)" stroke="#111827" stroke-width="1.4"/>`);
  parts.push(`<text x="24" y="32" font-family="Helvetica, Segoe UI, sans-serif" font-size="11.5" font-weight="700" fill="#111827">BLUEPRINT TATA LETAK 2D (TAMPAK ATAS) — ${model.stageMeta.code.toUpperCase()}/8 ${escapeXml(model.stageMeta.shortLabel)}</text>`);

  for (const n of model.nodes) {
    const isSel = selectedNodeId === n.id;
    parts.push(`<g class="r2d-node" data-node-id="${escapeXml(n.id)}" data-hotspot-id="${escapeXml(n.hotspotId)}" style="cursor:pointer">`);
    parts.push(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="4" fill="#ffffff" stroke="${isSel ? '#0284c7' : '#111827'}" stroke-width="${isSel ? 2.4 : 1.4}"/>`);
    parts.push(`<text x="${n.x + n.w / 2}" y="${n.y + 21}" text-anchor="middle" font-family="Helvetica, Segoe UI, sans-serif" font-size="8.5" font-weight="700" fill="#111827">${escapeXml(n.label.slice(0, 15))}</text>`);
    parts.push(`</g>`);
  }

  for (const w of model.wires) {
    const d = w.pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
    parts.push(`<path class="r2d-wire" data-wire-id="${escapeXml(w.id)}" d="${d}" fill="none" stroke="${escapeXml(w.color)}" stroke-width="${selectedWireId === w.id ? 3.2 : 1.6}" stroke-linecap="round" opacity="0.9" style="cursor:pointer"/>`);
  }

  for (const p of model.pins) {
    parts.push(`<circle class="r2d-pin" data-pin-id="${escapeXml(p.id)}" cx="${p.x}" cy="${p.y}" r="2.3" fill="#facc15" stroke="#111827" stroke-width="0.8" style="cursor:pointer"><title>${escapeXml(p.board + ' · ' + p.label)}</title></circle>`);
  }

  parts.push(`</svg>`);
  return parts.join('');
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
 * Pure IKEA MALM-style manual sheet HTML renderer for Web UI ('ikea' | 'parts' | 'ops').
 * Zero DOM dependencies so it can be unit-tested via node:test.
 */
export function renderRig2DSheetHtml(stage = FULL_BUILD_STAGE, mode = 'ikea') {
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

  // Default: mode === 'ikea' (1 full IKEA step card synchronized with Stage 1..8)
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
  constructor(mountEl, { onSelectNode, onSelectWire, onSelectPin, onStepStage } = {}) {
    this.mountEl = mountEl;
    this.onSelectNode = onSelectNode || (() => {});
    this.onSelectWire = onSelectWire || (() => {});
    this.onSelectPin = onSelectPin || (() => {});
    this.onStepStage = onStepStage || (() => {});
    this.stage = FULL_BUILD_STAGE;
    this.mode = 'ikea';
    this.zoom = 1;
    this.selectedWireId = null;
    this.selectedNodeId = null;
    this.model = buildRig2DModel(this.stage, this.mode);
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
    const target = this.mountEl?.querySelector('svg[data-mode], .ikea-sheet');
    if (target) target.style.transform = `scale(${this.zoom})`;
  }

  render() {
    if (!this.mountEl) return;
    this.model = buildRig2DModel(this.stage, this.mode);

    if (this.mode === 'layout') {
      this.mountEl.innerHTML = renderRig2DSvg(this.model, {
        selectedWireId: this.selectedWireId,
        selectedNodeId: this.selectedNodeId
      });
      const svg = this.mountEl.querySelector('svg');
      if (svg) {
        svg.style.transformOrigin = 'center top';
        svg.style.transform = `scale(${this.zoom})`;
        svg.addEventListener('click', (ev) => {
          const pinEl = ev.target.closest?.('.r2d-pin');
          if (pinEl) {
            const pin = this.model.pins.find(p => p.id === pinEl.dataset.pinId);
            if (pin) this.onSelectPin(pin);
            return;
          }
          const wireEl = ev.target.closest?.('.r2d-wire');
          if (wireEl) {
            this.selectedWireId = wireEl.dataset.wireId;
            this.selectedNodeId = null;
            const wire = this.model.wires.find(w => w.id === this.selectedWireId);
            this.render();
            if (wire) this.onSelectWire(wire);
            return;
          }
          const nodeEl = ev.target.closest?.('.r2d-node');
          if (nodeEl) {
            this.selectedNodeId = nodeEl.dataset.nodeId;
            this.selectedWireId = null;
            const node = this.model.nodes.find(n => n.id === this.selectedNodeId);
            this.render();
            if (node) this.onSelectNode(node);
          }
        });
      }
      return;
    }

    this.mountEl.innerHTML = renderRig2DSheetHtml(this.stage, this.mode);
    const sheet = this.mountEl.querySelector('.ikea-sheet');
    if (sheet) {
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
        }
      });
    }
  }

  printSheet() {
    if (!this.mountEl) return;
    window.print();
  }

  exportSvg() {
    const bpModel = this.mode === 'layout' ? this.model : buildRig2DModel(this.stage, 'layout');
    const svgText = renderRig2DSvg(bpModel);
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `solartracker-blueprint-step${this.stage}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  exportPng() {
    const bpModel = this.mode === 'layout' ? this.model : buildRig2DModel(this.stage, 'layout');
    const svgText = renderRig2DSvg(bpModel);
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = bpModel.width * 2;
      canvas.height = bpModel.height * 2;
      const ctx = canvas.getContext('2d');
      ctx.scale(2, 2);
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = `solartracker-blueprint-step${this.stage}.png`;
      a.click();
    };
    img.src = url;
  }
}
