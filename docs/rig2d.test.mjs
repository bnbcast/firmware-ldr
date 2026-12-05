import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  renderManualBookSheetHtml,
  RIG2D_MODES,
  PARTS_INVENTORY,
  SolarManualBookController
} from './rig2d.js';

test('RIG2D_MODES supports ikea, parts, and ops across all 8 stages without simulator or print/export', () => {
  assert.deepEqual(RIG2D_MODES, ['ikea', 'parts', 'ops']);
  assert.equal(typeof SolarManualBookController.prototype.printSheet, 'undefined');
  assert.equal(typeof SolarManualBookController.prototype.exportSvg, 'undefined');
  assert.equal(typeof SolarManualBookController.prototype.exportPng, 'undefined');

  for (const mode of RIG2D_MODES) {
    for (let stage = 1; stage <= 8; stage++) {
      const html = renderManualBookSheetHtml(stage, mode);
      assert.ok(html.includes('ikea-sheet'));
    }
  }
});

test('Manual Book sheets reference valid existing ./manual/*.webp assets on disk', () => {
  const manualDir = path.resolve('docs/manual');
  const htmlAll = [
    renderManualBookSheetHtml(1, 'ikea'),
    renderManualBookSheetHtml(2, 'ikea'),
    renderManualBookSheetHtml(8, 'ikea'),
    renderManualBookSheetHtml(8, 'parts'),
    renderManualBookSheetHtml(8, 'ops')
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

test('Manual Book stage 2 sheet includes macro callout, wiring table, and stage buttons', () => {
  const html = renderManualBookSheetHtml(2, 'ikea');
  assert.ok(html.includes('6.5 V'));
  assert.ok(html.includes('JALUR KABEL TAHAP 2'));
  assert.ok(html.includes('data-step-delta="-1"'));
  assert.ok(html.includes('data-step-delta="1"'));
});
