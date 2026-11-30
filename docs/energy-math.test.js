'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  makeEmptyEnergyAcc,
  computeInstantPowerFlows,
  addFlowsToBucket,
  roundEnergyBucket,
  sumBucketsSince,
  computeEnergyRates,
  estimateVrlaSocExact,
  estimateLiIon18650Soc,
  estimateVrlaStoredWh,
  vrlaStoredWhToVoltage,
  computeChargeAcceptance,
  computePvLoadEfficiency,
  buildEnergyDebugDiagnostics,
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
