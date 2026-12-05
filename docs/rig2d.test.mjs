import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRig2DModel, renderRig2DSvg, RIG2D_MODES } from './rig2d.js';

test('buildRig2DModel produces valid IKEA, Blueprint, and Patent models for all 8 stages', () => {
  for (const mode of RIG2D_MODES) {
    for (let stage = 1; stage <= 8; stage++) {
      const m = buildRig2DModel(stage, mode);
      assert.equal(m.stage, stage);
      assert.equal(m.mode, mode);
      assert.ok(m.nodes.length >= 6, `Stage ${stage} mode ${mode} should have >=6 nodes`);
      assert.ok(m.wires.length >= 3, `Stage ${stage} mode ${mode} should have wires`);
      const svg = renderRig2DSvg(m);
      assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'));
    }
  }
});

test('IKEA mode renders step number, detail focus circle, and DO/DONT safety strip', () => {
  const m = buildRig2DModel(2, 'ikea');
  const svg = renderRig2DSvg(m);
  assert.ok(svg.includes('KOMPONEN BARU TAHAP 2'));
  assert.ok(svg.includes('DETAIL FOKUS'));
  assert.ok(svg.includes('6.5V'));
});

test('patent mode uses B&W isometric styling and reference numerals', () => {
  const m = buildRig2DModel(8, 'patent');
  assert.ok(m.nodes.every(n => n.fill === '#ffffff' && n.stroke === '#111827'));
  const svg = renderRig2DSvg(m);
  assert.ok(svg.includes('KONSTRUKSI ISOMETRIK'));
  assert.ok(svg.includes('10=Panel PV'));
});

test('stage 7 swaps breadboard for perfboard in IKEA view', () => {
  const s6 = buildRig2DModel(6, 'ikea');
  const s7 = buildRig2DModel(7, 'ikea');
  assert.ok(s6.nodes.some(n => n.id === 'breadboard'));
  assert.ok(!s6.nodes.some(n => n.id === 'perfboard'));
  assert.ok(s7.nodes.some(n => n.id === 'perfboard'));
  assert.ok(!s7.nodes.some(n => n.id === 'breadboard'));
});
