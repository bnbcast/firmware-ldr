'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  server,
  state,
  classifyHealth,
  normalizePct,
  evaluateDecision,
  computeSimLightRaw,
  tickSimulator,
  parseEsp32SerialLine
} = require('../server');

test('classifyHealth detects wiring faults, saturation, and normal ranges', () => {
  assert.equal(classifyHealth(0, 0, 0), 'CHECK WIRING');
  assert.equal(classifyHealth(2000, 1600, 500), 'CHECK WIRING');
  assert.equal(classifyHealth(100, 80, 5), 'SATURATED_LOW');
  assert.equal(classifyHealth(4095, 3300, 0), 'SATURATED_HIGH');
  assert.equal(classifyHealth(2100, 1700, 8), 'OK');
});

test('normalizePct maps raw ADC values across normal and inverted polarity', () => {
  assert.equal(normalizePct(500, 500, 3500, true), 0);
  assert.equal(normalizePct(2000, 500, 3500, true), 50);
  assert.equal(normalizePct(3500, 500, 3500, true), 100);
  assert.equal(normalizePct(3500, 3500, 500, false), 0);
  assert.equal(normalizePct(500, 3500, 500, false), 100);
});

test('evaluateDecision respects deadband threshold', () => {
  assert.equal(evaluateDecision(52, 50), 'HOLD');
  assert.equal(evaluateDecision(60, 50), 'LDR1 BRIGHTER');
  assert.equal(evaluateDecision(40, 50), 'LDR2 BRIGHTER');
});

test('computeSimLightRaw brightens LDR1 on left light (<90) and LDR2 on right light (>90)', () => {
  const left = computeSimLightRaw(35, 90, 55, 0.9, false);
  assert.ok(left.r1 > left.r2 + 300, `Expected LDR1 > LDR2 when light is left, got ${left.r1} vs ${left.r2}`);

  const right = computeSimLightRaw(145, 90, 55, 0.9, false);
  assert.ok(right.r2 > right.r1 + 300, `Expected LDR2 > LDR1 when light is right, got ${right.r1} vs ${right.r2}`);

  const balanced = computeSimLightRaw(90, 90, 55, 0.9, false);
  assert.ok(Math.abs(balanced.r1 - balanced.r2) < 20, `Expected balanced LDRs at 90°, got ${balanced.r1} vs ${balanced.r2}`);
});

test('HTTP server serves dashboard HTML, favicon, Three.js vendor files, and simulator API endpoints', async () => {
  state.sourceMode = 'sim';
  state.preset = 'normal';
  state.simLight.active = false;
  tickSimulator();

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') || '', /text\/html/);
    const html = await htmlRes.text();
    assert.match(html, /SolarTracker/);
    assert.match(html, /view-twin3d/);

    const favRes = await fetch(`${base}/favicon.jpg`);
    assert.equal(favRes.status, 200);
    assert.equal(favRes.headers.get('content-type'), 'image/jpeg');

    const threeRes = await fetch(`${base}/vendor/three/build/three.module.js`);
    assert.equal(threeRes.status, 200);
    assert.match(threeRes.headers.get('content-type') || '', /javascript/);

    const statusRes = await fetch(`${base}/api/status`);
    assert.equal(statusRes.status, 200);
    const status = await statusRes.json();
    assert.equal(status.sourceMode, 'sim');
    assert.equal(status.espOnline, true);
    assert.equal(status.sun.ok, true);

    const presetRes = await fetch(`${base}/api/sim/preset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preset: 'ldr1_brighter' })
    });
    assert.equal(presetRes.status, 200);
    tickSimulator();
    assert.equal(state.decision, 'LDR1 BRIGHTER');

    // Test interactive 3D light override endpoint (left light -> LDR1 brighter & AUTO servo tracks left)
    state.servo.mode = 'AUTO';
    state.servo.deg = 90;
    state.servo.target = 90;
    const simLightRes = await fetch(`${base}/api/sim/light`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: true, deg: 35, elevation: 55, intensity: 0.9 })
    });
    assert.equal(simLightRes.status, 200);
    const simLightData = await simLightRes.json();
    assert.equal(simLightData.simLight.active, true);
    assert.equal(simLightData.simLight.deg, 35);

    const afterLightRes = await fetch(`${base}/api/status`);
    const afterLight = await afterLightRes.json();
    assert.ok(afterLight.ldr1.pct > afterLight.ldr2.pct);
    assert.equal(afterLight.decision, 'LDR1 BRIGHTER');
    assert.ok(afterLight.servo.target < 90, `Expected AUTO servo target to move left (<90), got ${afterLight.servo.target}`);
    assert.equal(afterLight.ina.ok, true);
    assert.ok(afterLight.ina.car && typeof afterLight.ina.car.acceptancePct === 'number');
    assert.ok(afterLight.ina.car.pvInWh > 0 && afterLight.ina.car.storedWh > 0 && afterLight.ina.car.deltaV > 0);
    assert.equal(afterLight.pv.ok, true);
    assert.equal(afterLight.pv.src, 'INA219_0x41');
    assert.ok(afterLight.pv.busV >= 15.0 && afterLight.pv.ma > 0);
    assert.ok(afterLight.light.lux >= 0);
    assert.ok(afterLight.astro.eff >= 0 && afterLight.astro.eff <= 100);

    const csvRes = await fetch(`${base}/api/export.csv`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get('content-type') || '', /text\/csv/);
    const csvText = await csvRes.text();
    const csvLines = csvText.trim().split('\n');
    assert.ok(csvLines.length >= 2, 'Expected CSV header and at least one data row');
    assert.match(csvLines[0], /pv_ok,pv_src,pv_st,pv_v,pv_ma,pv_w,pv_today_wh/);
    assert.match(csvLines[0], /cos_eff_pct/);
    assert.match(csvLines[0], /net_wh/);
    assert.equal(csvLines[0].split(',').length, csvLines[1].split(',').length);

    const energyRes = await fetch(`${base}/api/energy?horizon=24h`);
    assert.equal(energyRes.status, 200);
    const energy = await energyRes.json();
    assert.equal(energy.ok, true);
    assert.equal(energy.horizon, '24h');
    assert.ok(energy.horizons['1m'] && energy.horizons['1h'] && energy.horizons['24h'] && energy.horizons['7d'] && energy.horizons['30d']);
    assert.ok(typeof energy.instant.pvW === 'number');
    assert.ok(typeof energy.instant.esp32W === 'number' && energy.instant.esp32W > 0);
    assert.ok(typeof energy.instant.sensorsW === 'number' && energy.instant.sensorsW > 0);
    assert.ok(typeof energy.instant.wasteW === 'number');
    assert.ok(typeof energy.horizons['24h'].lossBuckWh === 'number');
    assert.ok(typeof energy.horizons['24h'].battInWh === 'number');
    assert.ok(typeof energy.horizons['24h'].battOutWh === 'number');
    assert.ok(Array.isArray(energy.series) && energy.series.length === 24);
    assert.ok(typeof energy.rates.perHourWh === 'number' && energy.rates.perHourWh > 0, `Expected perHourWh > 0, got ${energy.rates.perHourWh}`);
    assert.ok(typeof energy.rates.perDayWh === 'number' && energy.rates.perDayWh > 0);
    assert.ok(typeof energy.rates.perWeekWh === 'number' && energy.rates.perWeekWh > 0);
    assert.ok(typeof energy.rates.perMonthWh === 'number' && energy.rates.perMonthWh > 0);
    assert.ok(typeof energy.rates.loadPerDayWh === 'number' && energy.rates.loadPerDayWh > 0);
    assert.ok(energy.horizons['1s'] && energy.horizons['1mPrev']);
    assert.ok(Array.isArray(energy.rawSeries) && energy.rawSeries.length > 0);
    assert.ok(typeof energy.rawSeries[0].raw1 === 'number' && typeof energy.rawSeries[0].mv1 === 'number');
    assert.ok(typeof energy.rawSeries[0].loadV === 'number' && typeof energy.rawSeries[0].shuntMv === 'number');

    const bundleRes = await fetch(`${base}/api/debug-bundle?horizon=1h`);
    assert.equal(bundleRes.status, 200);
    const bundle = await bundleRes.json();
    assert.ok(bundle.powerAndBattery && bundle.powerAndBattery.ina12v && bundle.powerAndBattery.pv);
    assert.ok(bundle.energyDiagnostics && bundle.energyDiagnostics.efficiencyComparison);
    assert.ok(typeof bundle.energyDiagnostics.efficiencyComparison.active.harvestToLoadPct === 'number');
    assert.ok(typeof bundle.energyDiagnostics.efficiencyComparison.active.statusCode === 'string');
    assert.ok(bundle.energyDiagnostics.measurementProvenance && bundle.energyDiagnostics.measurementProvenance.pvSensor);
    assert.ok(bundle.energyDiagnostics.measurementProvenance.load12vSensor && bundle.energyDiagnostics.measurementProvenance.ups5vRail);
    assert.ok(bundle.energyDiagnostics.accuracyAudit && Array.isArray(bundle.energyDiagnostics.accuracyAudit.warnings));
    assert.ok(bundle.energyDiagnostics.accuracyAudit.warnings.some((w) => w.code === 'SIMULATOR_MODE_ACTIVE'));
    assert.ok(Array.isArray(bundle.energyDiagnostics.rawTelemetryRecent) && bundle.energyDiagnostics.rawTelemetryRecent.length > 0);

    // Disable sim light override cleanly
    await fetch(`${base}/api/sim/light`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: false })
    });

    const servoRes = await fetch(`${base}/api/servo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'manual', deg: 120 })
    });
    assert.equal(servoRes.status, 200);
    const servoData = await servoRes.json();
    assert.equal(servoData.servo.mode, 'MANUAL');
    assert.equal(servoData.servo.target, 120);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('parseEsp32SerialLine recovers mid-line [TELEM] JSON and parses UPS GPIO32/33 hardware telemetry', () => {
  const telemPayload = {
    fw: '0.7.0-dual-ina-xl4015',
    rst: 'POWERON',
    boot: 4,
    bo: 0,
    heap: 195000,
    tempC: 41.5,
    l1: { raw: 2200, mv: 1775, pct: 62, min: 2180, max: 2220, sd: 6, h: 'OK', bih: true },
    l2: { raw: 2150, mv: 1735, pct: 60, min: 2130, max: 2170, sd: 5, h: 'OK', bih: true },
    dec: 'HOLD',
    delta: 2,
    ina: { ok: true, st: 'CHARGING', busV: 12.88, loadV: 12.89, shuntMv: 4.5, ma: 45, w: 0.58, soc: 88, isChg: true, xl1V: 6.5 },
    pv: { ok: true, src: 'INA219_0x41', st: 'PRODUCING', busV: 17.02, shuntMv: 32, ma: 320, w: 5.45, xl2V: 17.0 },
    ups: { hw: true, est: false, batV: 3.94, vinV: 5.04, chg: true, pct: 79, needPct: 21, ma: 145, usedMah: 924, capMah: 4400, remH: 15.1, lastFull: '2026-11-29 08:00:00' },
    faults: []
  };

  // Simulate ESP32 boot/log garbage immediately before [TELEM] on the same line
  parseEsp32SerialLine(`ets Jul 29 2019 12:21:46 [TELEM] ${JSON.stringify(telemPayload)}`);

  assert.equal(state.firmwareVersion, '0.7.0-dual-ina-xl4015');
  assert.equal(state.ina.xl1V, 6.5);
  assert.equal(state.pv.ok, true);
  assert.equal(state.pv.w, 5.45);
  assert.equal(state.pv.xl2V, 17.0);
  assert.equal(state.ups.hw, true);
  assert.equal(state.ups.est, false);
  assert.equal(state.ups.batV, 3.94);
  assert.equal(state.ups.vinV, 5.04);
  assert.equal(state.ups.chg, true);
  assert.equal(state.ups.pct, 79);

  // Restore simulator state cleanly
  state.sourceMode = 'sim';
  tickSimulator();
});

test('server checklist accepts 0.7.x firmware, cal reset restores bih flags, and static handler rejects directories/traversal safely', async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    state.firmwareVersion = '0.7.0-dual-ina-xl4015';
    const stRes = await fetch(`${base}/api/status`);
    assert.equal(stRes.status, 200);
    const st = await stRes.json();
    const fwItem = st.checklist.find((c) => c.id === 'fw');
    assert.ok(fwItem, 'Expected fw checklist item');
    assert.equal(fwItem.status, 'ok');

    // Invert bih flags then test POST /api/cal reset
    state.bih1 = false;
    state.bih2 = false;
    const calRes = await fetch(`${base}/api/cal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reset' })
    });
    assert.equal(calRes.status, 200);
    assert.equal(state.bih1, true);
    assert.equal(state.bih2, true);
    assert.equal(state.calibrated, false);

    // Invalid non-numeric servo deg should not corrupt target
    state.servo.target = 95;
    const badServo = await fetch(`${base}/api/servo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deg: 'NaN', trimDelta: null })
    });
    assert.equal(badServo.status, 200);
    assert.equal(state.servo.target, 95);

    // Static server must return 404 (never EISDIR crash) on directory and traversal paths
    const dirRes = await fetch(`${base}/vendor/three/build`);
    assert.equal(dirRes.status, 404);
    const travRes = await fetch(`${base}/..%2fpackage.json`);
    assert.equal(travRes.status, 404);
    const rootRes = await fetch(`${base}/`);
    assert.equal(rootRes.status, 200);
  } finally {
    state.firmwareVersion = 'SIM-0.7.0';
    await new Promise((resolve) => server.close(resolve));
  }
});

test('parseEsp32SerialLine clamps impossible hardware spikes and rejects NaN telemetry glitches', () => {
  const glitchPayload = {
    fw: '0.7.0-dual-ina-xl4015',
    tempC: 450,
    srv: { mode: 'AUTO', deg: 260, target: 90 },
    ina: { ok: true, st: 'CHARGING', busV: 999, ma: -80, w: 99999 },
    pv: { ok: true, src: 'INA219_0x41', st: 'PRODUCING', busV: -15, ma: 250000, w: null }
  };
  parseEsp32SerialLine(`[TELEM] ${JSON.stringify(glitchPayload)}`);
  assert.equal(state.tempC, 110);
  assert.equal(state.servo.deg, 180);
  assert.equal(state.ina.busV, 60);
  assert.equal(state.ina.ma, 0);
  assert.equal(state.ina.w, 6000);
  assert.equal(state.pv.busV, 0);
  assert.equal(state.pv.ma, 100000);
  assert.equal(state.pv.w, 0);

  state.sourceMode = 'sim';
  tickSimulator();
});

test('parseEsp32SerialLine ingests v0.7.1-dual-ina-ups-3d daily UPS charge/discharge telemetry fields', () => {
  const v071Payload = {
    fw: '0.7.1-dual-ina-ups-3d',
    rst: 'POWERON',
    boot: 7,
    bo: 0,
    heap: 192000,
    tempC: 40.2,
    l1: { raw: 2180, mv: 1758, pct: 58, min: 2160, max: 2200, sd: 5, h: 'OK', bih: true },
    l2: { raw: 2170, mv: 1750, pct: 57, min: 2150, max: 2190, sd: 5, h: 'OK', bih: true },
    ina: { ok: true, st: 'CHARGING', busV: 12.76, loadV: 12.77, shuntMv: 4.6, ma: 46, w: 0.59, soc: 89, isChg: true, xl1V: 6.5 },
    pv: { ok: true, src: 'INA219_0x41', st: 'PRODUCING', busV: 17.0, shuntMv: 35.0, ma: 350, w: 5.95, xl2V: 17.0 },
    ups: {
      hw: true, est: false, batV: 3.88, vinV: 5.05, chg: true,
      pct: 71, needPct: 29, ma: 145, usedMah: 1276, capMah: 4400, remH: 21.5,
      lastFull: '2026-11-30 07:15:00',
      lastChg: '2026-11-30 14:22:00',
      chgMin: 42.5,
      todayUsedMah: 312.4,
      todayUsedWh: 1.842,
      todayChgWh: 1.771,
      chgW: 2.5,
      useW: 0.85
    },
    faults: []
  };

  parseEsp32SerialLine(`[TELEM] ${JSON.stringify(v071Payload)}`);

  assert.equal(state.firmwareVersion, '0.7.1-dual-ina-ups-3d');
  assert.equal(state.ups.lastChg, '2026-11-30 14:22:00');
  assert.equal(state.ups.chgMin, 42.5);
  assert.equal(state.ups.todayUsedMah, 312.4);
  assert.equal(state.ups.todayUsedWh, 1.842);
  assert.equal(state.ups.todayChgWh, 1.771);
  assert.equal(state.ups.chgW, 2.5);
  assert.equal(state.ups.useW, 0.85);

  state.sourceMode = 'sim';
  tickSimulator();
});

test('server parses stats/wifi/mqtt/lastCmd, serves /api/history, executes sim commands, and handles /api/rtc safely', async () => {
  parseEsp32SerialLine(`[TELEM] ${JSON.stringify({
    fw: '0.7.1-dual-ina-ups-3d',
    lastCmd: 'servo auto',
    wifi: { ok: true, ssid: 'SolarLab', ip: '192.168.1.50', rssi: -61, ch: 6, disc: 1, rsn: 8, setup: false },
    mqtt: { ok: true, reconn: 0, fail: 0, rc: 0, dev: 'rig1' },
    stats: { holdS: 120, trackS: 45, satS: 3 },
    l1: { raw: 2000, mv: 1612, pct: 50, min: 1990, max: 2010, sd: 4, h: 'OK', bih: true },
    l2: { raw: 1980, mv: 1596, pct: 49, min: 1970, max: 1990, sd: 4, h: 'OK', bih: true },
    faults: []
  })}`);

  assert.equal(state.lastCmd, 'servo auto');
  assert.equal(state.wifi.ok, true);
  assert.equal(state.wifi.rssi, -61);
  assert.equal(state.mqtt.ok, true);
  assert.equal(state.stats.trackS, 45);
  assert.equal(state.stats.holdS, 120);

  state.sourceMode = 'sim';
  tickSimulator();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const stRes = await fetch(`${base}/api/status`);
    const st = await stRes.json();
    assert.ok(st.stats && typeof st.stats.holdS === 'number');
    assert.ok(st.wifi && typeof st.wifi.ok === 'boolean');
    assert.ok(st.mqtt && typeof st.mqtt.dev === 'string');
    assert.ok(typeof st.lastCmd === 'string');

    const histRes = await fetch(`${base}/api/history?dev=rig1&range=1h`);
    assert.equal(histRes.status, 200);
    const hist = await histRes.json();
    assert.equal(hist.ok, true);
    assert.ok(hist.total >= 1);
    assert.ok(Array.isArray(hist.points) && hist.points.length >= 1);
    assert.ok(typeof hist.points[0].upsPct === 'number');

    // Sim command handling: ups full & buck update
    state.ups.pct = 64;
    const cmdRes = await fetch(`${base}/api/serial/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd: 'ups full' })
    });
    assert.equal(cmdRes.status, 200);
    assert.equal(state.ups.pct, 100);

    const buckRes = await fetch(`${base}/api/serial/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd: 'buck 6.6 17.2' })
    });
    assert.equal(buckRes.status, 200);
    assert.equal(state.ina.xl1V, 6.6);
    assert.equal(state.pv.xl2V, 17.2);

    // RTC endpoint with explicit local epoch (no utcEpoch) should set exact UTC timestamp string without timezone drift
    const fixedLocalEpoch = Math.floor(Date.UTC(2026, 10, 30, 14, 30, 0) / 1000);
    const rtcRes = await fetch(`${base}/api/rtc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ epoch: fixedLocalEpoch })
    });
    assert.equal(rtcRes.status, 200);
    const rtcData = await rtcRes.json();
    assert.equal(rtcData.rtc, '2026-11-30 14:30:00');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
