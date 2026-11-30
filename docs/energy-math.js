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

  function computeInstantPowerFlows(src) {
    const d = src || {};
    const pv = d.pv || {};
    const ina = d.ina || {};
    const ups = d.ups || {};
    const astro = d.astro || {};

    const pvW = Math.max(0, pv.ok ? num(pv.w, 0) : num(pv.w ?? ina.sunW, 0));
    const load12vW = Math.max(0, num(ina.w, 0));
    const cosEff = Math.max(5, Math.min(100, num(astro.eff, 100)));
    const pvPotentialW = pvW > 0.02 ? (pvW / Math.max(0.25, cosEff / 100)) : 0;
    const lossAoiW = Math.max(0, pvPotentialW - pvW);

    const dropV = num(pv.dropV, 0);
    const pvMa = num(pv.ma, 0);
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

    const busV = num(ina.busV, 12.5) || 12.5;
    const idleMa = Math.max(0, num(ina.idleMa, 45));
    const idleBase12vW = load12vW > 0 ? Math.min(load12vW, (busV * idleMa) / 1000) : 0;
    const servoW = Math.max(0, load12vW - idleBase12vW) * 0.88;
    const idle12vW = idleBase12vW * 0.88;
    const lossBuckW = load12vW * 0.12; // XL4015 12V->6V conversion heat loss (~12%)

    const upsMa = Math.max(20, num(ups.ma, 145) || 145);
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

  return {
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
  };
}));
