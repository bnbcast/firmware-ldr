import test from 'node:test';
import assert from 'node:assert/strict';
import { getSimStageSpec, evaluateSimWireAttempt, computeSimLiveState } from './rig-sim.js';

test('getSimStageSpec returns valid modules, pins, and required wires for all 8 stages', () => {
  for (let s = 1; s <= 8; s++) {
    const spec = getSimStageSpec(s);
    assert.equal(spec.stage, s);
    assert.ok(spec.modules.length >= 3, `Stage ${s} should have modules`);
    assert.ok(spec.pins.length >= 6, `Stage ${s} should have clickable pins`);
    assert.ok(spec.requiredWires.length >= 3, `Stage ${s} should have required wires`);
    const pinIds = new Set(spec.pins.map(p => p.id));
    for (const w of spec.requiredWires) {
      assert.ok(pinIds.has(w.from), `Stage ${s} wire missing pin ${w.from}`);
      assert.ok(pinIds.has(w.to), `Stage ${s} wire missing pin ${w.to}`);
    }
  }
});

test('evaluateSimWireAttempt blocks dangerous wiring and uncalibrated buck converters', () => {
  // Stage 2: 6.5V XL4015 #1 into ESP32 3V3 or 5V -> DANGER
  const ovEsp = evaluateSimWireAttempt(2, 'xl1.out_p', 'esp.v33', { xl1V: 6.5 });
  assert.equal(ovEsp.ok, false);
  assert.equal(ovEsp.code, 'OVERVOLTAGE_ESP');

  // Stage 2: servo wiring blocked until xl1V is tuned to 6.5V ±0.3V
  const untunedServo = evaluateSimWireAttempt(2, 'xl1.out_p', 'servo.vcc', { xl1V: 12.0 });
  assert.equal(untunedServo.ok, false);
  assert.equal(untunedServo.code, 'XL1_NOT_TUNED');

  const tunedServo = evaluateSimWireAttempt(2, 'servo.vcc', 'xl1.out_p', { xl1V: 6.5 });
  assert.equal(tunedServo.ok, true);
  assert.equal(tunedServo.wire.id, 's2_out_srv');

  // Stage 3: 12V into INA219 VCC 3.3V -> DANGER
  const inaVcc = evaluateSimWireAttempt(3, 'scc.load_p', 'ina1.vcc', {});
  assert.equal(inaVcc.ok, false);
  assert.equal(inaVcc.code, 'OVERVOLTAGE_INA_VCC');

  // Stage 5: USB + Switch ON conflict
  const usbConflict = evaluateSimWireAttempt(5, 'sw.out', 'esp.v5', { usbPlugged: true, switchOn: true });
  assert.equal(usbConflict.ok, false);
  assert.equal(usbConflict.code, 'USB_UPS_CONFLICT');

  // Stage 6: direct 5V into GPIO33 without 10kOhm divider -> DANGER
  const adcDirect = evaluateSimWireAttempt(6, 'ups.vin5', 'esp.g33', {});
  assert.equal(adcDirect.ok, false);
  assert.equal(adcDirect.code, 'ADC_OVER_3V3');

  // Stage 8: trimpot 17V + A0 bridge gating + isolated PV- guard
  const pvGnd = evaluateSimWireAttempt(8, 'xl2.out_n', 'esp.gnd', { xl2V: 17.0, a0Bridged: true });
  assert.equal(pvGnd.ok, false);
  assert.equal(pvGnd.code, 'PV_NEG_NOT_ISOLATED');

  const noA0 = evaluateSimWireAttempt(8, 'xl2.out_p', 'ina2.vin_p', { xl2V: 17.0, a0Bridged: false });
  assert.equal(noA0.ok, false);
  assert.equal(noA0.code, 'A0_NOT_SOLDERED');

  const okClamp = evaluateSimWireAttempt(8, 'xl2.out_p', 'ina2.vin_p', { xl2V: 17.0, a0Bridged: true });
  assert.equal(okClamp.ok, true);
});

test('computeSimLiveState updates telemetry and servo tracking only when wiring is complete and powered', () => {
  const spec2 = getSimStageSpec(2);
  const partial = computeSimLiveState(2, ['s2_ld_p'], { simRunning: true, sunDeg: 35, xl1V: 6.5 });
  assert.equal(partial.complete, false);
  assert.equal(partial.powerOn, false);

  const allIds = spec2.requiredWires.map(w => w.id);
  const live = computeSimLiveState(2, allIds, { simRunning: true, sunDeg: 35, xl1V: 6.5 });
  assert.equal(live.complete, true);
  assert.equal(live.powerOn, true);
  assert.equal(live.servoDeg, 35);
  assert.ok(live.ldr1Pct > live.ldr2Pct);
});
