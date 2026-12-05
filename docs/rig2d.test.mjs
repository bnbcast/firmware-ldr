import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildRig2DModel,
  renderRig2DSvg,
  renderRig2DSheetHtml,
  RIG2D_MODES,
  PARTS_INVENTORY
} from './rig2d.js';

test('RIG2D_MODES supports ikea, parts, ops, and layout across all 8 stages', () => {
  assert.deepEqual(RIG2D_MODES, ['ikea', 'parts', 'ops', 'layout']);
  for (const mode of RIG2D_MODES) {
    for (let stage = 1; stage <= 8; stage++) {
      const m = buildRig2DModel(stage, mode);
      assert.equal(m.stage, stage);
      assert.equal(m.mode, mode);
      assert.ok(m.nodes.length >= 6);
      assert.ok(m.wires.length >= 3);
      if (mode === 'layout') {
        const svg = renderRig2DSvg(m);
        assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'));
      } else {
        const html = renderRig2DSheetHtml(stage, mode);
        assert.ok(html.includes('ikea-sheet'));
      }
    }
  }
});

test('IKEA, parts, and ops sheets reference valid existing ./manual/*.webp assets on disk', () => {
  const manualDir = path.resolve('docs/manual');
  const htmlAll = [
    renderRig2DSheetHtml(1, 'ikea'),
    renderRig2DSheetHtml(2, 'ikea'),
    renderRig2DSheetHtml(8, 'ikea'),
    renderRig2DSheetHtml(8, 'parts'),
    renderRig2DSheetHtml(8, 'ops')
  ].join('\n');

  const matches = [...htmlAll.matchAll(/\.\/manual\/([a-z0-9_]+\.webp)/gi)];
  assert.ok(matches.length >= 15);
  for (const [, fname] of matches) {
    assert.ok(fs.existsSync(path.join(manualDir, fname)), `Missing WebP asset: ${fname}`);
  }
  for (let s = 1; s <= 8; s++) {
    assert.ok(fs.existsSync(path.join(manualDir, `step_${s}_main.webp`)));
    assert.ok(fs.existsSync(path.join(manualDir, `step_${s}_zoom.webp`)));
  }
  assert.equal(PARTS_INVENTORY.length, 9);
});

test('IKEA step sheet includes macro callout, wiring table, and stage navigation buttons', () => {
  const html = renderRig2DSheetHtml(2, 'ikea');
  assert.ok(html.includes('6.5 V'));
  assert.ok(html.includes('JALUR KABEL TAHAP 2'));
  assert.ok(html.includes('data-step-delta="-1"'));
  assert.ok(html.includes('data-step-delta="1"'));
});
