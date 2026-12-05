import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildRig2DModel,
  renderRig2DSheetHtml,
  renderRig2DSimHtml,
  RIG2D_MODES,
  PARTS_INVENTORY,
  SolarRig2DController
} from './rig2d.js';

test('RIG2D_MODES supports ikea, parts, ops, and sim across all 8 stages without layout/print/export', () => {
  assert.deepEqual(RIG2D_MODES, ['ikea', 'parts', 'ops', 'sim']);
  assert.equal(typeof SolarRig2DController.prototype.printSheet, 'undefined');
  assert.equal(typeof SolarRig2DController.prototype.exportSvg, 'undefined');
  assert.equal(typeof SolarRig2DController.prototype.exportPng, 'undefined');

  for (const mode of RIG2D_MODES) {
    for (let stage = 1; stage <= 8; stage++) {
      const m = buildRig2DModel(stage, mode);
      assert.equal(m.stage, stage);
      assert.equal(m.mode, mode);
      assert.ok(m.nodes.length >= 3);
      assert.ok(m.wires.length >= 3);
      const html = renderRig2DSheetHtml(stage, mode);
      assert.ok(html.includes('ikea-sheet'));
    }
  }
});

test('IKEA, parts, ops, and sim sheets reference valid existing ./manual/*.webp assets on disk', () => {
  const manualDir = path.resolve('docs/manual');
  const htmlAll = [
    renderRig2DSheetHtml(1, 'ikea'),
    renderRig2DSheetHtml(2, 'ikea'),
    renderRig2DSheetHtml(8, 'ikea'),
    renderRig2DSheetHtml(8, 'parts'),
    renderRig2DSheetHtml(8, 'ops'),
    renderRig2DSimHtml(2, { xl1V: 6.5 }),
    renderRig2DSimHtml(8, { xl2V: 17.0, a0Bridged: true })
  ].join('\n');

  const matches = [...htmlAll.matchAll(/\.\/manual\/([a-z0-9_]+\.webp)/gi)];
  assert.ok(matches.length >= 18);
  for (const [, fname] of matches) {
    assert.ok(fs.existsSync(path.join(manualDir, fname)), `Missing WebP asset: ${fname}`);
  }
  assert.equal(PARTS_INVENTORY.length, 9);
});

test('Assembly Simulator HTML renders interactive pins, trimpot/A0 controls, and hazard banners', () => {
  const s2 = renderRig2DSimHtml(2, { xl1V: 6.5, connectedWireIds: ['s2_ld_p'] });
  assert.ok(s2.includes('id="simCircuitSvg"'));
  assert.ok(s2.includes('data-pin-id="xl1.out_p"'));
  assert.ok(s2.includes('data-sim-input="xl1V"'));

  const s8 = renderRig2DSimHtml(8, { xl2V: 17.0, a0Bridged: true });
  assert.ok(s8.includes('data-sim-act="toggle-a0"'));
  assert.ok(s8.includes('0x41'));
});
