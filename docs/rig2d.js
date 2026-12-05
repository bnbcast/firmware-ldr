'use strict';

/**
 * Interactive 2D Schematic, Top-Down Layout & Patent Drawing Renderer
 * Shares the exact Single-Source-of-Truth coordinates, stages, and wire specs
 * from rig3d-wiring.js and rig3d-stages.js.
 * Pure model builders have zero DOM dependencies so they are unit-tested via node:test.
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

export const RIG2D_MODES = ['layout', 'block', 'patent'];

const BOARD_SPECS = [
  { id: 'panel',      originKey: null,       hotspotId: 'panel',      refNum: '10', label: 'Panel Surya 20Wp',      sub: 'PV ~18–25V Voc',       w: 112, h: 48, fill: '#1e3a8a', stroke: '#60a5fa', bx: 50,  by: 34  },
  { id: 'wattmeter',  originKey: 'watt',     hotspotId: 'wattmeter',  refNum: '12', label: 'Watt Meter DC',         sub: 'LCD 0–60V / 100A',     w: 108, h: 46, fill: '#0c4a6e', stroke: '#38bdf8', bx: 205, by: 35  },
  { id: 'xl4015_2',   originKey: 'xl2',      hotspotId: 'xl4015_2',   refNum: '14', label: 'XL4015 #2 (PV)',        sub: 'Clamp 25V→17.0V',      w: 112, h: 48, fill: '#7f1d1d', stroke: '#f87171', bx: 355, by: 34  },
  { id: 'ina219_pv',  originKey: 'ina219Pv', hotspotId: 'ina219_pv',  refNum: '16', label: 'INA219 #2 (0x41)',      sub: 'Sensor PV High-Side',  w: 112, h: 48, fill: '#1d4ed8', stroke: '#93c5fd', bx: 510, by: 34  },
  { id: 'scc',        originKey: 'scc',      hotspotId: 'scc',        refNum: '20', label: 'SCC PWM 12V',           sub: '+PV− | +BAT− | +LOAD−',w: 120, h: 52, fill: '#1e40af', stroke: '#60a5fa', bx: 665, by: 32  },
  { id: 'battery',    originKey: 'bat',      hotspotId: 'battery',    refNum: '22', label: 'Aki VRLA 12V 22Ah',     sub: 'INCOE SA-20',          w: 118, h: 50, fill: '#1f2937', stroke: '#9ca3af', bx: 666, by: 138 },
  { id: 'ina219',     originKey: 'ina219',   hotspotId: 'ina219',     refNum: '24', label: 'INA219 #1 (0x40)',      sub: 'Sensor Beban 12V',     w: 112, h: 48, fill: '#1d4ed8', stroke: '#93c5fd', bx: 510, by: 139 },
  { id: 'xl4015',     originKey: 'xl',       hotspotId: 'xl4015',     refNum: '26', label: 'XL4015 #1 (Servo)',     sub: 'Buck 12.6V→6.5V',      w: 112, h: 48, fill: '#991b1b', stroke: '#fca5a5', bx: 355, by: 139 },
  { id: 'servo',      originKey: null,       hotspotId: 'servo',      refNum: '28', label: 'Servo MG996R',          sub: 'PWM GPIO18 · 6.5V',    w: 108, h: 48, fill: '#374151', stroke: '#fbbf24', bx: 205, by: 139 },
  { id: 'ldr',        originKey: 'ldr',      hotspotId: 'ldr',        refNum: '30', label: 'Dual LDR (Timur/Barat)',sub: 'GPIO34 & GPIO35',      w: 118, h: 48, fill: '#065f46', stroke: '#34d399', bx: 50,  by: 256 },
  { id: 'breadboard', originKey: 'bread',    hotspotId: 'breadboard', refNum: '32', label: 'Common GND Hub',        sub: 'Breadboard (c1–c6)',   w: 112, h: 46, fill: '#475569', stroke: '#cbd5e1', bx: 205, by: 257 },
  { id: 'perfboard',  originKey: 'perfboard',hotspotId: 'perfboard',  refNum: '32', label: 'PCB Solder Bus',        sub: 'Common GND (c7–c8)',   w: 112, h: 46, fill: '#78350f', stroke: '#fcd34d', bx: 205, by: 257 },
  { id: 'esp32',      originKey: 'esp',      hotspotId: 'esp32',      refNum: '40', label: 'ESP32 GOOUUU V4',       sub: 'MCU + WiFi + MQTT',    w: 126, h: 54, fill: '#111827', stroke: '#38bdf8', bx: 348, by: 253 },
  { id: 'rtc',        originKey: 'rtc',      hotspotId: 'rtc',        refNum: '42', label: 'Tiny RTC DS1307',       sub: 'I2C 0x68 + AT24C32',   w: 112, h: 46, fill: '#1e3a8a', stroke: '#60a5fa', bx: 510, by: 257 },
  { id: 'ups_switch', originKey: 'upsSwitch',hotspotId: 'ups_switch', refNum: '52', label: 'Switch KCD11 (I/O)',    sub: 'Pengaman Flash USB',   w: 112, h: 46, fill: '#581c87', stroke: '#c084fc', bx: 510, by: 356 },
  { id: 'ups',        originKey: 'ups',      hotspotId: 'ups',        refNum: '50', label: 'UPS 5V QF-M6001-2',     sub: '2×18650 + ADC 32/33',  w: 120, h: 50, fill: '#14532d', stroke: '#4ade80', bx: 665, by: 354 }
];

const BLOCK_EDGES = [
  { id: 'b_pv_wm',     from: 'panel',      to: 'wattmeter',  label: 'PV ± (~18–25V)',     color: '#f59e0b', minStage: 1, maxStage: 8 },
  { id: 'b_wm_scc',    from: 'wattmeter',  to: 'scc',        label: 'PV ± Langsung',      color: '#f59e0b', minStage: 1, maxStage: 7 },
  { id: 'b_wm_xl2',    from: 'wattmeter',  to: 'xl4015_2',   label: 'PV ± (Max 36V)',     color: '#ef4444', minStage: 8, maxStage: 8 },
  { id: 'b_xl2_ina2',  from: 'xl4015_2',   to: 'ina219_pv',  label: 'PV+ ~17.0V',         color: '#f97316', minStage: 8, maxStage: 8 },
  { id: 'b_ina2_scc',  from: 'ina219_pv',  to: 'scc',        label: 'PV+ Terukur',        color: '#f97316', minStage: 8, maxStage: 8 },
  { id: 'b_scc_bat',   from: 'scc',        to: 'battery',    label: 'BAT 12V ±',          color: '#22c55e', minStage: 1, maxStage: 8 },
  { id: 'b_scc_xl1',   from: 'scc',        to: 'xl4015',     label: 'LOAD 12V ±',         color: '#ef4444', minStage: 2, maxStage: 2 },
  { id: 'b_scc_ina1',  from: 'scc',        to: 'ina219',     label: 'LOAD+ 12V',          color: '#ef4444', minStage: 3, maxStage: 8 },
  { id: 'b_ina1_xl1',  from: 'ina219',     to: 'xl4015',     label: '12V Shunt Out',      color: '#ef4444', minStage: 3, maxStage: 8 },
  { id: 'b_xl1_srv',   from: 'xl4015',     to: 'servo',      label: '6.5V Servo',         color: '#fb923c', minStage: 2, maxStage: 8 },
  { id: 'b_esp_srv',   from: 'esp32',      to: 'servo',      label: 'PWM GPIO18',         color: '#facc15', minStage: 2, maxStage: 8 },
  { id: 'b_ldr_esp',   from: 'ldr',        to: 'esp32',      label: 'AO GPIO34/35',       color: '#34d399', minStage: 1, maxStage: 8 },
  { id: 'b_esp_rtc',   from: 'esp32',      to: 'rtc',        label: 'I2C 21/22 (0x68)',   color: '#38bdf8', minStage: 1, maxStage: 8 },
  { id: 'b_esp_ina1',  from: 'esp32',      to: 'ina219',     label: 'I2C 21/22 (0x40)',   color: '#38bdf8', minStage: 3, maxStage: 8 },
  { id: 'b_esp_ina2',  from: 'esp32',      to: 'ina219_pv',  label: 'I2C 21/22 (0x41)',   color: '#60a5fa', minStage: 8, maxStage: 8 },
  { id: 'b_esp_gnd_b', from: 'esp32',      to: 'breadboard', label: 'Common GND',         color: '#94a3b8', minStage: 1, maxStage: 6 },
  { id: 'b_esp_gnd_p', from: 'esp32',      to: 'perfboard',  label: 'Common GND Bus',     color: '#94a3b8', minStage: 7, maxStage: 8 },
  { id: 'b_ups_esp',   from: 'ups',        to: 'esp32',      label: '5V UPS Langsung',    color: '#4ade80', minStage: 4, maxStage: 4 },
  { id: 'b_ups_sw',    from: 'ups',        to: 'ups_switch', label: 'UPS+ 5V',            color: '#4ade80', minStage: 5, maxStage: 8 },
  { id: 'b_sw_esp',    from: 'ups_switch', to: 'esp32',      label: '5V Switched + ADC',  color: '#c084fc', minStage: 5, maxStage: 8 }
];

function hexFromInt(color) {
  if (typeof color === 'string') return color;
  if (typeof color === 'number') return '#' + (color & 0xffffff).toString(16).padStart(6, '0');
  return '#38bdf8';
}

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function projectTopDown(pt) {
  // World X in [-0.52..0.52] -> SVG X in [60..760]
  // World Z in [-0.26..0.28] -> SVG Y in [70..390]
  const x = Array.isArray(pt) ? pt[0] : (pt?.x ?? 0);
  const z = Array.isArray(pt) ? pt[2] : (pt?.z ?? 0);
  return {
    x: Math.round((410 + x * 640) * 10) / 10,
    y: Math.round((215 + z * 640) * 10) / 10
  };
}

/**
 * Pure 2D model builder for any stage (1..8) and mode ('layout' | 'block' | 'patent').
 */
export function buildRig2DModel(stage = FULL_BUILD_STAGE, mode = 'layout') {
  const s = clampBuildStage(stage);
  const safeMode = RIG2D_MODES.includes(mode) ? mode : 'layout';
  const stageMeta = getBuildStageMeta(s);

  const visibleBoards = BOARD_SPECS.filter(b => isHotspotVisibleAtStage(b.hotspotId, s));

  if (safeMode === 'block' || safeMode === 'patent') {
    const nodes = visibleBoards.map(b => ({
      id: b.id,
      hotspotId: b.hotspotId,
      refNum: b.refNum,
      label: b.label,
      sub: b.sub,
      x: b.bx,
      y: b.by,
      w: b.w,
      h: b.h,
      fill: safeMode === 'patent' ? '#ffffff' : b.fill,
      stroke: safeMode === 'patent' ? '#111827' : b.stroke
    }));
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const wires = BLOCK_EDGES
      .filter(e => s >= e.minStage && s <= e.maxStage && nodeMap.has(e.from) && nodeMap.has(e.to))
      .map(e => {
        const a = nodeMap.get(e.from);
        const b = nodeMap.get(e.to);
        return {
          id: e.id,
          fromId: e.from,
          toId: e.to,
          label: e.label,
          color: safeMode === 'patent' ? '#111827' : e.color,
          p1: { x: a.x + a.w / 2, y: a.y + a.h / 2 },
          p2: { x: b.x + b.w / 2, y: b.y + b.h / 2 }
        };
      });
    return {
      stage: s,
      stageMeta,
      mode: safeMode,
      width: 840,
      height: 450,
      nodes,
      wires,
      pins: []
    };
  }

  // Mode 'layout': Top-Down Projection of actual BOARD_ORIGINS + pin-accurate wires
  const nodes = visibleBoards
    .filter(b => b.originKey && BOARD_ORIGINS[b.originKey])
    .map(b => {
      const o = BOARD_ORIGINS[b.originKey];
      const pt = projectTopDown(o);
      const w = Math.round(b.w * 0.72);
      const h = Math.round(b.h * 0.78);
      return {
        id: b.id,
        hotspotId: b.hotspotId,
        refNum: b.refNum,
        label: b.label,
        sub: b.sub,
        x: pt.x - w / 2,
        y: pt.y - h / 2,
        w,
        h,
        fill: b.fill,
        stroke: b.stroke
      };
    });

  const wireSpecs = buildPinAccurateWireSpecs(s);
  const wires = wireSpecs.map(w => {
    const pts = (w.points || w.pts || []).map(projectTopDown);
    const netMeta = getWireNetMetaForStage(w.category || w.net, s);
    return {
      id: w.id,
      net: w.category || w.net || 'wire',
      label: w.fromPin && w.toPin ? `${w.fromPin} → ${w.toPin}` : (w.label || netMeta?.label || w.id),
      fromLabel: w.fromPin || '',
      toLabel: w.toPin || '',
      voltage: w.voltage || '',
      note: w.description || w.note || '',
      color: hexFromInt(w.baseColor ?? w.color ?? netMeta?.color ?? 0x38bdf8),
      pts
    };
  }).filter(w => w.pts.length >= 2);

  const pins = buildClickablePinRegistry(s).map(p => {
    const pt = projectTopDown(p.pos);
    return {
      id: p.id,
      board: p.board,
      label: p.pinName || p.label || p.id,
      voltage: p.voltage || '',
      role: p.detail || p.role || '',
      color: p.color || '#facc15',
      x: pt.x,
      y: pt.y
    };
  });

  return {
    stage: s,
    stageMeta,
    mode: 'layout',
    width: 840,
    height: 450,
    nodes,
    wires,
    pins
  };
}

/**
 * Pure SVG string serializer for browser rendering & headless export / Patent PDF.
 */
export function renderRig2DSvg(model, { selectedWireId = null, selectedNodeId = null } = {}) {
  const isPatent = model.mode === 'patent';
  const bg = isPatent ? '#ffffff' : '#0b1220';
  const gridColor = isPatent ? '#e5e7eb' : '#1e293b';
  const textPrimary = isPatent ? '#0f172a' : '#f8fafc';
  const textSub = isPatent ? '#334155' : '#cbd5e1';

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${model.width} ${model.height}" width="${model.width}" height="${model.height}" data-mode="${model.mode}" data-stage="${model.stage}">`);
  parts.push(`<defs>
    <pattern id="r2dGrid" width="24" height="24" patternUnits="userSpaceOnUse">
      <path d="M 24 0 L 0 0 0 24" fill="none" stroke="${gridColor}" stroke-width="${isPatent ? '0.6' : '0.8'}" opacity="${isPatent ? '0.45' : '0.55'}"/>
    </pattern>
    <marker id="r2dArr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="${isPatent ? '#111827' : '#94a3b8'}"/>
    </marker>
  </defs>`);

  parts.push(`<rect x="0" y="0" width="${model.width}" height="${model.height}" fill="${bg}"/>`);
  if (!isPatent) {
    parts.push(`<rect x="0" y="0" width="${model.width}" height="${model.height}" fill="url(#r2dGrid)"/>`);
  }

  // Title banner
  const titleText = isPatent
    ? `GAMBAR SKEMA SISTEM — TAHAP ${model.stageMeta.code.toUpperCase()} (${model.stageMeta.shortLabel})`
    : `Skema 2D SolarTracker · ${model.stageMeta.code}/${FULL_BUILD_STAGE} — ${model.stageMeta.title}`;
  parts.push(`<text x="18" y="20" font-family="Segoe UI, system-ui, sans-serif" font-size="11.5" font-weight="700" fill="${textPrimary}">${escapeXml(titleText)}</text>`);

  // Wires layer (under nodes in block/patent mode, over deck in layout mode)
  if (model.mode === 'block' || model.mode === 'patent') {
    for (const w of model.wires) {
      const mx = (w.p1.x + w.p2.x) / 2;
      const my = (w.p1.y + w.p2.y) / 2 - 14;
      const d = `M ${w.p1.x} ${w.p1.y} Q ${mx} ${my} ${w.p2.x} ${w.p2.y}`;
      const isSel = selectedWireId === w.id;
      const sw = isSel ? 3.4 : (isPatent ? 1.5 : 2.1);
      parts.push(`<path class="r2d-wire" data-wire-id="${escapeXml(w.id)}" d="${d}" fill="none" stroke="${escapeXml(w.color)}" stroke-width="${sw}" marker-end="url(#r2dArr)" style="cursor:pointer"/>`);
      if (!isPatent) {
        parts.push(`<text x="${mx}" y="${my}" text-anchor="middle" font-family="Consolas, monospace" font-size="8.5" fill="${textSub}">${escapeXml(w.label)}</text>`);
      }
    }
  }

  // Nodes / Boards
  for (const n of model.nodes) {
    const isSel = selectedNodeId === n.id;
    const sw = isSel ? 2.8 : (isPatent ? 1.6 : 1.5);
    parts.push(`<g class="r2d-node" data-node-id="${escapeXml(n.id)}" data-hotspot-id="${escapeXml(n.hotspotId)}" style="cursor:pointer">`);
    parts.push(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${isPatent ? 2 : 7}" fill="${escapeXml(n.fill)}" stroke="${isSel ? '#facc15' : escapeXml(n.stroke)}" stroke-width="${sw}"/>`);
    if (isPatent) {
      // Patent reference numeral badge
      parts.push(`<circle cx="${n.x + n.w - 11}" cy="${n.y + 11}" r="9" fill="#ffffff" stroke="#111827" stroke-width="1.2"/>`);
      parts.push(`<text x="${n.x + n.w - 11}" y="${n.y + 14.5}" text-anchor="middle" font-family="Segoe UI, sans-serif" font-size="9" font-weight="700" fill="#111827">${escapeXml(n.refNum)}</text>`);
      parts.push(`<text x="${n.x + 6}" y="${n.y + 20}" font-family="Segoe UI, sans-serif" font-size="9.2" font-weight="700" fill="#111827">${escapeXml(n.label.slice(0, 18))}</text>`);
      parts.push(`<text x="${n.x + 6}" y="${n.y + 34}" font-family="Consolas, monospace" font-size="7.8" fill="#334155">${escapeXml(n.sub.slice(0, 20))}</text>`);
    } else {
      parts.push(`<text x="${n.x + n.w / 2}" y="${n.y + Math.min(20, n.h * 0.45)}" text-anchor="middle" font-family="Segoe UI, sans-serif" font-size="9.5" font-weight="700" fill="#f8fafc">${escapeXml(n.label.slice(0, 20))}</text>`);
      parts.push(`<text x="${n.x + n.w / 2}" y="${n.y + Math.min(35, n.h * 0.78)}" text-anchor="middle" font-family="Consolas, monospace" font-size="7.8" fill="#cbd5e1">${escapeXml(n.sub.slice(0, 22))}</text>`);
    }
    parts.push(`</g>`);
  }

  // Layout mode wires & pins drawn cleanly on top of PCBs
  if (model.mode === 'layout') {
    for (const w of model.wires) {
      const d = w.pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
      const isSel = selectedWireId === w.id;
      parts.push(`<path class="r2d-wire" data-wire-id="${escapeXml(w.id)}" d="${d}" fill="none" stroke="${escapeXml(w.color)}" stroke-width="${isSel ? 3.5 : 1.7}" stroke-linecap="round" stroke-linejoin="round" opacity="${isSel ? 1 : 0.85}" style="cursor:pointer"/>`);
    }
    for (const p of model.pins) {
      parts.push(`<circle class="r2d-pin" data-pin-id="${escapeXml(p.id)}" cx="${p.x}" cy="${p.y}" r="2.3" fill="#facc15" stroke="#0f172a" stroke-width="0.7" style="cursor:pointer"><title>${escapeXml(p.board + ' · ' + p.label)}</title></circle>`);
    }
  }

  // Footer legend for Patent mode
  if (isPatent) {
    parts.push(`<text x="18" y="${model.height - 12}" font-family="Segoe UI, sans-serif" font-size="8.5" fill="#334155">Referensi: 10=Panel PV, 12=Watt Meter, 14=XL4015 #2 (17V), 16=INA219 #2 (0x41), 20=SCC, 22=Aki 12V, 24=INA219 #1 (0x40), 26=XL4015 #1 (6.5V), 28=Servo, 30=LDR, 32=Common GND, 40=ESP32, 42=RTC, 50=UPS, 52=Switch</text>`);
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
    this.mode = 'block';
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
    a.download = `solartracker-2d-${this.mode}-c${this.stage}.svg`;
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
      a.download = `solartracker-2d-${this.mode}-c${this.stage}.png`;
      a.click();
    };
    img.src = url;
  }
}
