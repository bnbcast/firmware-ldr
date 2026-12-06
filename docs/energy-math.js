(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SolarEnergyMath = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function num(v, fb = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  }

  function makeEmptyEnergyAcc() {
    return {
      pvWh: 0,
      pvPotentialWh: 0,
      load12vWh: 0,
      servoWh: 0,
      idle12vWh: 0,
      esp32Wh: 0,
      sensorsWh: 0,
      upsOutWh: 0,
      trackerWh: 0,
      battInWh: 0,
      battOutWh: 0,
      lossAoiWh: 0,
      lossBuckWh: 0,
      lossSccWh: 0,
      lossBattWh: 0,
      lossUpsWh: 0,
      wasteWh: 0,
      netWh: 0,
      activeHours: 0,
      peakPvW: 0
    };
  }

  function clampFinite(v, min, max, fb = 0) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fb;
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  /**
   * ERP-grade telemetry sanity guard: clamps impossible sensor spikes or NaN/Infinity
   * glitches before they enter charts, Watt Meter readouts, or persisted energy ledgers.
   */
  function sanitizeSensorReadings(src) {
    const d = src || {};
    const pv = d.pv || {};
    const ina = d.ina || {};
    const ups = d.ups || {};
    const servo = d.servo || {};
    const astro = d.astro || {};

    return {
      pvBusV: clampFinite(pv.busV, 0, 60, 0),
      pvMa: clampFinite(pv.ma, 0, 100000, 0),
      pvW: clampFinite(pv.ok ? pv.w : (pv.w ?? ina.sunW), 0, 6000, 0),
      inaBusV: clampFinite(ina.busV, 0, 60, 0),
      inaMa: clampFinite(ina.ma, 0, 100000, 0),
      inaW: clampFinite(ina.w, 0, 6000, 0),
      upsMa: clampFinite(ups.ma, 20, 5000, 145),
      tempC: (typeof d.tempC === 'number' && Number.isFinite(d.tempC))
        ? clampFinite(d.tempC, -10, 110, 0)
        : null,
      servoDeg: clampFinite(servo.deg, 0, 180, 90),
      cosEff: clampFinite(astro.eff, 5, 100, 100)
    };
  }

  function computeInstantPowerFlows(src) {
    const d = src || {};
    const pv = d.pv || {};
    const ina = d.ina || {};
    const safe = sanitizeSensorReadings(d);

    const pvW = safe.pvW;
    const load12vW = safe.inaW;
    const cosEff = safe.cosEff;
    const pvPotentialW = pvW > 0.02 ? (pvW / Math.max(0.25, cosEff / 100)) : 0;
    const lossAoiW = Math.max(0, pvPotentialW - pvW);

    const dropV = clampFinite(pv.dropV, 0, 30, 0);
    const pvMa = safe.pvMa;
    const sccDropW = (pv.ok && dropV > 0 && pvMa > 0)
      ? (dropV * (pvMa / 1000))
      : (pvW * 0.04);
    const sccQuiescentW = load12vW > 0.01 ? 0.14 : 0; // PWM SCC controller quiescent (~11-12 mA @ 12V)
    const lossSccW = Math.max(0, sccDropW + sccQuiescentW);
    const pvAfterSccW = Math.max(0, pvW - sccDropW);

    // Charging efficiency (~88% chemical retention -> 12% loss during charge)
    const grossBattSurplusW = Math.max(0, pvAfterSccW - load12vW - sccQuiescentW);
    const lossBattW = grossBattSurplusW * 0.12;
    const battInW = Math.max(0, grossBattSurplusW - lossBattW);
    const battOutW = Math.max(0, load12vW + sccQuiescentW - pvAfterSccW);

    const busV = safe.inaBusV > 0 ? safe.inaBusV : 12.5;
    const idleMa = clampFinite(ina.idleMa, 0, 5000, 45);
    const idleBase12vW = load12vW > 0 ? Math.min(load12vW, (busV * idleMa) / 1000) : 0;
    const servoW = Math.max(0, load12vW - idleBase12vW) * 0.88;
    const idle12vW = idleBase12vW * 0.88;
    const lossBuckW = load12vW * 0.12; // XL4015 12V->6V conversion heat loss (~12%)

    const upsMa = safe.upsMa;
    const ups5vW = (5.0 * upsMa) / 1000;
    const sensorsW = 0.039; // 2x LDR+LM393 (23mW) + DS1307/AT24C32 (10mW) + INA219x2 (6mW)
    const esp32W = Math.max(0, ups5vW - sensorsW);
    const lossUpsW = ups5vW * (1 / 0.85 - 1); // QF-M6001-2 boost converter loss (~15%)
    const upsOutW = ups5vW + lossUpsW; // Total drawn from 2x18650 cells

    const trackerTotalW = servoW + idle12vW + esp32W + sensorsW;
    const wasteW = lossAoiW + lossBuckW + lossSccW + lossBattW + lossUpsW;
    const usefulW = trackerTotalW + battInW;
    const totalInputW = pvW + battOutW + upsOutW;
    const sysEffPct = totalInputW > 0.001 ? Math.min(100, Math.max(0, (usefulW / totalInputW) * 100)) : 0;

    return {
      pvW,
      pvPotentialW,
      load12vW,
      servoW,
      idle12vW,
      esp32W,
      sensorsW,
      ups5vW,
      upsOutW,
      trackerTotalW,
      battInW,
      battChargeGrossW: grossBattSurplusW,
      battOutW,
      lossAoiW,
      lossBuckW,
      lossSccW,
      lossBattW,
      lossUpsW,
      wasteW,
      usefulW,
      sysEffPct,
      cosEff
    };
  }

  function addFlowsToBucket(bucket, flows, dtH) {
    if (!bucket || !flows || !Number.isFinite(dtH) || dtH <= 0) return;
    bucket.pvWh += num(flows.pvW) * dtH;
    bucket.pvPotentialWh += num(flows.pvPotentialW) * dtH;
    bucket.load12vWh += num(flows.load12vW) * dtH;
    bucket.servoWh += flows.servoW * dtH;
    bucket.idle12vWh += flows.idle12vW * dtH;
    bucket.esp32Wh += flows.esp32W * dtH;
    bucket.sensorsWh += flows.sensorsW * dtH;
    bucket.upsOutWh += (flows.upsOutW || (flows.esp32W + flows.sensorsW + flows.lossUpsW)) * dtH;
    bucket.trackerWh += (flows.trackerTotalW || (flows.servoW + flows.idle12vW + flows.esp32W + flows.sensorsW)) * dtH;
    bucket.battInWh += flows.battInW * dtH;
    bucket.battOutWh += flows.battOutW * dtH;
    bucket.lossAoiWh += flows.lossAoiW * dtH;
    bucket.lossBuckWh += flows.lossBuckW * dtH;
    bucket.lossSccWh += flows.lossSccW * dtH;
    bucket.lossBattWh += flows.lossBattW * dtH;
    bucket.lossUpsWh += flows.lossUpsW * dtH;
    bucket.wasteWh += flows.wasteW * dtH;
    bucket.netWh = bucket.pvWh - bucket.load12vWh - bucket.esp32Wh - bucket.sensorsWh;
    bucket.activeHours += dtH;
    if (flows.pvW > bucket.peakPvW) bucket.peakPvW = flows.pvW;
  }

  function roundEnergyBucket(b) {
    const r6 = (v) => Math.round((v || 0) * 1000000) / 1000000;
    const r5 = (v) => Math.round((v || 0) * 100000) / 100000;
    const r2 = (v) => Math.round((v || 0) * 100) / 100;
    const activeH = b.activeHours || 0;
    return {
      pvWh: r6(b.pvWh),
      pvPotentialWh: r6(b.pvPotentialWh),
      load12vWh: r6(b.load12vWh),
      servoWh: r6(b.servoWh),
      idle12vWh: r6(b.idle12vWh),
      esp32Wh: r6(b.esp32Wh),
      sensorsWh: r6(b.sensorsWh),
      upsOutWh: r6(b.upsOutWh),
      trackerWh: r6(b.trackerWh || ((b.servoWh || 0) + (b.idle12vWh || 0) + (b.esp32Wh || 0) + (b.sensorsWh || 0))),
      battInWh: r6(b.battInWh),
      battOutWh: r6(b.battOutWh),
      lossAoiWh: r6(b.lossAoiWh),
      lossBuckWh: r6(b.lossBuckWh),
      lossSccWh: r6(b.lossSccWh),
      lossBattWh: r6(b.lossBattWh),
      lossUpsWh: r6(b.lossUpsWh),
      wasteWh: r6(b.wasteWh),
      netWh: r6(b.netWh),
      activeHours: r5(activeH),
      peakPvW: r2(b.peakPvW),
      avgPvW: activeH > 0.0001 ? r2((b.pvWh || 0) / activeH) : 0
    };
  }

  function sumBucketsSince(list, sinceMs, untilMs) {
    const endMs = typeof untilMs === 'number' ? untilMs : Infinity;
    const acc = makeEmptyEnergyAcc();
    for (const b of (list || [])) {
      if (!b || b.ts < sinceMs || b.ts >= endMs) continue;
      for (const k of Object.keys(acc)) {
        if (k === 'peakPvW') acc[k] = Math.max(acc[k], b[k] || 0);
        else acc[k] += (b[k] || 0);
      }
    }
    acc.netWh = acc.pvWh - acc.load12vWh - acc.esp32Wh - acc.sensorsWh;
    return roundEnergyBucket(acc);
  }

  function computeEnergyRates(horizons) {
    const h1m = horizons['1m'] || makeEmptyEnergyAcc();
    const h1h = horizons['1h'] || makeEmptyEnergyAcc();
    const h24h = horizons['24h'] || makeEmptyEnergyAcc();
    const h7d = horizons['7d'] || makeEmptyEnergyAcc();
    const h30d = horizons['30d'] || makeEmptyEnergyAcc();

    const ref = h24h.activeHours > 0 ? h24h : (h1h.activeHours > 0 ? h1h : h1m);
    const baseH = Math.max(0.0002, ref.activeHours || 0);
    const avgPvPerH = (ref.pvWh || 0) / baseH;
    const avgTrackerPerH = ((ref.servoWh || 0) + (ref.idle12vWh || 0) + (ref.esp32Wh || 0) + (ref.sensorsWh || 0)) / baseH;
    const avgWastePerH = (ref.wasteWh || 0) / baseH;

    const perHourWh = Math.round(avgPvPerH * 100) / 100;
    // Assume ~10 effective solar hours per day when extrapolating short sessions
    const perDayWh = Math.round((h7d.activeHours >= 12 ? (h7d.pvWh / Math.max(1, h7d.activeHours / 24)) : avgPvPerH * 10) * 100) / 100;
    const perWeekWh = Math.round((h30d.activeHours >= 24 ? (h30d.pvWh / Math.max(1, h30d.activeHours / 168)) : avgPvPerH * 70) * 100) / 100;
    const perMonthWh = Math.round((h30d.activeHours >= 48 ? (h30d.pvWh * (720 / h30d.activeHours)) : avgPvPerH * 300) * 100) / 100;

    const loadPerHourWh = Math.round(avgTrackerPerH * 100) / 100;
    const loadPerDayWh = Math.round(avgTrackerPerH * 24 * 100) / 100;
    const loadPerWeekWh = Math.round(avgTrackerPerH * 168 * 100) / 100;
    const loadPerMonthWh = Math.round(avgTrackerPerH * 720 * 100) / 100;
    const wastePerDayWh = Math.round(avgWastePerH * 10 * 100) / 100;

    return {
      perHourWh,
      perDayWh,
      perWeekWh,
      perMonthWh,
      loadPerHourWh,
      loadPerDayWh,
      loadPerWeekWh,
      loadPerMonthWh,
      wastePerDayWh,
      netPerDayWh: Math.round((perDayWh - loadPerDayWh) * 100) / 100
    };
  }

  function estimateVrlaSocExact(voltage) {
    const v = Number(voltage || 0);
    if (v <= 11.60) return 0;
    if (v >= 12.75) return 100;
    if (v < 11.90) return ((v - 11.60) / 0.30) * 25;
    if (v < 12.20) return 25 + ((v - 11.90) / 0.30) * 25;
    if (v < 12.50) return 50 + ((v - 12.20) / 0.30) * 25;
    return 75 + ((v - 12.50) / 0.25) * 25;
  }

  // Empirical 18650 Li-ion discharge curve matching ESP32 firmware Stage c6 (GPIO32 B+ /2)
  function estimateLiIon18650Soc(voltage, isCharging = false) {
    let v = Number(voltage || 0);
    if (!Number.isFinite(v) || v <= 0) return 0;
    if (isCharging) v -= 0.08;
    if (v <= 3.00) return 0;
    if (v >= 4.18) return 100;
    if (v < 3.30) return Math.round(((v - 3.00) / 0.30) * 10);
    if (v < 3.55) return Math.round(10 + ((v - 3.30) / 0.25) * 15);
    if (v < 3.70) return Math.round(25 + ((v - 3.55) / 0.15) * 25);
    if (v < 3.85) return Math.round(50 + ((v - 3.70) / 0.15) * 20);
    if (v < 4.00) return Math.round(70 + ((v - 3.85) / 0.15) * 15);
    return Math.round(85 + ((v - 4.00) / 0.18) * 15);
  }

  function estimateVrlaStoredWh(voltage, usableWh = 138.6) {
    const v = Number(voltage || 0);
    const cap = Math.max(1, Number(usableWh || 138.6));
    if (v <= 11.60) return 0;
    if (v <= 12.75) return (estimateVrlaSocExact(v) / 100) * cap;
    // Absorption / float tail above 12.75V up to 14.40V (~8% top-off band)
    const absFrac = Math.min(1, (v - 12.75) / 1.65);
    return cap + absFrac * (cap * 0.08);
  }

  function vrlaStoredWhToVoltage(storedWh, usableWh = 138.6) {
    const cap = Math.max(1, Number(usableWh || 138.6));
    const wh = Math.max(0, Number(storedWh || 0));
    if (wh <= 0) return 11.60;
    if (wh > cap) {
      const absFrac = Math.min(1, (wh - cap) / (cap * 0.08));
      return 12.75 + absFrac * 1.65;
    }
    const soc = (wh / cap) * 100;
    if (soc < 25) return 11.60 + (soc / 25) * 0.30;
    if (soc < 50) return 11.90 + ((soc - 25) / 25) * 0.30;
    if (soc < 75) return 12.20 + ((soc - 50) / 25) * 0.30;
    return 12.50 + ((soc - 75) / 25) * 0.25;
  }

  function computeChargeAcceptance(params) {
    const p = params || {};
    const startV = num(p.startV, 0);
    const currentV = num(p.currentV, 0);
    const usableWh = Math.max(1, num(p.usableWh, 138.6));
    const isCharging = !!p.isCharging;
    const pvWh = Math.max(0, num(p.pvInWh, 0));
    const hasValidVolt = Number.isFinite(startV) && Number.isFinite(currentV) && startV >= 5.0 && currentV >= 5.0;

    const deltaV = hasValidVolt ? (currentV - startV) : 0;
    const storedWh = (hasValidVolt && deltaV > 0)
      ? Math.max(0, estimateVrlaStoredWh(currentV, usableWh) - estimateVrlaStoredWh(startV, usableWh))
      : 0;

    const rawRatioPct = (pvWh > 0.0005 && storedWh > 0) ? (storedWh / pvWh) * 100 : 0;
    const acceptancePct = Math.max(0, Math.min(100, rawRatioPct));
    const overNominal = rawRatioPct > 100.5;

    let grade = 'IDLE';
    if (!hasValidVolt) grade = 'OFFLINE';
    else if (deltaV < -0.005 && !isCharging) grade = 'DISCHARGE';
    else if (!isCharging && deltaV <= 0.002) grade = 'IDLE';
    else if (pvWh <= 0.0005 || deltaV <= 0.0005) grade = 'WAITING';
    else if (acceptancePct >= 75) grade = 'OPTIMAL';
    else if (acceptancePct >= 45) grade = 'FAIR';
    else grade = 'LOW';

    const r3 = (v) => Math.round((v || 0) * 1000) / 1000;
    const r2 = (v) => Math.round((v || 0) * 100) / 100;
    const r1 = (v) => Math.round((v || 0) * 10) / 10;

    return {
      startV: hasValidVolt ? r3(startV) : 0,
      currentV: hasValidVolt ? r3(currentV) : 0,
      deltaV: r3(deltaV),
      storedWh: r3(storedWh),
      pvInWh: r3(pvWh),
      acceptancePct: r1(acceptancePct),
      rawRatioPct: r1(rawRatioPct),
      overNominal,
      grade,
      isCharging,
      usableWh: r2(usableWh)
    };
  }

  function summarizeRawTelemetry(rows) {
    const list = Array.isArray(rows) ? rows : [];
    if (list.length === 0) {
      return {
        count: 0,
        avgRaw1: 0,
        avgMv1: 0,
        avgRaw2: 0,
        avgMv2: 0,
        minBusV: 0,
        maxBusV: 0,
        peakShuntMv: 0,
        maxSagMv: 0
      };
    }
    let sRaw1 = 0, sMv1 = 0, sRaw2 = 0, sMv2 = 0;
    let minBusV = Infinity, maxBusV = 0, peakShuntMv = 0, maxSagMv = 0;
    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      const r1 = num(r.raw1 ?? r.r1, 0);
      const m1 = num(r.mv1, 0);
      const r2 = num(r.raw2 ?? r.r2, 0);
      const m2 = num(r.mv2, 0);
      const bv = num(r.loadV ?? r.busV, 0);
      const smv = Math.abs(num(r.shuntMv, 0));
      const sag = num(r.sag3v3 ?? r.sagMv, 0);
      sRaw1 += r1;
      sMv1 += m1;
      sRaw2 += r2;
      sMv2 += m2;
      if (bv > 0.1 && bv < minBusV) minBusV = bv;
      if (bv > maxBusV) maxBusV = bv;
      if (smv > peakShuntMv) peakShuntMv = smv;
      if (sag > maxSagMv) maxSagMv = sag;
    }
    const n = list.length;
    return {
      count: n,
      avgRaw1: Math.round(sRaw1 / n),
      avgMv1: Math.round(sMv1 / n),
      avgRaw2: Math.round(sRaw2 / n),
      avgMv2: Math.round(sMv2 / n),
      minBusV: Number((minBusV === Infinity ? 0 : minBusV).toFixed(2)),
      maxBusV: Number(maxBusV.toFixed(2)),
      peakShuntMv: Number(peakShuntMv.toFixed(1)),
      maxSagMv: Math.round(maxSagMv)
    };
  }

  function buildRawTelemetryCsv(rows) {
    const header = [
      'timestamp',
      'ldr1_adc_raw', 'ldr1_mv',
      'ldr2_adc_raw', 'ldr2_mv',
      'delta_adc_raw',
      'ina_load_bus_v', 'ina_load_shunt_mv', 'ina_load_ma', 'ina_load_w',
      'pv_ok', 'pv_bus_v', 'pv_shunt_mv', 'pv_w',
      'v33_base_mv', 'v33_sag_mv',
      'servo_deg', 'aoi_deg'
    ].join(',');
    const lines = [header];
    for (const r of (rows || [])) {
      if (!r || typeof r !== 'object') continue;
      const r1 = num(r.raw1 ?? r.r1, 0);
      const m1 = num(r.mv1, 0);
      const r2 = num(r.raw2 ?? r.r2, 0);
      const m2 = num(r.mv2, 0);
      const bv = num(r.loadV ?? r.busV, 0).toFixed(3);
      const smv = num(r.shuntMv, 0).toFixed(2);
      const lma = Math.round(num(r.loadMa, 0));
      const lw = num(r.loadW, 0).toFixed(2);
      const pvOk = r.pvOk ? 1 : 0;
      const pvV = num(r.pvV, 0).toFixed(2);
      const pvSmv = num(r.pvShuntMv, 0).toFixed(2);
      const pvW = num(r.pvW, 0).toFixed(2);
      const v33 = Math.round(num(r.v33BaseMv, 0));
      const sag = Math.round(num(r.sag3v3 ?? r.sagMv, 0));
      const deg = Math.round(num(r.deg, 0));
      const aoi = num(r.aoi, 0).toFixed(1);
      const dt = new Date(r.tsMs || r.ts || Date.now());
      const ts = String(r.tsIso || (Number.isFinite(dt.getTime()) ? dt.toISOString() : new Date().toISOString()));
      lines.push([ts, r1, m1, r2, m2, r1 - r2, bv, smv, lma, lw, pvOk, pvV, pvSmv, pvW, v33, sag, deg, aoi].join(','));
    }
    return lines.join('\n');
  }

  function computePvLoadEfficiency(params) {
    const p = params || {};
    const pvWh = Math.max(0, num(p.pvWh, 0));
    const servoDynamicWh = Math.max(0, num(p.servoWh, 0));
    const buckIdleWh = Math.max(0, num(p.idle12vWh, 0));
    const servoTotalWh = servoDynamicWh + buckIdleWh;
    const esp32Wh = Math.max(0, num(p.esp32Wh, 0));
    const sensorsWh = Math.max(0, num(p.sensorsWh, 0));
    const loadTotalWh = servoTotalWh + esp32Wh + sensorsWh;
    const wasteWh = Math.max(0, num(p.wasteWh, 0));
    const isInstant = !!p.isInstant;

    const r4 = (v) => Math.round((v || 0) * 10000) / 10000;
    const r2 = (v) => Math.round((v || 0) * 100) / 100;
    const r1 = (v) => Math.round((v || 0) * 10) / 10;

    let harvestToLoadPct = 0;
    if (loadTotalWh > 0.000001) {
      harvestToLoadPct = Math.min(999.9, (pvWh / loadTotalWh) * 100);
    } else if (pvWh > 0.000001) {
      harvestToLoadPct = 100;
    }

    const loadOfPvPct = pvWh > 0.000001
      ? Math.min(999.9, (loadTotalWh / pvWh) * 100)
      : (loadTotalWh > 0.000001 ? 100 : 0);

    const netBalanceWh = pvWh - loadTotalWh;
    const surplusPct = loadTotalWh > 0.000001 ? ((pvWh - loadTotalWh) / loadTotalWh) * 100 : 0;
    const barFillPct = Math.max(0, Math.min(100, (harvestToLoadPct / 200) * 100));
    const coveragePct = Math.max(0, Math.min(100, harvestToLoadPct));

    let statusCode = 'NO_DATA';
    let statusTone = 'neutral';
    let statusLabel = 'Menunggu Data';
    let statusSummary = 'Belum ada pembacaan listrik masuk atau pemakaian pada rentang ini.';

    if (loadTotalWh <= 0.000001 && pvWh <= 0.000001) {
      statusCode = 'NO_DATA';
      statusTone = 'neutral';
      statusLabel = 'Menunggu Data';
      statusSummary = 'Belum ada pembacaan listrik masuk atau pemakaian pada rentang ini.';
    } else if (pvWh <= 0.00001 && loadTotalWh > 0.000001) {
      statusCode = 'NIGHT_BATTERY';
      statusTone = 'neutral';
      statusLabel = 'Mode Malam · Pakai Aki';
      statusSummary = 'Panel surya tidak menerima cahaya cukup. Sistem berjalan memakai cadangan aki.';
    } else if (harvestToLoadPct >= 125) {
      statusCode = 'HEALTHY_SURPLUS';
      statusTone = 'ok';
      statusLabel = 'Sehat · Surplus Listrik';
      statusSummary = 'Panen panel surya lebih besar daripada konsumsi alat; sisa energi dapat mengisi aki.';
    } else if (harvestToLoadPct >= 95) {
      statusCode = 'HEALTHY_BALANCED';
      statusTone = 'ok';
      statusLabel = 'Sehat · Seimbang';
      statusSummary = 'Energi panel surya pas mencukupi kebutuhan motor servo, ESP32, dan sensor.';
    } else if (harvestToLoadPct >= 50) {
      statusCode = 'WARN_DEFICIT';
      statusTone = 'warn';
      statusLabel = 'Waspada · Defisit Ringan';
      statusSummary = 'Pemakaian alat lebih besar dari hasil panel surya sehingga aki ikut menyuplai beban.';
    } else {
      statusCode = 'CRITICAL_DEFICIT';
      statusTone = 'err';
      statusLabel = 'Kurang · Beban Terlalu Besar';
      statusSummary = 'Hasil panel surya jauh di bawah konsumsi beban. Periksa cahaya, sudut panel, atau beban servo.';
    }

    const totalCompare = Math.max(0.000001, pvWh, loadTotalWh);
    const pvBarPct = pvWh > 0 ? Math.max(3, (pvWh / totalCompare) * 100) : 0;
    const loadBarPct = loadTotalWh > 0 ? Math.max(3, (loadTotalWh / totalCompare) * 100) : 0;

    return {
      isInstant,
      pvWh: r4(pvWh),
      loadTotalWh: r4(loadTotalWh),
      servoTotalWh: r4(servoTotalWh),
      servoDynamicWh: r4(servoDynamicWh),
      buckIdleWh: r4(buckIdleWh),
      esp32Wh: r4(esp32Wh),
      sensorsWh: r4(sensorsWh),
      wasteWh: r4(wasteWh),
      netBalanceWh: r4(netBalanceWh),
      harvestToLoadPct: r1(harvestToLoadPct),
      loadOfPvPct: r1(loadOfPvPct),
      surplusPct: r1(surplusPct),
      coveragePct: r1(coveragePct),
      barFillPct: r1(barFillPct),
      pvBarPct: r1(pvBarPct),
      loadBarPct: r1(loadBarPct),
      sharePct: {
        servo: loadTotalWh > 0.000001 ? r1((servoTotalWh / loadTotalWh) * 100) : 0,
        esp32: loadTotalWh > 0.000001 ? r1((esp32Wh / loadTotalWh) * 100) : 0,
        sensors: loadTotalWh > 0.000001 ? r1((sensorsWh / loadTotalWh) * 100) : 0
      },
      pvShareRatio: r2(loadTotalWh > 0.000001 ? pvWh / loadTotalWh : 0),
      statusCode,
      statusTone,
      statusLabel,
      statusSummary
    };
  }

  function buildEnergyDebugDiagnostics(params) {
    const p = params || {};
    const status = p.status || {};
    const report = p.energyReport || {};
    const horizons = report.horizons || {};
    const horizon = p.horizon || report.horizon || '1h';
    const calcMode = p.calcMode === 'manual' ? 'manual' : 'live';
    const inst = report.instant || computeInstantPowerFlows(status);
    const bucket = horizons[horizon] || horizons['1h'] || horizons['24h'] || makeEmptyEnergyAcc();

    const pvOk = !!(status.pv && status.pv.ok);
    const inaOk = !!(status.ina && status.ina.ok);
    const busV = Number(status.ina?.busV || 0);
    const ldr1 = status.ldr1 || {};
    const ldr2 = status.ldr2 || {};
    const cal = status.cal || {};
    const pwr = status.pwr || {};
    const astro = status.astro || {};
    const light = status.light || {};
    const ups = status.ups || {};

    const liveEff = computePvLoadEfficiency({
      pvWh: horizon === '1s' ? inst.pvW : bucket.pvWh,
      servoWh: horizon === '1s' ? inst.servoW : bucket.servoWh,
      idle12vWh: horizon === '1s' ? inst.idle12vW : bucket.idle12vWh,
      esp32Wh: horizon === '1s' ? inst.esp32W : bucket.esp32Wh,
      sensorsWh: horizon === '1s' ? inst.sensorsW : bucket.sensorsWh,
      wasteWh: horizon === '1s' ? inst.wasteW : bucket.wasteWh,
      isInstant: horizon === '1s'
    });

    const activeEff = p.manualInputs && calcMode === 'manual'
      ? computePvLoadEfficiency({
          pvWh: p.manualInputs.pvWh,
          servoWh: p.manualInputs.servoWh,
          idle12vWh: 0,
          esp32Wh: p.manualInputs.esp32Wh,
          sensorsWh: p.manualInputs.sensorsWh,
          wasteWh: 0,
          isInstant: horizon === '1s'
        })
      : liveEff;

    const warnings = [];
    const addWarn = (code, severity, component, message, probableCause, howToVerify) => {
      warnings.push({ code, severity, component, message, probableCause, howToVerify });
    };

    if (status.sourceMode === 'sim') {
      addWarn(
        'SIMULATOR_MODE_ACTIVE',
        'INFO',
        'sourceMode',
        'Data berasal dari Simulator software, bukan hardware ESP32 fisik.',
        `Preset simulator "${status.preset || 'normal'}" sedang aktif.`,
        'Cek status.sourceMode === "usb" atau "live" untuk memastikan koneksi ESP32 nyata.'
      );
    }

    if (!pvOk) {
      addWarn(
        'PV_ESTIMATED_NO_INA219_0X41',
        'WARN',
        'pvSensor',
        'Sensor arus/tegangan PV INA219 (0x41) belum terdeteksi; daya PV adalah estimasi optik.',
        'Daya PV dihitung dari model lux LDR (maxLux / 110 W/m2 * 20W * cos AOI), sehingga tidak akurat di cahaya lampu ruangan atau jika rating panel berbeda dari 20W.',
        'Periksa alamat I2C 0x41 di i2cAddresses dan status.pv.ok === true.'
      );
    }

    if (!inaOk || busV < 5.0) {
      addWarn(
        'INA219_LOAD_12V_OFF_OR_MISSING',
        'ERR',
        'load12vSensor',
        !inaOk
          ? 'Sensor beban 12V INA219 (0x40) tidak terdeteksi.'
          : `Tegangan bus 12V rendah (${busV.toFixed(2)}V < 5.0V); beban servo terbaca 0.`,
        !inaOk
          ? 'Kabel SDA/SCL (GPIO21/22), alamat 0x40, atau VCC 3.3V INA219 bermasalah.'
          : 'Aki 12V belum terhubung atau output LOAD SCC dalam keadaan mati.',
        'Cek ina.ok, ina.busV, dan i2cErr pada telemetri.'
      );
    }

    addWarn(
      'UPS_5V_ESTIMATED_NO_CURRENT_SENSOR',
      'INFO',
      'ups5vRail',
      `Konsumsi ESP32 (${Number(inst.esp32W || 0).toFixed(2)}W) dan sensor (${Number(inst.sensorsW || 0).toFixed(3)}W) menggunakan estimasi model arus (~${ups.ma || 145}mA @ 5V).`,
      'Modul UPS 5V QF-M6001-2 tidak memiliki sensor arus INA219 terpisah menuju ESP32.',
      'Jika ESP32 memakai WiFi Tx burst atau aksesori tambahan, konsumsi riil dapat berbeda ±20–60mA dari baseline 145mA.'
    );

    const isCalibrated = (cal && typeof cal.calibrated === 'boolean') ? cal.calibrated : status.calibrated;
    if (isCalibrated === false) {
      addWarn(
        'LDR_UNCALIBRATED_DEFAULTS',
        'WARN',
        'ldrPair',
        'Sensor LDR belum dikalibrasi (memakai batas default 500..3500 ADC).',
        'Tanpa kalibrasi gelap/terang lapangan, persentase cahaya, lux, dan estimasi daya PV optik dapat meleset.',
        'Cek status.cal (dark1/bright1/dark2/bright2) dan jalankan kalibrasi Gelap 0% & Terang 100%.'
      );
    }

    if (ldr1.health === 'CHECK WIRING' || ldr2.health === 'CHECK WIRING') {
      addWarn(
        'LDR_WIRING_OR_NOISE_FAULT',
        'ERR',
        'ldrPair',
        `Gangguan sinyal sensor cahaya terdeteksi (LDR1=${ldr1.health}, LDR2=${ldr2.health}).`,
        'Kabel pin GPIO34/GPIO35 putus/korslet (0 mV) atau noise EMI ekstrem (SD > 450).',
        'Periksa raw1/mv1/sd dan raw2/mv2/sd pada rawTelemetryRecent.'
      );
    } else if (ldr1.health === 'SATURATED_HIGH' || ldr2.health === 'SATURATED_HIGH') {
      addWarn(
        'LDR_SATURATED_HIGH',
        'WARN',
        'ldrPair',
        `ADC LDR mentok jenuh di batas atas 4095 (LDR1=${ldr1.raw}, LDR2=${ldr2.raw}).`,
        'Intensitas cahaya terlalu tinggi untuk setelan resistor/trimpot LM393 sehingga selisih antar sensor hilang.',
        'Tambahkan sekat/baffle atau kecilkan sensitivitas potensiometer modul sensor.'
      );
    }

    if (Number(pwr.sagMv || 0) >= 40) {
      addWarn(
        'RAIL_3V3_SAG_HIGH',
        'ERR',
        'rail3v3',
        `Drop tegangan rel 3.3V tinggi (${pwr.sagMv} mV, min ${pwr.minMv || 0} mV).`,
        'Tarikan arus lonjakan servo atau suplai 5V lemah membuat tegangan referensi ADC bergeser dan pembacaan sensor tidak stabil.',
        'Periksa output 6V XL4015, kapasitor decoupling, dan jalur Common GND.'
      );
    }

    if (Number(light.lux || 0) >= 5000 && Number(inst.pvW || 0) <= 0.02) {
      addWarn(
        'BRIGHT_LIGHT_ZERO_PV_MISMATCH',
        'WARN',
        'pvSensor',
        `Lux terdeteksi tinggi (${light.lux} lx) namun daya PV terbaca hampir nol (${Number(inst.pvW || 0).toFixed(2)}W).`,
        'Kemungkinan kabel panel ke SCC/INA219 0x41 terbuka, panel terteduh penuh, atau sudut AOI ekstrem.',
        'Bandingkan light.lux, astro.aoi, pv.busV, dan pv.ma.'
      );
    }

    if (Number(bucket.activeHours || 0) > 0 && Number(bucket.activeHours || 0) < (1 / 60) && (horizon === '1h' || horizon === '24h' || horizon === '7d' || horizon === '30d')) {
      addWarn(
        'SHORT_INTEGRATION_WINDOW',
        'INFO',
        'integrator',
        `Durasi akumulasi data untuk horizon "${horizon}" baru ${(Number(bucket.activeHours || 0) * 3600).toFixed(0)} detik.`,
        'Angka proyeksi harian/mingguan/bulanan diekstrapolasi dari jendela sampling singkat sehingga masih fluktuatif.',
        'Pantau activeHours pada multiHorizonTotals untuk melihat lama data terkumpul.'
      );
    }

    if (status.ina?.car && status.ina.car.overNominal) {
      addWarn(
        'BATTERY_SURFACE_CHARGE_POLARIZATION',
        'INFO',
        'batteryCar',
        `Charge Acceptance Rate mentok/over-nominal (${status.ina.car.rawRatioPct}%).`,
        'Lonjakan tegangan sesaat saat pengisian (surface polarization) membuat ΔV aki tampak lebih besar daripada energi kimia yang masuk.',
        'Amati ina.car.deltaV dan ina.car.pvInWh setelah pengisian stabil.'
      );
    }

    const rawSlice = Array.isArray(report.rawSeries) ? report.rawSeries.slice(0, 15) : [];
    const hasErr = warnings.some((w) => w.severity === 'ERR');
    const hasWarn = warnings.some((w) => w.severity === 'WARN');
    const confidenceLevel = status.sourceMode === 'sim'
      ? 'SIMULATED'
      : (hasErr ? 'LOW' : (hasWarn ? 'MEDIUM' : 'HIGH'));

    return {
      capturedAt: new Date().toISOString(),
      sourceMode: status.sourceMode || 'unknown',
      preset: status.preset || null,
      horizon,
      calculatorMode: calcMode,
      manualInputs: calcMode === 'manual' ? p.manualInputs : null,
      efficiencyComparison: {
        active: activeEff,
        liveReference: liveEff,
        unit: horizon === '1s' ? 'W' : 'Wh',
        formulas: {
          pvVsLoadPct: '(pvHarvested / totalLoad) * 100, capped at 999.9% if load is near zero',
          loadOfPvPct: '(totalLoad / pvHarvested) * 100',
          totalLoad: 'servoDynamic + buckXL4015Standby + esp32Mcu + sensors',
          healthThresholds: 'NIGHT_BATTERY (PV<=0), CRITICAL_DEFICIT (<50%), WARN_DEFICIT (50-94.9%), HEALTHY_BALANCED (95-124.9%), HEALTHY_SURPLUS (>=125%)'
        }
      },
      measurementProvenance: {
        pvSensor: {
          mode: pvOk ? 'MEASURED_INA219_0x41' : (status.sourceMode === 'sim' ? 'SIMULATED_OPTIC_MODEL' : 'ESTIMATED_OPTIC_MODEL'),
          hardwareDetected: pvOk,
          busV: Number(status.pv?.busV || 0),
          shuntMv: Number(status.pv?.shuntMv || 0),
          currentMa: Number(status.pv?.ma || 0),
          powerW: Number(inst.pvW || 0),
          cosEffPct: Number(astro.eff ?? 100),
          aoiDeg: Number(astro.aoi ?? 0)
        },
        load12vSensor: {
          mode: inaOk ? (status.sourceMode === 'sim' ? 'SIMULATED_INA219_0x40' : 'MEASURED_INA219_0x40') : 'MISSING_INA219_0x40',
          hardwareDetected: inaOk,
          busV: busV,
          shuntMv: Number(status.ina?.shuntMv || 0),
          currentMa: Number(status.ina?.ma || 0),
          loadW: Number(inst.load12vW || 0),
          buckEfficiencyFactor: 0.88,
          idleBaselineMa: Number(status.ina?.idleMa || 45),
          servoDynamicW: Number(inst.servoW || 0),
          buckStandbyW: Number(inst.idle12vW || 0)
        },
        ups5vRail: {
          mode: (ups.hw || ups.est === false) ? 'MEASURED_VOLTAGE_GPIO32_33' : 'ESTIMATED_SOFTWARE_MODEL',
          hardwareVoltageSensorPresent: !!(ups.hw || ups.est === false),
          hardwareCurrentSensorPresent: false,
          batV: Number(ups.batV || 0),
          vinV: Number(ups.vinV || 0),
          charging: !!ups.chg,
          assumedUpsMa: Number(ups.ma || 145),
          esp32W: Number(inst.esp32W || 0),
          sensorsFixedW: Number(inst.sensorsW || 0.039),
          boostLossW: Number(inst.lossUpsW || 0)
        },
        ldrPair: {
          calibrated: !!(cal.calibrated ?? status.calibrated),
          ldr1: { raw: ldr1.raw ?? null, mv: ldr1.mv ?? null, pct: ldr1.pct ?? null, sd: ldr1.sd ?? null, health: ldr1.health || null, bih: ldr1.bih ?? null, calDark: cal.dark1 ?? null, calBright: cal.bright1 ?? null },
          ldr2: { raw: ldr2.raw ?? null, mv: ldr2.mv ?? null, pct: ldr2.pct ?? null, sd: ldr2.sd ?? null, health: ldr2.health || null, bih: ldr2.bih ?? null, calDark: cal.dark2 ?? null, calBright: cal.bright2 ?? null }
        },
        rail3v3: {
          baseMv: Number(pwr.baseMv || 0),
          minMv: Number(pwr.minMv || 0),
          sagMv: Number(pwr.sagMv || 0),
          emiSd: Number(pwr.emiSd || 0),
          brownoutCount: Number(status.brownoutCount || 0)
        }
      },
      accuracyAudit: {
        accurateForHardwareAnalysis: status.sourceMode !== 'sim' && !hasErr && pvOk && inaOk,
        confidenceLevel,
        warningCount: warnings.length,
        warnings
      },
      batteryChargeAcceptance: status.ina?.car || null,
      multiHorizonTotals: horizons,
      rates: report.rates || null,
      rawTelemetrySummary: summarizeRawTelemetry(rawSlice),
      rawTelemetryRecent: rawSlice
    };
  }

  function evaluateMqttConnMessage(params) {
    const p = (params && typeof params === 'object') ? params : {};
    const topic = String(p.topic || '');
    const payload = String(p.payload ?? '').trim();
    const retain = !!p.retain;
    const hasFreshTelem = !!p.hasFreshTelem;

    if (topic.endsWith('/status')) {
      const isOnline = payload.toLowerCase() === 'online';
      if (!isOnline) {
        return {
          action: 'offline',
          isOnline: false,
          reason: `Status MQTT LWT = "${payload || 'offline'}"`
        };
      }
      if (retain && !hasFreshTelem) {
        return {
          action: 'verify',
          isOnline: false,
          reason: 'Status retained "online" diterima — menunggu paket telemetri live dari ESP32'
        };
      }
      return {
        action: 'online',
        isOnline: true,
        reason: 'Status MQTT live = "online"'
      };
    }

    if (topic.endsWith('/telem')) {
      if (retain) {
        return {
          action: 'ignore_retained_telem',
          isOnline: false,
          reason: 'Abaikan paket telemetri retained lama dari broker'
        };
      }
      return {
        action: 'live_telem',
        isOnline: true,
        reason: 'Telemetri live diterima'
      };
    }

    return {
      action: 'other',
      isOnline: hasFreshTelem,
      reason: 'Topik non-status'
    };
  }

  function buildInaLaymanExplanations(status, energyCtx) {
    const d = (status && typeof status === 'object') ? status : {};
    const ina = (d.ina && typeof d.ina === 'object') ? d.ina : {};
    const pv = (d.pv && typeof d.pv === 'object') ? d.pv : {};
    const ups = (d.ups && typeof d.ups === 'object') ? d.ups : {};
    const astro = (d.astro && typeof d.astro === 'object') ? d.astro : {};
    const light = (d.light && typeof d.light === 'object') ? d.light : {};
    const pwr = (d.pwr && typeof d.pwr === 'object') ? d.pwr : {};
    const srv = (d.servo && typeof d.servo === 'object') ? d.servo : {};

    const inaOk = !!ina.ok;
    const busV = Math.max(0, num(ina.busV, 0));
    const no12v = !inaOk || ina.st === 'NO_12V' || busV < 5.0;
    const ma12 = no12v ? 0 : Math.max(0, num(ina.ma, 0));
    const avgMa12 = no12v ? 0 : Math.max(0, num(ina.avgMa, ma12));
    const peakMa12 = no12v ? 0 : Math.max(0, num(ina.peakMa, ma12));
    const shuntMv12 = no12v ? 0 : num(ina.shuntMv, 0);
    const loadW = no12v ? 0 : Math.max(0, num(ina.w, 0));
    const xl1V = Math.max(4.8, num(ina.xl1V, 6.5));
    const srv6Ma = no12v ? 0 : Math.max(0, Math.round(num(ina.srv6Ma, (loadW * 0.88 / xl1V) * 1000)));
    const soc = no12v ? null : Math.max(0, Math.min(100, Math.round(num(ina.soc, estimateVrlaSocExact(busV)))));
    const usableAh = 11.0; // 22Ah INCOE SA-20 @ 50% safe DoD
    const usableWh = 138.6; // 11 Ah x 12.6 V nominal
    const remAh = soc !== null ? (usableAh * soc) / 100 : 0;
    const needPct = soc !== null ? Math.max(0, 100 - soc) : 0;
    const needWh = num(ina.needWh, (usableWh * needPct) / 100);
    const runH = no12v ? 0 : Math.max(0, num(ina.runH, remAh / Math.max(0.02, avgMa12 / 1000)));
    const runFmt = runH >= 48 ? `${(runH / 24).toFixed(1)} hari` : `${runH.toFixed(1)} jam`;
    const vocEst = no12v ? 0 : (busV + (ma12 / 1000) * 0.15);
    const loadTodayWh = Math.max(0, num(ina.tWh, 0));
    const totalMah = Math.max(0, num(ina.mah, 0));
    const totalWh = Math.max(0, num(ina.wh, 0));
    const sag12Mv = Math.max(0, num(ina.sagMv, 0));
    const moves = Math.max(0, Math.round(num(srv.moves, 0)));
    const mwhPerMove = num(ina.mwhMv, moves > 0 ? (loadTodayWh * 1000) / moves : 0);

    const pvMeasured = !!pv.ok;
    const pvBusLabel = (pv && typeof pv.bus === 'string' && pv.bus) ? pv.bus : 'Wire1(25/26)';
    const pvAddrLabel = (pv && typeof pv.addr === 'string' && pv.addr) ? pv.addr : '0x40';
    const pvHwShort = `INA #2 ${pvBusLabel} ${pvAddrLabel}`;
    const pvBusV = Math.max(0, num(pv.busV, 0));
    const pvMa = Math.max(0, num(pv.ma, 0));
    const pvShuntMv = Math.max(0, num(pv.shuntMv, pvMa * 0.1));
    const pvW = Math.max(0, pvMeasured ? num(pv.w, 0) : num(pv.w ?? ina.sunW, 0));
    const pvTodayWh = Math.max(0, pvMeasured ? num(pv.tWh, 0) : num(pv.tWh ?? ina.sunWh, 0));
    const netWh = (typeof pv.netWh === 'number' && Number.isFinite(pv.netWh))
      ? pv.netWh
      : (pvTodayWh - loadTodayWh);
    const cosEff = Math.max(0, Math.min(100, num(astro.eff, 100)));
    const aoiDeg = Math.max(0, num(astro.aoi, 0));
    const lux = Math.max(0, num(light.lux, 0));
    const wm2 = Math.max(0, num(light.wm2, lux / 110));
    const isChg = !no12v && !!ina.isChg;
    const diffW = pvW - loadW;

    const carObj = ina.car || computeChargeAcceptance({
      startV: num(ina.minV, busV),
      currentV: busV,
      pvInWh: pvTodayWh,
      usableWh,
      isCharging: isChg
    });
    const carPct = Math.max(0, Math.min(100, num(carObj.acceptancePct, 0)));
    const carStoredWh = Math.max(0, num(carObj.storedWh, 0));
    const carPvWh = Math.max(0, num(carObj.pvInWh, 0));
    const carDv = num(carObj.deltaV, 0);

    const upsHw = !!(ups.hw || ups.est === false);
    const upsBatV = Math.max(0, num(ups.batV, 0));
    const upsVinV = Math.max(0, num(ups.vinV, 0));
    const upsChg = !!ups.chg;
    const upsPct = Math.max(0, Math.min(100, Math.round(num(ups.pct, 100))));
    const upsMa = Math.max(20, Math.round(num(ups.ma, 145)));
    const upsCapMah = Math.max(100, Math.round(num(ups.capMah, 4400)));
    const upsUsedMah = Math.max(0, Math.round(num(ups.usedMah, 0)));
    const upsRemMah = Math.max(0, upsCapMah - upsUsedMah);
    const upsRemH = Math.max(0, num(ups.remH, upsRemMah / upsMa));

    const akiItem = {
      key: 'aki',
      title: 'Aki 12V (% Sisa & Perkiraan Tahan)',
      sourceTag: no12v ? 'Aki 12V Off' : 'Sensor Aki 12V',
      sourceKind: no12v ? 'offline' : 'measured',
      origin: 'Dibaca langsung dari sensor daya di jalur Aki 12V (INA219 #1).',
      analogy: 'Bayangkan aki seperti tangki air 22 liter. Supaya aki awet dan tidak cepat rusak, sistem hanya menghitung separuhnya (11 Ah / 138.6 Wh) sebagai isi aman.',
      formula: 'Persen Aki dilihat dari voltase (11.60 V kosong s/d 12.75 V penuh) · Perkiraan tahan = Sisa isi aman ÷ rata-rata arus dipakai.',
      liveCalc: no12v
        ? 'Belum terbaca karena jalur aki 12V sedang mati (di bawah 5 V).'
        : `Voltase ${busV.toFixed(2)} V → sisa sekitar ${soc}% (${remAh.toFixed(2)} Ah aman) · perkiraan tahan ${runFmt}.`,
      normalRange: 'Sehat: 12.20 – 13.80 V (di atas 50%). Mulai rendah jika di bawah 11.90 V.'
    };

    const pvItem = {
      key: 'pv',
      title: 'Panel Surya (Watt Sekarang & Wh Hari Ini)',
      sourceTag: pvMeasured ? 'Sensor Panel Aktif' : 'Perkiraan Cahaya',
      sourceKind: pvMeasured ? 'measured' : 'estimated',
      origin: pvMeasured
        ? 'Dibaca langsung dari sensor daya di kabel Panel Surya (INA219 #2) sesuai rangkaian alat.'
        : 'Sensor daya panel belum mengirim angka, jadi sementara diperkirakan dari terang cahaya matahari di sensor cahaya.',
      analogy: 'Watt (W) itu seperti derasnya air masuk dari keran detik ini. Wh itu total air yang sudah terkumpul di ember sejak pagi.',
      formula: pvMeasured
        ? 'Daya (W) = Volt Panel × Ampere Panel · Total Hari Ini (Wh) = jumlah (Watt × lama waktu dalam jam) sejak pagi.'
        : 'Daya perkiraan dihitung dari terang cahaya matahari dan arah hadap panel.',
      liveCalc: pvMeasured
        ? `${pvBusV.toFixed(2)} V × ${(pvMa / 1000).toFixed(2)} A = ${pvW.toFixed(2)} W · Terkumpul hari ini: ${pvTodayWh.toFixed(2)} Wh.`
        : `Cahaya ${lux.toFixed(0)} lux → perkiraan ~${pvW.toFixed(1)} W · Terkumpul hari ini ~${pvTodayWh.toFixed(2)} Wh.`,
      normalRange: 'Siang cerah: 5 – 18 W · Mendung: 1 – 5 W · Malam / dalam ruangan: 0 W.'
    };

    const loadItem = {
      key: 'load',
      title: 'Pemakaian Alat 12V (Motor Penggerak Panel)',
      sourceTag: no12v ? 'Jalur 12V Off' : 'Sensor Aki 12V',
      sourceKind: no12v ? 'offline' : 'measured',
      origin: 'Dibaca langsung dari sensor daya (INA219 #1) di kabel yang menyalakan penurun tegangan dan motor penggerak panel.',
      analogy: 'Seperti meteran listrik kecil khusus untuk mengukur berapa banyak tenaga yang dipakai motor saat memutar panel.',
      formula: 'Daya Dipakai (W) = Voltase Aki (V) × Arus Dipakai (A).',
      liveCalc: no12v
        ? '0.00 W (jalur aki 12V belum menyala).'
        : `${busV.toFixed(2)} V × ${(ma12 / 1000).toFixed(2)} A = ${loadW.toFixed(2)} W (di sisi motor ~${srv6Ma} mA).`,
      normalRange: 'Saat motor diam: 0.2 – 1.2 W · Saat motor bergerak: 2 – 8 W.'
    };

    const netItem = {
      key: 'net',
      title: 'Untung / Rugi Hari Ini & Status Cas',
      sourceTag: pvMeasured && !no12v ? 'Sensor Aktif Penuh' : (no12v ? 'Menunggu Aki 12V' : 'Sensor + Perkiraan'),
      sourceKind: pvMeasured && !no12v ? 'measured' : (no12v ? 'offline' : 'estimated'),
      origin: 'Membandingkan total listrik masuk dari Panel Surya hari ini melawan total listrik yang dipakai alat hari ini (reset otomatis tiap pergantian hari).',
      analogy: 'Seperti catatan uang jajan harian: uang masuk dikurangi uang keluar. Kalau plus (+) berarti untung dan menabung ke aki; kalau minus (-) berarti sedang mengambil dari aki.',
      formula: 'Untung/Rugi Hari Ini (Wh) = Total Masuk Panel (Wh) − Total Dipakai Alat (Wh).',
      liveCalc: `${pvTodayWh.toFixed(2)} Wh masuk − ${loadTodayWh.toFixed(2)} Wh dipakai = ${netWh >= 0 ? '+' : ''}${netWh.toFixed(2)} Wh (${isChg ? 'SEDANG CAS' : 'TIDAK CAS'}).`,
      normalRange: 'Siang cerah idealnya positif (+ Wh) dan status SEDANG CAS.'
    };

    const carTrackItem = {
      key: 'car_track',
      title: 'Efisiensi Isi Aki & Ketepatan Arah Panel',
      sourceTag: no12v ? 'Menunggu Aki 12V' : 'Hitung Otomatis',
      sourceKind: no12v ? 'offline' : 'measured',
      origin: 'Efisiensi isi aki dilihat dari kenaikan voltase aki saat dicas. Ketepatan arah panel dilihat dari posisi matahari sekarang dibandingkan kemiringan panel.',
      analogy: 'Arah panel itu seperti mengarahkan senter lurus ke dinding: makin lurus (mendekati 100%), makin maksimal sinar matahari yang kena panel.',
      formula: 'Efisiensi Isi Aki = (Tambahan Isi Aki ÷ Listrik Masuk Panel) × 100% · Ketepatan Arah = seberapa lurus panel menghadap matahari (0%–100%).',
      liveCalc: no12v
        ? `Ketepatan arah saat ini: ${cosEff.toFixed(1)}% (meleset ${aoiDeg.toFixed(1)}°) · Efisiensi isi aki menunggu aki aktif.`
        : `Kenaikan voltase ${carDv >= 0 ? '+' : ''}${carDv.toFixed(3)} V (≈ ${carStoredWh.toFixed(2)} Wh masuk aki) → ${carPct.toFixed(1)}% · Ketepatan arah ${cosEff.toFixed(1)}%.`,
      normalRange: 'Isi aki baik: > 75% saat cas stabil · Ketepatan arah ideal: 90% – 100%.'
    };

    const upsItem = {
      key: 'ups',
      title: 'Baterai Cadangan ESP32 (5V)',
      sourceTag: upsHw ? 'Sensor Baterai 5V' : 'Perkiraan Lama Nyala',
      sourceKind: upsHw ? 'measured' : 'estimated',
      origin: upsHw
        ? 'Voltase baterai cadangan 5V (2 baterai 18650) dibaca langsung oleh ESP32.'
        : 'Dihitung dari kapasitas baterai cadangan 5V (4400 mAh) dikurangi lama alat menyala (rata-rata ~145 mA).',
      analogy: 'Seperti powerbank kecil khusus untuk otak alat (ESP32 & WiFi) supaya tetap online meskipun aki utama 12V dilepas.',
      formula: upsHw
        ? 'Persen Baterai dilihat dari voltase (3.00 V kosong s/d 4.18 V penuh) · Sisa waktu = sisa kapasitas ÷ arus pakai.'
        : `Sisa Kapasitas = ${upsCapMah} mAh − (lama menyala × ${upsMa} mA) · Sisa waktu = sisa kapasitas ÷ ${upsMa} mA.`,
      liveCalc: upsHw && upsBatV > 0
        ? `Baterai ${upsBatV.toFixed(2)} V (input USB ${upsVinV.toFixed(2)} V) → ${upsPct}% · ${upsChg ? 'Sedang dicas' : `sisa ~${upsRemH.toFixed(1)} jam`}.`
        : `Terpakai ${upsUsedMah} dari ${upsCapMah} mAh (${upsPct}%) → perkiraan sisa ~${upsRemH.toFixed(1)} jam.`,
      normalRange: 'Aman: di atas 30% (atau lebih dari 5 jam sisa).'
    };

    const items = [akiItem, pvItem, loadItem, netItem, carTrackItem, upsItem];

    const previewBadge = no12v
      ? '6 Penjelasan Singkat · Menunggu Aki 12V'
      : (pvMeasured ? '6 Penjelasan Singkat · Kedua Sensor Aktif' : '6 Penjelasan Singkat · Bahasa Sehari-hari');

    // Live Tab 2 context (optional — falls back smoothly to computeInstantPowerFlows(d))
    const eCtx = (energyCtx && typeof energyCtx === 'object') ? energyCtx : {};
    const inst = eCtx.inst || computeInstantPowerFlows(d);
    const curH = eCtx.curH || makeEmptyEnergyAcc();
    const rates = eCtx.rates || computeEnergyRates({ '1h': curH, '24h': curH });
    const hLabel = eCtx.horizonLabel || 'Saat Ini';
    const isInstMode = !!eCtx.isInstant;
    const enPvOk = (typeof eCtx.pvOk === 'boolean') ? eCtx.pvOk : pvMeasured;
    const fmtE = (wh, w) => isInstMode ? `${num(w, 0).toFixed(2)} W` : `${num(wh, 0).toFixed(2)} Wh`;

    const enPvVal = isInstMode ? num(inst.pvW, 0) : num(curH.pvWh, 0);
    const enLoadVal = isInstMode
      ? num(inst.trackerTotalW, 0)
      : (num(curH.servoWh, 0) + num(curH.idle12vWh, 0) + num(curH.esp32Wh, 0) + num(curH.sensorsWh, 0));
    const enServoVal = isInstMode ? (num(inst.servoW, 0) + num(inst.idle12vW, 0)) : (num(curH.servoWh, 0) + num(curH.idle12vWh, 0));
    const enEspVal = isInstMode ? num(inst.esp32W, 0) : num(curH.esp32Wh, 0);
    const enSensVal = isInstMode ? num(inst.sensorsW, 0) : num(curH.sensorsWh, 0);
    const enWasteVal = isInstMode ? num(inst.wasteW, 0) : num(curH.wasteWh, 0);
    const enUsefulVal = isInstMode
      ? num(inst.usefulW, 0)
      : (num(curH.servoWh, 0) + num(curH.idle12vWh, 0) + num(curH.esp32Wh, 0) + num(curH.sensorsWh, 0) + num(curH.battInWh, 0));
    const enUnit = isInstMode ? 'W' : 'Wh';
    const enRatioPct = enLoadVal > 0.0001 ? Math.min(999.9, (enPvVal / enLoadVal) * 100) : (enPvVal > 0 ? 100 : 0);
    const enConvDenom = enUsefulVal + enWasteVal;
    const enConvPct = enConvDenom > 0.0001 ? Math.min(100, (enUsefulVal / enConvDenom) * 100) : 0;

    const wmPv = computeWattMeterReadout(d, 'pv');
    const wmLoad = computeWattMeterReadout(d, 'load');
    const upsM = computeUpsMetrics(ups);

    const ldr1 = (d.ldr1 && typeof d.ldr1 === 'object') ? d.ldr1 : {};
    const ldr2 = (d.ldr2 && typeof d.ldr2 === 'object') ? d.ldr2 : {};
    const raw1 = Math.round(num(ldr1.raw, 0));
    const raw2 = Math.round(num(ldr2.raw, 0));
    const mv1 = Math.round(num(ldr1.mv, 0));
    const mv2 = Math.round(num(ldr2.mv, 0));
    const pct1 = Math.round(num(ldr1.pct, 0));
    const pct2 = Math.round(num(ldr2.pct, 0));
    const min1 = Math.round(num(ldr1.min, 0));
    const max1 = Math.round(num(ldr1.max, 0));
    const sd1 = Math.round(num(ldr1.sd, 0));
    const min2 = Math.round(num(ldr2.min, 0));
    const max2 = Math.round(num(ldr2.max, 0));
    const sd2 = Math.round(num(ldr2.sd, 0));
    const bih1 = ldr1.bih !== false;
    const bih2 = ldr2.bih !== false;

    const tempC = (typeof d.tempC === 'number' && Number.isFinite(d.tempC)) ? d.tempC : null;
    const wifiOk = !!(d.wifi && d.wifi.ok);
    const wifiRssi = wifiOk ? Math.round(num(d.wifi.rssi, 0)) : null;
    const bootCount = num(d.bootCount, 0);
    const upMs = Math.max(0, num(d.uptimeMs, 0));
    const upMinTotal = Math.floor(upMs / 60000);
    const upTxt = upMs > 0 ? (upMinTotal >= 60 ? `${Math.floor(upMinTotal / 60)} jam ${upMinTotal % 60} mnt` : `${upMinTotal} mnt`) : '--';
    const brownoutCount = Math.max(0, Math.round(num(d.brownoutCount, 0)));
    const pwrSagMv = Math.max(0, Math.round(num(pwr.sagMv, 0)));
    const pwrBaseMv = Math.round(num(pwr.baseMv, 3300));
    const i2cErr = Math.max(0, Math.round(num(d.i2cErr, 0)));
    const servoObj = (d.servo && typeof d.servo === 'object') ? d.servo : {};
    const statsObj = (d.stats && typeof d.stats === 'object') ? d.stats : {};
    const astroObj = (d.astro && typeof d.astro === 'object') ? d.astro : {};
    const clkObj = (d.clk && typeof d.clk === 'object') ? d.clk : {};
    const lightObj = (d.light && typeof d.light === 'object') ? d.light : {};
    const pwmS = Math.max(0, Math.round(num(servoObj.pwmS, 0)));
    const trackS = Math.max(0, Math.round(num(statsObj.trackS, 0)));
    const holdS = Math.max(0, Math.round(num(statsObj.holdS, 0)));
    const satS = Math.max(0, Math.round(num(statsObj.satS, 0)));
    const srvDeg = Math.round(num(servoObj.deg, 90));
    const srvTarget = Math.round(num(servoObj.target, srvDeg));
    const srvMin = Math.round(num(servoObj.min, 15));
    const srvMax = Math.round(num(servoObj.max, 165));
    const srvTrim = Math.round(num(servoObj.trim, 0));
    const srvModeStr = String(servoObj.mode || 'AUTO').toUpperCase();
    const srvInv = !!servoObj.invert;
    const srvPwm = !!servoObj.pwm;
    const srvLocked = !!servoObj.locked;
    const srvPark = Math.round(num(servoObj.park, 90));
    const deltaPct = Math.round(num(d.delta, pct1 - pct2));
    const astroEl = num(astroObj.el, 0);
    const astroAz = Math.round(num(astroObj.az, 90));
    const astroEff = num(astroObj.eff, 100);
    const astroLat = num(astroObj.lat, -6.20);
    const astroLon = num(astroObj.lon, 106.82);
    const astroStep = Math.round(num(astroObj.step, 4));
    const clkStartMin = Math.round(num(clkObj.start, 360));
    const clkEndMin = Math.round(num(clkObj.end, 1080));
    const fmtMinHHMM = (m) => `${String(Math.floor(Math.max(0, m) / 60) % 24).padStart(2, '0')}:${String(Math.max(0, m) % 60).padStart(2, '0')}`;
    const clkStartStr = fmtMinHHMM(clkStartMin);
    const clkEndStr = fmtMinHHMM(clkEndMin);
    const clkBias = Math.round(num(clkObj.maxB, 15));
    const clkDeg = Math.round(num(clkObj.deg, srvPark));
    const clkDay = !!clkObj.day;
    const luxMax = Math.round(Math.max(num(lightObj.lux1, 0), num(lightObj.lux2, 0)));
    const wm2Live = Math.round(num(lightObj.wm2, 0));

    const totalShareRef = Math.max(0.0001, enPvVal, enLoadVal);
    const wastePctOfPv = enPvVal > 0.0001 ? Math.min(100, (enWasteVal / Math.max(enPvVal, enUsefulVal + enWasteVal)) * 100) : 0;

    const byKey = {
      ldr_voltage: {
        title: 'Tegangan Sensor Cahaya (mV)',
        desc: 'Besar tegangan listrik (milivolt) pada pin sensor cahaya (LDR) yang dibaca langsung oleh otak ESP32. Semakin terang cahaya mengenai sensor, tegangannya ikut berubah dalam rentang 0 sampai 3300 mV (3,3 V).',
        origin: 'Dibaca langsung dari pin analog (ADC 12-bit, skala 0–4095) untuk sensor Timur dan sensor Barat.',
        analogy: 'Seperti pengatur volume — makin terang cahaya matahari, jarum tegangannya bergerak makin tinggi.',
        formula: 'Tegangan (mV) = (Angka Mentah ADC ÷ 4095) × 3300 mV.',
        liveCalc: `Timur: ${mv1} mV (${raw1}/4095 · ${pct1}%) · Barat: ${mv2} mV (${raw2}/4095 · ${pct2}%).`,
        range: 'Normal: 150 – 3100 mV. Jika terkunci di 0 mV atau 3300 mV terus-menerus, cek kabel atau resistor sensor.'
      },
      ldr_stability: {
        title: 'Rentang Stabil Sensor (Min / Maks & SD)',
        desc: 'Menunjukkan nilai terendah dan tertinggi dalam beberapa detik terakhir beserta simpangan goyangannya (SD). Makin kecil nilai SD, makin tenang sinyal sensor tanpa gangguan kabel longgar.',
        origin: 'Dihitung dari jendela sampel terakhir pada ESP32 untuk mendeteksi kabel kendor atau gangguan listrik (noise).',
        analogy: 'Seperti jarum timbangan — kalau diam tenang (SD kecil), bacaannya akurat; kalau bergetar liar (SD besar), ada kabel longgar.',
        formula: 'Format: Angka Terendah / Tertinggi (SD = seberapa jauh angka bergoyang dari rata-rata).',
        liveCalc: `Timur: ${min1} / ${max1} (SD ${sd1}) · Barat: ${min2} / ${max2} (SD ${sd2}).`,
        range: 'Sangat stabil: SD di bawah 25. Waspada jika SD di atas 60 saat cahaya tidak berubah.'
      },
      ldr_polarity: {
        title: 'Respon Cahaya (Arah Perubahan Sensor)',
        desc: 'Menunjukkan apakah angka sensor naik saat kena terang (Normal) atau justru turun saat kena terang (Terbalik). Alat mendeteksinya otomatis agar panel selalu mengejar matahari, bukan menjauh.',
        origin: 'Ditentukan dari rangkaian pembagi tegangan sensor LDR + resistor 10k Ohm serta kalibrasi "Set Gelap 0%" dan "Set Terang 100%".',
        analogy: 'Seperti kalibrasi arah setir — memastikan saat disenter terang, persentase selalu naik menuju 100%.',
        formula: 'Normal = ADC naik saat terang · Terbalik = ADC turun saat terang (tetap aman karena persentase dibalik otomatis).',
        liveCalc: `Timur: ${bih1 ? 'Normal (ADC naik saat terang)' : 'Terbalik (ADC turun saat terang)'} · Barat: ${bih2 ? 'Normal (ADC naik saat terang)' : 'Terbalik (ADC turun saat terang)'}.`,
        range: 'Idealnya kedua sensor sama-sama Normal. Bila terbalik tidak sengaja, jalankan "Tes Terpandu".'
      },
      dev_temp: {
        title: 'Suhu Chip ESP32 (°C)',
        desc: 'Suhu internal prosesor utama ESP32 yang memantau sensor dan mengirim data dashboard.',
        origin: 'Dibaca langsung dari sensor suhu bawaan di dalam chip ESP32.',
        analogy: 'Seperti suhu mesin kendaraan — hangat ringan saat bekerja itu normal, terlalu panas berarti sirkulasi udara kurang.',
        formula: 'Di bawah 55°C = Normal & aman · 55–69°C = Hangat · 70°C ke atas = Panas (perlu ventilasi).',
        liveCalc: tempC !== null ? `Suhu saat ini: ${tempC.toFixed(1)}°C (${tempC < 55 ? 'Normal & aman' : (tempC < 70 ? 'Hangat' : 'Panas!')}).` : 'Menunggu pembacaan suhu chip.',
        range: 'Normal dalam kotak luar ruangan: 32°C – 55°C.'
      },
      dev_wifi: {
        title: 'Kekuatan Sinyal WiFi (dBm)',
        desc: 'Menunjukkan kualitas sinyal WiFi antara ESP32 dan router/hotspot. Semakin mendekati 0 (misalnya -50 dBm), semakin kuat dan cepat pengiriman datanya.',
        origin: 'Dibaca langsung dari modul WiFi ESP32 saat tersambung ke jaringan.',
        analogy: 'Seperti jumlah batang sinyal HP: -50 dBm = penuh, -70 dBm = sedang, -85 dBm = hampir putus.',
        formula: '-30 s/d -55 dBm = Sangat Kuat · -56 s/d -70 dBm = Stabil · Di bawah -75 dBm = Lemah.',
        liveCalc: wifiRssi !== null ? `Terhubung: ${wifiRssi} dBm (${wifiRssi >= -55 ? 'Sangat Kuat' : (wifiRssi >= -70 ? 'Stabil' : 'Lemah')}).` : 'WiFi saat ini Offline (mode USB / Simulator).',
        range: 'Ideal untuk pemantauan jarak jauh: lebih kuat dari -72 dBm.'
      },
      dev_uptime: {
        title: 'Waktu Nyala & Jumlah Mulai Ulang',
        desc: 'Menunjukkan sudah berapa lama ESP32 menyala tanpa mati serta berapa kali alat pernah restart (Mulai #). Berguna untuk memastikan alat stabil dan tidak sering mati mendadak.',
        origin: 'Dihitung dari penghitung waktu internal ESP32 dan catatan memori restart.',
        analogy: 'Seperti jam aktif ponsel sejak terakhir dinyalakan — kalau angka Mulai # terus naik sendiri, berarti suplai daya sempat putus.',
        formula: 'Waktu Nyala bertambah tiap detik selama ESP32 hidup terus-menerus.',
        liveCalc: `Aktif selama: ${upTxt} · Riwayat mulai: #${bootCount}.`,
        range: 'Sehat: Waktu Nyala terus bertambah mulus dan angka Mulai # tidak naik tiba-tiba.'
      },
      dev_power: {
        title: 'Stabilitas Listrik 3.3V (Otak ESP32)',
        desc: 'Memantau apakah tegangan 3.3V untuk otak ESP32 tetap mulus atau sempat turun (drop/brownout) saat motor servo bergerak menarik arus besar.',
        origin: 'Diukur dari tegangan kerja jalur 3.3V ESP32, catatan drop (brownout), dan penghitung error komunikasi sensor.',
        analogy: 'Seperti lampu rumah yang tidak boleh kedip saat pompa air menyala.',
        formula: 'Drop = tegangan dasar dikurangi tegangan terendah sesaat (mV).',
        liveCalc: `Dasar ~${pwrBaseMv} mV · Turun ${pwrSagMv} mV · Kejadian drop: ${brownoutCount}× · Error sensor: ${i2cErr}.`,
        range: 'Sehat: 0× drop, penurunan di bawah 40 mV, dan Error sensor = 0.'
      },
      dev_moves: {
        title: 'Jumlah Gerak & Lama Aktif Motor',
        desc: 'Menghitung berapa kali motor servo menggeser panel surya serta total detik motor aktif menarik tenaga. Jika terlalu sering bergerak dalam hitungan detik, perlebar toleransi cahaya.',
        origin: 'Dicatat langsung setiap kali perintah gerak servo dijalankan oleh ESP32.',
        analogy: 'Seperti odometer gerakan — sedikit gerakan tapi tepat arah berarti lebih hemat listrik aki.',
        formula: 'Total Gerak (kali) & total lama motor aktif (detik) selama sesi berjalan.',
        liveCalc: `Total gerak: ${moves} kali · Motor aktif: ${pwmS} detik · Status: ${servoObj.locked ? 'Dikunci' : (servoObj.pwm ? 'Sedang bergerak' : 'Siaga')}.`,
        range: 'Normal siang hari: beberapa puluh gerak halus mengikuti matahari tanpa bolak-balik.'
      },
      dev_track: {
        title: 'Waktu Aktif Mengikuti Matahari',
        desc: 'Membandingkan total waktu panel aktif mengejar matahari (Ikut), waktu posisi sudah pas (Diam), dan waktu cahaya terlalu redup atau mentok (Redup).',
        origin: 'Akumulasi status keputusan pelacakan cahaya pada ESP32 setiap detik.',
        analogy: 'Seperti catatan jam kerja harian panel surya: berapa lama mengejar cahaya vs sudah pas menghadap matahari.',
        formula: 'Total waktu = Ikut Matahari (dtk) + Diam Pas (dtk) + Redup/Mentok (dtk).',
        liveCalc: `Ikut: ${trackS} dtk · Diam (pas): ${holdS} dtk · Redup/Mentok: ${satS} dtk.`,
        range: 'Siang cerah normalnya banyak waktu berada di posisi "Diam (pas)" karena panel sudah tepat menghadap matahari.'
      },
      servo_target_range: {
        title: 'Target Sudut & Batas Aman Motor',
        desc: 'Target adalah sudut tujuan yang sedang dituju panel (bergerak halus bertahap agar rangka tidak tersentak), sedangkan Batas Aman adalah pagar sudut kiri-kanan supaya panel tidak menabrak tiang atau menarik kabel.',
        origin: 'Dihitung oleh pengendali gerak ESP32 dan dikunci sesuai batas Timur/Barat yang tersimpan di memori alat (NVS).',
        analogy: 'Seperti pembatas belok setir mobil — panel bebas mengikuti matahari dari Timur ke Barat, tapi berhenti otomatis sebelum mentok rangka.',
        formula: 'Sudut fisik aman selalu dijaga di dalam rentang [Batas Timur .. Batas Barat].',
        liveCalc: `Posisi sekarang: ${srvDeg}° · Target: ${srvTarget}° · Batas Aman: ${srvMin}° (Timur) – ${srvMax}° (Barat).`,
        range: 'Bawaan aman rangka: 15° – 165° (90° = datar tepat ke atas).'
      },
      servo_motion: {
        title: 'Status Gerak & Selisih Cahaya (%)',
        desc: 'Menunjukkan apakah panel sedang diam karena cahaya Timur & Barat sudah seimbang, atau sedang memutar mengejar sisi yang lebih terang. Angka di dalam kurung adalah selisih Timur dikurangi Barat.',
        origin: 'Dihitung dari perbandingan persentase Sensor Cahaya Timur dan Barat terhadap batas tenang (deadband ±5%).',
        analogy: 'Seperti timbangan dua sisi — bila selisih masih di dalam ±5%, motor sengaja diam agar tidak boros aki dan tidak bolak-balik.',
        formula: 'Selisih = Timur (%) − Barat (%) · Jika selisih di dalam ±5% → Diam (Sudah Pas).',
        liveCalc: `Timur ${pct1}% − Barat ${pct2}% = ${deltaPct >= 0 ? '+' : ''}${deltaPct}% · Status: ${Math.abs(deltaPct) <= 5 ? 'Diam (Sudah Pas)' : (deltaPct > 0 ? 'Geser ke Timur' : 'Geser ke Barat')}.`,
        range: 'Ideal saat matahari tertangkap lurus: selisih antara -5% sampai +5%.'
      },
      servo_light_vec: {
        title: 'Arah & Intensitas Cahaya (Lux & W/m²)',
        desc: 'Memperkirakan arah datang sumber cahaya utama beserta tingkat terangnya dalam satuan Lux (terang mata) dan perkiraan tenaga sinar matahari per meter persegi (W/m²).',
        origin: 'Diubah dari pembacaan tegangan kedua sensor cahaya (LDR Timur & Barat) menggunakan kurva pencahayaan lingkungan.',
        analogy: 'Seperti alat ukur cahaya kamera — membantu membedakan lampu ruangan, langit berawan, dan terik matahari langsung.',
        formula: 'Terang cahaya (Lux) dikonversi ke intensitas surya (W/m²) dan dibandingkan Timur vs Barat untuk menentukan arah datangnya.',
        liveCalc: `Terang puncak: ~${luxMax} lux · Perkiraan intensitas: ~${wm2Live} W/m² · Sudut panel: ${srvDeg}°.`,
        range: 'Dalam ruangan: < 1.000 lux · Berawan: 10.000–35.000 lux · Terik langsung: > 50.000 lux.'
      },
      servo_clock_sched: {
        title: 'Target Jadwal Jam Matahari',
        desc: 'Sudut acuan panel berdasarkan jam real-time (RTC DS1307) dari waktu Terbit sampai Terbenam. Saat malam hari di luar jadwal, panel diarahkan ke sudut Parkir Malam agar aman dari angin dan siap menyambut pagi.',
        origin: 'Dihitung dari jam RTC DS1307 dibandingkan jadwal Terbit–Terbenam serta sudut Parkir yang disimpan.',
        analogy: 'Seperti jam matahari otomatis — meski langit mendung total, alat tetap tahu kira-kira matahari berada di mana.',
        formula: 'Siang: sudut bergerak mulus dari Batas Timur (Terbit) ke Batas Barat (Terbenam) · Malam: ke sudut Parkir.',
        liveCalc: `Jadwal: ${clkStartStr}–${clkEndStr} · Kondisi: ${clkDay ? 'Siang (Aktif)' : 'Malam (Parkir)'} · Target jam: ${clkDeg}° (Parkir: ${srvPark}°).`,
        range: 'Pastikan jam WIB di pojok kiri atas sesuai jam asli agar jadwal matahari akurat.'
      },
      servo_modes: {
        title: 'Mode Operasi Penggerak & Tombol Hentikan',
        desc: 'Pilih cara panel menentukan arahnya: Otomatis (murni ikut sensor cahaya), Ikut Jam (murni ikut jam matahari, kebal awan/bayangan), Gabungan (ikut jam + koreksi halus sensor cahaya), atau Manual (geser sendiri lewat slider). Tombol Hentikan langsung mengunci motor demi keamanan.',
        origin: 'Perintah dikirim langsung ke ESP32 dan mode non-Manual disimpan otomatis agar tetap aktif meski alat mati-nyala.',
        analogy: 'Otomatis = setir ikut cahaya; Ikut Jam = autopilot jadwal; Gabungan = autopilot + koreksi mata; Manual = setir tangan.',
        formula: 'Hentikan = lepas sinyal PWM motor seketika dan aktifkan kunci pengaman sampai mode lain dipilih.',
        liveCalc: `Mode aktif: ${srvModeStr} · Motor: ${srvLocked ? 'Dikunci (Berhenti)' : (srvPwm ? 'Aktif menggerakkan panel' : 'Siaga hemat daya')}.`,
        range: 'Rekomendasi harian luar ruangan: mode Gabungan atau Otomatis.'
      },
      servo_astro: {
        title: 'Posisi Matahari & Ketepatan Arah Panel',
        desc: 'Menampilkan perhitungan posisi matahari nyata di lokasi alat: Tinggi (elevasi di atas cakrawala), Arah (azimut Timur–Barat), dan Ketepatan (seberapa persen sinar matahari tertangkap tegak lurus oleh panel).',
        origin: 'Dihitung langsung di ESP32 memakai rumus astronomi matahari berdasarkan jam RTC serta koordinat Lintang dan Bujur lokasi.',
        analogy: 'Seperti kompas langit — Ketepatan 100% berarti panel menghadap tepat lurus ke matahari tanpa ada cahaya yang terbuang karena miring.',
        formula: 'Ketepatan (%) = cosinus dari sudut meleset antara permukaan panel dan arah matahari × 100%.',
        liveCalc: `Tinggi matahari: ${astroEl.toFixed(1)}° · Arah: ${astroAz}° · Ketepatan tangkap: ${astroEff.toFixed(1)}% · Lokasi: (${astroLat.toFixed(2)}, ${astroLon.toFixed(2)}).`,
        range: 'Sangat baik di siang hari: Ketepatan di atas 95% (meleset kurang dari 18°).'
      },
      servo_adv_state: {
        title: 'Trim, Arah Motor & Status Motor',
        desc: 'Trim adalah koreksi geser halus jika pemasangan lengan servo sedikit miring saat 90°. Arah Motor menunjukkan apakah putaran Normal atau Dibalik, sedangkan Status Motor menunjukkan apakah motor sedang menarik listrik (Aktif) atau dilepas hemat daya (Siaga).',
        origin: 'Dibaca langsung dari konfigurasi kalibrasi mekanik dan kondisi sinyal PWM GPIO18 pada ESP32.',
        analogy: 'Trim seperti spooring setir biar lurus; Status Siaga seperti mematikan mesin saat berhenti di lampu merah agar aki tidak tekor.',
        formula: 'Sudut Fisik = Sudut Logis + Trim · Setelah 3,5 detik diam pas, PWM dilepas otomatis → Status Siaga.',
        liveCalc: `Trim: ${srvTrim >= 0 ? '+' : ''}${srvTrim}° · Arah Motor: ${srvInv ? 'Dibalik' : 'Normal'} · Status Motor: ${srvLocked ? 'Terkunci' : (srvPwm ? 'Aktif (PWM ON)' : 'Siaga (PWM OFF)')}.`,
        range: 'Normal saat panel tidak bergerak: Status Motor = Siaga (lebih dingin & hemat aki).'
      },
      servo_limits: {
        title: 'Tombol Posisi & Batas Aman Rangka',
        desc: 'Mengatur posisi cepat dan pagar pengaman mekanik: Ke Tengah (90°) meluruskan panel; Set Batas Timur/Barat menyimpan posisi sekarang sebagai ujung gerak aman; Parkir Malam & Set Parkir mengatur posisi istirahat malam; Balik Arah menukar arah putar jika panel sempat menjauhi cahaya.',
        origin: 'Setiap setelan batas, parkir, dan balik arah disimpan permanen ke memori flash (NVS) ESP32.',
        analogy: 'Seperti memasang stopper pintu supaya rangka panel tidak pernah menabrak tiang atau memelintir kabel.',
        formula: 'Batas aman tersimpan: Timur = ' + srvMin + '°, Barat = ' + srvMax + '°, Parkir = ' + srvPark + '°.',
        liveCalc: `Saat ini di ${srvDeg}° · Rentang aman: ${srvMin}°–${srvMax}° · Parkir: ${srvPark}° · Arah: ${srvInv ? 'Dibalik' : 'Normal'}.`,
        range: 'Uji pelan di mode Manual dulu sebelum menyimpan Set Batas Timur dan Set Batas Barat.'
      },
      servo_trim_cal: {
        title: 'Kalibrasi Halus Sudut (Trim & Reset)',
        desc: 'Digunakan bila saat diperintah 90° (datar), panel secara fisik masih agak miring sedikit. Gunakan Geser -2° / +2° atau Set Tengah untuk meluruskan posisi datar tanpa membongkar baut horn servo; Reset Geser mengembalikan Trim ke 0° dan Reset Batas mengembalikan batas ke 15°–165°.',
        origin: 'Mengubah nilai offset Trim (batas maksimal ±45°) di memori ESP32 secara instan.',
        analogy: 'Seperti memutar sekrup penyetel halus pada waterpass agar permukaan panel benar-benar rata air di 90°.',
        formula: 'Posisi Fisik Servo = Sudut Target + Nilai Trim.',
        liveCalc: `Trim tersimpan: ${srvTrim >= 0 ? '+' : ''}${srvTrim}° · Titik tengah fisik efektif: ${90 + srvTrim}° · Batas: ${srvMin}°–${srvMax}°.`,
        range: 'Ideal: Trim di kisaran -15° sampai +15°. Jika lebih besar, lebih baik geser 1 gigi horn servo.'
      },
      servo_schedule_geo: {
        title: 'Jadwal Matahari, Koreksi, Langkah & Lokasi',
        desc: 'Terbit & Terbenam menentukan jam kerja mode Ikut Jam/Gabungan. Koreksi (±°) membatasi seberapa jauh sensor cahaya boleh mengoreksi jadwal di mode Gabungan. Langkah (°) menentukan gerak minimal sebelum motor menyala agar hemat aki. Lintang & Bujur dipakai rumus posisi matahari.',
        origin: 'Disimpan ke memori ESP32 saat tombol Simpan Jadwal diklik dan langsung digunakan oleh perhitungan posisi matahari.',
        analogy: 'Langkah 4° berarti panel tidak perlu menyalakan motor tiap 1° karena cahaya yang tertangkap sudah 99,7% sama — aki jauh lebih awet.',
        formula: 'Efisiensi langkah 4° = cos(4°) = 99,76% cahaya tertangkap dengan ~75% lebih sedikit gerak motor.',
        liveCalc: `Terbit ${clkStartStr} · Terbenam ${clkEndStr} · Koreksi ±${clkBias}° · Langkah ${astroStep}° · Lokasi (${astroLat.toFixed(2)}, ${astroLon.toFixed(2)}).`,
        range: 'Standar Indonesia (Jakarta/WIB): Terbit 06:00, Terbenam 18:00, Koreksi ±15°, Langkah 4°, Lintang -6.20, Bujur 106.82.'
      },
      ups_state: {
        title: 'Status Cas / Dipakai Baterai Cadangan 5V',
        desc: 'Menunjukkan apakah baterai cadangan 2×18650 (khusus ESP32 & sensor) sedang mengisi lewat USB 5V (Sedang Cas), sudah penuh 100%, atau sedang dipakai menopang ESP32 (Discharge).',
        origin: upsM.hw
          ? 'Dibaca langsung dari sensor tegangan baterai 18650 (GPIO32) dan input cas USB 5V (GPIO33).'
          : 'Diperkirakan dari arus kerja ESP32 (~145 mA) dan kapasitas 2×18650 (4400 mAh).',
        analogy: 'Persis seperti ikon baterai laptop: ada tanda petir hijau saat sedang dicas, dan status dipakai saat mencabut charger.',
        formula: 'Sedang Cas = tegangan masuk USB > 4.5V dan baterai < 100% · Dipakai = baterai mengalirkan ~0.85 W ke ESP32.',
        liveCalc: `Status: ${upsM.modeLabel} · ${upsM.chg ? `Daya masuk ~${upsM.chgW.toFixed(2)} W` : `Daya dipakai ~${upsM.useW.toFixed(2)} W (${upsM.ma} mA)`} · Sisa ${upsM.pct}%.`,
        range: 'Jika status Dipakai dan sisa di bawah 25%, colok charger USB 5V agar ESP32 tidak mati.'
      },
      ups_last_chg: {
        title: 'Terakhir Cas & Terakhir Penuh Baterai 5V',
        desc: 'Mencatat kapan terakhir kali baterai cadangan 5V menerima pengisian daya (Terakhir Cas) dan kapan terakhir mencapai 100% penuh (Terakhir Penuh).',
        origin: 'Diperbarui otomatis saat charger USB 5V terdeteksi aktif atau saat tombol "Baterai 100%" ditekan.',
        analogy: 'Seperti catatan riwayat terakhir kali Anda mengisi penuh powerbank.',
        formula: 'Waktu mengikuti jam RTC / WIB pada perangkat.',
        liveCalc: `Terakhir cas: ${upsM.lastChg} · Terakhir penuh 100%: ${upsM.lastFull}.`,
        range: 'Disarankan mengisi penuh kembali setiap 18–24 jam bila beroperasi tanpa cas USB permanen.'
      },
      ups_daily_used: {
        title: 'Pemakaian Baterai 5V Hari Ini',
        desc: 'Jumlah muatan (mAh) dan energi listrik (Wh) yang sudah keluar dari baterai cadangan 5V sejak awal hari untuk menyalakan ESP32, WiFi, dan sensor.',
        origin: 'Akumulasi arus & daya pemakaian ESP32 setiap detik selama baterai dalam mode Dipakai (Discharge).',
        analogy: 'Seperti meteran pemakaian air harian khusus untuk otak alat ESP32.',
        formula: 'Pemakaian (Wh) = penjumlahan (Daya pakai 5V × lama jam) · Kapasitas penuh 2×18650 ≈ 16.3 Wh (4400 mAh).',
        liveCalc: `Terpakai hari ini: ${upsM.todayUsedMah.toFixed(1)} mAh (${upsM.todayUsedWh.toFixed(2)} Wh) · Total sesi: ${upsM.usedMah} / ${upsM.capMah} mAh.`,
        range: 'Pemakaian penuh 24 jam ESP32 normalnya sekitar 20.5 Wh (jadi 1 set baterai penuh tahan ~19 jam).'
      },
      ups_chg_time: {
        title: 'Lama Cas & Perkiraan Waktu Hingga Penuh',
        desc: 'Menampilkan sudah berapa lama baterai cadangan 5V dicas (menit) serta perkiraan berapa jam lagi dibutuhkan untuk kembali mencapai 100%.',
        origin: 'Dihitung dari durasi status cas aktif serta sisa energi (Wh) yang belum terisi dibagi kecepatan cas modul USB 5V (~2.5 W).',
        analogy: 'Seperti indikator "45 menit lagi penuh" pada layar HP saat sedang dicas.',
        formula: 'Sisa Waktu Cas (jam) = Energi Belum Terisi (Wh) ÷ (Daya Cas 2.5 W × 85% efisiensi).',
        liveCalc: `Lama cas tercatat: ${upsM.chgMin.toFixed(0)} menit · Butuh ${upsM.needWh.toFixed(2)} Wh (${upsM.needPct}%) → perkiraan cas penuh ~${upsM.estChgRemH.toFixed(1)} jam.`,
        range: 'Cas dari kosong (0%) sampai penuh (100%) pada 4400 mAh biasanya memakan waktu ~6–8 jam.'
      },
      ups_usage_rates: {
        title: 'Energi Baterai 5V Digunakan (Jam / Hari / Minggu)',
        desc: 'Memperlihatkan kebutuhan listrik otak alat ESP32 & sensor per 1 jam, per 1 hari (24 jam), dan per 1 minggu (7 hari) agar mudah menghitung kapasitas baterai atau jadwal isi ulang.',
        origin: `Dihitung dari pemakaian nyata jalur 5V (~${upsM.ma} mA × 5V ÷ 85% efisiensi penaik tegangan = ${upsM.useW.toFixed(2)} W).`,
        analogy: 'Seperti menghitung konsumsi BBM per jam, per hari, dan per minggu agar tahu berapa liter harus disiapkan.',
        formula: 'Per Jam = Daya (W) × 1 jam · Per Hari = × 24 jam · Per Minggu = × 168 jam.',
        liveCalc: `Dipakai: ${upsM.usePerHourWh.toFixed(2)} Wh/jam · ${upsM.usePerDayWh.toFixed(1)} Wh/hari · ${upsM.usePerWeekWh.toFixed(0)} Wh/minggu.`,
        range: 'Stabil di kisaran ~0.85 Wh/jam (~20.5 Wh/hari · ~143 Wh/minggu).'
      },
      ups_chg_rates: {
        title: 'Energi Cas Masuk & Kebutuhan Cas per Hari',
        desc: 'Menunjukkan berapa Wh energi cas yang sudah masuk hari ini dibanding berapa Wh cas yang dibutuhkan setiap hari agar baterai cadangan 5V selalu penuh dan tidak pernah kehabisan daya.',
        origin: 'Memperhitungkan efisiensi pengisian baterai lithium (~85% masuk bersih, ~15% jadi hangat ringan di modul charger).',
        analogy: 'Seperti jumlah uang yang harus ditabung tiap hari supaya saldo rekening tidak pernah turun.',
        formula: 'Kebutuhan Cas/Hari (Wh) = Pemakaian/Hari ÷ 0.85 · Kebutuhan/Minggu = × 7 hari.',
        liveCalc: `Masuk cas hari ini: ${upsM.todayChgWh.toFixed(2)} Wh · Butuh cas ~${upsM.chgNeedPerDayWh.toFixed(1)} Wh/hari (~${upsM.chgNeedPerWeekWh.toFixed(0)} Wh/minggu).`,
        range: 'Cukup ~1× cas penuh per hari (atau suplai 5V permanen) agar ESP32 menyala 24 jam non-stop.'
      },
      watt_meter: {
        title: 'Layar Watt Meter Aktual (Spek Alat Fisik 0–60V 100A)',
        desc: 'Kiri atas Arus (A), kanan atas Tegangan (V), dan kanan bawah Daya sesaat (W) tampil tetap. Khusus kiri bawah (Data Queue) di alat fisik berputar otomatis tiap ~2 detik menampilkan 5 nilai selama durasi alat menyala (bukan per hari): Ah (total arus × durasi), Wh (total energi), Ap (arus puncak), Vm (tegangan terendah), dan Wp (daya puncak).',
        origin: 'Alat fisik Watt Meter biru 0–60V/100A tidak punya jam (RTC) atau memori simpan, dan mengambil daya operasional (~4.8V–60V) langsung dari kabel SOURCE. Saat panel redup/drop di bawah 4.8V atau kabel dilepas, layar mati sebentar lalu semua angka sesi (Ah, Wh, Ap, Vm, Wp) otomatis reset ke 0.',
        analogy: 'Ah = total liter air (arus) yang mengalir selama keran dibuka; Wh = total tenaga listrik selama durasi alat menyala. Klik kotak kiri bawah untuk gonta-ganti atau mengunci tampilan Ah / Wh / Ap / Vm / Wp.',
        formula: 'Daya (W) = Volt (V) × Ampere (A) · Total Arus (Ah) = penjumlahan (Ampere × jam) · Total Energi (Wh) = penjumlahan (Watt × jam) sejak alat menyala.',
        liveCalc: `Panel Surya: ${wmPv.ampsText} | ${wmPv.voltsText} | ${wmPv.ahText} / ${wmPv.whText} | ${wmPv.wattsText} · Beban 12V: ${wmLoad.ampsText} | ${wmLoad.voltsText} | ${wmLoad.ahText} / ${wmLoad.whText} | ${wmLoad.wattsText}.`,
        range: 'Tips anti-reset di alat fisik: pasang suplai tambahan 5V–12V di port AUX (konektor 3-pin samping) agar hitungan Ah/Wh tidak hilang saat panel gelap.'
      },
      status: {
        title: 'Status Kelistrikan Utama',
        desc: 'Merangkum kondisi aki dan pengisian panel surya agar langsung tahu apakah alat sedang surplus, normal, atau perlu dicek.',
        origin: `Beban 12V dibaca dari sensor Aki 12V (INA219 #1). Daya Panel Surya dari ${pvMeasured ? 'sensor Panel Surya (INA219 #2)' : 'perkiraan terang cahaya matahari'}.`,
        analogy: 'Seperti lampu indikator di dashboard kendaraan — langsung menunjukkan kondisi listrik aman atau tidak dalam sekali lihat.',
        formula: 'Surplus jika daya Panel Surya lebih besar dari pemakaian alat.',
        liveCalc: no12v
          ? 'Jalur aki 12V belum aktif (di bawah 5 V). Pastikan kabel aki terpasang dan tombol LOAD menyala.'
          : `Panel ${pvMeasured ? '' : '~'}${pvW.toFixed(2)} W vs Pemakaian ${loadW.toFixed(2)} W → ${diffW >= 0 ? `Surplus +${diffW.toFixed(2)} W` : `Pakai Aki ${diffW.toFixed(2)} W`} · Aki ${busV.toFixed(2)} V (${soc}%).`,
        range: 'Normal: Sedang Cas / Penuh / Normal (Beban Aki).'
      },
      aki: {
        title: akiItem.title,
        desc: 'Menunjukkan sisa isi aki utama 12V dan perkiraan berapa jam lagi alat bisa menyala tanpa matahari.',
        origin: akiItem.origin,
        analogy: akiItem.analogy,
        formula: akiItem.formula,
        liveCalc: akiItem.liveCalc,
        range: akiItem.normalRange
      },
      pv: {
        title: pvItem.title,
        desc: 'Listrik (Watt) yang masuk dari panel surya detik ini dan total (Wh) yang sudah terkumpul hari ini.',
        origin: pvItem.origin,
        analogy: pvItem.analogy,
        formula: pvItem.formula,
        liveCalc: pvItem.liveCalc,
        range: pvItem.normalRange
      },
      load: {
        title: loadItem.title,
        desc: 'Listrik yang sedang dipakai oleh penurun tegangan dan motor penggerak panel dari jalur aki 12V.',
        origin: loadItem.origin,
        analogy: loadItem.analogy,
        formula: loadItem.formula,
        liveCalc: loadItem.liveCalc,
        range: loadItem.normalRange
      },
      net: {
        title: netItem.title,
        desc: 'Apakah hari ini panel surya lebih banyak mengisi listrik atau alat lebih banyak memakai listrik.',
        origin: netItem.origin,
        analogy: netItem.analogy,
        formula: netItem.formula,
        liveCalc: netItem.liveCalc,
        range: netItem.normalRange
      },
      chart: {
        title: 'Cara Membaca Grafik Listrik Masuk vs Dipakai',
        desc: 'Garis kuning adalah listrik masuk dari Panel Surya (W), garis biru adalah pemakaian alat 12V (W) tiap detik.',
        origin: `Garis kuning dari ${pvMeasured ? 'sensor Panel Surya' : 'perkiraan cahaya'}; garis biru dari sensor Aki 12V.`,
        analogy: 'Kalau garis kuning berada di atas garis biru, berarti listrik masuk lebih besar dari pemakaian — kelebihannya otomatis masuk mengisi aki.',
        formula: 'Selisih (W) = Listrik Masuk Panel − Pemakaian Alat.',
        liveCalc: `Saat ini: Masuk ${pvMeasured ? '' : '~'}${pvW.toFixed(2)} W − Dipakai ${loadW.toFixed(2)} W = ${diffW >= 0 ? `+${diffW.toFixed(2)} W (Untung)` : `${diffW.toFixed(2)} W (Pakai Aki)`}.`,
        range: 'Siang cerah idealnya garis kuning selalu di atas garis biru.'
      },
      car: {
        title: 'Efisiensi Isi Aki & Detail Voltase',
        desc: 'Melihat seberapa besar listrik matahari yang benar-benar menambah isi aki (sisanya wajar berubah jadi hangat ringan).',
        origin: 'Dihitung dari kenaikan voltase aki dibandingkan total listrik yang masuk dari panel surya.',
        analogy: 'Seperti menuang 10 liter air ke tangki lalu mengecek berapa liter yang benar-benar tersimpan.',
        formula: 'Efisiensi Isi Aki (%) = (Tambahan Isi Aki ÷ Listrik Masuk Panel) × 100%.',
        liveCalc: no12v
          ? 'Menunggu aki 12V aktif dan proses pengisian berjalan.'
          : `Kenaikan voltase ${carDv >= 0 ? '+' : ''}${carDv.toFixed(3)} V (≈ ${carStoredWh.toFixed(2)} Wh) dari ${carPvWh.toFixed(2)} Wh masuk → ${carPct.toFixed(1)}%.`,
        range: 'Bagus: di atas 75% · Sedang: 45% – 75%.'
      },
      tracking: {
        title: 'Ketepatan Arah Panel ke Matahari',
        desc: 'Menunjukkan seberapa lurus posisi panel menghadap arah matahari sekarang.',
        origin: 'Membandingkan posisi matahari berdasarkan jam di alat dengan sudut motor penggerak panel.',
        analogy: 'Seperti mengarahkan telapak tangan lurus ke matahari: saat tegak lurus (100%), semua cahaya tertangkap penuh.',
        formula: 'Makin kecil sudut melesetnya, makin dekat ke 100%.',
        liveCalc: `Sudut meleset ${aoiDeg.toFixed(1)}° → ketepatan tangkap cahaya ${cosEff.toFixed(1)}%.`,
        range: 'Sangat baik: 90% – 100%.'
      },
      ups: {
        title: upsItem.title,
        desc: 'Baterai cadangan 5V khusus untuk otak alat (ESP32 & WiFi) agar tetap menyala meski aki 12V dilepas.',
        origin: upsItem.origin,
        analogy: upsItem.analogy,
        formula: upsItem.formula,
        liveCalc: upsItem.liveCalc,
        range: upsItem.normalRange
      },

      // --- Extra Layman Calculation Tooltips inside #inaPowerCard ---
      shunt_calc: {
        title: 'Arus Tertinggi yang Pernah Ditarik',
        desc: 'Mencatat arus paling besar (mA) yang pernah lewat jalur aki 12V, biasanya muncul sesaat ketika motor mulai bergerak.',
        origin: 'Diukur langsung dari sensor arus jalur aki 12V (INA219 #1).',
        analogy: 'Seperti melihat tarikan listrik tertinggi saat pompa air baru menyala — sebentar saja lalu turun lagi.',
        formula: 'Arus diukur otomatis oleh sensor tiap detik dan nilai tertingginya disimpan.',
        liveCalc: no12v
          ? 'Belum ada arus karena jalur aki 12V sedang mati.'
          : `Arus sekarang ${ma12.toFixed(0)} mA · Arus tertinggi sesi ini: ${peakMa12.toFixed(0)} mA.`,
        range: 'Saat diam: 30 – 100 mA · Saat motor bergerak: 200 – 700 mA.'
      },
      need_full: {
        title: 'Sisa Listrik Sampai Aki Penuh 100%',
        desc: 'Memperkirakan berapa persen dan berapa Wh lagi listrik matahari yang dibutuhkan sampai aki penuh.',
        origin: 'Dihitung dari kekurangan persen aki dikalikan kapasitas aman aki (138.6 Wh).',
        analogy: 'Kalau tangki 138 liter sudah terisi 80%, berarti masih butuh 20% (~28 liter) lagi supaya penuh.',
        formula: 'Kurang (%) = 100% − % Aki Sekarang · Kurang (Wh) = 138.6 Wh × (Kurang % ÷ 100).',
        liveCalc: no12v
          ? 'Menunggu bacaan voltase aki 12V.'
          : `Aki ${soc}% → kurang ${needPct}% lagi (sekitar ${needWh.toFixed(1)} Wh).`,
        range: 'Aki penuh: 0% (~0 Wh).'
      },
      mwh_step: {
        title: 'Listrik per 1 Kali Gerak Motor',
        desc: 'Rata-rata berapa banyak listrik kecil (mWh) yang terpakai setiap kali motor menggeser panel.',
        origin: 'Total pemakaian 12V hari ini dibagi jumlah gerakan motor hari ini.',
        analogy: 'Mirip menghitung berapa tetes bensin yang habis setiap kali setir dibelokkan — makin kecil makin irit.',
        formula: 'Listrik per Gerak = (Total Wh Hari Ini × 1000) ÷ Jumlah Gerakan Motor.',
        liveCalc: moves > 0
          ? `(${loadTodayWh.toFixed(3)} Wh × 1000) ÷ ${moves} gerakan = ${mwhPerMove.toFixed(1)} mWh/gerak.`
          : 'Motor belum bergerak hari ini (0 gerakan).',
        range: 'Hemat: di bawah 15 mWh per gerakan.'
      },
      sun_yield: {
        title: 'Cara Mengubah Watt Jadi Wh Hari Ini',
        desc: 'Menjelaskan mengapa angka daya detik ini (W) bisa menjadi total energi terkumpul hari ini (Wh).',
        origin: pvMeasured
          ? 'ESP32 mencatat daya masuk dari sensor Panel Surya setiap detik lalu menjumlahkannya sejak pagi.'
          : 'ESP32 menjumlahkan perkiraan daya cahaya matahari setiap detik sejak pagi.',
        analogy: 'Watt = kecepatan air keluar dari keran. Wh = total air yang sudah tertampung di ember.',
        formula: 'Total Hari Ini (Wh) = penjumlahan (Watt tiap detik ÷ 3600) sejak jam 00:00.',
        liveCalc: `Detik ini ${pvMeasured ? '' : '~'}${pvW.toFixed(2)} W · Total terkumpul hari ini: ${pvTodayWh.toFixed(2)} Wh.`,
        range: 'Panel 20W saat siang cerah biasanya mengumpulkan 40 – 90 Wh per hari.'
      },
      cum_total: {
        title: 'Total Listrik yang Sudah Lewat & Penurunan Voltase',
        desc: 'Catatan akumulasi total listrik yang melewati jalur 12V, plus seberapa jauh voltase aki turun sesaat ketika motor bergerak.',
        origin: 'Dicatat otomatis oleh ESP32 dari sensor jalur aki 12V.',
        analogy: 'Total mAh/Wh seperti odometer jarak di motor. Penurunan voltase seperti lampu rumah yang sedikit meredup saat mesin cuci mulai berputar.',
        formula: 'Penurunan Voltase = Voltase Tenang − Voltase Terendah saat motor start.',
        liveCalc: `Total lewat: ${totalMah.toFixed(0)} mAh (${totalWh.toFixed(2)} Wh) · Rata-rata ${avgMa12.toFixed(0)} mA · Drop voltase ${sag12Mv.toFixed(0)} mV.`,
        range: 'Drop voltase sehat: di bawah 300 mV.'
      },

      // --- Tab 2 (Energi & Efisiensi) Layman Calculation Tooltips ---
      en_overview: {
        title: 'Ringkasan Energi & Efisiensi Panel',
        desc: 'Membandingkan listrik yang masuk dari Panel Surya melawan seluruh listrik yang dipakai motor penggerak, otak ESP32, dan sensor.',
        origin: `Data rentang "${hLabel}". Panel Surya dari ${enPvOk ? 'sensor Panel Surya (INA219 #2)' : 'perkiraan cahaya matahari'}, motor dari sensor Aki 12V (INA219 #1), dan ESP32 dari baterai cadangan 5V. Riwayat per menit disimpan otomatis di database.`,
        analogy: 'Seperti laporan uang masuk vs uang keluar: langsung kelihatan apakah listrik matahari cukup menanggung semua kebutuhan alat.',
        formula: 'Selisih = Listrik dari Panel − Listrik Dipakai Alat.',
        liveCalc: `Rentang ${hLabel}: Panel ${enPvVal.toFixed(2)} ${enUnit} − Dipakai ${enLoadVal.toFixed(2)} ${enUnit} = ${(enPvVal - enLoadVal) >= 0 ? '+' : ''}${(enPvVal - enLoadVal).toFixed(2)} ${enUnit}.`,
        range: 'Siang cerah yang bagus: listrik masuk jauh di atas pemakaian (≥ 125%).'
      },
      en_horizon: {
        title: 'Pilihan Rentang Waktu (W Sesaat vs Wh Total)',
        desc: 'Pilih "Saat Ini" untuk melihat Watt detik ini (cocok dengan layar Watt Meter biru). Pilih 1 Menit s/d 1 Bulan untuk melihat total Wh terkumpul.',
        origin: 'Data detik ini & 1 menit dari pembacaan langsung alat; data 1 jam s/d 1 bulan otomatis mengambil riwayat yang disimpan di database.',
        analogy: 'Watt (W) seperti kecepatan di speedometer, sedangkan Wh seperti total kilometer yang sudah ditempuh.',
        formula: 'Wh = penjumlahan (Watt × lama waktu dalam jam) selama rentang yang dipilih.',
        liveCalc: `Rentang aktif: "${hLabel}" (${enUnit}) · Panel ${enPvVal.toFixed(2)} ${enUnit} · Dipakai ${enLoadVal.toFixed(2)} ${enUnit}.`,
        range: 'Gunakan "Saat Ini" untuk mencocokkan dengan Watt Meter fisik; gunakan "Hari Ini" untuk total harian.'
      },
      en_verdict: {
        title: 'Status Listrik (Untung / Pas / Pakai Aki)',
        desc: 'Kesimpulan cepat apakah listrik dari panel surya cukup untuk semua alat atau sedang mengambil cadangan dari aki.',
        origin: `Dihitung otomatis dari perbandingan Listrik Panel dibagi Listrik Dipakai pada rentang "${hLabel}".`,
        analogy: 'Hijau (Surplus) = untung & menabung ke aki; Kuning (Seimbang) = pas-pasan; Merah (Defisit) = sedang memakai tabungan aki.',
        formula: 'Di atas 125% = Surplus · 95%–124% = Seimbang · Di bawah 95% = Pakai Aki.',
        liveCalc: `Rasio saat ini ${enRatioPct.toFixed(1)}% (Panel ${enPvVal.toFixed(2)} ${enUnit} vs Dipakai ${enLoadVal.toFixed(2)} ${enUnit}).`,
        range: 'Target siang hari: status Surplus agar aki terisi penuh sebelum malam.'
      },
      en_manual_calc: {
        title: 'Cara Kerja Mode "Coba Hitung"',
        desc: 'Ketik angka Panel, Motor, ESP32, dan Sensor sendiri untuk mencoba skenario cuaca atau beban tanpa mengubah data asli.',
        origin: 'Memakai rumus persis sama dengan Data Live, hanya angkanya dari ketikan Anda.',
        analogy: 'Seperti kalkulator simulasi: cocok untuk mencoba "bagaimana kalau hari mendung atau motor bekerja lebih sering?".',
        formula: 'Persentase = [Panel ÷ (Motor + ESP32 + Sensor)] × 100%.',
        liveCalc: `Klik "Salin dari Data Live" untuk mengisi angka sekarang (Panel ${enPvVal.toFixed(2)}, Dipakai ${enLoadVal.toFixed(2)} ${enUnit}).`,
        range: 'Klik "Data Live" kapan saja untuk kembali ke bacaan alat asli.'
      },
      en_ratio: {
        title: 'Cara Hitung Masuk vs Pakai',
        desc: 'Persentase yang menunjukkan apakah hasil panel surya lebih besar atau lebih kecil daripada listrik yang dipakai alat.',
        origin: `Perbandingan Listrik dari Panel (${enPvOk ? 'sensor Panel Surya' : 'perkiraan cahaya'}) dibagi Listrik Dipakai Alat pada rentang "${hLabel}".`,
        analogy: 'Kalau uang masuk Rp 200 ribu dan pengeluaran Rp 100 ribu, hasilnya 200% (untung, separuhnya ditabung ke aki). Kalau 100% berarti pas impas.',
        formula: 'Masuk vs Pakai (%) = (Listrik dari Panel ÷ Listrik Dipakai Alat) × 100%.',
        liveCalc: `(${enPvVal.toFixed(2)} ${enUnit} ÷ ${Math.max(0.0001, enLoadVal).toFixed(2)} ${enUnit}) × 100% = ${enRatioPct.toFixed(1)}%.`,
        range: 'Surplus: ≥ 125% · Pas: 95% – 124% · Pakai Aki: < 95%.'
      },
      en_pv: {
        title: 'Cara Hitung Listrik dari Panel Surya',
        desc: 'Listrik yang masuk dari panel surya — dalam Watt (W) saat mode "Saat Ini", atau total terkumpul (Wh) untuk rentang lebih panjang.',
        origin: enPvOk
          ? 'Dibaca langsung dari sensor daya di kabel Panel Surya (INA219 #2).'
          : 'Sementara diperkirakan dari terang cahaya matahari di sensor cahaya.',
        analogy: 'Watt (W) itu derasnya air masuk detik ini; Wh itu total air yang sudah terkumpul di ember selama 1 jam atau 1 hari.',
        formula: isInstMode
          ? 'Daya Panel (W) = Volt Panel × Ampere Panel.'
          : 'Total Panel (Wh) = Daya rata-rata (W) × lama waktu (jam).',
        liveCalc: isInstMode
          ? (enPvOk
            ? `${pvBusV.toFixed(2)} V × ${(pvMa / 1000).toFixed(2)} A = ${enPvVal.toFixed(2)} W.`
            : `Perkiraan cahaya saat ini: ~${enPvVal.toFixed(2)} W.`)
          : `Terkumpul pada ${hLabel}: ${enPvVal.toFixed(2)} Wh (rata-rata ${num(rates.perHourWh, 0).toFixed(2)} Wh/jam).`,
        range: 'Siang cerah: 4 – 18 W (atau 4 – 18 Wh per jam).'
      },
      en_load: {
        title: 'Cara Hitung Listrik Dipakai Alat',
        desc: 'Penjumlahan semua listrik yang dipakai motor penggerak, otak ESP32, dan sensor-sensor kecil.',
        origin: 'Motor & penurun tegangan dibaca langsung dari sensor Aki 12V (INA219 #1), ditambah listrik otak ESP32 & sensor dari jalur 5V.',
        analogy: 'Seperti total tagihan listrik rumah: listrik motor + listrik WiFi/ESP32 + listrik sensor kecil.',
        formula: 'Total Dipakai = Motor & Penurun Tegangan + ESP32/WiFi + Sensor.',
        liveCalc: `Motor ${enServoVal.toFixed(2)} + ESP32 ${enEspVal.toFixed(2)} + Sensor ${enSensVal.toFixed(3)} = ${enLoadVal.toFixed(2)} ${enUnit} (${hLabel}).`,
        range: 'Saat diam normal sekitar 1.1 – 2.2 W.'
      },
      en_conv: {
        title: 'Cara Hitung Efisiensi Pemakaian',
        desc: 'Berapa persen listrik yang benar-benar terpakai untuk alat & mengisi aki dibanding yang hilang jadi hangat ringan atau sudut miring.',
        origin: 'Membandingkan listrik yang berguna (dipakai alat + masuk aki) dengan seluruh listrik termasuk susut hangat di kabel/alat.',
        analogy: 'Seperti menuang air lewat corong: kalau 80% masuk ke botol dan 20% menetes di jalan, berarti efisiensinya 80%.',
        formula: 'Efisiensi (%) = Listrik Berguna ÷ (Listrik Berguna + Listrik Hilang) × 100%.',
        liveCalc: `${enUsefulVal.toFixed(2)} ÷ (${enUsefulVal.toFixed(2)} + ${enWasteVal.toFixed(2)}) × 100% = ${enConvPct.toFixed(1)}%.`,
        range: 'Sehat & wajar untuk sistem panel surya: 65% – 85%.'
      },
      en_chart: {
        title: 'Cara Membaca Grafik Aliran Listrik',
        desc: 'Menunjukkan naik-turunnya listrik masuk dari panel, pemakaian alat, isi/pakai aki, dan listrik hilang dari waktu ke waktu.',
        origin: 'Gabungan bacaan sensor langsung dan riwayat yang tersimpan otomatis di database.',
        analogy: 'Seperti grafik pemasukan vs pengeluaran: batang kuning tinggi = listrik matahari besar; batang biru rendah = alat irit.',
        formula: 'Tiap batang grafik menunjukkan angka pada potongan waktu tersebut.',
        liveCalc: `Rentang aktif: ${hLabel} · Panel ${enPvVal.toFixed(2)} ${enUnit} · Dipakai ${enLoadVal.toFixed(2)} ${enUnit}.`,
        range: 'Klik batang grafik untuk mengunci rincian angkanya.'
      },
      en_sim: {
        title: 'Coba Hitung & Perkiraan Harian–Bulanan',
        desc: 'Kalkulator simulasi untuk mencoba skenario cuaca atau beban, sekaligus memperkirakan hasil harian, mingguan, dan bulanan.',
        origin: 'Dihitung dari rata-rata laju listrik saat ini — matahari efektif dihitung 10 jam/hari, sedangkan alat menyala 24 jam/hari.',
        analogy: 'Seperti bekerja 10 jam di siang hari untuk membiayai kebutuhan selama 24 jam penuh.',
        formula: 'Panel/hari = Rata-rata/jam × 10 jam · Dipakai/hari = Rata-rata/jam × 24 jam.',
        liveCalc: `Perkiraan: Panel ~${num(rates.perDayWh, 0).toFixed(1)} Wh/hari vs Dipakai ~${num(rates.loadPerDayWh, 0).toFixed(1)} Wh/hari.`,
        range: 'Jika Panel/hari lebih besar dari Dipakai/hari, alat bisa hidup mandiri.'
      },
      en_rate_hour: {
        title: 'Rata-rata per Jam (Wh/jam)',
        desc: 'Rata-rata listrik masuk dari panel dibanding listrik dipakai alat setiap 1 jam.',
        origin: 'Total energi terkumpul dibagi lama waktu pengukuran.',
        analogy: 'Seperti rata-rata pemasukan & pengeluaran per jam.',
        formula: 'Wh/jam = Total Wh ÷ Lama Jam.',
        liveCalc: `Panel: ${num(rates.perHourWh, 0).toFixed(2)} Wh/jam · Dipakai: ${num(rates.loadPerHourWh, 0).toFixed(2)} Wh/jam.`,
        range: 'Siang cerah idealnya Panel lebih dari 3× pemakaian per jam.'
      },
      en_rate_day: {
        title: 'Perkiraan per Hari (Wh/hari)',
        desc: 'Perkiraan hasil panel dalam 1 hari (10 jam matahari) dibanding pemakaian alat selama 24 jam penuh.',
        origin: 'Matahari bersinar efektif sekitar 10 jam/hari, sementara alat tetap hidup 24 jam penuh.',
        analogy: 'Hasil kerja 10 jam siang harus cukup untuk kebutuhan hidup 24 jam termasuk malam.',
        formula: 'Panel/hari = Rata-rata/jam × 10 jam · Dipakai/hari = Rata-rata/jam × 24 jam.',
        liveCalc: `Panel ~${num(rates.perDayWh, 0).toFixed(1)} Wh/hari − Dipakai ~${num(rates.loadPerDayWh, 0).toFixed(1)} Wh/hari = ${num(rates.netPerDayWh, 0) >= 0 ? '+' : ''}${num(rates.netPerDayWh, 0).toFixed(1)} Wh/hari.`,
        range: 'Agar alat hidup mandiri, sisa harian sebaiknya positif (+).'
      },
      en_rate_week: {
        title: 'Perkiraan per Minggu (Wh/minggu)',
        desc: 'Perkiraan total listrik panel dan pemakaian alat selama 7 hari.',
        origin: 'Dihitung dari perkiraan harian dikali 7 hari (atau riwayat 7 hari jika sudah terkumpul).',
        analogy: 'Mirip perkiraan pengeluaran & pemasukan selama seminggu.',
        formula: 'Mingguan = Perkiraan Harian × 7.',
        liveCalc: `Panel ~${num(rates.perWeekWh, 0).toFixed(1)} Wh/minggu · Dipakai ~${num(rates.loadPerWeekWh, 0).toFixed(1)} Wh/minggu.`,
        range: 'Panel mingguan yang lebih besar dari pemakaian memberi cadangan untuk hari mendung.'
      },
      en_rate_month: {
        title: 'Perkiraan per Bulan (Wh/bulan)',
        desc: 'Perkiraan total listrik panel dan pemakaian alat selama 30 hari.',
        origin: 'Dihitung dari perkiraan harian dikali 30 hari.',
        analogy: 'Seperti perkiraan total tagihan/produksi listrik sebulan (1000 Wh = 1 kWh).',
        formula: 'Bulanan = Perkiraan Harian × 30.',
        liveCalc: `Panel ~${num(rates.perMonthWh, 0).toFixed(0)} Wh/bulan (${(num(rates.perMonthWh, 0) / 1000).toFixed(2)} kWh) · Dipakai ~${num(rates.loadPerMonthWh, 0).toFixed(0)} Wh/bulan.`,
        range: 'Panel 20W normal menghasilkan sekitar 1.200 – 2.500 Wh per bulan.'
      },
      en_ledger: {
        title: 'Rincian Pemakaian & Listrik Terbuang',
        desc: 'Memecah seluruh aliran listrik secara transparan: sisi kiri menunjukkan sumber masuk & siapa yang memakai listrik, sisi kanan menunjukkan bagian yang hilang karena sudut miring atau hangat komponen.',
        origin: 'Gabungan bacaan langsung kedua sensor daya (INA219 #1 & #2) dan perhitungan wajar panas komponen elektronika.',
        analogy: 'Seperti struk belanja lengkap — langsung terlihat setiap Watt mengalir ke mana dan berapa persen porsinya.',
        formula: 'Panjang garis bar menunjukkan porsi tiap baris dibanding angka terbesar pada rentang waktu yang dipilih.',
        liveCalc: `Rentang ${hLabel}: Panel ${enPvVal.toFixed(2)} ${enUnit} · Dipakai alat ${enLoadVal.toFixed(2)} ${enUnit} · Hilang ${enWasteVal.toFixed(2)} ${enUnit} (${wastePctOfPv.toFixed(1)}%).`,
        range: 'Kehilangan total 15–30% (panas charger/regulator + sudut) adalah hal normal pada sistem surya kecil.'
      },
      en_comp_ledger: {
        title: `Aliran Listrik & Pemakaian Alat (${hLabel})`,
        desc: 'Merinci 10 jalur aliran listrik utama: mulai dari listrik masuk Panel Surya, total pemakaian alat (Motor, Siaga 12V, ESP32, Sensor), aliran masuk/keluar Aki 12V, pemakaian Pengatur Cas, hingga tarikan Baterai Cadangan 5V.',
        origin: 'Panel Surya & Motor 12V diukur langsung oleh INA219 #2 dan #1; ESP32 & sensor dihitung dari jalur 5V; Aki (+) / (-) adalah selisih bersihnya.',
        analogy: 'Seperti buku kas pemasukan dan pengeluaran per pos — Anda bisa melihat komponen mana yang paling hemat dan mana yang paling besar tarikan listriknya.',
        formula: 'Total Dipakai Alat = Motor + Siaga 12V + ESP32/WiFi + Sensor. Jika Panel > Total Dipakai, sisanya masuk mengisi Aki 12V (+).',
        liveCalc: `Panel ${enPvVal.toFixed(2)} ${enUnit} → Dipakai Alat ${enLoadVal.toFixed(2)} ${enUnit} (Motor ${enServoVal.toFixed(2)}, ESP ${enEspVal.toFixed(2)}, Sensor ${enSensVal.toFixed(3)}) · Sisa masuk/keluar Aki otomatis terhitung.`,
        range: 'Klik ikon "i" di setiap baris di bawah untuk melihat rumus & angka live masing-masing bagian.'
      },
      en_waste_ledger: {
        title: `Listrik yang Hilang / Hangat (${hLabel})`,
        desc: 'Memecah 5 penyebab listrik tidak 100% sampai ke aki/motor: (1) Sudut panel belum tegak lurus matahari, (2) Hangat penurun tegangan motor 12V→6.5V, (3) Susut kabel & pengatur cas, (4) Hangat alami pengisian aki 12V, dan (5) Hangat penaik tegangan baterai 5V.',
        origin: 'Sudut miring dihitung dari posisi matahari & sensor cahaya; panas komponen dihitung dari efisiensi nyata modul elektronika (85%–96%).',
        analogy: 'Seperti menuang air melewati beberapa corong & selang — sedikit percikan dan hangat komponen tidak bisa 0%, tapi bisa dipantau supaya tetap kecil.',
        formula: 'Total Hilang = Sudut Miring + Hangat Motor (12%) + Pengatur Cas (4% + 0.14W) + Hangat Aki (12%) + Penaik 5V (15%).',
        liveCalc: `Total Hilang (${hLabel}): ${enWasteVal.toFixed(2)} ${enUnit} (~${wastePctOfPv.toFixed(1)}% dari total energi), sedangkan Terpakai Berguna ${enUsefulVal.toFixed(2)} ${enUnit}.`,
        range: 'Wajar jika total hilang 15–30%. Bila "Sudut Panel Miring" besar di siang hari, cek arah sensor cahaya.'
      },
      en_mode_flow: {
        title: 'Tab Grafik: Ringkasan (Aliran Utama)',
        desc: 'Menampilkan 4 batang berdampingan pada setiap potongan waktu agar langsung terlihat perbandingan antara listrik masuk Panel (Kuning), total Dipakai Alat (Biru), aliran Aki masuk/keluar (Hijau/Merah), dan Listrik Hilang (Abu).',
        origin: `Mengambil data ${hLabel} dari sensor langsung & riwayat database.`,
        analogy: 'Seperti melihat ringkasan pemasukan, pengeluaran, tabungan, dan biaya admin dalam satu grafik.',
        formula: 'Batang Hijau = surplus menabung ke aki · Batang Merah = defisit mengambil cadangan aki.',
        liveCalc: `Ringkasan (${hLabel}): Panel ${enPvVal.toFixed(2)} ${enUnit} · Alat ${enLoadVal.toFixed(2)} ${enUnit} · Hilang ${enWasteVal.toFixed(2)} ${enUnit}.`,
        range: 'Arahkan kursor atau klik batang grafik mana saja untuk mengunci dan membaca rincian waktunya.'
      },
      en_mode_components: {
        title: 'Tab Grafik: Per Bagian (Siapa Memakai Listrik)',
        desc: 'Menumpuk pemakaian setiap komponen dalam satu batang berwarna: Biru Tua (Motor Penggerak), Biru Muda (Siaga 12V), Ungu (ESP32 & WiFi), Toska (Sensor), Oranye (Pengatur Cas), dan Abu (Hilang/Hangat).',
        origin: 'Memecah total listrik terpakai menjadi 6 lapis komponen agar langsung terlihat bagian mana yang paling boros.',
        analogy: 'Seperti memotong kue tagihan listrik — langsung kelihatan potongan terbesarnya dipakai motor atau ESP32.',
        formula: 'Tinggi total batang = Motor + Siaga + ESP32 + Sensor + Pengatur Cas + Hilang.',
        liveCalc: `Saat ini (${hLabel}): Motor ${enServoVal.toFixed(2)} · ESP32 ${enEspVal.toFixed(2)} · Sensor ${enSensVal.toFixed(3)} · Total Alat ${enLoadVal.toFixed(2)} ${enUnit}.`,
        range: 'Saat panel diam, lapisan Ungu (ESP32) dan Biru Muda (Siaga) paling dominan; saat bergerak, Biru Tua (Motor) naik sesaat.'
      },
      en_mode_battery: {
        title: 'Tab Grafik: Aki & Panel (Tabungan Listrik)',
        desc: 'Fokus membandingkan pasokan Panel Surya (Kuning) terhadap listrik yang berhasil masuk mengisi Aki 12V (Hijau +), listrik yang diambil dari Aki 12V (Merah −), tarikan Baterai 5V (Ungu), dan pemakaian alat (Biru).',
        origin: 'Menggabungkan data sensor Panel Surya, sensor Aki 12V, dan baterai cadangan 5V dalam satu garis waktu.',
        analogy: 'Seperti memantau mutasi tabungan aki — kapan saldo bertambah (Hijau) dan kapan saldo terpakai (Merah).',
        formula: 'Isi Aki (+) aktif saat Panel > Pemakaian 12V · Pakai Aki (−) aktif saat mendung tebal atau malam hari.',
        liveCalc: `Panel ${enPvVal.toFixed(2)} ${enUnit} · Masuk Aki ${fmtE(curH.battInWh, inst.battInW)} · Keluar Aki ${fmtE(curH.battOutWh, inst.battOutW)} · Baterai 5V ${fmtE(curH.upsOutWh, inst.upsOutW)}.`,
        range: 'Ideal siang hari: batang Kuning & Hijau tinggi, batang Merah 0.'
      },
      en_mode_waste: {
        title: 'Tab Grafik: Listrik Hilang (Susut & Hangat)',
        desc: 'Memecah khusus bagian listrik yang hilang di tiap titik waktu menjadi 5 warna: Kuning (Sudut Panel Miring), Merah (Penurun Tegangan Motor), Oranye (Pengatur Cas & Kabel), Ungu (Hangat Isi Aki), dan Abu (Penaik Tegangan Baterai 5V).',
        origin: 'Membantu menemukan dari mana kehilangan energi terbesar berasal agar efisiensi alat bisa ditingkatkan.',
        analogy: 'Seperti mencari titik kebocoran kecil pada pipa air agar aliran yang sampai ke bak lebih maksimal.',
        formula: 'Total Hilang = Sudut Miring + Penurun Tegangan + Pengatur Cas + Hangat Aki + Baterai 5V.',
        liveCalc: `Total Hilang (${hLabel}): ${enWasteVal.toFixed(2)} ${enUnit} (~${wastePctOfPv.toFixed(1)}% dari total energi).`,
        range: 'Jika warna Kuning (Sudut Miring) tinggi di siang hari, kalibrasi ulang sensor cahaya atau cek mode pelacakan.'
      },
      en_mode_raw: {
        title: 'Tab Grafik: Data Mentah (Angka Asli Sensor)',
        desc: 'Menampilkan tabel 12 kolom angka mentah langsung dari ESP32 tanpa perataan: Waktu, LDR1/2 Raw & mV, Selisih Cahaya, Voltase Aki 12V, Shunt Load (mV), Arus/Daya, Sensor Panel, Tegangan 3.3V, dan Sudut Panel.',
        origin: 'Langsung direkam dari paket telemetri asli ESP32 untuk audit akurasi, pengecekan kabel, dan ekspor CSV laporan.',
        analogy: 'Seperti membuka catatan mentah laboratorium sebelum diolah menjadi grafik.',
        formula: 'Selisih = LDR Timur − LDR Barat · Arus (mA) = Tegangan Shunt (mV) ÷ 0.1 Ohm.',
        liveCalc: `Jalur 3.3V saat ini: ${pwrBaseMv} mV (turun ${pwrSagMv} mV) · Aki ${busV.toFixed(2)} V · Panel ${pvBusV.toFixed(2)} V.`,
        range: 'Gunakan tombol "Unduh CSV Mentah" di kanan atas tabel untuk menyimpan data asli ke Excel.'
      },
      en_raw: {
        title: 'Tabel Data Mentah Sensor',
        desc: 'Angka mentah asli langsung dari ESP32 tanpa dirata-rata, berguna untuk mengecek kondisi kabel, kalibrasi, & membuat laporan Excel (CSV).',
        origin: 'Langsung dari bacaan sensor cahaya, kedua sensor daya, dan tegangan jalur 3.3V ESP32.',
        analogy: 'Seperti melihat angka asli timbangan sebelum dibulatkan.',
        formula: 'Selisih Cahaya = Sensor Timur − Sensor Barat.',
        liveCalc: `Jalur 3.3V saat ini: ${pwrBaseMv} mV · Penurunan: ${pwrSagMv} mV.`,
        range: 'Normal: jalur 3.3V sekitar 3300 mV dengan penurunan di bawah 40 mV.'
      },

      // --- Tab 2 Dynamic Ledger Row Layman Tooltips ---
      en_item_pv: {
        title: 'Listrik Masuk Panel Surya',
        desc: 'Total listrik yang mengalir masuk dari panel surya ke alat.',
        origin: enPvOk ? 'Dibaca langsung dari sensor Panel Surya (INA219 #2).' : 'Diperkirakan dari terang cahaya matahari.',
        analogy: 'Pemasukan utama seluruh alat — makin terik & lurus arah panel, makin besar.',
        formula: 'Daya (W) = Volt Panel × Ampere Panel.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.pvWh, inst.pvW)} (saat ini ${num(inst.pvW, 0).toFixed(2)} W).`,
        range: 'Siang cerah: 5 – 18 W · Malam: 0 W.'
      },
      en_item_load: {
        title: 'Total Pemakaian Semua Alat',
        desc: 'Gabungan semua listrik agar alat bisa bergerak mengikuti matahari dan tetap online.',
        origin: 'Penjumlahan jalur Aki 12V (motor) dan jalur 5V (ESP32 & sensor).',
        analogy: 'Total seluruh biaya listrik rutin alat.',
        formula: 'Total Alat = Motor + Siaga Penurun Tegangan + ESP32/WiFi + Sensor.',
        liveCalc: `Rentang ${hLabel}: ${enLoadVal.toFixed(2)} ${enUnit} (saat ini ${num(inst.trackerTotalW, 0).toFixed(2)} W).`,
        range: 'Diam normal: 0.9 – 2.2 W.'
      },
      en_item_servo: {
        title: 'Motor Penggerak Panel',
        desc: 'Listrik tambahan saat motor memutar panel mengikuti arah matahari.',
        origin: 'Diukur dari kenaikan arus di sensor Aki 12V saat motor bergerak.',
        analogy: 'Seperti tenaga kaki saat melangkah — hanya terpakai saat panel bergeser.',
        formula: 'Listrik Gerak = Total Jalur 12V dikurangi listrik siaga saat diam.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.servoWh, inst.servoW)} (saat ini ${num(inst.servoW, 0).toFixed(2)} W).`,
        range: 'Diam: ~0 W · Bergerak: 1.5 – 6 W sesaat.'
      },
      en_item_idle: {
        title: 'Siaga Penurun Tegangan & Motor',
        desc: 'Listrik kecil yang tetap mengalir saat motor diam menunggu pergerakan berikutnya.',
        origin: 'Arus siaga kecil (~45 mA) pada jalur 12V.',
        analogy: 'Seperti mesin kendaraan yang menyala pelan di lampu merah agar siap jalan seketika.',
        formula: 'Sekitar 45 mA × voltase aki saat motor diam.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.idle12vWh, inst.idle12vW)} (saat ini ${num(inst.idle12vW, 0).toFixed(2)} W).`,
        range: 'Normal: ~0.4 – 0.6 W.'
      },
      en_item_esp: {
        title: 'Otak Alat (ESP32 & WiFi)',
        desc: 'Listrik untuk menjalankan otak alat ESP32, membaca sensor, dan mengirim data ke dashboard.',
        origin: `Dihitung dari baterai cadangan 5V (rata-rata ~${upsMa} mA).`,
        analogy: 'Seperti pemakaian listrik sebuah router WiFi mini yang menyala terus.',
        formula: `Daya ESP32 = (${upsMa} mA × 5 V ÷ 1000) dikurangi daya kecil sensor.`,
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.esp32Wh, inst.esp32W)} (saat ini ${num(inst.esp32W, 0).toFixed(2)} W).`,
        range: 'Normal: ~0.65 – 0.85 W.'
      },
      en_item_sensor: {
        title: 'Sensor Cahaya, Jam & Daya',
        desc: 'Pemakaian listrik sangat kecil untuk semua sensor (cahaya, jam, dan pengukur daya).',
        origin: 'Kebutuhan listrik sangat kecil sesuai spesifikasi masing-masing sensor.',
        analogy: 'Sangat irit — jauh lebih kecil dari lampu indikator kecil.',
        formula: 'Total semua sensor sekitar 0.04 W.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.sensorsWh, inst.sensorsW)} (saat ini ${num(inst.sensorsW, 0).toFixed(3)} W).`,
        range: 'Normal: ~0.04 W (hampir tidak terasa).'
      },
      en_item_batt_in: {
        title: 'Mengalir Mengisi Aki 12V (+)',
        desc: 'Kelebihan listrik panel surya yang masuk menabung ke aki 12V setelah dipakai alat.',
        origin: 'Sisa listrik panel setelah dikurangi pemakaian alat (sekitar 88% tersimpan bersih di aki).',
        analogy: 'Uang sisa yang berhasil masuk ke celengan aki.',
        formula: 'Masuk Aki = Listrik Panel dikurangi pemakaian alat 12V.',
        liveCalc: `Rentang ${hLabel}: Tersimpan bersih ${fmtE(curH.battInWh, inst.battInW)} (saat ini ${num(inst.battInW, 0).toFixed(2)} W).`,
        range: 'Aktif saat siang cerah ketika listrik panel melebihi pemakaian.'
      },
      en_item_batt_out: {
        title: 'Keluar dari Aki 12V (-)',
        desc: 'Cadangan listrik yang diambil dari aki 12V saat mendung tebal atau malam hari.',
        origin: 'Aktif otomatis ketika listrik panel lebih kecil dari pemakaian alat.',
        analogy: 'Mengambil sedikit tabungan dari celengan aki saat tidak ada matahari.',
        formula: 'Keluar Aki = Pemakaian 12V dikurangi listrik masuk panel.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.battOutWh, inst.battOutW)} (saat ini ${num(inst.battOutW, 0).toFixed(2)} W).`,
        range: 'Siang cerah: 0 W · Malam hari: sekitar 0.5 – 1.2 W.'
      },
      en_item_scc: {
        title: 'Dipakai Kontroler Cas & Kabel',
        desc: 'Listrik kecil untuk menyalakan pengatur cas aki (SCC) ditambah susut alami kabel.',
        origin: 'Sekitar 4% dari listrik panel ditambah 0.14 W untuk layar & sirkuit pengatur cas.',
        analogy: 'Seperti biaya admin ringan supaya aki terisi aman dan tidak kelebihan cas.',
        formula: 'Susut Pengatur Cas = (4% × Listrik Panel) + 0.14 W.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.lossSccWh, inst.lossSccW)} (saat ini ${num(inst.lossSccW, 0).toFixed(2)} W).`,
        range: 'Normal: 0.15 – 0.9 W.'
      },
      en_item_ups: {
        title: 'Dari Baterai Cadangan 5V',
        desc: 'Total tarikan dari baterai cadangan 5V (2 baterai 18650) untuk menyalakan ESP32 dan sensor.',
        origin: 'Pemakaian ESP32 & sensor ditambah sedikit hangat penaik tegangan 3.7V ke 5V.',
        analogy: 'Total tenaga keluar dari powerbank 5V khusus otak alat.',
        formula: 'Tarikan Baterai 5V = Pemakaian 5V ÷ 85%.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.upsOutWh, inst.upsOutW)} (saat ini ${num(inst.upsOutW, 0).toFixed(2)} W).`,
        range: 'Normal stabil: ~0.85 W.'
      },
      en_waste_aoi: {
        title: 'Hilang Karena Sudut Panel Miring',
        desc: 'Cahaya matahari yang terlewat karena posisi panel belum tepat lurus ke arah matahari.',
        origin: 'Dihitung dari seberapa besar sudut meleset posisi panel terhadap posisi matahari.',
        analogy: 'Seperti ember penampung hujan yang agak miring — sebagian air jatuh ke samping.',
        formula: 'Makin lurus panel ke matahari (100%), bagian hilang ini makin mendekati 0.',
        liveCalc: `Ketepatan arah ${cosEff.toFixed(0)}% → hilang ${fmtE(curH.lossAoiWh, inst.lossAoiW)} pada ${hLabel}.`,
        range: 'Saat arah panel tepat, kehilangan ini sangat kecil (< 4%).'
      },
      en_waste_buck: {
        title: 'Hangat Penurun Tegangan Motor (12V ke 6.5V)',
        desc: 'Hangat wajar saat alat menurunkan voltase aki 12V menjadi ~6.5V agar aman untuk motor.',
        origin: 'Sekitar 12% dari listrik jalur 12V berubah menjadi hangat ringan.',
        analogy: 'Seperti charger HP yang agak hangat saat dipakai — hal normal.',
        formula: 'Hangat Penurun Tegangan = Pemakaian 12V × 12%.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.lossBuckWh, inst.lossBuckW)} (saat ini ${num(inst.lossBuckW, 0).toFixed(2)} W).`,
        range: 'Normal: sekitar 10–15% dari pemakaian 12V.'
      },
      en_waste_scc: {
        title: 'Susut Pengatur Cas & Kabel Panel',
        desc: 'Sedikit listrik yang hilang di kabel panel surya dan sirkuit pengatur cas aki.',
        origin: 'Sekitar 4% dari listrik panel ditambah 0.14 W daya hidup pengatur cas.',
        analogy: 'Seperti sedikit gesekan air di dalam selang.',
        formula: 'Susut Kabel & Pengatur Cas = (Listrik Panel × 4%) + 0.14 W.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.lossSccWh, inst.lossSccW)} (saat ini ${num(inst.lossSccW, 0).toFixed(2)} W).`,
        range: 'Normal: 4–6% dari listrik panel surya.'
      },
      en_waste_batt: {
        title: 'Hangat Saat Mengisi Aki 12V',
        desc: 'Energi yang berubah jadi hangat ringan di dalam aki ketika sedang diisi listrik.',
        origin: 'Sekitar 12% dari listrik yang masuk ke aki berubah menjadi hangat alami.',
        analogy: 'Seperti baterai HP yang sedikit hangat saat dicas — sifat alami semua baterai.',
        formula: 'Hangat Isi Aki = Listrik Masuk Aki × 12%.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.lossBattWh, inst.lossBattW)} (saat ini ${num(inst.lossBattW, 0).toFixed(2)} W).`,
        range: 'Normal: sekitar 10–15% dari listrik yang masuk mengisi aki.'
      },
      en_waste_ups: {
        title: 'Hangat Penaik Tegangan Baterai 5V',
        desc: 'Hangat wajar saat menaikkan listrik baterai cadangan (3.7V) menjadi 5V untuk ESP32.',
        origin: 'Sekitar 15% dari tarikan baterai cadangan 5V berubah menjadi hangat.',
        analogy: 'Sama seperti powerbank HP yang hangat ringan saat dipakai.',
        formula: 'Hangat Baterai 5V = Tarikan Baterai 5V × 15%.',
        liveCalc: `Rentang ${hLabel}: ${fmtE(curH.lossUpsWh, inst.lossUpsW)} (saat ini ${num(inst.lossUpsW, 0).toFixed(3)} W).`,
        range: 'Normal: sekitar 0.12 – 0.16 W.'
      }
    };

    return {
      previewBadge,
      items,
      byKey
    };
  }

  /**
   * Format live telemetry into a 2x2 blue-LCD Watt Meter Aktual readout
   * matching the physical 0-60V/100A DC Watt Meter (A | V on top, Data Queue | W on bottom).
   * Bottom-left Data Queue cycles like the real hardware: Wh, Ah, Ap (Peak A), Vm (Min V), Wp (Peak W).
   * channel: 'pv' (Panel Surya / INA219 #2) | 'load' (Beban Aki 12V / INA219 #1)
   */
  function computeWattMeterReadout(status, channel) {
    const ch = channel === 'load' ? 'load' : 'pv';
    const d = (status && typeof status === 'object') ? status : {};
    const pv = (d.pv && typeof d.pv === 'object') ? d.pv : {};
    const ina = (d.ina && typeof d.ina === 'object') ? d.ina : {};

    function buildQueue(measured, isApprox, whVal, ahVal, peakAVal, minVVal, peakWVal) {
      const pfx = (!measured && isApprox) ? '~' : '';
      const whText = measured ? `${whVal.toFixed(1)}Wh` : (isApprox ? `~${whVal.toFixed(1)}Wh` : '0.0Wh');
      const ahText = measured ? `${ahVal.toFixed(3)}Ah` : (isApprox ? `~${ahVal.toFixed(3)}Ah` : '0.000Ah');
      const apText = measured ? `${peakAVal.toFixed(2)}Ap` : (isApprox ? '--Ap' : '0.00Ap');
      const vmText = measured ? `${minVVal.toFixed(2)}Vm` : (isApprox ? '--Vm' : '0.00Vm');
      const wpText = measured ? `${peakWVal.toFixed(1)}Wp` : `${pfx}${peakWVal.toFixed(1)}Wp`;
      return {
        wh: { key: 'wh', code: 'Wh', text: whText, label: 'Energi Sesi (Wh)' },
        ah: { key: 'ah', code: 'Ah', text: ahText, label: 'Arus × Durasi (Ah)' },
        ap: { key: 'ap', code: 'Ap', text: apText, label: 'Arus Puncak (Ap)' },
        vm: { key: 'vm', code: 'Vm', text: vmText, label: 'Tegangan Min (Vm)' },
        wp: { key: 'wp', code: 'Wp', text: wpText, label: 'Daya Puncak (Wp)' }
      };
    }

    if (ch === 'load') {
      const busV = Math.max(0, num(ina.busV, 0));
      const ok = !!ina.ok && ina.st !== 'NO_12V' && busV >= 5.0;
      const amps = ok ? Math.max(0, num(ina.ma, 0) / 1000) : 0;
      const volts = ok ? busV : 0;
      const watts = ok ? Math.max(0, num(ina.w, volts * amps)) : 0;
      const wh = ok ? Math.max(0, num(ina.tWh, num(ina.wh, 0))) : 0;
      const rawMah = Math.max(0, num(ina.tMah, num(ina.mah, 0)));
      const ah = ok ? (rawMah > 0 ? rawMah / 1000 : (volts > 0.1 ? wh / volts : 0)) : 0;
      const peakA = ok ? Math.max(amps, num(ina.peakMa, 0) / 1000) : 0;
      const peakW = ok ? Math.max(watts, num(ina.peakW, 0)) : 0;
      const rawMinV = num(ina.minV, 0);
      const minV = ok ? (rawMinV >= 1 ? Math.min(rawMinV, volts) : volts) : 0;
      const queue = buildQueue(ok, false, wh, ah, peakA, minV, peakW);
      return {
        channel: 'load',
        channelLabel: 'Beban Aki 12V',
        measured: ok,
        statusText: ok ? 'Sensor Aki 12V Aktif' : 'Menunggu Aki 12V',
        amps,
        volts,
        wh,
        ah,
        peakA,
        minV,
        peakW,
        watts,
        ampsText: ok ? `${amps.toFixed(2)}A` : '0.00A',
        voltsText: ok ? `${volts.toFixed(2)}V` : '0.00V',
        whText: queue.wh.text,
        ahText: queue.ah.text,
        apText: queue.ap.text,
        vmText: queue.vm.text,
        wpText: queue.wp.text,
        wattsText: ok ? `${watts.toFixed(1)}W` : '0.0W',
        queue,
        peakText: ok
          ? `Puncak: ${peakA.toFixed(2)}Ap · ${peakW.toFixed(1)}Wp · Min ${minV.toFixed(2)}Vm`
          : 'Aki 12V belum terbaca'
      };
    }

    // Default channel: 'pv' (Panel Surya — matches the physical blue Watt Meter on the PV line)
    const pvOk = !!pv.ok;
    const busV = pvOk ? Math.max(0, num(pv.busV, 0)) : 0;
    const amps = pvOk ? Math.max(0, num(pv.ma, 0) / 1000) : 0;
    const watts = Math.max(0, pvOk ? num(pv.w, busV * amps) : num(pv.w ?? ina.sunW, 0));
    const wh = Math.max(0, pvOk ? num(pv.tWh, num(pv.wh, 0)) : num(pv.tWh ?? ina.sunWh, 0));
    const rawPvMah = Math.max(0, num(pv.tMah, num(pv.mah, 0)));
    const ah = pvOk ? (rawPvMah > 0 ? rawPvMah / 1000 : (busV > 0.1 ? wh / busV : 0)) : (wh > 0 ? wh / 17.0 : 0);
    const peakA = pvOk ? Math.max(amps, num(pv.peakMa, 0) / 1000) : 0;
    const peakW = pvOk ? Math.max(watts, num(pv.peakW, watts)) : watts;
    const rawMinV = num(pv.minV, 0);
    const minV = pvOk ? (rawMinV >= 1 ? Math.min(rawMinV, busV) : busV) : 0;
    const queue = buildQueue(pvOk, true, wh, ah, peakA, minV, peakW);

    return {
      channel: 'pv',
      channelLabel: 'Panel Surya',
      measured: pvOk,
      statusText: pvOk ? 'Sensor Panel Surya Aktif' : 'Perkiraan Cahaya',
      amps,
      volts: busV,
      wh,
      ah,
      peakA,
      minV,
      peakW,
      watts,
      ampsText: pvOk ? `${amps.toFixed(2)}A` : '--A',
      voltsText: pvOk ? `${busV.toFixed(2)}V` : '--V',
      whText: queue.wh.text,
      ahText: queue.ah.text,
      apText: queue.ap.text,
      vmText: queue.vm.text,
      wpText: queue.wp.text,
      wattsText: pvOk ? `${watts.toFixed(1)}W` : `~${watts.toFixed(1)}W`,
      queue,
      peakText: pvOk
        ? `Puncak: ${peakA.toFixed(2)}Ap · ${peakW.toFixed(1)}Wp · Min ${minV.toFixed(2)}Vm`
        : 'Menunggu bacaan sensor panel surya'
    };
  }

  /**
   * Build 4 plain-Indonesian explanation cards for Tab 2 ("Cara Hitung Sederhana").
   * No alien math symbols, no "Hal Penting", and no "Tanya-Jawab Dosen".
   */
  function buildSimpleEnergyGuide(status, energyCtx) {
    const d = (status && typeof status === 'object') ? status : {};
    const ina = (d.ina && typeof d.ina === 'object') ? d.ina : {};
    const pv = (d.pv && typeof d.pv === 'object') ? d.pv : {};
    const light = (d.light && typeof d.light === 'object') ? d.light : {};

    const eCtx = (energyCtx && typeof energyCtx === 'object') ? energyCtx : {};
    const inst = eCtx.inst || computeInstantPowerFlows(d);
    const curH = eCtx.curH || makeEmptyEnergyAcc();
    const hLabel = eCtx.horizonLabel || 'Saat Ini';
    const isInstMode = !!eCtx.isInstant;
    const pvOk = (typeof eCtx.pvOk === 'boolean') ? eCtx.pvOk : !!pv.ok;

    const busV = Math.max(0, num(ina.busV, 0));
    const ma12 = Math.max(0, num(ina.ma, 0));
    const load12W = Math.max(0, num(ina.w, (busV * ma12) / 1000));
    const pvBusV = Math.max(0, num(pv.busV, 0));
    const pvMa = Math.max(0, num(pv.ma, 0));
    const pvLiveW = Math.max(0, num(inst.pvW, 0));
    const lux = Math.max(0, num(light.lux, 0));

    const unit = isInstMode ? 'W' : 'Wh';
    const pvVal = isInstMode ? pvLiveW : num(curH.pvWh, 0);
    const servoVal = isInstMode ? (num(inst.servoW, 0) + num(inst.idle12vW, 0)) : (num(curH.servoWh, 0) + num(curH.idle12vWh, 0));
    const espVal = isInstMode ? num(inst.esp32W, 0) : num(curH.esp32Wh, 0);
    const sensVal = isInstMode ? num(inst.sensorsW, 0) : num(curH.sensorsWh, 0);
    const loadVal = isInstMode
      ? num(inst.trackerTotalW, 0)
      : (num(curH.servoWh, 0) + num(curH.idle12vWh, 0) + num(curH.esp32Wh, 0) + num(curH.sensorsWh, 0));
    const wasteVal = isInstMode ? num(inst.wasteW, 0) : num(curH.wasteWh, 0);
    const usefulVal = isInstMode
      ? num(inst.usefulW, 0)
      : (loadVal + num(curH.battInWh, 0));
    const ratioPct = loadVal > 0.0001 ? Math.min(999.9, (pvVal / loadVal) * 100) : (pvVal > 0 ? 100 : 0);
    const convDenom = usefulVal + wasteVal;
    const convPct = convDenom > 0.0001 ? Math.min(100, (usefulVal / convDenom) * 100) : 0;
    const netVal = pvVal - loadVal;

    const cards = [
      {
        key: 'pv_wh',
        title: '1. Listrik dari Panel — Bedanya W dan Wh',
        sourceTag: pvOk ? 'Sensor Panel Aktif' : 'Perkiraan Cahaya',
        sourceKind: pvOk ? 'measured' : 'estimated',
        origin: pvOk
          ? 'Dibaca langsung dari sensor daya di kabel Panel Surya (sama seperti tampilan Watt Meter biru fisik).'
          : 'Sementara diperkirakan dari terang cahaya matahari di sensor cahaya karena sensor panel belum mengirim angka.',
        analogy: 'Watt (W) itu seperti kecepatan keran air detik ini. Watt-jam (Wh) itu total air yang sudah terkumpul di ember. Kalau panel menghasilkan 3.6 W terus selama 1 jam, terkumpul 3.6 Wh.',
        formula: 'Daya (W) = Volt × Ampere · Total Energi (Wh) = Daya rata-rata (W) × lama waktu (jam).',
        liveCalc: pvOk
          ? `Saat ini: ${pvBusV.toFixed(2)} V × ${(pvMa / 1000).toFixed(2)} A = ${pvLiveW.toFixed(2)} W · Pada rentang ${hLabel}: ${pvVal.toFixed(2)} ${unit}.`
          : `Cahaya ${lux.toFixed(0)} lux → perkiraan ${pvLiveW.toFixed(2)} W · Pada rentang ${hLabel}: ${pvVal.toFixed(2)} ${unit}.`,
        normalRange: 'Pilih "Saat Ini" untuk angka Watt yang persis sejalan dengan Watt Meter fisik.'
      },
      {
        key: 'masuk_vs_pakai',
        title: '2. Masuk vs Pakai (Untung atau Tekor?)',
        sourceTag: ratioPct >= 125 ? 'Untung' : (ratioPct >= 95 ? 'Pas-pasan' : 'Pakai Aki'),
        sourceKind: ratioPct >= 125 ? 'measured' : (ratioPct >= 95 ? 'estimated' : 'offline'),
        origin: `Membandingkan listrik yang masuk dari Panel Surya melawan seluruh listrik yang dipakai alat pada rentang "${hLabel}".`,
        analogy: 'Sama seperti uang masuk dibagi uang keluar. Di atas 100% berarti untung (sisanya ditabung ke aki 12V). Di bawah 100% berarti sedang mengambil cadangan dari aki.',
        formula: 'Persentase = (Listrik dari Panel ÷ Listrik Dipakai Alat) × 100%.',
        liveCalc: `${pvVal.toFixed(2)} ${unit} ÷ ${Math.max(0.01, loadVal).toFixed(2)} ${unit} = ${ratioPct.toFixed(1)}% · Selisih: ${netVal >= 0 ? '+' : ''}${netVal.toFixed(2)} ${unit}.`,
        normalRange: 'Siang cerah yang bagus biasanya di atas 125% supaya aki ikut terisi untuk malam.'
      },
      {
        key: 'total_pakai',
        title: '3. Listrik Dipakai Alat (Semua Komponen)',
        sourceTag: busV >= 5 ? 'Sensor Aki + ESP32' : 'Aki 12V Off',
        sourceKind: busV >= 5 ? 'measured' : 'offline',
        origin: 'Gabungan pemakaian motor penggerak panel (dibaca sensor jalur aki 12V) ditambah listrik untuk otak alat ESP32 & sensor (dari baterai cadangan 5V).',
        analogy: 'Seperti total tagihan listrik rumah: listrik motor penggerak + listrik otak WiFi (ESP32) + sensor-sensor kecil.',
        formula: 'Total Dipakai = Motor Servo + Siaga Penurun Tegangan + ESP32/WiFi + Sensor.',
        liveCalc: `Servo & siaga ${servoVal.toFixed(2)} + ESP32 ${espVal.toFixed(2)} + Sensor ${sensVal.toFixed(2)} = ${loadVal.toFixed(2)} ${unit} (jalur 12V live: ${load12W.toFixed(2)} W).`,
        normalRange: 'Saat panel diam, pemakaian normal sekitar 1.1 – 1.8 W saja.'
      },
      {
        key: 'efisiensi_pakai',
        title: '4. Efisiensi Pemakaian & Penyimpanan Data',
        sourceTag: `Efisiensi ${convPct.toFixed(0)}%`,
        sourceKind: convPct >= 65 ? 'measured' : 'estimated',
        origin: 'Membandingkan listrik yang benar-benar terpakai (untuk alat + masuk ke aki) melawan listrik yang hilang jadi hangat ringan di alat/kabel dan sudut panel yang agak miring.',
        analogy: 'Seperti menuang air lewat corong: kalau 80% masuk botol dan 20% menetes di jalan, efisiensinya 80%. Catatan angka per menit disimpan otomatis ke database (Cloud 30 hari / Lokal).',
        formula: 'Efisiensi (%) = Listrik Berguna ÷ (Listrik Berguna + Listrik Hilang) × 100%.',
        liveCalc: `Berguna ${usefulVal.toFixed(2)} ${unit}, hilang ${wasteVal.toFixed(2)} ${unit} → Efisiensi ${convPct.toFixed(1)}%.`,
        normalRange: 'Untuk alat tenaga surya dengan aki, 65% – 85% sudah sangat wajar dan sehat.'
      }
    ];

    return {
      previewBadge: '4 Penjelasan Singkat · Bahasa Sehari-hari',
      horizonLabel: hLabel,
      pvOk,
      cards
    };
  }

  /**
   * Single Source of Truth reconciliation between Tab 1 (12V motor rail)
   * and Tab 2 (total system load including ESP32 + sensors on 5V rail).
   */
  function computeReconciledLoadSummary(src) {
    const flows = computeInstantPowerFlows(src);
    const load12vW = Math.round(flows.load12vW * 100) / 100;
    const espAndSensorW = Math.round((flows.esp32W + flows.sensorsW) * 100) / 100;
    const totalTrackerW = Math.round(flows.trackerTotalW * 100) / 100;
    const pvW = Math.round(flows.pvW * 100) / 100;
    return {
      pvW,
      load12vW,
      espAndSensorW,
      totalTrackerW,
      diff12vW: Math.round((pvW - load12vW) * 100) / 100,
      diffTotalW: Math.round((pvW - totalTrackerW) * 100) / 100,
      tab1Subtext: `Total semua alat (+ESP32): ${totalTrackerW.toFixed(2)} W`
    };
  }

  /**
   * Single Source of Truth for 5V ESP32 Backup Battery (2x18650 UPS) metrics:
   * charge/discharge state, today usage, charge duration, and hourly/daily/weekly projections.
   */
  function computeUpsMetrics(upsObj) {
    const u = (upsObj && typeof upsObj === 'object') ? upsObj : {};
    const hw = !!(u.hw || u.est === false);
    const pct = Math.max(0, Math.min(100, Math.round(num(u.pct, 100))));
    const batV = Math.max(0, num(u.batV, 0));
    const vinV = Math.max(0, num(u.vinV, 0));
    const chg = !!u.chg;
    const ma = Math.max(0, Math.round(num(u.ma, 145)));
    const capMah = Math.max(100, Math.round(num(u.capMah, 4400)));
    const usedMah = Math.max(0, Math.round(num(u.usedMah, Math.round(((100 - pct) / 100) * capMah))));
    const capWh = Number(((capMah * 3.7) / 1000).toFixed(2));
    const needPct = Math.max(0, Math.min(100, Math.round(num(u.needPct, 100 - pct))));
    const needWh = Number(((needPct / 100) * capWh).toFixed(2));
    const useW = Number(Math.max(0.05, num(u.useW, ((ma * 5.0) / 1000) / 0.85)).toFixed(2));
    const chgW = chg && pct < 100 ? Number(Math.max(0.5, num(u.chgW, 2.5)).toFixed(2)) : 0;
    const remH = Number(Math.max(0, num(u.remH, ((Math.max(0, capMah - usedMah) / Math.max(1, ma)) * 0.63))).toFixed(1));
    const estChgRemH = needWh > 0 ? Number((needWh / (Math.max(1.0, chgW || 2.5) * 0.85)).toFixed(1)) : 0;
    const todayUsedMah = Number(Math.max(0, num(u.todayUsedMah, usedMah)).toFixed(1));
    const todayUsedWh = Number(Math.max(0, num(u.todayUsedWh, (todayUsedMah * 3.7) / 1000)).toFixed(2));
    const todayChgWh = Number(Math.max(0, num(u.todayChgWh, 0)).toFixed(2));
    const chgMin = Number(Math.max(0, num(u.chgMin, 0)).toFixed(1));
    const usePerHourWh = useW;
    const usePerDayWh = Number((useW * 24).toFixed(1));
    const usePerWeekWh = Number((useW * 168).toFixed(1));
    const chgNeedPerDayWh = Number((usePerDayWh / 0.85).toFixed(1));
    const chgNeedPerWeekWh = Number((usePerWeekWh / 0.85).toFixed(1));

    let mode = 'DISCHARGING';
    let modeLabel = 'Dipakai (Discharge)';
    let pillLabel = 'Dipakai';
    let pillCls = pct < 25 ? 'st-err' : (pct < 50 ? 'st-warn' : 'st-neutral');
    if (chg && pct >= 100) {
      mode = 'FULL_USB';
      modeLabel = 'Penuh · USB Siaga';
      pillLabel = 'Penuh (USB)';
      pillCls = 'st-ok';
    } else if (chg) {
      mode = 'CHARGING';
      modeLabel = 'Sedang Cas (Charge)';
      pillLabel = 'Sedang Cas';
      pillCls = 'st-ok';
    }

    return {
      hw,
      pct,
      batV,
      vinV,
      chg,
      ma,
      capMah,
      usedMah,
      capWh,
      needPct,
      needWh,
      useW,
      chgW,
      remH,
      estChgRemH,
      todayUsedMah,
      todayUsedWh,
      todayChgWh,
      chgMin,
      lastFull: (u.lastFull && String(u.lastFull).trim()) ? String(u.lastFull) : '--',
      lastChg: (u.lastChg && String(u.lastChg).trim()) ? String(u.lastChg) : '--',
      usePerHourWh,
      usePerDayWh,
      usePerWeekWh,
      chgNeedPerDayWh,
      chgNeedPerWeekWh,
      mode,
      modeLabel,
      pillLabel,
      pillCls
    };
  }

  /**
   * Stabilized 12V VRLA (INCOE SA-20) battery estimation that uses a continuous cliff-free
   * OCV envelope across SCC LOAD+ drops, smooths transient cloud/servo polarization swings,
   * and rate-limits SoC steps (+-1% per >=5s with voltage hysteresis) so readings never bounce.
   */
  function computeStableBatteryView(status, prevState, nowMsOpt) {
    const d = (status && typeof status === 'object') ? status : {};
    const ina = (d.ina && typeof d.ina === 'object') ? d.ina : {};
    const pv = (d.pv && typeof d.pv === 'object') ? d.pv : {};
    const rawBusV = Math.max(0, num(ina.busV, 0));
    const loadMa = num(ina.ma, 0);
    const no12v = !ina.ok || ina.st === 'NO_12V' || rawBusV < 5.0;
    if (no12v) {
      return {
        no12v: true,
        effectiveV: 0,
        rawBusV: Math.round(rawBusV * 100) / 100,
        soc: null,
        needPct: null,
        needWh: null,
        estRunH: 0,
        state: 'NO_12V',
        isCharging: false,
        sccLoadDropV: 0,
        sccDropSuspected: false,
        nextState: null
      };
    }

    const pvBusV = Math.max(0, num(pv.busV, 0));
    const pvMa = Math.max(0, num(pv.ma, 0));
    const pvOk = !!(pv.ok && pvBusV >= 12.0);
    const sccLoadDropV = (pvOk && pvBusV <= 15.0) ? Math.max(0, pvBusV - rawBusV) : 0;
    const sccDropSuspected = (typeof ina.sccDrop === 'boolean')
      ? ina.sccDrop
      : (pvOk && pvBusV <= 15.0 && sccLoadDropV >= 0.30 && Math.abs(loadMa) < 150);

    const fwEffV = num(ina.effV, 0);
    let vocInst;
    if (fwEffV >= 5.0 && fwEffV <= 15.0) {
      vocInst = fwEffV;
    } else {
      const irComp = (Math.abs(loadMa) / 1000) * 0.15;
      const rawPvPol = (pvOk && pvMa >= 50) ? Math.min(0.32, (pvMa / 1000) * 0.40) : 0;
      const netPvPol = Math.max(0, rawPvPol - sccLoadDropV);
      const vocFromLoad = rawBusV + irComp - netPvPol;
      vocInst = vocFromLoad;
      if (pvOk && pvBusV <= 15.0 && pvMa >= 20 && Math.abs(loadMa) < 150) {
        const vocFromPv = pvBusV - Math.min(0.45, 0.14 + (pvMa / 1000) * 0.45);
        if (vocFromPv > vocInst) vocInst = vocFromPv;
      }
    }

    const nowMs = Number.isFinite(Number(nowMsOpt)) ? Number(nowMsOpt) : Date.now();
    const hasPrev = !!(prevState && Number.isFinite(prevState.emaV) && prevState.emaV >= 5.0);
    let emaV;
    if (!hasPrev) {
      emaV = vocInst;
    } else if (fwEffV >= 5.0 && fwEffV <= 15.0) {
      emaV = prevState.emaV * 0.65 + vocInst * 0.35;
    } else if (Math.abs(vocInst - prevState.emaV) <= 0.04) {
      emaV = prevState.emaV * 0.97 + vocInst * 0.03;
    } else {
      emaV = prevState.emaV * 0.95 + vocInst * 0.05;
    }

    const targetSoc = Math.max(0, Math.min(100, Math.round(estimateVrlaSocExact(emaV))));
    let soc = targetSoc;
    let lastSocStepTs = nowMs;
    let socAnchorV = emaV;
    if (hasPrev && typeof prevState.soc === 'number') {
      const dtMs = Number.isFinite(prevState.lastTs) ? Math.max(0, nowMs - prevState.lastTs) : 1000;
      const prevStepTs = Number.isFinite(prevState.lastSocStepTs) ? prevState.lastSocStepTs : prevState.lastTs;
      const prevAnchorV = Number.isFinite(prevState.socAnchorV) ? prevState.socAnchorV : prevState.emaV;
      if (dtMs > 30000) {
        // Reconnect / long gap: allow catching up safely
        const diff = targetSoc - prevState.soc;
        soc = Math.abs(diff) > 15 ? (prevState.soc + Math.sign(diff) * 15) : targetSoc;
        lastSocStepTs = nowMs;
        socAnchorV = emaV;
      } else {
        const elapsedStepMs = Number.isFinite(prevStepTs) ? Math.max(0, nowMs - prevStepTs) : dtMs;
        const diff = targetSoc - prevState.soc;
        if (diff !== 0 && elapsedStepMs >= 5000 && (Math.abs(emaV - prevAnchorV) >= 0.015 || Math.abs(diff) >= 2)) {
          soc = prevState.soc + Math.sign(diff);
          lastSocStepTs = nowMs;
          socAnchorV = emaV;
        } else {
          soc = prevState.soc;
          lastSocStepTs = prevStepTs;
          socAnchorV = prevAnchorV;
        }
      }
    }

    // Smooth resting load current so brief servo movement spikes never whip estRunH
    const idleMa = num(ina.idleMa, 0);
    const curSampleMa = (Math.abs(loadMa) > 150 && idleMa > 5) ? idleMa : Math.max(15, Math.abs(loadMa));
    const hasPrevMa = !!(prevState && Number.isFinite(prevState.avgMaEma) && prevState.avgMaEma > 0);
    const avgMaEma = hasPrevMa
      ? (prevState.avgMaEma * 0.92 + curSampleMa * 0.08)
      : Math.max(15, num(ina.avgMa, curSampleMa));
    const remAh = 11.0 * (soc / 100);
    const estRunH = Math.round(Math.min(999, remAh / Math.max(0.02, avgMaEma / 1000)) * 10) / 10;
    const needPct = Math.max(0, 100 - soc);
    const needWh = Math.round((138.6 * needPct / 100) * 10) / 10;

    const pvCharging = pvOk && pvBusV >= 12.25 && pvMa >= 25;
    const effectiveBus = sccDropSuspected ? Math.max(rawBusV, pvBusV - 0.15) : rawBusV;
    let state;
    if (effectiveBus >= 13.10) {
      state = 'CHARGING';
    } else if (effectiveBus >= 12.80 && (!pvOk || pvCharging)) {
      state = 'FLOAT';
    } else if (pvCharging && emaV >= 11.95) {
      state = 'SOLAR_CHG';
    } else if (emaV >= 12.10) {
      state = 'NORMAL';
    } else if (emaV >= 11.70) {
      state = 'LOW';
    } else {
      state = 'CRITICAL';
    }

    const isCharging = (state === 'CHARGING' || state === 'FLOAT' || state === 'SOLAR_CHG');
    return {
      no12v: false,
      effectiveV: Math.round(emaV * 100) / 100,
      rawBusV: Math.round(rawBusV * 100) / 100,
      soc,
      needPct,
      needWh,
      estRunH,
      state,
      isCharging,
      sccLoadDropV: Math.round(sccLoadDropV * 100) / 100,
      sccDropSuspected,
      nextState: { emaV, soc, avgMaEma, lastTs: nowMs, lastSocStepTs, socAnchorV, state }
    };
  }

  // Smooths Panel Surya (PV) and 5V 18650 UPS live readings across noisy PWM/ADC packets
  // so Tab 1 KPIs, Watt Meter, and Tab 2 stay mutually consistent without sudden spikes.
  function computeStablePowerView(pvRaw, upsRaw, prevState, nowMs) {
    const pv = (pvRaw && typeof pvRaw === 'object') ? pvRaw : {};
    const ups = (upsRaw && typeof upsRaw === 'object') ? upsRaw : {};
    const prev = (prevState && typeof prevState === 'object') ? prevState : {};
    const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();

    // 1. Panel Surya (PV) responsive EMA + glitch spike guard (<= 3500mA, <= 60W)
    const pvOk = !!pv.ok;
    const rawPvV = Math.max(0, Math.min(32, num(pv.busV, 0)));
    const rawPvMa = Math.max(0, num(pv.ma, 0));
    const rawPvW = Math.max(0, num(pv.w, 0));
    const pvSane = rawPvMa <= 3500 && rawPvW <= 60;
    let pvBusV = prev.pvBusV || 0;
    let pvMa = prev.pvMa || 0;
    let pvW = prev.pvW || 0;
    if (!pvOk || rawPvV < 1.0) {
      pvBusV = 0;
      pvMa = 0;
      pvW = pvOk ? 0 : (pvSane ? rawPvW : pvW);
    } else if (pvSane) {
      const hasPrevPv = Number.isFinite(prev.pvBusV) && prev.pvBusV >= 1.0;
      pvBusV = hasPrevPv ? (prev.pvBusV * 0.65 + rawPvV * 0.35) : rawPvV;
      pvMa   = hasPrevPv ? (prev.pvMa   * 0.65 + rawPvMa * 0.35) : rawPvMa;
      pvW    = hasPrevPv ? (prev.pvW    * 0.65 + rawPvW * 0.35) : rawPvW;
    }

    // 2. UPS 5V (2x 18650) smooth batV + rate-limited pct when hardware divider is active
    const upsHw = !!(ups.hw || ups.est === false);
    const rawBatV = Math.max(0, Math.min(4.5, num(ups.batV, 0)));
    const rawUpsPct = Math.max(0, Math.min(100, Math.round(num(ups.pct, 100))));
    let upsBatV = rawBatV;
    let upsPct = rawUpsPct;
    let lastUpsStepTs = Number.isFinite(prev.lastUpsStepTs) ? prev.lastUpsStepTs : ts;
    if (upsHw && rawBatV >= 2.0) {
      const hasPrevBat = Number.isFinite(prev.upsBatV) && prev.upsBatV >= 2.0;
      upsBatV = hasPrevBat ? (prev.upsBatV * 0.85 + rawBatV * 0.15) : rawBatV;
      if (Number.isFinite(prev.upsPct) && prev.upsHw) {
        if (rawUpsPct === prev.upsPct) {
          upsPct = prev.upsPct;
        } else if ((ts - lastUpsStepTs) >= 4000) {
          upsPct = prev.upsPct + (rawUpsPct > prev.upsPct ? 1 : -1);
          lastUpsStepTs = ts;
        } else {
          upsPct = prev.upsPct;
        }
      } else {
        upsPct = rawUpsPct;
        lastUpsStepTs = ts;
      }
    } else {
      upsBatV = 0;
      upsPct = rawUpsPct;
      lastUpsStepTs = ts;
    }

    const rPvV = Math.round(pvBusV * 100) / 100;
    const rPvMa = Math.round(pvMa);
    const rPvW = Math.round(pvW * 100) / 100;
    const rUpsBatV = Math.round(upsBatV * 100) / 100;
    return {
      pv: { ok: pvOk, busV: rPvV, ma: rPvMa, w: rPvW },
      ups: { hw: upsHw, batV: rUpsBatV, pct: upsPct, needPct: Math.max(0, 100 - upsPct) },
      nextState: { pvBusV, pvMa, pvW, upsHw, upsBatV, upsPct, lastUpsStepTs }
    };
  }

  return {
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
    computeUpsMetrics,
    buildSimpleEnergyGuide,
    evaluateMqttConnMessage,
    summarizeRawTelemetry,
    buildRawTelemetryCsv
  };
}));
