'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeEmptyEnergyAcc,
  sanitizeSensorReadings,
  computeInstantPowerFlows,
  computeReconciledLoadSummary,
  addFlowsToBucket,
  roundEnergyBucket,
  sumBucketsSince,
  computeEnergyRates,
  estimateVrlaSocExact,
  estimateLiIon18650Soc,
  estimateVrlaStoredWh,
  vrlaStoredWhToVoltage,
  computeStableBatteryView,
  computeStablePowerView,
  computeChargeAcceptance,
  computePvLoadEfficiency,
  buildEnergyDebugDiagnostics,
  buildInaLaymanExplanations,
  computeWattMeterReadout,
  buildSimpleEnergyGuide,
  evaluateMqttConnMessage,
  summarizeRawTelemetry,
  buildRawTelemetryCsv
} = require('./energy-math');

test('computeInstantPowerFlows separates PV, battery charge/discharge, tracker loads, and losses', () => {
  // Sunny surplus: 10W PV, 0.59W 12V load, 90% cosEff, 145mA UPS 5V
  const sun = computeInstantPowerFlows({
    pv: { ok: true, w: 10.0, dropV: 0.4, ma: 800 },
    ina: { busV: 12.8, w: 0.59, idleMa: 45 },
    ups: { ma: 145 },
    astro: { eff: 90 }
  });
  assert.ok(sun.pvW === 10);
  assert.ok(sun.lossAoiW > 1.0, 'Expected AOI loss > 1W at 90% cosEff');
  assert.ok(sun.battInW > 7.0, 'Expected net battery charging > 7W');
  assert.equal(sun.battOutW, 0);
  assert.ok(sun.lossBattW > 0.8, 'Expected 12% battery charging loss');
  assert.ok(sun.esp32W > 0.6 && sun.sensorsW === 0.039);
  assert.ok(sun.trackerTotalW > 1.0);
  assert.ok(sun.wasteW > sun.lossAoiW + sun.lossBuckW);

  // Dark night: 0W PV, 0.59W 12V load -> battery discharges
  const night = computeInstantPowerFlows({
    pv: { ok: false, w: 0 },
    ina: { busV: 12.4, w: 0.59, idleMa: 45 },
    ups: { ma: 145 },
    astro: { eff: 100 }
  });
  assert.equal(night.pvW, 0);
  assert.equal(night.battInW, 0);
  assert.ok(night.battOutW > 0.7, 'Expected battery discharge covering 12V load + SCC quiescent');
});

test('roundEnergyBucket preserves micro-Wh precision on 1-second and 1-minute buckets', () => {
  const b = makeEmptyEnergyAcc();
  const flows = computeInstantPowerFlows({
    pv: { ok: false, w: 4.2 },
    ina: { busV: 12.82, w: 0.59, idleMa: 45 },
    ups: { ma: 145 },
    astro: { eff: 100 }
  });
  addFlowsToBucket(b, flows, 1 / 3600); // exactly 1 second
  const rounded = roundEnergyBucket(b);

  assert.ok(rounded.pvWh > 0.001, `Expected pvWh > 0.001 Wh/s, got ${rounded.pvWh}`);
  assert.ok(rounded.esp32Wh > 0.0001, `Expected esp32Wh > 0.0001 Wh/s, got ${rounded.esp32Wh}`);
  assert.ok(rounded.sensorsWh > 0.000005, `Expected sensorsWh > 0.000005 Wh/s, got ${rounded.sensorsWh}`);
  assert.ok(rounded.activeHours > 0.0002, `Expected activeHours > 0.0002, got ${rounded.activeHours}`);
  assert.ok(Math.abs(rounded.avgPvW - 4.2) < 0.2, `Expected avgPvW ~4.2 W, got ${rounded.avgPvW}`);
});

test('sumBucketsSince slices 1m vs 1mPrev windows accurately and computeEnergyRates projects multi-horizon rates', () => {
  const now = 1_700_000_000_000;
  const flows = computeInstantPowerFlows({
    pv: { ok: false, w: 6.0 },
    ina: { busV: 12.8, w: 0.6, idleMa: 45 },
    ups: { ma: 145 },
    astro: { eff: 100 }
  });

  const makeSec = (ts) => {
    const b = { ts, ...makeEmptyEnergyAcc() };
    addFlowsToBucket(b, flows, 1 / 3600);
    return b;
  };

  // 10 samples in [now - 90s .. now - 80s] (prev minute) and 20 samples in [now - 30s .. now - 10s] (current minute)
  const samples = [];
  for (let i = 0; i < 10; i++) samples.push(makeSec(now - 90_000 + i * 1000));
  for (let i = 0; i < 20; i++) samples.push(makeSec(now - 30_000 + i * 1000));

  const cur1m = sumBucketsSince(samples, now - 60_000);
  const prev1m = sumBucketsSince(samples, now - 120_000, now - 60_000);

  assert.ok(cur1m.pvWh > prev1m.pvWh * 1.9, 'Current minute (20s) should be ~2x previous minute (10s)');
  assert.ok(prev1m.pvWh > 0.015, 'Previous minute (10s @ 6W) should be ~0.0167 Wh');

  const rates = computeEnergyRates({
    '1m': cur1m,
    '1h': cur1m,
    '24h': makeEmptyEnergyAcc(),
    '7d': makeEmptyEnergyAcc(),
    '30d': makeEmptyEnergyAcc()
  });
  assert.ok(Math.abs(rates.perHourWh - 6.0) < 0.2, `Expected ~6.0 Wh/jam, got ${rates.perHourWh}`);
  assert.ok(Math.abs(rates.perDayWh - 60.0) < 2.0, `Expected ~60 Wh/hari, got ${rates.perDayWh}`);
  assert.ok(rates.perWeekWh > 400 && rates.perMonthWh > 1700);
  assert.ok(rates.loadPerHourWh > 1.0 && rates.loadPerDayWh > 24.0);
});

test('VRLA SoC curve roundtrips cleanly and computeChargeAcceptance calculates efficiency from delta V vs PV input', () => {
  assert.equal(estimateVrlaSocExact(11.60), 0);
  assert.equal(estimateVrlaSocExact(12.20), 50);
  assert.equal(estimateVrlaSocExact(12.75), 100);

  const testV = 12.52;
  const wh = estimateVrlaStoredWh(testV, 138.6);
  const backV = vrlaStoredWhToVoltage(wh, 138.6);
  assert.ok(Math.abs(backV - testV) < 0.001, `Expected roundtrip voltage ${testV}, got ${backV}`);

  // Optimal charging: 12.44V -> 12.52V (+0.08V => ~9.70 Wh) with 11.40 Wh PV input => ~85.1%
  const opt = computeChargeAcceptance({ startV: 12.44, currentV: 12.52, pvInWh: 11.40, isCharging: true });
  assert.equal(opt.grade, 'OPTIMAL');
  assert.ok(opt.deltaV > 0.075 && opt.storedWh > 9.0);
  assert.ok(opt.acceptancePct >= 80 && opt.acceptancePct <= 90, `Expected ~85%, got ${opt.acceptancePct}`);

  // Low efficiency: tiny stored delta (0.01V) against 20 Wh PV
  const low = computeChargeAcceptance({ startV: 12.40, currentV: 12.41, pvInWh: 20.0, isCharging: true });
  assert.equal(low.grade, 'LOW');
  assert.ok(low.acceptancePct < 45);

  // Discharge / offline guards
  const disc = computeChargeAcceptance({ startV: 12.50, currentV: 12.45, pvInWh: 5.0, isCharging: false });
  assert.equal(disc.grade, 'DISCHARGE');
  assert.equal(disc.storedWh, 0);
  assert.equal(disc.acceptancePct, 0);

  const off = computeChargeAcceptance({ startV: 0, currentV: 0, pvInWh: 0, isCharging: false });
  assert.equal(off.grade, 'OFFLINE');
});

test('summarizeRawTelemetry and buildRawTelemetryCsv aggregate raw ADC and sensor voltages accurately', () => {
  const sampleRows = [
    {
      tsIso: '2026-11-29T14:55:00.000Z',
      raw1: 2100, mv1: 1700, raw2: 2000, mv2: 1620,
      loadV: 12.51, shuntMv: 4.6, loadMa: 46, loadW: 0.58,
      pvOk: true, pvV: 17.85, pvShuntMv: 24.5, pvW: 4.37,
      v33BaseMv: 3308, sag3v3: 12, deg: 90, aoi: 0.5
    },
    {
      tsIso: '2026-11-29T14:55:01.000Z',
      raw1: 2300, mv1: 1860, raw2: 2100, mv2: 1700,
      loadV: 12.53, shuntMv: 41.5, loadMa: 415, loadW: 5.20,
      pvOk: false, pvV: 0, pvShuntMv: 0, pvW: 4.20,
      v33BaseMv: 3308, sag3v3: 44, deg: 88, aoi: 2.0
    }
  ];
  const sum = summarizeRawTelemetry(sampleRows);
  assert.equal(sum.count, 2);
  assert.equal(sum.avgRaw1, 2200);
  assert.equal(sum.avgMv1, 1780);
  assert.equal(sum.avgRaw2, 2050);
  assert.equal(sum.avgMv2, 1660);
  assert.equal(sum.minBusV, 12.51);
  assert.equal(sum.maxBusV, 12.53);
  assert.equal(sum.peakShuntMv, 41.5);
  assert.equal(sum.maxSagMv, 44);

  const csv = buildRawTelemetryCsv(sampleRows);
  const lines = csv.split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0], /ldr1_adc_raw,ldr1_mv,ldr2_adc_raw,ldr2_mv,delta_adc_raw,ina_load_bus_v,ina_load_shunt_mv/);
  assert.match(lines[1], /,2100,1700,2000,1620,100,12\.510,4\.60,/);
});

test('computePvLoadEfficiency evaluates surplus, balanced, warning, critical deficit, and night battery states', () => {
  const surplus = computePvLoadEfficiency({ pvWh: 3.0, servoWh: 0.6, idle12vWh: 0.4, esp32Wh: 0.9, sensorsWh: 0.1 });
  assert.equal(surplus.loadTotalWh, 2.0);
  assert.equal(surplus.harvestToLoadPct, 150);
  assert.equal(surplus.statusCode, 'HEALTHY_SURPLUS');
  assert.equal(surplus.statusTone, 'ok');
  assert.equal(surplus.sharePct.servo, 50);
  assert.equal(surplus.sharePct.esp32, 45);
  assert.equal(surplus.sharePct.sensors, 5);

  const balanced = computePvLoadEfficiency({ pvWh: 2.1, servoWh: 0.8, idle12vWh: 0.2, esp32Wh: 0.9, sensorsWh: 0.1 });
  assert.equal(balanced.harvestToLoadPct, 105);
  assert.equal(balanced.statusCode, 'HEALTHY_BALANCED');

  const warn = computePvLoadEfficiency({ pvWh: 1.5, servoWh: 1.0, idle12vWh: 0, esp32Wh: 0.9, sensorsWh: 0.1 });
  assert.equal(warn.harvestToLoadPct, 75);
  assert.equal(warn.statusCode, 'WARN_DEFICIT');
  assert.equal(warn.statusTone, 'warn');

  const crit = computePvLoadEfficiency({ pvWh: 0.5, servoWh: 1.0, idle12vWh: 0, esp32Wh: 0.9, sensorsWh: 0.1 });
  assert.equal(crit.harvestToLoadPct, 25);
  assert.equal(crit.statusCode, 'CRITICAL_DEFICIT');
  assert.equal(crit.statusTone, 'err');

  const night = computePvLoadEfficiency({ pvWh: 0, servoWh: 0.5, idle12vWh: 0.2, esp32Wh: 0.8, sensorsWh: 0.04 });
  assert.equal(night.harvestToLoadPct, 0);
  assert.equal(night.statusCode, 'NIGHT_BATTERY');
  assert.equal(night.statusTone, 'neutral');
});

test('buildEnergyDebugDiagnostics reports provenance, formulas, accuracyAudit warnings, and manual simulation overrides', () => {
  const diag = buildEnergyDebugDiagnostics({
    horizon: '1h',
    calcMode: 'manual',
    manualInputs: { pvWh: 1.0, servoWh: 1.5, esp32Wh: 0.8, sensorsWh: 0.1 },
    status: {
      sourceMode: 'sim',
      preset: 'normal',
      calibrated: false,
      cal: { calibrated: false, dark1: 500, bright1: 3500, dark2: 500, bright2: 3500 },
      pv: { ok: false, busV: 0, shuntMv: 0, ma: 0 },
      ina: { ok: true, busV: 12.55, shuntMv: 4.5, ma: 45, idleMa: 45 },
      ups: { ma: 145 },
      ldr1: { raw: 0, mv: 0, pct: 0, sd: 0, health: 'CHECK WIRING', bih: true },
      ldr2: { raw: 2200, mv: 1773, pct: 56, sd: 12, health: 'OK', bih: true },
      pwr: { baseMv: 3308, minMv: 3250, sagMv: 58, emiSd: 20 },
      light: { lux: 6000 },
      astro: { eff: 92, aoi: 22 }
    },
    energyReport: {
      horizon: '1h',
      instant: { pvW: 0.01, servoW: 0.5, idle12vW: 0.5, esp32W: 0.725, sensorsW: 0.039, wasteW: 0.2, load12vW: 1.0, lossUpsW: 0.11 },
      horizons: {
        '1h': { pvWh: 3.0, servoWh: 0.6, idle12vWh: 0.4, esp32Wh: 0.7, sensorsWh: 0.04, wasteWh: 0.3, activeHours: 0.005 }
      },
      rawSeries: [{ raw1: 0, mv1: 0, raw2: 2200, mv2: 1773, loadV: 12.55, shuntMv: 4.5, loadW: 0.56, pvW: 0.01 }]
    }
  });

  assert.equal(diag.calculatorMode, 'manual');
  assert.equal(diag.efficiencyComparison.active.statusCode, 'CRITICAL_DEFICIT');
  assert.equal(diag.efficiencyComparison.liveReference.statusCode, 'HEALTHY_SURPLUS');
  assert.ok(diag.efficiencyComparison.formulas.pvVsLoadPct);
  assert.equal(diag.measurementProvenance.pvSensor.mode, 'SIMULATED_OPTIC_MODEL');
  assert.equal(diag.measurementProvenance.ups5vRail.hardwareCurrentSensorPresent, false);

  const codes = new Set(diag.accuracyAudit.warnings.map((w) => w.code));
  assert.ok(codes.has('SIMULATOR_MODE_ACTIVE'));
  assert.ok(codes.has('PV_ESTIMATED_NO_INA219_0X41'));
  assert.ok(codes.has('UPS_5V_ESTIMATED_NO_CURRENT_SENSOR'));
  assert.ok(codes.has('LDR_UNCALIBRATED_DEFAULTS'));
  assert.ok(codes.has('LDR_WIRING_OR_NOISE_FAULT'));
  assert.ok(codes.has('RAIL_3V3_SAG_HIGH'));
  assert.ok(codes.has('BRIGHT_LIGHT_ZERO_PV_MISMATCH'));
  assert.ok(codes.has('SHORT_INTEGRATION_WINDOW'));
  assert.equal(diag.accuracyAudit.accurateForHardwareAnalysis, false);
  assert.equal(diag.rawTelemetryRecent.length, 1);
});

test('estimateLiIon18650Soc matches 18650 discharge curve and charging polarization offset', () => {
  assert.equal(estimateLiIon18650Soc(0), 0);
  assert.equal(estimateLiIon18650Soc(3.00), 0);
  assert.equal(estimateLiIon18650Soc(3.30), 10);
  assert.equal(estimateLiIon18650Soc(3.70), 50);
  assert.equal(estimateLiIon18650Soc(4.00), 85);
  assert.equal(estimateLiIon18650Soc(4.18), 100);
  assert.equal(estimateLiIon18650Soc(4.25), 100);
  // Charging polarization subtracts 0.08V before mapping
  assert.equal(estimateLiIon18650Soc(3.78, true), 50);
  assert.ok(estimateLiIon18650Soc(3.92, true) < estimateLiIon18650Soc(3.92, false));
});

test('buildEnergyDebugDiagnostics reports MEASURED_VOLTAGE_GPIO32_33 when UPS hardware ADC is detected', () => {
  const diag = buildEnergyDebugDiagnostics({
    horizon: '1h',
    status: {
      sourceMode: 'usb',
      pv: { ok: true, busV: 18.2, shuntMv: 25, ma: 500 },
      ina: { ok: true, busV: 12.8, shuntMv: 5, ma: 50, idleMa: 45 },
      ups: { hw: true, est: false, batV: 3.92, vinV: 5.02, chg: true, ma: 145 },
      ldr1: { raw: 2100, mv: 1700, pct: 60, sd: 5, health: 'OK', bih: true },
      ldr2: { raw: 2110, mv: 1710, pct: 61, sd: 5, health: 'OK', bih: true },
      cal: { calibrated: true, dark1: 500, bright1: 3500, dark2: 500, bright2: 3500 }
    }
  });
  const upsProv = diag.measurementProvenance.ups5vRail;
  assert.equal(upsProv.mode, 'MEASURED_VOLTAGE_GPIO32_33');
  assert.equal(upsProv.hardwareVoltageSensorPresent, true);
  assert.equal(upsProv.hardwareCurrentSensorPresent, false);
  assert.equal(upsProv.batV, 3.92);
  assert.equal(upsProv.vinV, 5.02);
  assert.equal(upsProv.charging, true);
});

test('energy-math handles NaN/non-finite inputs and invalid timestamps without NaN propagation or crashes', () => {
  const flows = computeInstantPowerFlows({
    pv: { ok: true, w: 'not-a-number', dropV: NaN, ma: Infinity },
    ina: { w: undefined, busV: 'bad', idleMa: NaN },
    ups: { ma: NaN },
    astro: { eff: 'oops' }
  });
  for (const [k, v] of Object.entries(flows)) {
    assert.ok(Number.isFinite(v), `Expected finite flow ${k}, got ${v}`);
  }

  const bucket = makeEmptyEnergyAcc();
  addFlowsToBucket(bucket, flows, NaN);
  addFlowsToBucket(bucket, flows, -0.5);
  addFlowsToBucket(bucket, flows, Infinity);
  assert.equal(bucket.activeHours, 0);
  assert.equal(bucket.pvWh, 0);

  const csv = buildRawTelemetryCsv([
    { tsMs: 'not-a-date', raw1: 'bad', mv1: NaN, raw2: 2000, mv2: 1600, loadV: 'x', shuntMv: null }
  ]);
  const lines = csv.split('\n');
  assert.equal(lines.length, 2);
  assert.ok(!lines[1].includes('NaN'), `Unexpected NaN in CSV row: ${lines[1]}`);
});

test('buildEnergyDebugDiagnostics triggers LDR_UNCALIBRATED_DEFAULTS when status.calibrated is false without status.cal.calibrated', () => {
  const diag = buildEnergyDebugDiagnostics({
    horizon: '1h',
    status: {
      sourceMode: 'usb',
      calibrated: false,
      cal: { dark1: 500, bright1: 3500, dark2: 500, bright2: 3500 },
      pv: { ok: true, busV: 18.0, shuntMv: 20, ma: 200 },
      ina: { ok: true, busV: 12.7, shuntMv: 5, ma: 45, idleMa: 45 },
      ups: { hw: true, batV: 3.9, vinV: 5.0, chg: true, ma: 145 },
      ldr1: { raw: 2100, mv: 1700, pct: 55, sd: 4, health: 'OK', bih: true },
      ldr2: { raw: 2105, mv: 1705, pct: 55, sd: 4, health: 'OK', bih: true }
    }
  });
  const codes = new Set(diag.accuracyAudit.warnings.map((w) => w.code));
  assert.ok(codes.has('LDR_UNCALIBRATED_DEFAULTS'));
});

test('buildInaLaymanExplanations builds plain-Indonesian provenance & formulas without alien math symbols', () => {
  const measured = buildInaLaymanExplanations({
    ina: { ok: true, busV: 12.60, ma: 50, avgMa: 50, shuntMv: 5.0, w: 0.63, xl1V: 6.5, srv6Ma: 85, soc: 87, runH: 191.4, tWh: 1.25, isChg: true, minV: 12.40 },
    pv: { ok: true, busV: 17.0, ma: 400, w: 6.80, tWh: 9.50, netWh: 8.25 },
    ups: { hw: true, batV: 3.95, vinV: 5.02, chg: true, pct: 80, ma: 145, capMah: 4400, usedMah: 880, remH: 24.3 },
    astro: { eff: 96.5, aoi: 15.2 },
    light: { lux: 65000, wm2: 591 }
  });
  assert.equal(measured.items.length, 6);
  assert.match(measured.previewBadge, /6 Penjelasan Singkat/);
  const pvMeasuredItem = measured.items.find((x) => x.key === 'pv');
  assert.equal(pvMeasuredItem.sourceKind, 'measured');
  assert.match(pvMeasuredItem.liveCalc, /17\.00 V × 0\.40 A = 6\.80 W/);
  const loadItem = measured.items.find((x) => x.key === 'load');
  assert.match(loadItem.liveCalc, /12\.60 V × 0\.05 A = 0\.63 W/);
  for (const k of ['watt_meter', 'status', 'aki', 'pv', 'load', 'net', 'chart', 'car', 'tracking', 'ups']) {
    assert.ok(measured.byKey[k], `Missing byKey.${k}`);
    assert.ok(measured.byKey[k].origin && measured.byKey[k].formula && measured.byKey[k].liveCalc && measured.byKey[k].analogy);
  }
  const serializedMeasured = JSON.stringify(measured);
  for (const sym of ['∑', 'Δ', 'η', 'Ω']) {
    assert.ok(!serializedMeasured.includes(sym), `Unexpected alien math symbol ${sym} in layman explanations`);
  }

  const estimated = buildInaLaymanExplanations({
    ina: { ok: true, busV: 12.35, ma: 45, w: 0.56, tWh: 0.80, sunW: 4.5, sunWh: 3.20, soc: 62, isChg: false },
    pv: { ok: false, w: 4.5, tWh: 3.20 },
    ups: { hw: false, est: true, pct: 95, ma: 145, capMah: 4400, usedMah: 220, remH: 28.8 },
    astro: { eff: 92, aoi: 23 },
    light: { lux: 26400, wm2: 240 }
  });
  const pvEstItem = estimated.items.find((x) => x.key === 'pv');
  assert.equal(pvEstItem.sourceKind, 'estimated');
  assert.match(pvEstItem.origin, /cahaya/i);
  assert.match(pvEstItem.liveCalc, /26400 lux/);
  const upsEstItem = estimated.items.find((x) => x.key === 'ups');
  assert.equal(upsEstItem.sourceKind, 'estimated');

  const offline = buildInaLaymanExplanations({ ina: { ok: false, busV: NaN }, pv: null, ups: { ma: NaN } });
  assert.equal(offline.items.length, 6);
  const serialized = JSON.stringify(offline);
  assert.ok(!serialized.includes('NaN'), `Unexpected NaN in offline explanation: ${serialized}`);
  assert.ok(!serialized.includes('undefined'), `Unexpected undefined in offline explanation: ${serialized}`);
});

test('evaluateMqttConnMessage prevents false-green flashes from retained MQTT status/telem packets', () => {
  // Retained "online" before any live packet arrives -> must NOT turn green
  const retainedOnline = evaluateMqttConnMessage({
    topic: 'solartracker/rig1/status',
    payload: 'online',
    retain: true,
    hasFreshTelem: false
  });
  assert.equal(retainedOnline.action, 'verify');
  assert.equal(retainedOnline.isOnline, false);

  // Retained "offline" -> immediately mark offline without delay
  const retainedOffline = evaluateMqttConnMessage({
    topic: 'solartracker/rig1/status',
    payload: 'offline',
    retain: true,
    hasFreshTelem: false
  });
  assert.equal(retainedOffline.action, 'offline');
  assert.equal(retainedOffline.isOnline, false);

  // Retained telemetry snapshot -> ignore so stale broker payload does not fake online
  const retainedTelem = evaluateMqttConnMessage({
    topic: 'solartracker/rig1/telem',
    payload: '{"fw":"v0.7.0"}',
    retain: true,
    hasFreshTelem: false
  });
  assert.equal(retainedTelem.action, 'ignore_retained_telem');
  assert.equal(retainedTelem.isOnline, false);

  // Fresh live telemetry -> accept and mark online
  const liveTelem = evaluateMqttConnMessage({
    topic: 'solartracker/rig1/telem',
    payload: '{"fw":"v0.7.0"}',
    retain: false,
    hasFreshTelem: false
  });
  assert.equal(liveTelem.action, 'live_telem');
  assert.equal(liveTelem.isOnline, true);

  // Live non-retained "online" birth message -> mark online
  const liveOnline = evaluateMqttConnMessage({
    topic: 'solartracker/rig1/status',
    payload: 'online',
    retain: false,
    hasFreshTelem: false
  });
  assert.equal(liveOnline.action, 'online');
  assert.equal(liveOnline.isOnline, true);
});

test('buildInaLaymanExplanations includes calculation row tooltips and Tab 2 en_* layman explanations', () => {
  const status = {
    ina: { ok: true, busV: 12.70, ma: 48, avgMa: 52, peakMa: 410, shuntMv: 4.8, w: 0.61, soc: 92, tWh: 0.55, mah: 140, wh: 1.75, sagMv: 25, isChg: true },
    pv: { ok: true, busV: 17.02, ma: 360, shuntMv: 36.0, w: 6.13, tWh: 5.40, netWh: 4.85 },
    servo: { moves: 22 },
    astro: { eff: 98.2, aoi: 10.8 },
    pwr: { baseMv: 3308, sagMv: 14 }
  };
  const energyCtx = {
    inst: computeInstantPowerFlows(status),
    curH: { pvWh: 4.8, servoWh: 0.25, idle12vWh: 0.52, esp32Wh: 0.69, sensorsWh: 0.04, battInWh: 3.1, battOutWh: 0, lossAoiWh: 0.09, lossBuckWh: 0.1, lossSccWh: 0.33, lossBattWh: 0.42, lossUpsWh: 0.13, wasteWh: 1.07, upsOutWh: 0.86 },
    rates: { perHourWh: 4.8, loadPerHourWh: 1.5, perDayWh: 48, loadPerDayWh: 36, netPerDayWh: 12, perWeekWh: 336, loadPerWeekWh: 252, perMonthWh: 1440, loadPerMonthWh: 1080 },
    horizonLabel: '1 Jam Terakhir',
    isInstant: false,
    pvOk: true
  };
  const res = buildInaLaymanExplanations(status, energyCtx);

  for (const key of [
    'watt_meter', 'shunt_calc', 'need_full', 'mwh_step', 'sun_yield', 'cum_total',
    'en_overview', 'en_horizon', 'en_verdict', 'en_manual_calc',
    'en_ratio', 'en_pv', 'en_load', 'en_conv', 'en_chart', 'en_sim', 'en_ledger', 'en_raw',
    'en_rate_hour', 'en_rate_day', 'en_rate_week', 'en_rate_month',
    'en_item_pv', 'en_item_load', 'en_item_servo', 'en_waste_aoi', 'en_waste_buck'
  ]) {
    assert.ok(res.byKey[key], `Expected byKey.${key}`);
    assert.ok(res.byKey[key].origin && res.byKey[key].formula && res.byKey[key].liveCalc && res.byKey[key].analogy, `Incomplete layman fields for ${key}`);
  }
  assert.match(res.byKey.en_pv.origin, /INA219 #2/);
  assert.match(res.byKey.en_ratio.liveCalc, /4\.80 Wh/);
  assert.match(res.byKey.shunt_calc.liveCalc, /48 mA/);
});

test('computeWattMeterReadout formats PV and 12V Load channels like the physical blue DC Watt Meter', () => {
  const status = {
    pv: { ok: true, busV: 13.15, minV: 12.85, ma: 280, w: 3.6, tMah: 152, tWh: 2.0, peakMa: 450, peakW: 6.2 },
    ina: { ok: true, busV: 12.64, minV: 12.40, ma: 55, w: 0.70, tMah: 110, tWh: 1.4, peakMa: 420, peakW: 5.3 }
  };
  const pvMeter = computeWattMeterReadout(status, 'pv');
  assert.equal(pvMeter.measured, true);
  assert.equal(pvMeter.ampsText, '0.28A');
  assert.equal(pvMeter.voltsText, '13.15V');
  assert.equal(pvMeter.whText, '2.0Wh');
  assert.equal(pvMeter.ahText, '0.152Ah');
  assert.equal(pvMeter.apText, '0.45Ap');
  assert.equal(pvMeter.vmText, '12.85Vm');
  assert.equal(pvMeter.wpText, '6.2Wp');
  assert.equal(pvMeter.wattsText, '3.6W');
  assert.equal(pvMeter.queue.ah.text, '0.152Ah');
  assert.equal(pvMeter.queue.vm.text, '12.85Vm');

  const loadMeter = computeWattMeterReadout(status, 'load');
  assert.equal(loadMeter.measured, true);
  assert.equal(loadMeter.ampsText, '0.06A');
  assert.equal(loadMeter.voltsText, '12.64V');
  assert.equal(loadMeter.whText, '1.4Wh');
  assert.equal(loadMeter.ahText, '0.110Ah');
  assert.equal(loadMeter.apText, '0.42Ap');
  assert.equal(loadMeter.vmText, '12.40Vm');
  assert.equal(loadMeter.wpText, '5.3Wp');
  assert.equal(loadMeter.wattsText, '0.7W');

  const offline = computeWattMeterReadout({ pv: null, ina: { ok: false, busV: NaN } }, 'pv');
  assert.equal(offline.measured, false);
  const serialized = JSON.stringify(offline);
  assert.ok(!serialized.includes('NaN') && !serialized.includes('undefined'));
});

test('computeStableBatteryView detects SCC LOAD+ voltage drop and smooths passing-cloud SoC swings', () => {
  // Real Dec 6 SCC LOAD+ drop scenario: PV+ is 12.62V @ 340mA while LOAD+ dipped to 11.57V @ 16mA
  const sccDropView = computeStableBatteryView({
    ina: { ok: true, busV: 11.57, ma: 16, st: 'CRITICAL' },
    pv: { ok: true, busV: 12.62, ma: 340 }
  }, null);
  assert.equal(sccDropView.no12v, false);
  assert.equal(sccDropView.sccDropSuspected, true);
  assert.ok(sccDropView.sccLoadDropV >= 1.0);
  assert.equal(sccDropView.state, 'SOLAR_CHG');
  assert.equal(sccDropView.isCharging, true);
  assert.ok(sccDropView.soc >= 60 && sccDropView.soc <= 80, `Expected healthy compensated SoC, got ${sccDropView.soc}`);

  // Passing cloud polarization swing: sudden drop from 12.52V @ 750mA to 12.15V @ 150mA
  const sunny = computeStableBatteryView({
    ina: { ok: true, busV: 12.52, ma: 16, idleMa: 16 },
    pv: { ok: true, busV: 13.09, ma: 750 }
  }, null);
  const cloud = computeStableBatteryView({
    ina: { ok: true, busV: 12.15, ma: 820, idleMa: 16 }, // includes 820mA brief servo burst!
    pv: { ok: true, busV: 12.65, ma: 150 }
  }, sunny.nextState);
  assert.ok(Math.abs(cloud.soc - sunny.soc) <= 2, `Expected rate-limited <=2% step, got ${sunny.soc}% -> ${cloud.soc}%`);
  assert.equal(cloud.needPct, 100 - cloud.soc);
  assert.equal(cloud.needWh, Math.round((138.6 * cloud.needPct / 100) * 10) / 10);
  assert.ok(cloud.estRunH >= 200, `Expected brief 820mA servo burst not to collapse estRunH (${cloud.estRunH}h)`);

  // No 12V disconnected resets cleanly
  const offView = computeStableBatteryView({ ina: { ok: true, busV: 1.2, ma: 0, st: 'NO_12V' } }, cloud.nextState);
  assert.equal(offView.no12v, true);
  assert.equal(offView.soc, null);
  assert.equal(offView.nextState, null);
});

test('computeStablePowerView smooths PV PWM jitter, rejects glitch spikes, and rate-limits UPS 18650 pct', () => {
  const t0 = 100000;
  const s1 = computeStablePowerView(
    { ok: true, busV: 17.2, ma: 600, w: 10.32 },
    { hw: true, batV: 3.92, pct: 78 },
    null,
    t0
  );
  assert.equal(s1.pv.busV, 17.2);
  assert.equal(s1.pv.ma, 600);
  assert.equal(s1.ups.pct, 78);
  assert.equal(s1.ups.needPct, 22);

  // Impossible I2C glitch spike (4800mA / 85W) on PV must be ignored; UPS ADC noise jump (78 -> 71% in 1s) must stay pinned
  const s2 = computeStablePowerView(
    { ok: true, busV: 22.0, ma: 4800, w: 85.0 },
    { hw: true, batV: 3.80, pct: 71 },
    s1.nextState,
    t0 + 1000
  );
  assert.equal(s2.pv.ma, 600);
  assert.equal(s2.pv.w, 10.32);
  assert.equal(s2.ups.pct, 78);

  // After 4+ seconds, UPS pct steps by at most +-1%
  const s3 = computeStablePowerView(
    { ok: true, busV: 0.4, ma: 0, w: 0 }, // Night cutoff resets PV immediately to 0
    { hw: true, batV: 3.80, pct: 71 },
    s2.nextState,
    t0 + 5000
  );
  assert.equal(s3.pv.busV, 0);
  assert.equal(s3.pv.w, 0);
  assert.equal(s3.ups.pct, 77);
  assert.equal(s3.ups.needPct, 23);
});

test('computeUpsMetrics and extended layman explanations cover LDR, Kesehatan Perangkat, UPS charge/discharge, and Tab 2 mode tabs', () => {
  const { computeUpsMetrics } = require('./energy-math');
  const disch = computeUpsMetrics({ pct: 72, ma: 145, chg: false, usedMah: 1232, capMah: 4400, todayUsedMah: 480, todayUsedWh: 1.78, chgMin: 25, lastChg: '2026-11-30 09:00:00', lastFull: '2026-11-30 08:30:00' });
  assert.equal(disch.mode, 'DISCHARGING');
  assert.equal(disch.pillLabel, 'Dipakai');
  assert.ok(disch.usePerHourWh > 0.7 && disch.usePerDayWh > 18 && disch.usePerWeekWh > 120);
  assert.ok(disch.chgNeedPerDayWh > disch.usePerDayWh);

  const chgState = computeUpsMetrics({ pct: 64, ma: 145, chg: true, chgW: 2.5, todayChgWh: 3.4, chgMin: 40 });
  assert.equal(chgState.mode, 'CHARGING');
  assert.equal(chgState.pillLabel, 'Sedang Cas');
  assert.ok(chgState.estChgRemH > 0);

  const exp = buildInaLaymanExplanations({
    ldr1: { raw: 2150, mv: 1733, pct: 55, min: 2138, max: 2162, sd: 8, bih: true },
    ldr2: { raw: 2096, mv: 1689, pct: 53, min: 2084, max: 2108, sd: 7, bih: true },
    tempC: 39.2,
    wifi: { ok: true, rssi: -58 },
    uptimeMs: 3720000,
    bootCount: 4,
    brownoutCount: 0,
    pwr: { baseMv: 3308, sagMv: 12 },
    servo: { moves: 14, pwmS: 22, pwm: false, locked: false },
    stats: { trackS: 120, holdS: 340, satS: 5 },
    ups: { pct: 72, ma: 145, chg: false, usedMah: 1232, capMah: 4400, todayUsedMah: 480, todayUsedWh: 1.78, chgMin: 25 },
    ina: { ok: true, busV: 12.6, ma: 50, w: 0.63, soc: 80, tWh: 1.1 },
    pv: { ok: true, busV: 17.0, ma: 300, w: 5.1, tWh: 4.5 }
  });
  for (const k of [
    'ldr_voltage', 'ldr_stability', 'ldr_polarity',
    'dev_temp', 'dev_wifi', 'dev_uptime', 'dev_power', 'dev_moves', 'dev_track',
    'ups_state', 'ups_last_chg', 'ups_daily_used', 'ups_chg_time', 'ups_usage_rates', 'ups_chg_rates',
    'en_comp_ledger', 'en_waste_ledger',
    'en_mode_flow', 'en_mode_components', 'en_mode_battery', 'en_mode_waste', 'en_mode_raw'
  ]) {
    assert.ok(exp.byKey[k], `Missing byKey.${k}`);
    assert.ok(exp.byKey[k].title && exp.byKey[k].desc && exp.byKey[k].liveCalc && exp.byKey[k].range, `Incomplete byKey.${k}`);
  }
  assert.match(exp.byKey.ldr_voltage.liveCalc, /1733 mV/);
  assert.match(exp.byKey.dev_temp.liveCalc, /39\.2°C/);
  assert.match(exp.byKey.ups_usage_rates.liveCalc, /Wh\/hari/);
});

test('buildSimpleEnergyGuide returns 4 plain-language cards without Hal Penting, Tanya-Jawab Dosen, or alien symbols', () => {
  const status = {
    ina: { ok: true, busV: 12.74, ma: 52, w: 0.66, soc: 93 },
    pv: { ok: true, busV: 13.15, ma: 280, w: 3.68, tWh: 2.0 },
    light: { lux: 42000 }
  };
  const energyCtx = {
    inst: computeInstantPowerFlows(status),
    curH: { pvWh: 3.68, servoWh: 0.22, idle12vWh: 0.50, esp32Wh: 0.69, sensorsWh: 0.04, battInWh: 1.9, battOutWh: 0, wasteWh: 0.85 },
    horizonLabel: 'Saat Ini (Live)',
    isInstant: true,
    pvOk: true
  };
  const guide = buildSimpleEnergyGuide(status, energyCtx);
  assert.equal(guide.cards.length, 4);
  assert.equal(guide.keyFacts, undefined);
  assert.equal(guide.lecturerQa, undefined);
  assert.match(guide.previewBadge, /4 Penjelasan Singkat/);
  const serialized = JSON.stringify(guide);
  for (const sym of ['∑', 'Δ', 'η', 'Ω', 'Tanya-Jawab', 'Hal Penting']) {
    assert.ok(!serialized.includes(sym), `Unexpected forbidden text/symbol ${sym} in simple energy guide`);
  }

  // Offline / malformed inputs must never produce NaN or undefined
  const offlineGuide = buildSimpleEnergyGuide({ ina: { busV: NaN }, pv: null }, null);
  const offlineStr = JSON.stringify(offlineGuide);
  assert.ok(!offlineStr.includes('NaN'), `Unexpected NaN in offline simple guide: ${offlineStr}`);
  assert.ok(!offlineStr.includes('undefined'), `Unexpected undefined in offline simple guide: ${offlineStr}`);
});

test('sanitizeSensorReadings clamps impossible spikes and rejects NaN/Infinity glitches', () => {
  const safe = sanitizeSensorReadings({
    pv: { ok: true, busV: 999, ma: -50, w: NaN },
    ina: { busV: -12, ma: 250000, w: Infinity },
    ups: { ma: 99999 },
    tempC: 500,
    servo: { deg: 250 },
    astro: { eff: -10 }
  });
  assert.equal(safe.pvBusV, 60);
  assert.equal(safe.pvMa, 0);
  assert.equal(safe.pvW, 0);
  assert.equal(safe.inaBusV, 0);
  assert.equal(safe.inaMa, 100000);
  assert.equal(safe.inaW, 0);
  assert.equal(safe.upsMa, 5000);
  assert.equal(safe.tempC, 110);
  assert.equal(safe.servoDeg, 180);
  assert.equal(safe.cosEff, 5);
  for (const [k, v] of Object.entries(safe)) {
    assert.ok(v === null || Number.isFinite(v), `Expected finite or null for ${k}, got ${v}`);
  }

  const missingTemp = sanitizeSensorReadings({ tempC: NaN });
  assert.equal(missingTemp.tempC, null);
});

test('computeReconciledLoadSummary reconciles Tab 1 12V load with Tab 2 total system load (+ESP32)', () => {
  const sample = {
    pv: { ok: true, w: 6.20, ma: 360, dropV: 0.3 },
    ina: { ok: true, busV: 12.70, w: 0.61, idleMa: 45 },
    ups: { ma: 145 },
    astro: { eff: 98 }
  };
  const flows = computeInstantPowerFlows(sample);
  const rec = computeReconciledLoadSummary(sample);

  assert.equal(rec.pvW, 6.2);
  assert.equal(rec.load12vW, 0.61);
  assert.equal(rec.totalTrackerW, Math.round(flows.trackerTotalW * 100) / 100);
  assert.ok(rec.totalTrackerW > rec.load12vW, 'Total system load (+ESP32) should exceed 12V rail alone');
  assert.equal(rec.tab1Subtext, `Total semua alat (+ESP32): ${rec.totalTrackerW.toFixed(2)} W`);
  assert.equal(rec.diff12vW, Math.round((rec.pvW - rec.load12vW) * 100) / 100);
  assert.equal(rec.diffTotalW, Math.round((rec.pvW - rec.totalTrackerW) * 100) / 100);
});

test('buildInaLaymanExplanations covers all 10 Penggerak Panel (Servo) card info keys without alien symbols', () => {
  const res = buildInaLaymanExplanations({
    servo: {
      mode: 'HYBRID',
      deg: 92,
      target: 90,
      min: 15,
      max: 165,
      trim: 2,
      ctr: 90,
      invert: false,
      moving: false,
      pwm: false,
      atLimit: false,
      locked: false,
      moves: 18
    },
    delta: 2,
    decision: 'HOLD',
    light: { deg: 90, offDeg: 0, lux: 23100, wm2: 210, reg: 'CLOUDY', cm: 0 },
    clk: { deg: 90, day: true, sMin: 360, eMin: 1080, bias: 1, maxB: 15 },
    park: { on: false, deg: 90, darkS: 0, thrS: 300 },
    astro: { el: 58.0, az: 90, eff: 100.0, aoi: 0.4, lat: -6.2, lon: 106.82, step: 4 }
  });

  const servoKeys = [
    'servo_target_range', 'servo_motion', 'servo_light_vec', 'servo_clock_sched',
    'servo_modes', 'servo_astro', 'servo_adv_state',
    'servo_limits', 'servo_trim_cal', 'servo_schedule_geo'
  ];
  for (const k of servoKeys) {
    assert.ok(res.byKey[k], `Missing byKey.${k}`);
    assert.ok(res.byKey[k].title && res.byKey[k].desc && res.byKey[k].liveCalc && res.byKey[k].range, `Incomplete byKey.${k}`);
  }
  assert.match(res.byKey.servo_target_range.liveCalc, /92°/);
  assert.match(res.byKey.servo_astro.liveCalc, /58\.0°/);
  assert.match(res.byKey.servo_adv_state.liveCalc, /\+2°/);
  const serialized = JSON.stringify(servoKeys.map((k) => res.byKey[k]));
  for (const sym of ['∑', 'Δ', 'η', 'Ω']) {
    assert.ok(!serialized.includes(sym), `Unexpected alien math symbol ${sym} in servo explanations`);
  }
  assert.ok(!serialized.includes('NaN') && !serialized.includes('undefined'));
});

test('computeStableBatteryView detects SCC LOAD+ voltage drop and smooths passing-cloud SoC swings', () => {
  // Real Dec 6 SCC LOAD+ drop scenario: PV+ is 12.62V @ 340mA while LOAD+ dipped to 11.57V @ 16mA
  const sccDropView = computeStableBatteryView({
    ina: { ok: true, busV: 11.57, ma: 16, st: 'CRITICAL' },
    pv: { ok: true, busV: 12.62, ma: 340 }
  }, null);
  assert.equal(sccDropView.no12v, false);
  assert.equal(sccDropView.sccDropSuspected, true);
  assert.ok(sccDropView.sccLoadDropV >= 1.0);
  assert.equal(sccDropView.state, 'SOLAR_CHG');
  assert.equal(sccDropView.isCharging, true);
  assert.ok(sccDropView.soc >= 60 && sccDropView.soc <= 80, `Expected healthy compensated SoC, got ${sccDropView.soc}`);

  // Passing cloud polarization swing: sudden drop from 12.52V @ 750mA to 12.15V @ 150mA
  const sunny = computeStableBatteryView({
    ina: { ok: true, busV: 12.52, ma: 16, idleMa: 16 },
    pv: { ok: true, busV: 13.09, ma: 750 }
  }, null);
  const cloud = computeStableBatteryView({
    ina: { ok: true, busV: 12.15, ma: 820, idleMa: 16 }, // includes 820mA brief servo burst!
    pv: { ok: true, busV: 12.65, ma: 150 }
  }, sunny.nextState);
  assert.ok(Math.abs(cloud.soc - sunny.soc) <= 2, `Expected rate-limited <=2% step, got ${sunny.soc}% -> ${cloud.soc}%`);
  assert.equal(cloud.needPct, 100 - cloud.soc);
  assert.equal(cloud.needWh, Math.round((138.6 * cloud.needPct / 100) * 10) / 10);
  assert.ok(cloud.estRunH >= 200, `Expected brief 820mA servo burst not to collapse estRunH (${cloud.estRunH}h)`);

  // No 12V disconnected resets cleanly
  const offView = computeStableBatteryView({ ina: { ok: true, busV: 1.2, ma: 0, st: 'NO_12V' } }, cloud.nextState);
  assert.equal(offView.no12v, true);
  assert.equal(offView.soc, null);
  assert.equal(offView.nextState, null);
});

test('computeStablePowerView smooths PV PWM jitter, rejects glitch spikes, and rate-limits UPS 18650 pct', () => {
  const t0 = 100000;
  const s1 = computeStablePowerView(
    { ok: true, busV: 17.2, ma: 600, w: 10.32 },
    { hw: true, batV: 3.92, pct: 78 },
    null,
    t0
  );
  assert.equal(s1.pv.busV, 17.2);
  assert.equal(s1.pv.ma, 600);
  assert.equal(s1.ups.pct, 78);
  assert.equal(s1.ups.needPct, 22);

  // Impossible I2C glitch spike (4800mA / 85W) on PV must be ignored; UPS ADC noise jump (78 -> 71% in 1s) must stay pinned
  const s2 = computeStablePowerView(
    { ok: true, busV: 22.0, ma: 4800, w: 85.0 },
    { hw: true, batV: 3.80, pct: 71 },
    s1.nextState,
    t0 + 1000
  );
  assert.equal(s2.pv.ma, 600);
  assert.equal(s2.pv.w, 10.32);
  assert.equal(s2.ups.pct, 78);

  // After 4+ seconds, UPS pct steps by at most +-1%
  const s3 = computeStablePowerView(
    { ok: true, busV: 0.4, ma: 0, w: 0 }, // Night cutoff resets PV immediately to 0
    { hw: true, batV: 3.80, pct: 71 },
    s2.nextState,
    t0 + 5000
  );
  assert.equal(s3.pv.busV, 0);
  assert.equal(s3.pv.w, 0);
  assert.equal(s3.ups.pct, 77);
  assert.equal(s3.ups.needPct, 23);
});



