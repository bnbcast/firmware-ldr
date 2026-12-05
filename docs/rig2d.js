'use strict';

/**
 * IKEA-Style Isometric Step-by-Step Assembly Manual, Technical Blueprint & DJKI Patent Renderer.
 * Pure SVG builders have zero DOM/WebGL dependencies so all 8 stages and 3 modes are unit-tested.
 */

import {
  BOARD_ORIGINS,
  buildPinAccurateWireSpecs,
  buildClickablePinRegistry,
  getWireNetMetaForStage
} from './rig3d-wiring.js';
import {
  FULL_BUILD_STAGE,
  clampBuildStage,
  getBuildStageMeta,
  isHotspotVisibleAtStage
} from './rig3d-stages.js';

export const RIG2D_MODES = ['ikea', 'layout', 'patent'];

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

// Isometric 3D box helper (clean IKEA line-art with white/tinted faces + crisp ink strokes)
function isoBox(cx, cy, w, d, h, { top = '#ffffff', left = '#f1f5f9', right = '#e2e8f0', stroke = '#111827', sw = 1.6, dash = '' } = {}) {
  const dx = w * 0.5;
  const dy = w * 0.26;
  const ex = d * 0.5;
  const ey = d * 0.26;
  const pTop = `${cx},${cy - h} ${cx + dx},${cy + dy - h} ${cx + dx - ex},${cy + dy + ey - h} ${cx - ex},${cy + ey - h}`;
  const pLeft = `${cx - ex},${cy + ey - h} ${cx + dx - ex},${cy + dy + ey - h} ${cx + dx - ex},${cy + dy + ey} ${cx - ex},${cy + ey}`;
  const pRight = `${cx + dx},${cy + dy - h} ${cx + dx - ex},${cy + dy + ey - h} ${cx + dx - ex},${cy + dy + ey} ${cx + dx},${cy + dy}`;
  const da = dash ? ` stroke-dasharray="${dash}"` : '';
  return `<g stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"${da}>` +
    `<polygon points="${pLeft}" fill="${left}"/>` +
    `<polygon points="${pRight}" fill="${right}"/>` +
    `<polygon points="${pTop}" fill="${top}"/>` +
    `</g>`;
}

// Isometric hardware module catalog (positions on an IKEA assembly desk canvas 860x500)
const ISO_PARTS = [
  { id: 'panel',      hotspotId: 'panel',      minStage: 1, maxStage: 8, ref: '10', qty: '1×', name: 'Panel Surya 20Wp',   x: 205, y: 122, w: 120, d: 74, h: 9  },
  { id: 'wattmeter',  hotspotId: 'wattmeter',  minStage: 1, maxStage: 8, ref: '12', qty: '1×', name: 'Watt Meter DC',      x: 205, y: 214, w: 66,  d: 36, h: 18 },
  { id: 'scc',        hotspotId: 'scc',        minStage: 1, maxStage: 8, ref: '20', qty: '1×', name: 'SCC PWM 12V',        x: 205, y: 282, w: 80,  d: 44, h: 20 },
  { id: 'battery',    hotspotId: 'battery',    minStage: 1, maxStage: 8, ref: '22', qty: '1×', name: 'Aki VRLA 12V',       x: 130, y: 392, w: 94,  d: 58, h: 52 },
  { id: 'ldr',        hotspotId: 'ldr',        minStage: 1, maxStage: 8, ref: '30', qty: '2×', name: 'LDR Timur/Barat',    x: 318, y: 382, w: 48,  d: 26, h: 12 },
  { id: 'breadboard', hotspotId: 'breadboard', minStage: 1, maxStage: 6, ref: '32', qty: '1×', name: 'Breadboard GND',     x: 425, y: 378, w: 72,  d: 42, h: 10 },
  { id: 'perfboard',  hotspotId: 'perfboard',  minStage: 7, maxStage: 8, ref: '32', qty: '1×', name: 'PCB Solder Bus',     x: 425, y: 378, w: 86,  d: 48, h: 8  },
  { id: 'esp32',      hotspotId: 'esp32',      minStage: 1, maxStage: 8, ref: '40', qty: '1×', name: 'ESP32 GOOUUU V4',    x: 545, y: 356, w: 82,  d: 52, h: 14 },
  { id: 'rtc',        hotspotId: 'rtc',        minStage: 1, maxStage: 8, ref: '42', qty: '1×', name: 'Tiny RTC DS1307',    x: 505, y: 274, w: 46,  d: 34, h: 11 },
  { id: 'xl4015',     hotspotId: 'xl4015',     minStage: 2, maxStage: 8, ref: '26', qty: '1×', name: 'XL4015 #1 (6.5V)',   x: 348, y: 306, w: 68,  d: 36, h: 16 },
  { id: 'servo',      hotspotId: 'servo',      minStage: 2, maxStage: 8, ref: '28', qty: '1×', name: 'Servo MG996R',       x: 325, y: 174, w: 48,  d: 28, h: 34 },
  { id: 'ina219',     hotspotId: 'ina219',     minStage: 3, maxStage: 8, ref: '24', qty: '1×', name: 'INA219 #1 (0x40)',   x: 332, y: 248, w: 44,  d: 32, h: 12 },
  { id: 'ups',        hotspotId: 'ups',        minStage: 4, maxStage: 8, ref: '50', qty: '1×', name: 'UPS 5V (2×18650)',   x: 685, y: 350, w: 86,  d: 52, h: 24 },
  { id: 'ups_switch', hotspotId: 'ups_switch', minStage: 5, maxStage: 8, ref: '52', qty: '1×', name: 'Switch KCD11',       x: 625, y: 278, w: 38,  d: 26, h: 18 },
  { id: 'xl4015_2',   hotspotId: 'xl4015_2',   minStage: 8, maxStage: 8, ref: '14', qty: '1×', name: 'XL4015 #2 (17V)',    x: 420, y: 205, w: 68,  d: 36, h: 16 },
  { id: 'ina219_pv',  hotspotId: 'ina219_pv',  minStage: 8, maxStage: 8, ref: '16', qty: '1×', name: 'INA219 #2 (0x41)',   x: 515, y: 205, w: 44,  d: 32, h: 12 }
];

const IKEA_WIRES = [
  { id: 'iw_pv_wm',   from: 'panel',      to: 'wattmeter',  stage: 1, color: '#dc2626', label: 'PV ±' },
  { id: 'iw_wm_scc',  from: 'wattmeter',  to: 'scc',        stage: 1, maxStage: 7, color: '#ea580c', label: 'PV→SCC' },
  { id: 'iw_scc_bat', from: 'scc',        to: 'battery',    stage: 1, color: '#16a34a', label: 'BAT 12V' },
  { id: 'iw_ldr_esp', from: 'ldr',        to: 'esp32',      stage: 1, color: '#059669', label: 'GPIO34/35' },
  { id: 'iw_rtc_esp', from: 'rtc',        to: 'esp32',      stage: 1, color: '#2563eb', label: 'I2C 21/22' },
  { id: 'iw_esp_gnd', from: 'esp32',      to: 'breadboard', stage: 1, maxStage: 6, color: '#334155', label: 'GND' },
  { id: 'iw_scc_xl1', from: 'scc',        to: 'xl4015',     stage: 2, maxStage: 2, color: '#dc2626', label: 'LOAD 12V' },
  { id: 'iw_xl1_srv', from: 'xl4015',     to: 'servo',      stage: 2, color: '#ea580c', label: '6.5V Servo' },
  { id: 'iw_esp_srv', from: 'esp32',      to: 'servo',      stage: 2, color: '#ca8a04', label: 'PWM GPIO18' },
  { id: 'iw_xl1_gnd', from: 'xl4015',     to: 'breadboard', stage: 2, maxStage: 6, color: '#334155', label: 'GND' },
  { id: 'iw_scc_in1', from: 'scc',        to: 'ina219',     stage: 3, color: '#dc2626', label: 'LOAD+→VIN+' },
  { id: 'iw_in1_xl1', from: 'ina219',     to: 'xl4015',     stage: 3, color: '#ef4444', label: 'VIN−→IN+' },
  { id: 'iw_in1_esp', from: 'ina219',     to: 'esp32',      stage: 3, color: '#2563eb', label: 'I2C 0x40' },
  { id: 'iw_ups_esp', from: 'ups',        to: 'esp32',      stage: 4, maxStage: 4, color: '#16a34a', label: 'UPS 5V' },
  { id: 'iw_ups_sw',  from: 'ups',        to: 'ups_switch', stage: 5, color: '#dc2626', label: 'UPS+ 5V' },
  { id: 'iw_sw_esp',  from: 'ups_switch', to: 'esp32',      stage: 5, color: '#7c3aed', label: '5V Switched' },
  { id: 'iw_ups_adc', from: 'ups',        to: 'esp32',      stage: 6, color: '#0284c7', label: '4×10kΩ→32/33' },
  { id: 'iw_pcb_gnd', from: 'esp32',      to: 'perfboard',  stage: 7, color: '#111827', label: 'Solder GND Bus' },
  { id: 'iw_wm_xl2',  from: 'wattmeter',  to: 'xl4015_2',   stage: 8, color: '#dc2626', label: 'PV 25V→IN' },
  { id: 'iw_xl2_in2', from: 'xl4015_2',   to: 'ina219_pv',  stage: 8, color: '#ea580c', label: '17.0V→VIN+' },
  { id: 'iw_in2_scc', from: 'ina219_pv',  to: 'scc',        stage: 8, color: '#f97316', label: 'VIN−→PV+' },
  { id: 'iw_in2_esp', from: 'ina219_pv',  to: 'esp32',      stage: 8, color: '#2563eb', label: 'I2C 0x41 (A0)' }
];

// Iconic IKEA circular zoom loupe & DO/DON'T instructions per stage
const IKEA_CALLOUTS = {
  1: {
    zoomTitle: 'USB Uji & Sensor Awal',
    zoomLines: ['LDR1 → GPIO34 (3.3V)', 'LDR2 → GPIO35 (3.3V)', 'RTC → SDA 21 / SCL 22'],
    doText: 'Uji sensor lewat USB dulu',
    dontText: 'Jangan pasang servo dulu'
  },
  2: {
    zoomTitle: 'SET TRIMPOT XL4015 #1',
    zoomLines: ['Ukur OUT+/OUT− Multimeter', 'Putar sekrup = 6.5 V (±0.3V)', 'Baru colok kabel Servo!'],
    doText: 'Set 6.5V sebelum colok servo',
    dontText: 'JANGAN ke pin 3V3 / 5V ESP32'
  },
  3: {
    zoomTitle: 'SHUNT SERI INA219 #1 (0x40)',
    zoomLines: ['SCC LOAD+ → Sekrup VIN+', 'Sekrup VIN− → XL4015 IN+', 'VCC 3.3V · SDA 21 · SCL 22'],
    doText: '12V hanya ke terminal biru',
    dontText: 'Jangan tukar 12V ke pin VCC'
  },
  4: {
    zoomTitle: 'UPS 5V (2× 18650 PARALEL)',
    zoomLines: ['Cek polaritas + / − 18650', 'Ukur UPS+ / UPS− = ~5.0 V', 'Cabut USB laptop saat pasang'],
    doText: 'Pastikan output stabil 5.0V',
    dontText: 'Jangan colok USB + UPS bareng'
  },
  5: {
    zoomTitle: 'SAKLAR KCD11 (FLASH SAFE)',
    zoomLines: ['Posisi I (ON) = Operasi UPS', 'Posisi O (OFF) = Mode Flash', 'Putus jalur merah UPS+'],
    doText: 'Matikan (O) saat flash USB',
    dontText: 'Jangan flash saat Switch ON'
  },
  6: {
    zoomTitle: 'PEMBAGI 4× 10kΩ (1:1)',
    zoomLines: ['B+ → 10kΩ → GPIO32 → 10kΩ → GND', '5V IN → 10kΩ → GPIO33 → 10kΩ → GND', 'Cek multimeter: 1.5–2.5V!'],
    doText: 'Ukur < 3.3V sebelum colok',
    dontText: 'JANGAN colok 4.2V/5V langsung'
  },
  7: {
    zoomTitle: 'PCB BOLONG + REL TIMAH GND',
    zoomLines: ['Solder INA219 + XL4015 + RTC', 'Tebalkan jalur 12V/6V & GND', 'Cek buzzer (no short!)'],
    doText: 'Pakai header female untuk modul',
    dontText: 'Jangan ada jembatan timah (short)'
  },
  8: {
    zoomTitle: 'XL4015 #2 (17V) + INA219 A0',
    zoomLines: ['Set XL4015 #2 = 17.0V (±0.5V)', 'Solder pad A0 INA219 #2 → 0x41', 'PV− HANYA ke SCC PV−!'],
    doText: 'Set 17.0V + solder pad A0',
    dontText: 'JANGAN gabung PV− ke GND ESP32'
  }
};

function drawModuleDetails(p, isNew, isPatent) {
  const stroke = isPatent ? '#111827' : (isNew ? '#111827' : '#94a3b8');
  const top = isPatent ? '#ffffff' : (isNew ? '#ffffff' : '#f8fafc');
  const left = isPatent ? '#ffffff' : (isNew ? '#e2e8f0' : '#f1f5f9');
  const right = isPatent ? '#f8fafc' : (isNew ? '#cbd5e1' : '#e2e8f0');
  const sw = isNew || isPatent ? 1.8 : 1.1;

  const g = [];
  g.push(isoBox(p.x, p.y, p.w, p.d, p.h, { top, left, right, stroke, sw }));

  // Module-specific recognizable technical line details (IKEA style)
  if (p.id === 'panel') {
    // Solar cell grid lines on top face
    for (let i = -2; i <= 2; i++) {
      g.push(`<line x1="${p.x + i * 16 - 14}" y1="${p.y - p.h + 4 + i * 4}" x2="${p.x + i * 16 + 14}" y2="${p.y - p.h + 22 + i * 4}" stroke="${stroke}" stroke-width="0.8" opacity="0.65"/>`);
    }
  } else if (p.id === 'wattmeter' || p.id === 'scc') {
    // LCD screen inset
    g.push(`<rect x="${p.x - 18}" y="${p.y - p.h + 2}" width="32" height="11" rx="1.5" fill="${isNew && !isPatent ? '#dbeafe' : '#ffffff'}" stroke="${stroke}" stroke-width="1"/>`);
  } else if (p.id === 'battery') {
    // + and - battery posts
    g.push(`<circle cx="${p.x - 16}" cy="${p.y - p.h + 12}" r="4.5" fill="#ffffff" stroke="${stroke}" stroke-width="1.4"/>`);
    g.push(`<circle cx="${p.x + 14}" cy="${p.y - p.h + 16}" r="4.5" fill="#ffffff" stroke="${stroke}" stroke-width="1.4"/>`);
    g.push(`<text x="${p.x - 16}" y="${p.y - p.h + 15}" text-anchor="middle" font-size="8" font-weight="700" fill="${stroke}">+</text>`);
    g.push(`<text x="${p.x + 14}" y="${p.y - p.h + 19}" text-anchor="middle" font-size="8" font-weight="700" fill="${stroke}">−</text>`);
  } else if (p.id === 'xl4015' || p.id === 'xl4015_2') {
    // Blue trimpot screw + two capacitors
    g.push(`<rect x="${p.x - 6}" y="${p.y - p.h + 1}" width="11" height="8" fill="${isNew && !isPatent ? '#bfdbfe' : '#ffffff'}" stroke="${stroke}" stroke-width="1.1"/>`);
    g.push(`<circle cx="${p.x - 1}" cy="${p.y - p.h + 5}" r="2.2" fill="#facc15" stroke="${stroke}" stroke-width="0.9"/>`);
  } else if (p.id === 'ups') {
    // Twin 18650 cylindrical cells
    g.push(`<rect x="${p.x - 26}" y="${p.y - p.h - 2}" width="44" height="10" rx="5" fill="${isNew && !isPatent ? '#dcfce7' : '#ffffff'}" stroke="${stroke}" stroke-width="1.2"/>`);
    g.push(`<rect x="${p.x - 20}" y="${p.y - p.h + 10}" width="44" height="10" rx="5" fill="${isNew && !isPatent ? '#dcfce7' : '#ffffff'}" stroke="${stroke}" stroke-width="1.2"/>`);
  } else if (p.id === 'servo') {
    // Servo horn + shaft
    g.push(`<circle cx="${p.x + 4}" cy="${p.y - p.h + 6}" r="4" fill="#ffffff" stroke="${stroke}" stroke-width="1.3"/>`);
    g.push(`<line x1="${p.x + 4}" y1="${p.y - p.h + 6}" x2="${p.x - 20}" y2="${p.y - p.h - 8}" stroke="${stroke}" stroke-width="3" stroke-linecap="round"/>`);
  } else if (p.id === 'esp32') {
    // RF shield box
    g.push(`<rect x="${p.x - 14}" y="${p.y - p.h + 2}" width="24" height="16" fill="${isNew && !isPatent ? '#e2e8f0' : '#ffffff'}" stroke="${stroke}" stroke-width="1.1"/>`);
  }

  // Exploded drop-in dashed arrow for newly installed modules in IKEA mode
  if (isNew && !isPatent) {
    g.push(`<line x1="${p.x}" y1="${p.y - p.h - 28}" x2="${p.x}" y2="${p.y - p.h - 6}" stroke="#111827" stroke-width="1.5" stroke-dasharray="3,2" marker-end="url(#ikeaArr)"/>`);
  }

  // Reference badge or clean part label
  if (isPatent) {
    g.push(`<line x1="${p.x + p.w * 0.28}" y1="${p.y - p.h}" x2="${p.x + p.w * 0.45}" y2="${p.y - p.h - 16}" stroke="#111827" stroke-width="1"/>`);
    g.push(`<circle cx="${p.x + p.w * 0.48}" cy="${p.y - p.h - 19}" r="9.5" fill="#ffffff" stroke="#111827" stroke-width="1.3"/>`);
    g.push(`<text x="${p.x + p.w * 0.48}" y="${p.y - p.h - 15.5}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="9" font-weight="700" fill="#111827">${p.ref}</text>`);
  } else {
    g.push(`<text x="${p.x}" y="${p.y + p.d * 0.46 + 10}" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="${isNew ? '9.5' : '8.2'}" font-weight="${isNew ? '700' : '500'}" fill="${isNew ? '#111827' : '#64748b'}">${escapeXml(p.name)}</text>`);
  }
  return g.join('');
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
 * Pure 2D model builder for any stage (1..8) and mode ('ikea' | 'layout' | 'patent').
 */
export function buildRig2DModel(stage = FULL_BUILD_STAGE, mode = 'ikea') {
  const s = clampBuildStage(stage);
  const safeMode = RIG2D_MODES.includes(mode) ? mode : 'ikea';
  const stageMeta = getBuildStageMeta(s);

  if (safeMode === 'ikea' || safeMode === 'patent') {
    const visibleParts = ISO_PARTS.filter(p => s >= p.minStage && s <= p.maxStage && isHotspotVisibleAtStage(p.hotspotId, s));
    const partMap = new Map(visibleParts.map(p => [p.id, p]));
    const wires = IKEA_WIRES
      .filter(w => s >= w.stage && s <= (w.maxStage ?? 8) && partMap.has(w.from) && partMap.has(w.to))
      .map(w => ({
        ...w,
        isNew: w.stage === s,
        p1: { x: partMap.get(w.from).x, y: partMap.get(w.from).y - partMap.get(w.from).h * 0.5 },
        p2: { x: partMap.get(w.to).x, y: partMap.get(w.to).y - partMap.get(w.to).h * 0.5 }
      }));

    return {
      stage: s,
      stageMeta,
      mode: safeMode,
      width: 860,
      height: 500,
      nodes: visibleParts.map(p => ({
        ...p,
        isNew: p.minStage === s,
        fill: '#ffffff',
        stroke: '#111827'
      })),
      wires,
      pins: [],
      callout: IKEA_CALLOUTS[s] || IKEA_CALLOUTS[1]
    };
  }

  // Mode 'layout': White Technical Top-Down Pin-Accurate Blueprint
  const originLookup = {
    wattmeter: 'watt', scc: 'scc', battery: 'bat', ldr: 'ldr', breadboard: 'bread',
    perfboard: 'perfboard', esp32: 'esp', rtc: 'rtc', xl4015: 'xl', ina219: 'ina219',
    ups: 'ups', ups_switch: 'upsSwitch', xl4015_2: 'xl2', ina219_pv: 'ina219Pv'
  };
  const nodes = ISO_PARTS
    .filter(p => originLookup[p.id] && BOARD_ORIGINS[originLookup[p.id]] && isHotspotVisibleAtStage(p.hotspotId, s))
    .map(p => {
      const pt = projectTopDown(BOARD_ORIGINS[originLookup[p.id]]);
      return {
        id: p.id,
        hotspotId: p.hotspotId,
        ref: p.ref,
        label: p.name,
        x: pt.x - 40,
        y: pt.y - 18,
        w: 80,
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

  return { stage: s, stageMeta, mode: 'layout', width: 860, height: 500, nodes, wires, pins };
}

/**
 * Pure SVG serializer producing IKEA-style assembly pages, white technical blueprints, or DJKI patent figures.
 */
export function renderRig2DSvg(model, { selectedWireId = null, selectedNodeId = null } = {}) {
  const isIkea = model.mode === 'ikea';
  const isPatent = model.mode === 'patent';
  const parts = [];

  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${model.width} ${model.height}" width="${model.width}" height="${model.height}" data-mode="${model.mode}" data-stage="${model.stage}">`);
  parts.push(`<defs>
    <marker id="ikeaArr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#111827"/>
    </marker>
    <pattern id="bpGrid" width="20" height="20" patternUnits="userSpaceOnUse">
      <path d="M 20 0 L 0 0 0 20" fill="none" stroke="#e2e8f0" stroke-width="0.7"/>
    </pattern>
  </defs>`);

  // Pure white IKEA manual page sheet + crisp page border
  parts.push(`<rect x="0" y="0" width="${model.width}" height="${model.height}" fill="#ffffff"/>`);
  if (model.mode === 'layout') {
    parts.push(`<rect x="10" y="10" width="${model.width - 20}" height="${model.height - 20}" fill="url(#bpGrid)" stroke="#111827" stroke-width="1.4"/>`);
  } else {
    parts.push(`<rect x="10" y="10" width="${model.width - 20}" height="${model.height - 20}" fill="#ffffff" stroke="#111827" stroke-width="1.6"/>`);
  }

  if (isIkea) {
    // 1. Giant IKEA-style Step Number (Top-Left)
    parts.push(`<text x="28" y="64" font-family="Helvetica, Arial Black, Segoe UI, sans-serif" font-size="48" font-weight="900" fill="#111827">${model.stage}</text>`);
    parts.push(`<text x="72" y="38" font-family="Helvetica, Segoe UI, sans-serif" font-size="13" font-weight="800" fill="#111827">${escapeXml(model.stageMeta.title.toUpperCase())}</text>`);
    parts.push(`<text x="72" y="54" font-family="Helvetica, Segoe UI, sans-serif" font-size="10" fill="#475569">Tahap ${model.stageMeta.code}/8 · ${escapeXml(model.stageMeta.wireDeltaLabel)}</text>`);
    parts.push(`<line x1="22" y1="74" x2="590" y2="74" stroke="#111827" stroke-width="1.2"/>`);

    // 2. Parts Needed Box (Top-Right IKEA Hardware Callout)
    const newParts = model.nodes.filter(n => n.isNew);
    parts.push(`<rect x="604" y="20" width="234" height="106" rx="4" fill="#f8fafc" stroke="#111827" stroke-width="1.4"/>`);
    parts.push(`<text x="614" y="36" font-family="Helvetica, Segoe UI, sans-serif" font-size="9.5" font-weight="800" fill="#111827">KOMPONEN BARU TAHAP ${model.stage}:</text>`);
    if (newParts.length === 0) {
      parts.push(`<text x="614" y="58" font-family="Helvetica, Segoe UI, sans-serif" font-size="9.5" fill="#334155">• 4× Resistor 10kΩ Inline</text>`);
      parts.push(`<text x="614" y="75" font-family="Helvetica, Segoe UI, sans-serif" font-size="9.5" fill="#334155">• Kabel sensor B+ → GPIO32</text>`);
      parts.push(`<text x="614" y="92" font-family="Helvetica, Segoe UI, sans-serif" font-size="9.5" fill="#334155">• Kabel sensor 5V IN → GPIO33</text>`);
    } else {
      newParts.slice(0, 4).forEach((np, i) => {
        const yy = 55 + i * 17;
        parts.push(`<text x="614" y="${yy}" font-family="Consolas, monospace" font-size="9.5" font-weight="700" fill="#111827">${np.qty}</text>`);
        parts.push(`<text x="638" y="${yy}" font-family="Helvetica, Segoe UI, sans-serif" font-size="9.5" fill="#1e293b">${escapeXml(np.name)}</text>`);
      });
    }

    // 3. Isometric workbench surface outline
    parts.push(`<polygon points="62,438 220,334 795,334 745,456" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.2" stroke-dasharray="5,4"/>`);

    // 4. Wires (older stages thin gray, current stage bold colored with labels)
    for (const w of model.wires) {
      const mx = (w.p1.x + w.p2.x) / 2;
      const my = (w.p1.y + w.p2.y) / 2 - (w.isNew ? 22 : 12);
      const d = `M ${w.p1.x} ${w.p1.y} Q ${mx} ${my} ${w.p2.x} ${w.p2.y}`;
      const stroke = w.isNew ? w.color : '#cbd5e1';
      const sw = selectedWireId === w.id ? 3.8 : (w.isNew ? 2.5 : 1.1);
      parts.push(`<path class="r2d-wire" data-wire-id="${escapeXml(w.id)}" d="${d}" fill="none" stroke="${stroke}" stroke-width="${sw}" ${w.isNew ? 'marker-end="url(#ikeaArr)"' : ''} style="cursor:pointer"/>`);
      if (w.isNew) {
        parts.push(`<rect x="${mx - 34}" y="${my - 10}" width="68" height="14" rx="3" fill="#ffffff" stroke="${w.color}" stroke-width="0.9"/>`);
        parts.push(`<text x="${mx}" y="${my}" text-anchor="middle" font-family="Consolas, monospace" font-size="8" font-weight="700" fill="#111827">${escapeXml(w.label)}</text>`);
      }
    }

    // 5. Isometric Hardware Modules
    for (const n of model.nodes) {
      parts.push(`<g class="r2d-node" data-node-id="${escapeXml(n.id)}" data-hotspot-id="${escapeXml(n.hotspotId)}" style="cursor:pointer">`);
      parts.push(drawModuleDetails(n, n.isNew, false));
      parts.push(`</g>`);
    }

    // 6. Iconic IKEA Circular Zoom Loupe + DO / DON'T Safety Badges (Right Side)
    const c = model.callout;
    parts.push(`<circle cx="722" cy="212" r="76" fill="#ffffff" stroke="#111827" stroke-width="2"/>`);
    parts.push(`<circle cx="722" cy="212" r="72" fill="none" stroke="#111827" stroke-width="0.7" stroke-dasharray="3,2"/>`);
    parts.push(`<text x="722" y="168" text-anchor="middle" font-family="Helvetica, Segoe UI, sans-serif" font-size="8.5" font-weight="800" fill="#111827">DETAIL FOKUS</text>`);
    parts.push(`<text x="722" y="183" text-anchor="middle" font-family="Helvetica, Segoe UI, sans-serif" font-size="8.8" font-weight="700" fill="#0369a1">${escapeXml(c.zoomTitle)}</text>`);
    c.zoomLines.forEach((ln, idx) => {
      parts.push(`<text x="722" y="${203 + idx * 16}" text-anchor="middle" font-family="Consolas, monospace" font-size="7.8" fill="#1e293b">${escapeXml(ln)}</text>`);
    });

    // Bottom IKEA DO (✔) & DON'T (✖) strip
    parts.push(`<rect x="22" y="454" width="398" height="28" rx="4" fill="#f0fdf4" stroke="#16a34a" stroke-width="1.3"/>`);
    parts.push(`<circle cx="38" cy="468" r="8" fill="#16a34a"/><text x="38" y="472" text-anchor="middle" font-size="11" font-weight="900" fill="#ffffff">✓</text>`);
    parts.push(`<text x="54" y="472" font-family="Helvetica, Segoe UI, sans-serif" font-size="10" font-weight="700" fill="#14532d">${escapeXml(c.doText)}</text>`);

    parts.push(`<rect x="434" y="454" width="404" height="28" rx="4" fill="#fef2f2" stroke="#dc2626" stroke-width="1.3"/>`);
    parts.push(`<circle cx="450" cy="468" r="8" fill="#dc2626"/><text x="450" y="472" text-anchor="middle" font-size="11" font-weight="900" fill="#ffffff">✕</text>`);
    parts.push(`<text x="466" y="472" font-family="Helvetica, Segoe UI, sans-serif" font-size="10" font-weight="700" fill="#991b1b">${escapeXml(c.dontText)}</text>`);
  } else if (isPatent) {
    // Pure DJKI B&W Isometric Patent Drawing
    parts.push(`<text x="26" y="34" font-family="Helvetica, Segoe UI, sans-serif" font-size="12" font-weight="700" fill="#111827">GAMBAR 1 — KONSTRUKSI ISOMETRIK &amp; ISOLASI DAYA SISTEM PELACAK SURYA (TAHAP ${model.stageMeta.code.toUpperCase()})</text>`);
    for (const w of model.wires) {
      const mx = (w.p1.x + w.p2.x) / 2;
      const my = (w.p1.y + w.p2.y) / 2 - 14;
      const d = `M ${w.p1.x} ${w.p1.y} Q ${mx} ${my} ${w.p2.x} ${w.p2.y}`;
      parts.push(`<path class="r2d-wire" data-wire-id="${escapeXml(w.id)}" d="${d}" fill="none" stroke="#111827" stroke-width="1.3" marker-end="url(#ikeaArr)"/>`);
    }
    for (const n of model.nodes) {
      parts.push(`<g class="r2d-node" data-node-id="${escapeXml(n.id)}" data-hotspot-id="${escapeXml(n.hotspotId)}">`);
      parts.push(drawModuleDetails(n, true, true));
      parts.push(`</g>`);
    }
    parts.push(`<text x="24" y="476" font-family="Helvetica, Segoe UI, sans-serif" font-size="8.5" fill="#111827">Ref: 10=Panel PV, 12=Watt Meter, 14=XL4015 #2 (17V), 16=INA219 #2 (0x41), 20=SCC, 22=Aki 12V, 24=INA219 #1 (0x40), 26=XL4015 #1 (6.5V), 28=Servo, 30=LDR, 32=Common GND, 40=ESP32, 42=RTC, 50=UPS, 52=Switch</text>`);
  } else {
    // White Technical Blueprint Top-Down Layout
    parts.push(`<text x="24" y="32" font-family="Helvetica, Segoe UI, sans-serif" font-size="11.5" font-weight="700" fill="#111827">BLUEPRINT TATA LETAK 2D (TAMPAK ATAS) — ${model.stageMeta.code.toUpperCase()}/8 ${escapeXml(model.stageMeta.shortLabel)}</text>`);
    for (const n of model.nodes) {
      const isSel = selectedNodeId === n.id;
      parts.push(`<g class="r2d-node" data-node-id="${escapeXml(n.id)}" data-hotspot-id="${escapeXml(n.hotspotId)}" style="cursor:pointer">`);
      parts.push(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="3" fill="#ffffff" stroke="${isSel ? '#0284c7' : '#111827'}" stroke-width="${isSel ? 2.4 : 1.4}"/>`);
      parts.push(`<text x="${n.x + n.w / 2}" y="${n.y + 21}" text-anchor="middle" font-family="Helvetica, Segoe UI, sans-serif" font-size="8.5" font-weight="700" fill="#111827">${escapeXml(n.label.slice(0, 15))}</text>`);
      parts.push(`</g>`);
    }
    for (const w of model.wires) {
      const d = w.pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
      parts.push(`<path class="r2d-wire" data-wire-id="${escapeXml(w.id)}" d="${d}" fill="none" stroke="${escapeXml(w.color)}" stroke-width="${selectedWireId === w.id ? 3.2 : 1.5}" stroke-linecap="round" opacity="0.88" style="cursor:pointer"/>`);
    }
    for (const p of model.pins) {
      parts.push(`<circle class="r2d-pin" data-pin-id="${escapeXml(p.id)}" cx="${p.x}" cy="${p.y}" r="2.2" fill="#facc15" stroke="#111827" stroke-width="0.8" style="cursor:pointer"><title>${escapeXml(p.board + ' · ' + p.label)}</title></circle>`);
    }
  }

  parts.push(`</svg>`);
  return parts.join('');
}

export class SolarRig2DController {
  constructor(mountEl, { onSelectNode, onSelectWire, onSelectPin } = {}) {
    this.mountEl = mountEl;
    this.onSelectNode = onSelectNode || (() => {});
    this.onSelectWire = onSelectWire || (() => {});
    this.onSelectPin = onSelectPin || (() => {});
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
    this.zoom = Math.max(0.65, Math.min(2.4, nextZoom));
    const svg = this.mountEl?.querySelector('svg');
    if (svg) svg.style.transform = `scale(${this.zoom})`;
  }

  render() {
    if (!this.mountEl) return;
    this.model = buildRig2DModel(this.stage, this.mode);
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
  }

  exportSvg() {
    const svgText = renderRig2DSvg(this.model);
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `solartracker-${this.mode}-step${this.stage}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  exportPng() {
    const svgText = renderRig2DSvg(this.model);
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = this.model.width * 2;
      canvas.height = this.model.height * 2;
      const ctx = canvas.getContext('2d');
      ctx.scale(2, 2);
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = `solartracker-${this.mode}-step${this.stage}.png`;
      a.click();
    };
    img.src = url;
  }
}
