// Cloudflare Worker: SolarTracker History (D1) + Server-Side Admin Auth API
// Deployed at: https://solartracker-api.zakyazhari393.workers.dev

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Ingest-Key',
  'Access-Control-Expose-Headers': 'X-Measurement-Disclaimer',
  'Cache-Control': 'no-store'
};

const ENERGY_CACHE_TTL_MS = 60000;
const energyMemCache = new Map();

const MEASUREMENT_DISCLAIMER_VERSION = '2026-12-06';
const MEASUREMENT_DISCLAIMER_HEADER = 'Measured: INA219 #1 (0x40 Load 12V) & #2 (0x41 PV); Estimated: UPS 5V ESP32/sensors (145mA@5V, 85% boost) & derived losses (AOI/SCC/Buck 12%/Batt 12%). See /api/disclaimers.';
const MEASUREMENT_DISCLAIMER_ROWS = [
  {
    key: 'pv_rail',
    scope: 'PV_INPUT',
    method: 'MEASURED_HARDWARE',
    sensor_ref: 'INA219 #2 (0x41, shunt 0.1 ohm)',
    summary: 'Tegangan, arus, dan daya panel surya (pv_v, pv_ma, pv_w) diukur langsung oleh sensor INA219 #2 (0x41) saat pv_ok=1.'
  },
  {
    key: 'load_12v_rail',
    scope: 'LOAD_12V',
    method: 'MEASURED_HARDWARE',
    sensor_ref: 'INA219 #1 (0x40, shunt 0.1 ohm)',
    summary: 'Tegangan, arus, dan daya beban 12V / motor servo (load_v, load_ma, load_w) diukur langsung oleh sensor INA219 #1 (0x40).'
  },
  {
    key: 'ups_5v_rail',
    scope: 'UPS_5V_ESP32',
    method: 'ESTIMATED_CONSTANT',
    sensor_ref: 'Tanpa sensor arus fisik (baseline 145 mA @ 5V, boost 85%)',
    summary: 'Konsumsi ESP32 (~0.686 W), sensor (0.039 W), dan rugi boost UPS 5V (~0.128 W) adalah estimasi model konstan 145 mA @ 5V — tidak diukur oleh sensor arus fisik.'
  },
  {
    key: 'derived_losses',
    scope: 'ENERGY_LOSSES',
    method: 'ESTIMATED_DERIVED',
    sensor_ref: 'Turunan kalibrasi INA219 #1 (0x40) & #2 (0x41) + NOAA AOI',
    summary: 'Rugi sudut AOI, rugi SCC (dropV*pvA + 0.14 W), rugi buck XL4015 (12% beban 12V), dan rugi cas aki VRLA (12% surplus) dihitung secara matematis dari data ukur 2 sensor INA219.'
  }
];

function buildDisclaimerPayload(rows = MEASUREMENT_DISCLAIMER_ROWS) {
  return {
    version: MEASUREMENT_DISCLAIMER_VERSION,
    summary: 'Arus & tegangan Panel Surya (INA219 #2 0x41) dan Beban 12V/Servo (INA219 #1 0x40) diukur langsung dari 2 sensor fisik; konsumsi jalur UPS 5V (ESP32 + sensor + rugi boost 85% @ 145 mA) dan rincian rugi energi (AOI, SCC, Buck 12%, Cas Aki 12%) adalah estimasi turunan dari kalibrasi 2 sensor tersebut.',
    measured: [
      'INA219 #2 (0x41): Panel Surya (pv_v, pv_ma, pv_w)',
      'INA219 #1 (0x40): Beban 12V & Motor Servo (load_v, load_ma, load_w)'
    ],
    estimated: [
      'UPS 5V (ESP32 ~0.686 W + Sensor 0.039 W + Boost Loss ~0.128 W, baseline 145 mA @ 5V tanpa sensor arus fisik)',
      'Rugi turunan: AOI sudut matahari, SCC (dropV*pvA + 0.14 W), Buck XL4015 (12%), Cas Aki VRLA (12%)'
    ],
    items: (rows || MEASUREMENT_DISCLAIMER_ROWS).map((r) => ({
      key: r.key,
      scope: r.scope,
      method: r.method,
      sensorRef: r.sensor_ref ?? r.sensorRef,
      summary: r.summary,
      updatedAt: r.updated_at ?? r.updatedAt ?? null
    }))
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS }
  });
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function safeEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

async function issueToken(env, user) {
  const exp = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const payload = `${user}.${exp}`;
  const sig = await hmacHex(env.TOKEN_SECRET, payload);
  return `${payload}.${sig}`;
}

async function verifyToken(env, token) {
  if (!token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const [user, expStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Date.now() > exp) return null;
  const expected = await hmacHex(env.TOKEN_SECRET, `${user}.${expStr}`);
  return safeEqual(sig, expected) ? { user, exp } : null;
}

const schemaReadyDbs = new WeakSet();

const EXTRA_COLUMNS = [
  ['lux', 'INTEGER DEFAULT 0'],
  ['wm2', 'REAL DEFAULT 0'],
  ['clr_wm2', 'REAL DEFAULT 0'],
  ['astro_el', 'REAL DEFAULT 0'],
  ['astro_az', 'REAL DEFAULT 90'],
  ['aoi_deg', 'REAL DEFAULT 0'],
  ['cos_eff', 'REAL DEFAULT 100'],
  ['srv_moves', 'INTEGER DEFAULT 0'],
  ['pv_ok', 'INTEGER DEFAULT 0'],
  ['pv_src', "TEXT DEFAULT 'EST_OPTIC'"],
  ['pv_st', "TEXT DEFAULT 'DARK'"],
  ['pv_v', 'REAL DEFAULT 0'],
  ['pv_ma', 'REAL DEFAULT 0'],
  ['pv_w', 'REAL DEFAULT 0'],
  ['pv_twh', 'REAL DEFAULT 0'],
  ['load_v', 'REAL DEFAULT 0'],
  ['load_ma', 'REAL DEFAULT 0'],
  ['load_w', 'REAL DEFAULT 0'],
  ['load_twh', 'REAL DEFAULT 0'],
  ['net_wh', 'REAL DEFAULT 0'],
  ['batt_soc', 'INTEGER DEFAULT 0'],
  ['batt_st', "TEXT DEFAULT 'OFFLINE'"],
  ['mwh_mv', 'REAL DEFAULT 0'],
  ['sag_3v3', 'INTEGER DEFAULT 0'],
  ['emi_sd', 'INTEGER DEFAULT 0']
];

const ENERGY_HOURLY_EXTRA_COLUMNS = [
  ['sum_load_ma', 'REAL DEFAULT 0'],
  ['min_pv_twh', 'REAL DEFAULT 0'],
  ['max_pv_twh', 'REAL DEFAULT 0'],
  ['min_load_twh', 'REAL DEFAULT 0'],
  ['max_load_twh', 'REAL DEFAULT 0']
];

async function ensureSchema(db) {
  if (!db || schemaReadyDbs.has(db)) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS telemetry_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        dev TEXT NOT NULL DEFAULT 'rig1',
        l1_raw INTEGER DEFAULT 0,
        l1_mv INTEGER DEFAULT 0,
        l1_pct INTEGER DEFAULT 0,
        l2_raw INTEGER DEFAULT 0,
        l2_mv INTEGER DEFAULT 0,
        l2_pct INTEGER DEFAULT 0,
        srv_deg INTEGER DEFAULT 90,
        srv_mode TEXT DEFAULT 'AUTO',
        dec TEXT DEFAULT 'HOLD',
        delta INTEGER DEFAULT 0,
        rssi INTEGER DEFAULT 0,
        temp_c REAL DEFAULT 0,
        heap INTEGER DEFAULT 0,
        bo INTEGER DEFAULT 0,
        faults TEXT DEFAULT '',
        lux INTEGER DEFAULT 0,
        wm2 REAL DEFAULT 0,
        clr_wm2 REAL DEFAULT 0,
        astro_el REAL DEFAULT 0,
        astro_az REAL DEFAULT 90,
        aoi_deg REAL DEFAULT 0,
        cos_eff REAL DEFAULT 100,
        srv_moves INTEGER DEFAULT 0,
        pv_ok INTEGER DEFAULT 0,
        pv_src TEXT DEFAULT 'EST_OPTIC',
        pv_st TEXT DEFAULT 'DARK',
        pv_v REAL DEFAULT 0,
        pv_ma REAL DEFAULT 0,
        pv_w REAL DEFAULT 0,
        pv_twh REAL DEFAULT 0,
        load_v REAL DEFAULT 0,
        load_ma REAL DEFAULT 0,
        load_w REAL DEFAULT 0,
        load_twh REAL DEFAULT 0,
        net_wh REAL DEFAULT 0,
        batt_soc INTEGER DEFAULT 0,
        batt_st TEXT DEFAULT 'OFFLINE',
        mwh_mv REAL DEFAULT 0,
        sag_3v3 INTEGER DEFAULT 0,
        emi_sd INTEGER DEFAULT 0
      )`
    ).run();

    await db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_telem_dev_ts ON telemetry_history(dev, ts)'
    ).run();

    await db.prepare(
      `CREATE TABLE IF NOT EXISTS admin_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        dev TEXT NOT NULL DEFAULT 'rig1',
        actor TEXT NOT NULL DEFAULT 'admin',
        category TEXT NOT NULL DEFAULT 'SYS',
        detail TEXT NOT NULL DEFAULT '',
        ip TEXT DEFAULT ''
      )`
    ).run();

    await db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_events_ts ON admin_events(ts)'
    ).run();

    await db.prepare(
      `CREATE TABLE IF NOT EXISTS energy_hourly (
        dev TEXT NOT NULL,
        hr INTEGER NOT NULL,
        cnt INTEGER DEFAULT 0,
        sum_pv_w REAL DEFAULT 0,
        max_pv_w REAL DEFAULT 0,
        sum_load_w REAL DEFAULT 0,
        sum_cos REAL DEFAULT 0,
        max_pv_ok INTEGER DEFAULT 0,
        sum_pv_v REAL DEFAULT 0,
        sum_pv_ma REAL DEFAULT 0,
        sum_load_v REAL DEFAULT 0,
        sum_load_ma REAL DEFAULT 0,
        min_pv_twh REAL DEFAULT 0,
        max_pv_twh REAL DEFAULT 0,
        min_load_twh REAL DEFAULT 0,
        max_load_twh REAL DEFAULT 0,
        min_ts INTEGER DEFAULT 0,
        max_ts INTEGER DEFAULT 0,
        PRIMARY KEY (dev, hr)
      )`
    ).run();

    const ehInfo = await db.prepare('PRAGMA table_info(energy_hourly)').all();
    const ehExisting = new Set((ehInfo.results || []).map(c => c.name));
    for (const [col, def] of ENERGY_HOURLY_EXTRA_COLUMNS) {
      if (ehExisting.size > 0 && !ehExisting.has(col)) {
        try {
          await db.prepare(`ALTER TABLE energy_hourly ADD COLUMN ${col} ${def}`).run();
        } catch {}
      }
    }

    await db.prepare(
      `CREATE TABLE IF NOT EXISTS measurement_disclaimers (
        key TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        method TEXT NOT NULL,
        sensor_ref TEXT NOT NULL,
        summary TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`
    ).run();
    const seededAt = Date.now();
    for (const row of MEASUREMENT_DISCLAIMER_ROWS) {
      await db.prepare(
        `INSERT OR REPLACE INTO measurement_disclaimers (key, scope, method, sensor_ref, summary, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).bind(row.key, row.scope, row.method, row.sensor_ref, row.summary, seededAt).run();
    }

    // One-time backfill of existing telemetry_history into energy_hourly if rollup table is empty
    const ehCheck = await db.prepare('SELECT hr FROM energy_hourly LIMIT 1').all();
    if (!ehCheck.results || ehCheck.results.length === 0) {
      await db.prepare(
        `INSERT OR IGNORE INTO energy_hourly
         (dev, hr, cnt, sum_pv_w, max_pv_w, sum_load_w, sum_cos, max_pv_ok,
          sum_pv_v, sum_pv_ma, sum_load_v, sum_load_ma,
          min_pv_twh, max_pv_twh, min_load_twh, max_load_twh, min_ts, max_ts)
         SELECT dev, CAST(ts / 3600000 AS INTEGER) AS hr,
                COUNT(*), SUM(pv_w), MAX(pv_w), SUM(load_w), SUM(cos_eff), MAX(pv_ok),
                SUM(pv_v), SUM(pv_ma), SUM(load_v), SUM(load_ma),
                COALESCE(MIN(CASE WHEN pv_twh > 0 THEN pv_twh END), 0),
                COALESCE(MAX(pv_twh), 0),
                COALESCE(MIN(CASE WHEN load_twh > 0 THEN load_twh END), 0),
                COALESCE(MAX(load_twh), 0),
                MIN(ts), MAX(ts)
         FROM telemetry_history
         WHERE ts >= ?
         GROUP BY dev, hr`
      ).bind(Date.now() - 30 * 86400e3).run();
    }

    const info = await db.prepare('PRAGMA table_info(telemetry_history)').all();
    const existing = new Set((info.results || []).map(c => c.name));
    for (const [col, def] of EXTRA_COLUMNS) {
      if (!existing.has(col)) {
        try {
          await db.prepare(`ALTER TABLE telemetry_history ADD COLUMN ${col} ${def}`).run();
        } catch {}
      }
    }
    schemaReadyDbs.add(db);
  } catch {
    // Allow retry on subsequent requests if D1 was transiently unavailable
  }
}

async function recordAdminEvent(db, { dev = 'rig1', actor = 'admin', category = 'SYS', detail = '', ip = '' }) {
  if (!db) return;
  try {
    await ensureSchema(db);
    await db.prepare(
      'INSERT INTO admin_events (ts, dev, actor, category, detail, ip) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(
      Date.now(),
      String(dev || 'rig1').slice(0, 24),
      String(actor || 'admin').slice(0, 32),
      String(category || 'SYS').slice(0, 24),
      String(detail || '').slice(0, 280),
      String(ip || '').slice(0, 64)
    ).run();
  } catch {}
}

function getClientIp(request) {
  return (
    request.headers.get('CF-Connecting-IP') ||
    (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
    'unknown'
  );
}

function csvCell(v) {
  const s = String(v ?? '');
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function safeNum(v, fb = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
}

function clampVal(v, lo, hi) {
  const n = safeNum(v, lo);
  return Math.max(lo, Math.min(hi, n));
}

function vrlaSocFromV(v) {
  if (v <= 11.60) return 0;
  if (v >= 12.75) return 100;
  if (v < 11.90) return ((v - 11.60) / 0.30) * 25;
  if (v < 12.20) return 25 + ((v - 11.90) / 0.30) * 25;
  if (v < 12.50) return 50 + ((v - 12.20) / 0.30) * 25;
  return 75 + ((v - 12.50) / 0.25) * 25;
}

function sanitizeElectricalPower(vRaw, maRaw, wRaw, maxMa = 3500, maxW = 60) {
  const v = clampVal(vRaw, 0, 32);
  const ma = clampVal(maRaw, 0, maxMa);
  const rawW = safeNum(wRaw, 0);
  const expectedW = (v * ma) / 1000;
  let w = clampVal(rawW, 0, maxW);
  if ((ma < 5 && rawW > 0.5) || (v >= 1 && (rawW > maxW || Math.abs(rawW - expectedW) > Math.max(2.0, expectedW * 0.5)))) {
    w = clampVal(expectedW, 0, maxW);
  }
  return {
    v: Math.round(v * 100) / 100,
    ma: Math.round(ma),
    w: Math.round(w * 100) / 100
  };
}

function computeCompensatedBatt(loadV, loadMa, pvOk, pvV, pvMa, fwEffV, fwSoc, rawSt) {
  if (loadV < 5.0) {
    return { effV: 0, soc: 0, battSt: rawSt || 'NO_12V' };
  }
  const hasFwEff = fwEffV >= 5.0 && fwEffV <= 15.0;
  const sccDropV = (pvOk && pvV >= 12.0 && pvV <= 15.0) ? Math.max(0, pvV - loadV) : 0;
  const sccDrop = pvOk && pvV >= 12.0 && pvV <= 15.0 && sccDropV >= 0.30 && Math.abs(loadMa) < 150;
  let voc = fwEffV;
  if (!hasFwEff) {
    const irComp = (Math.abs(loadMa) / 1000) * 0.15;
    const rawPvPol = (pvOk && pvMa >= 50) ? Math.min(0.32, (pvMa / 1000) * 0.40) : 0;
    const netPvPol = Math.max(0, rawPvPol - sccDropV);
    voc = loadV + irComp - netPvPol;
    if (pvOk && pvV >= 12.0 && pvV <= 15.0 && pvMa >= 20 && Math.abs(loadMa) < 150) {
      const vocFromPv = pvV - Math.min(0.45, 0.14 + (pvMa / 1000) * 0.45);
      if (vocFromPv > voc) voc = vocFromPv;
    }
  }
  const computedSoc = clampVal(Math.round(vrlaSocFromV(voc)), 0, 100);
  const soc = (hasFwEff && Number.isFinite(Number(fwSoc))) ? clampVal(Math.round(Number(fwSoc)), 0, 100) : computedSoc;
  const pvCharging = pvOk && pvV >= 12.25 && pvMa >= 25;
  const effBus = sccDrop ? Math.max(loadV, pvV - 0.15) : loadV;
  let battSt = rawSt || 'NORMAL';
  if (effBus >= 13.10) battSt = 'CHARGING';
  else if (effBus >= 12.80 && (!pvOk || pvCharging)) battSt = 'FLOAT';
  else if (pvCharging && voc >= 11.95) battSt = 'SOLAR_CHG';
  else if (voc >= 12.10) battSt = 'NORMAL';
  else if (voc >= 11.70) battSt = 'LOW';
  else battSt = 'CRITICAL';
  return { effV: Math.round(voc * 100) / 100, soc, battSt };
}

const EMPTY_ENERGY = () => ({
  pvWh: 0, pvPotentialWh: 0, load12vWh: 0, servoWh: 0, idle12vWh: 0,
  esp32Wh: 0, sensorsWh: 0, upsOutWh: 0, trackerWh: 0, battInWh: 0, battOutWh: 0,
  lossAoiWh: 0, lossBuckWh: 0, lossSccWh: 0, lossBattWh: 0, lossUpsWh: 0,
  wasteWh: 0, netWh: 0, activeHours: 0, peakPvW: 0, avgCosEff: 100,
  sumPvVH: 0, pvVHours: 0, sumPvMaH: 0,
  sumLoadVH: 0, loadVHours: 0, sumLoadMaH: 0
});

function computePowerRates(row) {
  const r = row || {};
  const pvV = clampVal(safeNum(r.pv_v ?? r.avg_pv_v, 0), 0, 32);
  const pvMa = clampVal(safeNum(r.pv_ma ?? r.avg_pv_ma, 0), 0, 3500);
  const rawPvW = Math.max(0, safeNum(r.pv_w ?? r.avg_pv_w, 0));
  const pvW = rawPvW > 60 ? clampVal((pvV * pvMa) / 1000, 0, 60) : rawPvW;
  const measLoadV = clampVal(safeNum(r.load_v ?? r.avg_load_v, 0), 0, 32);
  const loadV = Math.max(5, clampVal(safeNum(r.load_v ?? r.avg_load_v, 12.5), 0, 32));
  const loadMaRaw = r.load_ma ?? r.avg_load_ma;
  const rawLoadW = Math.max(0, safeNum(r.load_w ?? r.avg_load_w, 0));
  const load12vW = (rawLoadW > 60 || (loadMaRaw !== undefined && safeNum(loadMaRaw, 0) < 5 && rawLoadW > 1.0))
    ? clampVal((loadV * safeNum(loadMaRaw, 0)) / 1000, 0, 60)
    : rawLoadW;
  const measLoadMa = (loadMaRaw !== undefined && loadMaRaw !== null)
    ? clampVal(safeNum(loadMaRaw, 0), 0, 3500)
    : (loadV > 0.5 ? clampVal((load12vW / loadV) * 1000, 0, 3500) : 0);
  const cosEff = Math.max(5, Math.min(100, safeNum(r.cos_eff ?? r.avg_cos, 100)));
  const pvOk = !!(r.pv_ok ?? r.max_pv_ok ?? 0);

  const hasLuxField = r.lux !== undefined && r.lux !== null;
  const rowLux = hasLuxField ? safeNum(r.lux, 0) : null;
  const hasOutdoorSun = pvW >= 0.50 && (rowLux === null || rowLux >= 500);
  const pvPotentialW = hasOutdoorSun ? (pvW / Math.max(0.25, cosEff / 100)) : pvW;
  const lossAoiW = Math.max(0, pvPotentialW - pvW);
  const sccDropW = (pvOk && pvV > 1 && loadV > 5 && pvV > loadV)
    ? ((pvV - loadV) * (pvMa / 1000))
    : (pvW * 0.04);
  const sccQuiescentW = load12vW > 0.01 ? 0.14 : 0;
  const lossSccW = Math.max(0, sccDropW + sccQuiescentW);
  const pvAfterSccW = Math.max(0, pvW - sccDropW);

  const grossBattSurplusW = Math.max(0, pvAfterSccW - load12vW - sccQuiescentW);
  const lossBattW = grossBattSurplusW * 0.12;
  const battInW = Math.max(0, grossBattSurplusW - lossBattW);
  const battOutW = Math.max(0, load12vW + sccQuiescentW - pvAfterSccW);

  const idleBaseW = load12vW > 0 ? Math.min(load12vW, (loadV * 45) / 1000) : 0;
  const servoW = Math.max(0, load12vW - idleBaseW) * 0.88;
  const idle12vW = idleBaseW * 0.88;
  const lossBuckW = load12vW * 0.12;

  const upsMa = 145;
  const ups5vW = (upsMa * 5.0) / 1000;
  const sensorsW = 0.039; // 2x LDR/LM393 (23mW) + DS1307/AT24C32 (10mW) + INA219x2 (6mW)
  const esp32W = Math.max(0.05, ups5vW - sensorsW);
  const upsOutW = ups5vW / 0.85;
  const lossUpsW = Math.max(0, upsOutW - ups5vW);
  const trackerTotalW = servoW + idle12vW + esp32W + sensorsW;
  const wasteW = lossAoiW + lossBuckW + lossSccW + lossBattW + lossUpsW;
  const usefulW = trackerTotalW + battInW;
  const totalInputW = pvW + battOutW + upsOutW;
  const sysEffPct = totalInputW > 0.001 ? Math.min(100, Math.max(0, (usefulW / totalInputW) * 100)) : 0;

  return {
    pvW, pvPotentialW, load12vW, servoW, idle12vW, esp32W, sensorsW,
    ups5vW, upsOutW, trackerTotalW, battChargeGrossW: grossBattSurplusW,
    battInW, battOutW, lossAoiW, lossBuckW, lossSccW, lossBattW, lossUpsW,
    wasteW, usefulW, sysEffPct, cosEff,
    pvV, pvMa, measLoadV, measLoadMa
  };
}

function addEnergySlice(acc, rates, dtH, peakPvW = 0) {
  if (!Number.isFinite(dtH) || dtH <= 0) return;
  acc.pvWh += rates.pvW * dtH;
  acc.pvPotentialWh += rates.pvPotentialW * dtH;
  acc.load12vWh += rates.load12vW * dtH;
  acc.servoWh += rates.servoW * dtH;
  acc.idle12vWh += rates.idle12vW * dtH;
  acc.esp32Wh += rates.esp32W * dtH;
  acc.sensorsWh += rates.sensorsW * dtH;
  acc.upsOutWh += (rates.upsOutW || (rates.esp32W + rates.sensorsW + rates.lossUpsW)) * dtH;
  acc.trackerWh += (rates.trackerTotalW || (rates.servoW + rates.idle12vW + rates.esp32W + rates.sensorsW)) * dtH;
  acc.battInWh += rates.battInW * dtH;
  acc.battOutWh += rates.battOutW * dtH;
  acc.lossAoiWh += rates.lossAoiW * dtH;
  acc.lossBuckWh += rates.lossBuckW * dtH;
  acc.lossSccWh += rates.lossSccW * dtH;
  acc.lossBattWh += rates.lossBattW * dtH;
  acc.lossUpsWh += rates.lossUpsW * dtH;
  acc.wasteWh += rates.wasteW * dtH;
  acc.netWh = acc.pvWh - acc.load12vWh - acc.esp32Wh - acc.sensorsWh;
  if (rates.pvV > 0.5) {
    acc.sumPvVH += rates.pvV * dtH;
    acc.pvVHours += dtH;
  }
  acc.sumPvMaH += safeNum(rates.pvMa, 0) * dtH;
  if (rates.measLoadV > 0.5) {
    acc.sumLoadVH += rates.measLoadV * dtH;
    acc.loadVHours += dtH;
  }
  acc.sumLoadMaH += safeNum(rates.measLoadMa, 0) * dtH;
  acc.activeHours += dtH;
  const safePeak = safeNum(peakPvW, 0);
  if (safePeak > acc.peakPvW) acc.peakPvW = safePeak;
}

function roundEnergy(acc) {
  const r3 = (v) => Math.round((safeNum(v, 0)) * 1000) / 1000;
  const r2 = (v) => Math.round((safeNum(v, 0)) * 100) / 100;
  const activeH = safeNum(acc.activeHours, 0);
  const avgPvMaVal = activeH > 0.0001 ? acc.sumPvMaH / activeH : 0;
  const avgLoadMaVal = activeH > 0.0001 ? acc.sumLoadMaH / activeH : 0;
  return {
    pvWh: r3(acc.pvWh),
    pvPotentialWh: r3(acc.pvPotentialWh),
    load12vWh: r3(acc.load12vWh),
    servoWh: r3(acc.servoWh),
    idle12vWh: r3(acc.idle12vWh),
    esp32Wh: r3(acc.esp32Wh),
    sensorsWh: r3(acc.sensorsWh),
    upsOutWh: r3(acc.upsOutWh),
    trackerWh: r3(acc.trackerWh || (safeNum(acc.servoWh) + safeNum(acc.idle12vWh) + safeNum(acc.esp32Wh) + safeNum(acc.sensorsWh))),
    battInWh: r3(acc.battInWh),
    battOutWh: r3(acc.battOutWh),
    lossAoiWh: r3(acc.lossAoiWh),
    lossBuckWh: r3(acc.lossBuckWh),
    lossSccWh: r3(acc.lossSccWh),
    lossBattWh: r3(acc.lossBattWh),
    lossUpsWh: r3(acc.lossUpsWh),
    wasteWh: r3(acc.wasteWh),
    netWh: r3(acc.netWh),
    activeHours: r2(acc.activeHours),
    peakPvW: r2(acc.peakPvW),
    avgPvW: activeH > 0.0001 ? r2(acc.pvWh / activeH) : 0,
    avgPvV: acc.pvVHours > 0.0001 ? r2(acc.sumPvVH / acc.pvVHours) : 0,
    avgPvMa: Math.round(avgPvMaVal),
    avgPvA: r3(avgPvMaVal / 1000),
    avgLoadW: activeH > 0.0001 ? r2(acc.load12vWh / activeH) : 0,
    avgLoadV: acc.loadVHours > 0.0001 ? r2(acc.sumLoadVH / acc.loadVHours) : 0,
    avgLoadMa: Math.round(avgLoadMaVal),
    avgLoadA: r3(avgLoadMaVal / 1000)
  };
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/health' && request.method === 'GET') {
      return json({ ok: true, service: 'solartracker-api', ts: Date.now() });
    }

    if (path === '/api/disclaimers' && request.method === 'GET') {
      await ensureSchema(env.DB);
      const { results } = await env.DB.prepare(
        'SELECT key, scope, method, sensor_ref, summary, updated_at FROM measurement_disclaimers ORDER BY key ASC'
      ).all();
      return json({
        ok: true,
        disclaimer: buildDisclaimerPayload(results && results.length ? results : MEASUREMENT_DISCLAIMER_ROWS)
      });
    }

    // 1. Admin Login (Server-Side Credential Verification)
    if (path === '/api/auth/login' && request.method === 'POST') {
      try {
        const body = await request.json();
        const attemptedUser = String(body.username || '').trim();
        const okUser = safeEqual(attemptedUser, env.ADMIN_USER);
        const okPass = safeEqual(body.password || '', env.ADMIN_PASS);
        const ip = getClientIp(request);
        if (!okUser || !okPass) {
          await recordAdminEvent(env.DB, {
            dev: String(body.dev || 'rig1'),
            actor: attemptedUser || 'unknown',
            category: 'AUTH',
            detail: 'LOGIN_FAILED (username atau password salah)',
            ip
          });
          return json({ ok: false, error: 'Username atau password salah.' }, 401);
        }
        const token = await issueToken(env, env.ADMIN_USER);
        await recordAdminEvent(env.DB, {
          dev: String(body.dev || 'rig1'),
          actor: env.ADMIN_USER,
          category: 'AUTH',
          detail: 'LOGIN_SUCCESS',
          ip
        });
        return json({ ok: true, role: 'admin', user: env.ADMIN_USER, token });
      } catch {
        return json({ ok: false, error: 'Payload tidak valid.' }, 400);
      }
    }

    // 2. Verify Existing Admin Session Token
    if (path === '/api/auth/verify' && request.method === 'GET') {
      const auth = request.headers.get('Authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      const valid = await verifyToken(env, token);
      if (!valid) return json({ ok: false }, 401);
      return json({ ok: true, role: 'admin', user: valid.user });
    }

    // 2a. Superadmin Secret Verification for Sensitive Actions (Remote OTA Update)
    if (path === '/api/auth/superadmin' && request.method === 'POST') {
      try {
        const body = await request.json();
        const pass = String(body.password || '');
        const expected = String(env.SUPERADMIN_PASS || '');
        const dev = String(body.dev || 'rig1').slice(0, 24);
        const ip = getClientIp(request);
        if (!expected) {
          return json({ ok: false, error: 'SUPERADMIN_PASS belum dikonfigurasi di server.' }, 503);
        }
        if (!safeEqual(pass, expected)) {
          await recordAdminEvent(env.DB, {
            dev,
            actor: 'superadmin',
            category: 'OTA_AUTH',
            detail: 'SUPERADMIN_OTA_AUTH_FAILED',
            ip
          });
          return json({ ok: false, error: 'Sandi rahasia Superadmin salah.' }, 401);
        }
        await recordAdminEvent(env.DB, {
          dev,
          actor: 'superadmin',
          category: 'OTA_AUTH',
          detail: 'SUPERADMIN_OTA_AUTH_OK',
          ip
        });
        return json({ ok: true, role: 'superadmin', ts: Date.now() });
      } catch {
        return json({ ok: false, error: 'Payload tidak valid.' }, 400);
      }
    }

    // 2b. Admin Command & Security Audit Log (POST & GET /api/events)
    if (path === '/api/events' && (request.method === 'POST' || request.method === 'GET')) {
      const auth = request.headers.get('Authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      const valid = await verifyToken(env, token);
      if (!valid) return json({ ok: false, error: 'Unauthorized' }, 401);
      await ensureSchema(env.DB);
      if (request.method === 'POST') {
        try {
          const body = await request.json();
          const dev = String(body.dev || 'rig1').slice(0, 24);
          const category = String(body.category || 'CMD').slice(0, 24);
          const detail = String(body.detail || '').slice(0, 280);
          await recordAdminEvent(env.DB, {
            dev,
            actor: valid.user,
            category,
            detail,
            ip: getClientIp(request)
          });
          return json({ ok: true });
        } catch {
          return json({ ok: false, error: 'Payload tidak valid.' }, 400);
        }
      }
      const limit = Math.max(1, Math.min(200, Math.round(safeNum(url.searchParams.get('limit'), 40))));
      const devFilter = (url.searchParams.get('dev') || '').trim().slice(0, 24);
      const res = devFilter
        ? await env.DB.prepare(
            'SELECT id, ts, dev, actor, category, detail, ip FROM admin_events WHERE dev = ? ORDER BY ts DESC LIMIT ?'
          ).bind(devFilter, limit).all()
        : await env.DB.prepare(
            'SELECT id, ts, dev, actor, category, detail, ip FROM admin_events ORDER BY ts DESC LIMIT ?'
          ).bind(limit).all();
      return json({ ok: true, events: res.results || [] });
    }

    // 3. Telemetry History Ingest (Authenticated from ESP32 via X-Ingest-Key)
    if (path === '/api/ingest' && request.method === 'POST') {
      const key = request.headers.get('X-Ingest-Key') || '';
      if (!safeEqual(key, env.INGEST_KEY)) return json({ ok: false, error: 'Unauthorized' }, 401);
      try {
        await ensureSchema(env.DB);
        const j = await request.json();
        const ts = Date.now();
        const dev = String(j.mqtt?.dev || j.dev || 'rig1').slice(0, 24);
        const faultsStr = Array.isArray(j.faults) ? j.faults.join(',') : '';
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

        const hasIngestLux = typeof j.light?.lux === 'number' && Number.isFinite(j.light.lux);
        const ingestLux = hasIngestLux ? Math.max(0, j.light.lux) : 0;
        const pvOk = j.pv?.ok ? 1 : 0;
        const pvSrc = String(j.pv?.src || (pvOk ? 'INA219_0x41' : 'EST_OPTIC')).slice(0, 20);
        const rawPvSt = String(j.pv?.st || 'DARK').slice(0, 20);
        const pvSan = sanitizeElectricalPower(j.pv?.busV, j.pv?.ma, j.pv?.w ?? j.ina?.sunW, 3500, 60);
        const pvV = pvSan.v;
        const rawPvMa = pvSan.ma;
        const rawPvW = pvOk ? pvSan.w : clampVal(safeNum(j.pv?.w ?? j.ina?.sunW, 0), 0, 60);
        const pvTWh = Math.max(0, safeNum(j.pv?.tWh ?? j.ina?.sunWh, 0));
        const loadSan = sanitizeElectricalPower(j.ina?.busV, Math.abs(safeNum(j.ina?.ma, 0)), j.ina?.w, 3500, 60);
        const loadV = loadSan.v;
        const loadMa = loadSan.ma;
        const loadW = loadSan.w;
        const loadTWh = Math.max(0, safeNum(j.ina?.tWh, 0));
        const isIndoorGhostPv = !!pvOk && hasIngestLux && ingestLux < 350 && loadV >= 10.0 && pvV <= (loadV + 0.08) && rawPvMa >= 80;
        const pvMa = isIndoorGhostPv ? 0 : rawPvMa;
        const pvW = isIndoorGhostPv ? 0 : rawPvW;
        const pvSt = isIndoorGhostPv ? 'LOW_LIGHT' : rawPvSt;
        const netWh = safeNum(j.pv?.netWh, pvTWh - loadTWh);
        const battComp = computeCompensatedBatt(loadV, loadMa, !!pvOk, pvV, pvMa, safeNum(j.ina?.effV, 0), j.ina?.soc, String(j.ina?.st || 'OFFLINE'));

        await env.DB.prepare(
          `INSERT INTO telemetry_history
           (ts, dev, l1_raw, l1_mv, l1_pct, l2_raw, l2_mv, l2_pct, srv_deg, srv_mode, dec, delta, rssi, temp_c, heap, bo, faults,
            lux, wm2, clr_wm2, astro_el, astro_az, aoi_deg, cos_eff, srv_moves,
            pv_ok, pv_src, pv_st, pv_v, pv_ma, pv_w, pv_twh, load_v, load_ma, load_w, load_twh, net_wh, batt_soc, batt_st, mwh_mv, sag_3v3, emi_sd)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          ts, dev,
          clamp(safeNum(j.l1?.raw, 0), 0, 4095), clamp(safeNum(j.l1?.mv, 0), 0, 5000), clamp(safeNum(j.l1?.pct, 0), 0, 100),
          clamp(safeNum(j.l2?.raw, 0), 0, 4095), clamp(safeNum(j.l2?.mv, 0), 0, 5000), clamp(safeNum(j.l2?.pct, 0), 0, 100),
          clamp(safeNum(j.srv?.deg, 90), 0, 180), String(j.srv?.mode || 'AUTO').slice(0, 12),
          String(j.dec || 'HOLD').slice(0, 24), clamp(safeNum(j.delta, 0), -100, 100),
          safeNum(j.wifi?.rssi, 0), clamp(safeNum(j.tempC, 0), -20, 110), safeNum(j.heap, 0), safeNum(j.bo, 0), faultsStr.slice(0, 160),
          Math.max(0, safeNum(j.light?.lux, 0)), Math.max(0, safeNum(j.light?.wm2, 0)), Math.max(0, safeNum(j.astro?.clrWm2, 0)),
          safeNum(j.astro?.el, 0), safeNum(j.astro?.az, 90), clamp(safeNum(j.astro?.aoi, 0), 0, 180), clamp(safeNum(j.astro?.eff, 100), 0, 100),
          Math.max(0, safeNum(j.srv?.moves, 0)),
          pvOk, pvSrc, pvSt, pvV, pvMa, pvW, pvTWh,
          loadV, loadMa, loadW, loadTWh, netWh,
          battComp.soc, String(battComp.battSt || 'OFFLINE').slice(0, 16), Math.max(0, safeNum(j.ina?.mwhMv, 0)),
          Math.max(0, safeNum(j.pwr?.sagMv, 0)), Math.max(0, safeNum(j.pwr?.emiSd, 0))
        ).run();

        // Maintain 1-hour rollup table so /api/energy never scans 30d of raw rows
        const hr = Math.floor(ts / 3600000);
        const cosEffVal = clamp(safeNum(j.astro?.eff, 100), 0, 100);
        await env.DB.prepare(
          `INSERT INTO energy_hourly
           (dev, hr, cnt, sum_pv_w, max_pv_w, sum_load_w, sum_cos, max_pv_ok,
            sum_pv_v, sum_pv_ma, sum_load_v, sum_load_ma,
            min_pv_twh, max_pv_twh, min_load_twh, max_load_twh, min_ts, max_ts)
           VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(dev, hr) DO UPDATE SET
             cnt = cnt + 1,
             sum_pv_w = sum_pv_w + excluded.sum_pv_w,
             max_pv_w = MAX(max_pv_w, excluded.max_pv_w),
             sum_load_w = sum_load_w + excluded.sum_load_w,
             sum_cos = sum_cos + excluded.sum_cos,
             max_pv_ok = MAX(max_pv_ok, excluded.max_pv_ok),
             sum_pv_v = sum_pv_v + excluded.sum_pv_v,
             sum_pv_ma = sum_pv_ma + excluded.sum_pv_ma,
             sum_load_v = sum_load_v + excluded.sum_load_v,
             sum_load_ma = sum_load_ma + excluded.sum_load_ma,
             min_pv_twh = CASE WHEN min_pv_twh <= 0 THEN excluded.min_pv_twh WHEN excluded.min_pv_twh <= 0 THEN min_pv_twh ELSE MIN(min_pv_twh, excluded.min_pv_twh) END,
             max_pv_twh = MAX(max_pv_twh, excluded.max_pv_twh),
             min_load_twh = CASE WHEN min_load_twh <= 0 THEN excluded.min_load_twh WHEN excluded.min_load_twh <= 0 THEN min_load_twh ELSE MIN(min_load_twh, excluded.min_load_twh) END,
             max_load_twh = MAX(max_load_twh, excluded.max_load_twh),
             min_ts = MIN(min_ts, excluded.min_ts),
             max_ts = MAX(max_ts, excluded.max_ts)`
        ).bind(
          dev, hr, pvW, pvW, loadW, cosEffVal, pvOk, pvV, pvMa, loadV, loadMa,
          pvTWh, pvTWh, loadTWh, loadTWh, ts, ts
        ).run();
        for (const k of energyMemCache.keys()) {
          if (k.startsWith(`${dev}:`)) energyMemCache.delete(k);
        }

        // Opportunistic retention prune (> 30 days)
        if (Math.random() < 0.02) {
          const cutoff = ts - 30 * 24 * 60 * 60 * 1000;
          const cutoffHr = Math.floor(cutoff / 3600000);
          await env.DB.prepare('DELETE FROM telemetry_history WHERE ts < ?').bind(cutoff).run();
          await env.DB.prepare('DELETE FROM energy_hourly WHERE hr < ?').bind(cutoffHr).run();
          await env.DB.prepare('DELETE FROM admin_events WHERE ts < ?').bind(cutoff).run();
        }
        return json({ ok: true, ts });
      } catch (err) {
        return json({ ok: false, error: String(err) }, 400);
      }
    }

    // 4. Public Read-Only History Query (1h | 24h | 7d | 30d)
    if (path === '/api/history' && request.method === 'GET') {
      await ensureSchema(env.DB);
      const dev = (url.searchParams.get('dev') || 'rig1').slice(0, 24);
      const range = url.searchParams.get('range') || '24h';
      const rangeMap = { live: 15 * 60e3, '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 };
      const windowMs = rangeMap[range] || 86400e3;
      const since = Date.now() - windowMs;

      const { results } = await env.DB.prepare(
        `SELECT ts, l1_raw, l1_pct, l2_raw, l2_pct, srv_deg, delta, rssi, temp_c, bo, faults,
                lux, wm2, clr_wm2, astro_el, astro_az, aoi_deg, cos_eff,
                pv_ok, pv_v, pv_ma, pv_w, pv_twh, load_v, load_ma, load_w, load_twh, net_wh, batt_soc, batt_st
         FROM telemetry_history WHERE dev = ? AND ts >= ? ORDER BY ts ASC LIMIT 3000`
      ).bind(dev, since).all();

      const rawRows = results || [];
      // Sanitize glitch rows and apply cliff-free compensation on legacy SCC-drop rows
      const rows = rawRows.map((r) => {
        const pvS = sanitizeElectricalPower(r.pv_v, r.pv_ma, r.pv_w, 3500, 60);
        const ldS = sanitizeElectricalPower(r.load_v, Math.abs(safeNum(r.load_ma, 0)), r.load_w, 3500, 60);
        const hasLegacyDrop = !!r.pv_ok && pvS.v >= 12.0 && pvS.v <= 15.0 && (pvS.v - ldS.v) >= 0.30 && ldS.ma < 150;
        const comp = hasLegacyDrop
          ? computeCompensatedBatt(ldS.v, ldS.ma, true, pvS.v, pvS.ma, 0, r.batt_soc, r.batt_st)
          : { effV: ldS.v, soc: clampVal(safeNum(r.batt_soc, 0), 0, 100), battSt: r.batt_st || 'OFFLINE' };
        return {
          ...r,
          pv_v: pvS.v,
          pv_ma: pvS.ma,
          pv_w: r.pv_ok ? pvS.w : clampVal(safeNum(r.pv_w, 0), 0, 60),
          load_v: ldS.v,
          load_ma: ldS.ma,
          load_w: ldS.w,
          batt_soc: hasLegacyDrop ? Math.max(clampVal(safeNum(r.batt_soc, 0), 0, 100), comp.soc) : clampVal(safeNum(r.batt_soc, 0), 0, 100),
          eff_load_v: comp.effV,
          batt_st: comp.battSt
        };
      });

      const maxPts = 240;
      let points = rows;
      if (rows.length > maxPts) {
        points = [];
        const avgKey = (slice, key, d = 2) => {
          const val = slice.reduce((s, x) => s + safeNum(x[key], 0), 0) / slice.length;
          const factor = 10 ** d;
          return Math.round(val * factor) / factor;
        };
        for (let i = 0; i < maxPts; i++) {
          const start = Math.floor((i * rows.length) / maxPts);
          const end = Math.max(start + 1, Math.floor(((i + 1) * rows.length) / maxPts));
          const sl = rows.slice(start, end);
          const lastPt = sl[sl.length - 1];
          points.push({
            ...lastPt,
            l1_pct: avgKey(sl, 'l1_pct', 0),
            l2_pct: avgKey(sl, 'l2_pct', 0),
            l1_raw: avgKey(sl, 'l1_raw', 0),
            l2_raw: avgKey(sl, 'l2_raw', 0),
            srv_deg: avgKey(sl, 'srv_deg', 0),
            rssi: avgKey(sl, 'rssi', 0),
            temp_c: avgKey(sl, 'temp_c', 1),
            lux: avgKey(sl, 'lux', 0),
            wm2: avgKey(sl, 'wm2', 1),
            clr_wm2: avgKey(sl, 'clr_wm2', 1),
            astro_el: avgKey(sl, 'astro_el', 1),
            astro_az: avgKey(sl, 'astro_az', 1),
            aoi_deg: avgKey(sl, 'aoi_deg', 1),
            cos_eff: avgKey(sl, 'cos_eff', 1),
            pv_v: avgKey(sl, 'pv_v', 2),
            pv_ma: avgKey(sl, 'pv_ma', 0),
            pv_w: avgKey(sl, 'pv_w', 2),
            load_v: avgKey(sl, 'load_v', 2),
            eff_load_v: avgKey(sl, 'eff_load_v', 2),
            load_ma: avgKey(sl, 'load_ma', 0),
            load_w: avgKey(sl, 'load_w', 2),
            batt_soc: avgKey(sl, 'batt_soc', 0)
          });
        }
      }

      let sum1 = 0, sum2 = 0, sumCos = 0, maxTemp = 0, maxBo = 0, maxPvW = 0;
      for (const r of rows) {
        sum1 += r.l1_pct || 0;
        sum2 += r.l2_pct || 0;
        sumCos += Number(r.cos_eff ?? 100);
        if ((r.temp_c || 0) > maxTemp) maxTemp = r.temp_c;
        if ((r.bo || 0) > maxBo) maxBo = r.bo;
        if (Number(r.pv_w || 0) > maxPvW) maxPvW = Number(r.pv_w || 0);
      }
      const last = rows.length ? rows[rows.length - 1] : null;

      return json({
        ok: true,
        dev,
        range,
        disclaimer: buildDisclaimerPayload(),
        total: rows.length,
        summary: {
          avgL1: rows.length ? Math.round(sum1 / rows.length) : 0,
          avgL2: rows.length ? Math.round(sum2 / rows.length) : 0,
          avgCosEff: rows.length ? Math.round((sumCos / rows.length) * 10) / 10 : 0,
          maxPvW: Math.round(maxPvW * 100) / 100,
          latestNetWh: last ? Math.round(Number(last.net_wh || 0) * 100) / 100 : 0,
          maxTemp: Math.round(maxTemp * 10) / 10,
          maxBo
        },
        points: points.map(r => ({
          ts: r.ts, p1: r.l1_pct, p2: r.l2_pct, r1: r.l1_raw, r2: r.l2_raw,
          deg: r.srv_deg, rssi: r.rssi, tempC: r.temp_c,
          lux: r.lux ?? 0, wm2: r.wm2 ?? 0, clrWm2: r.clr_wm2 ?? 0,
          el: r.astro_el ?? 0, az: r.astro_az ?? 90, aoi: r.aoi_deg ?? 0, cosEff: r.cos_eff ?? 100,
          pvOk: !!r.pv_ok, pvV: r.pv_v ?? 0, pvMa: r.pv_ma ?? 0, pvW: r.pv_w ?? 0, pvTWh: r.pv_twh ?? 0,
          loadV: r.load_v ?? 0, effLoadV: r.eff_load_v ?? r.load_v ?? 0, loadMa: r.load_ma ?? 0, loadW: r.load_w ?? 0, loadTWh: r.load_twh ?? 0,
          netWh: r.net_wh ?? 0, soc: r.batt_soc ?? 0, battSt: r.batt_st || 'OFFLINE'
        }))
      });
    }

    // 5. Flat Thesis CSV History Export (live | 1h | 24h | 7d | 30d; section: all | monitor | servo | energy)
    if (path === '/api/history.csv' && request.method === 'GET') {
      await ensureSchema(env.DB);
      const dev = (url.searchParams.get('dev') || 'rig1').slice(0, 24);
      const range = url.searchParams.get('range') || '7d';
      const rawSection = (url.searchParams.get('section') || 'all').toLowerCase();
      const rangeMap = { live: 15 * 60e3, '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 };
      const windowMs = rangeMap[range] || 7 * 86400e3;
      const since = Date.now() - windowMs;

      const { results } = await env.DB.prepare(
        `SELECT ts, dev, l1_raw, l1_mv, l1_pct, l2_raw, l2_mv, l2_pct,
                lux, wm2, clr_wm2, astro_el, astro_az, aoi_deg, cos_eff,
                srv_deg, srv_mode, srv_moves, dec, delta,
                pv_ok, pv_src, pv_st, pv_v, pv_ma, pv_w, pv_twh,
                load_v, load_ma, load_w, load_twh, net_wh, batt_soc, batt_st, mwh_mv,
                sag_3v3, emi_sd, rssi, temp_c, heap, bo, faults
         FROM telemetry_history WHERE dev = ? AND ts >= ? ORDER BY ts ASC LIMIT 10000`
      ).bind(dev, since).all();

      const ALL_COLS = [
        ['ts_iso', r => new Date(r.ts).toISOString()], ['dev', r => r.dev],
        ['ldr1_raw', r => r.l1_raw ?? 0], ['ldr1_mv', r => r.l1_mv ?? 0], ['ldr1_pct', r => r.l1_pct ?? 0],
        ['ldr2_raw', r => r.l2_raw ?? 0], ['ldr2_mv', r => r.l2_mv ?? 0], ['ldr2_pct', r => r.l2_pct ?? 0],
        ['lux', r => r.lux ?? 0], ['ldr_irr_wm2', r => r.wm2 ?? 0], ['clear_sky_wm2', r => r.clr_wm2 ?? 0],
        ['astro_el_deg', r => r.astro_el ?? 0], ['astro_az_deg', r => r.astro_az ?? 90],
        ['aoi_deg', r => r.aoi_deg ?? 0], ['cos_eff_pct', r => r.cos_eff ?? 100],
        ['servo_deg', r => r.srv_deg ?? 90], ['servo_mode', r => r.srv_mode || 'AUTO'],
        ['servo_moves', r => r.srv_moves ?? 0], ['decision', r => r.dec || 'HOLD'], ['delta_pct', r => r.delta ?? 0],
        ['pv_ok', r => r.pv_ok ?? 0], ['pv_src', r => r.pv_src || 'EST_OPTIC'], ['pv_st', r => r.pv_st || 'DARK'],
        ['pv_v', r => r.pv_v ?? 0], ['pv_ma', r => r.pv_ma ?? 0], ['pv_w', r => r.pv_w ?? 0], ['pv_today_wh', r => r.pv_twh ?? 0],
        ['load_v', r => r.load_v ?? 0], ['load_ma', r => r.load_ma ?? 0], ['load_w', r => r.load_w ?? 0], ['load_today_wh', r => r.load_twh ?? 0],
        ['net_wh', r => r.net_wh ?? 0], ['batt_soc', r => r.batt_soc ?? 0], ['batt_state', r => r.batt_st || 'OFFLINE'],
        ['mwh_per_move', r => r.mwh_mv ?? 0],
        ['rail3v3_sag_mv', r => r.sag_3v3 ?? 0], ['emi_sd', r => r.emi_sd ?? 0],
        ['rssi', r => r.rssi ?? 0], ['temp_c', r => r.temp_c ?? 0], ['heap', r => r.heap ?? 0],
        ['bo', r => r.bo ?? 0], ['faults', r => r.faults || '']
      ];
      const SECTION_ALLOW = {
        monitor: new Set(['ts_iso', 'dev', 'ldr1_raw', 'ldr1_mv', 'ldr1_pct', 'ldr2_raw', 'ldr2_mv', 'ldr2_pct', 'lux', 'ldr_irr_wm2', 'clear_sky_wm2', 'astro_el_deg', 'astro_az_deg', 'aoi_deg', 'cos_eff_pct', 'rail3v3_sag_mv', 'emi_sd', 'rssi', 'temp_c', 'heap', 'bo', 'faults']),
        servo: new Set(['ts_iso', 'dev', 'servo_deg', 'servo_mode', 'servo_moves', 'decision', 'delta_pct', 'ldr1_pct', 'ldr2_pct', 'cos_eff_pct', 'mwh_per_move', 'load_ma', 'load_w', 'faults']),
        energy: new Set(['ts_iso', 'dev', 'pv_ok', 'pv_src', 'pv_st', 'pv_v', 'pv_ma', 'pv_w', 'pv_today_wh', 'load_v', 'load_ma', 'load_w', 'load_today_wh', 'net_wh', 'batt_soc', 'batt_state', 'mwh_per_move', 'lux', 'clear_sky_wm2', 'cos_eff_pct'])
      };
      const section = SECTION_ALLOW[rawSection] ? rawSection : 'all';
      const cols = section === 'all' ? ALL_COLS : ALL_COLS.filter(([name]) => SECTION_ALLOW[section].has(name));

      const header = cols.map(([name]) => name).join(',');
      const lines = [header];
      for (const r of (results || [])) {
        lines.push(cols.map(([, fn]) => csvCell(fn(r))).join(','));
      }

      const fileSuffix = section === 'all' ? `${dev}-${range}` : `${dev}-${section}-${range}`;
      return new Response(lines.join('\n') + '\n', {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="solartracker-${fileSuffix}.csv"`,
          'X-Measurement-Disclaimer': MEASUREMENT_DISCLAIMER_HEADER,
          ...CORS
        }
      });
    }

    // 6. Multi-Horizon Energy Flow, Component Usage & Waste Breakdown (1m | 1h | 24h | 7d | 30d)
    if (path === '/api/energy' && request.method === 'GET') {
      await ensureSchema(env.DB);
      const dev = (url.searchParams.get('dev') || 'rig1').slice(0, 24);
      const horizon = url.searchParams.get('horizon') || '24h';
      const now = Date.now();
      const cacheKey = `${dev}:${horizon}`;
      const memHit = energyMemCache.get(cacheKey);
      if (memHit && (now - memHit.ts) < ENERGY_CACHE_TTL_MS) {
        return new Response(memHit.body, {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, 'Cache-Control': 'public, max-age=60' }
        });
      }
      const edgeCache = (typeof caches !== 'undefined' && caches.default) ? caches.default : null;
      if (edgeCache) {
        const edgeHit = await edgeCache.match(request);
        if (edgeHit) return edgeHit;
      }

      const since30dHr = Math.floor((now - 30 * 86400e3) / 3600000);
      const since1h = now - 3600e3;

      const [hourlyRes, recentRes] = await Promise.all([
        env.DB.prepare(
          `SELECT hr, cnt,
                  (sum_pv_w / MAX(1, cnt)) AS avg_pv_w, max_pv_w,
                  (sum_load_w / MAX(1, cnt)) AS avg_load_w,
                  (sum_cos / MAX(1, cnt)) AS avg_cos,
                  max_pv_ok,
                  (sum_pv_v / MAX(1, cnt)) AS avg_pv_v,
                  (sum_pv_ma / MAX(1, cnt)) AS avg_pv_ma,
                  (sum_load_v / MAX(1, cnt)) AS avg_load_v,
                  (sum_load_ma / MAX(1, cnt)) AS avg_load_ma,
                  min_pv_twh, max_pv_twh, min_load_twh, max_load_twh,
                  min_ts, max_ts
           FROM energy_hourly
           WHERE dev = ? AND hr >= ?
           ORDER BY hr ASC
           LIMIT 800`
        ).bind(dev, since30dHr).all(),
        env.DB.prepare(
          `SELECT ts, pv_w, load_w, cos_eff, pv_ok, pv_v, pv_ma, load_v, load_ma, lux
           FROM telemetry_history
           WHERE dev = ? AND ts >= ?
           ORDER BY ts DESC
           LIMIT 65`
        ).bind(dev, since1h).all()
      ]);

      const hrRows = hourlyRes.results || [];
      const recRows = (recentRes.results || []).slice().reverse();

      const h1m = EMPTY_ENERGY();
      const h1h = EMPTY_ENERGY();
      const h24h = EMPTY_ENERGY();
      const h7d = EMPTY_ENERGY();
      const h30d = EMPTY_ENERGY();

      const since1m = now - 60e3;
      const since24h = now - 86400e3;
      const since7d = now - 7 * 86400e3;

      // Integrate high-res recent rows for 1m & 1h
      for (let i = 0; i < recRows.length; i++) {
        const r = recRows[i];
        const nextTs = i + 1 < recRows.length ? recRows[i + 1].ts : now;
        const rawDtH = Math.max(0, Math.min(0.25, (nextTs - r.ts) / 3600000));
        const dtH = rawDtH > 0 ? rawDtH : (1 / 60);
        const rates = computePowerRates(r);
        if (r.ts >= since1m) addEnergySlice(h1m, rates, Math.min(dtH, 1 / 60), rates.pvW);
        if (r.ts >= since1h) addEnergySlice(h1h, rates, dtH, rates.pvW);
      }

      // Integrate 30d hourly buckets for 24h, 7d, 30d (reconciled with ESP32 daily cumulative Wh counters)
      const hourSeriesMap = new Map();
      const hourRawMap = new Map();
      let prevDayKey = '';
      let prevMaxPvTwh = 0;
      let prevMaxLoadTwh = 0;
      let hasPrevDayHr = false;

      for (const hr of hrRows) {
        const hrTs = Number(hr.hr) * 3600000;
        const dayKey = new Date(hrTs + 7 * 3600000).toISOString().slice(0, 10);
        if (dayKey !== prevDayKey) {
          prevDayKey = dayKey;
          prevMaxPvTwh = 0;
          prevMaxLoadTwh = 0;
          hasPrevDayHr = false;
        }
        const spanH = Math.max(0, (Number(hr.max_ts) - Number(hr.min_ts)) / 3600000) + (1 / 60);
        const dtH = Math.min(1.0, Math.max(spanH, Math.min(1.0, Number(hr.cnt || 1) / 60)));

        const maxPt = safeNum(hr.max_pv_twh, 0);
        const minPt = safeNum(hr.min_pv_twh, 0);
        const avgPvW = safeNum(hr.avg_pv_w, 0);
        const usePvCounter = maxPt > 0 && (hasPrevDayHr || Number(hr.cnt || 0) >= 2 || maxPt <= avgPvW * 1.15);
        let effPvW = avgPvW;
        if (usePvCounter) {
          const deltaPvWh = !hasPrevDayHr
            ? maxPt
            : (maxPt >= prevMaxPvTwh ? (maxPt - prevMaxPvTwh) : Math.max(0, maxPt - minPt));
          prevMaxPvTwh = Math.max(prevMaxPvTwh, maxPt);
          effPvW = dtH > 0 ? Math.min(60, deltaPvWh / dtH) : avgPvW;
        }

        const maxLt = safeNum(hr.max_load_twh, 0);
        const minLt = safeNum(hr.min_load_twh, 0);
        const avgLdW = safeNum(hr.avg_load_w, 0);
        const useLoadCounter = maxLt > 0 && (hasPrevDayHr || Number(hr.cnt || 0) >= 2 || maxLt <= avgLdW * 1.15);
        let effLoadW = avgLdW;
        if (useLoadCounter) {
          const deltaLdWh = !hasPrevDayHr
            ? maxLt
            : (maxLt >= prevMaxLoadTwh ? (maxLt - prevMaxLoadTwh) : Math.max(0, maxLt - minLt));
          prevMaxLoadTwh = Math.max(prevMaxLoadTwh, maxLt);
          effLoadW = dtH > 0 ? Math.min(60, deltaLdWh / dtH) : avgLdW;
        }
        hasPrevDayHr = true;

        const rates = computePowerRates({ ...hr, avg_pv_w: effPvW, avg_load_w: effLoadW });
        const slice = EMPTY_ENERGY();
        addEnergySlice(slice, rates, dtH, Number(hr.max_pv_w || rates.pvW));
        hourRawMap.set(Number(hr.hr), { ts: hrTs, acc: slice });
        hourSeriesMap.set(Number(hr.hr), { ts: hrTs, ...roundEnergy(slice) });

        if (hrTs >= since24h) addEnergySlice(h24h, rates, dtH, Number(hr.max_pv_w || rates.pvW));
        if (hrTs >= since7d) addEnergySlice(h7d, rates, dtH, Number(hr.max_pv_w || rates.pvW));
        addEnergySlice(h30d, rates, dtH, Number(hr.max_pv_w || rates.pvW));
      }

      // Build requested series
      let series = [];
      if (horizon === '1m' || horizon === '1h') {
        const cutoff = horizon === '1m' ? since1m : since1h;
        const filtered = recRows.filter(r => r.ts >= cutoff);
        series = filtered.map((r, idx) => {
          const nextTs = idx + 1 < filtered.length ? filtered[idx + 1].ts : now;
          const dtH = Math.max(1 / 3600, Math.min(0.1, (nextTs - r.ts) / 3600000));
          const acc = EMPTY_ENERGY();
          const rates = computePowerRates(r);
          addEnergySlice(acc, rates, dtH, rates.pvW);
          return { ts: r.ts, ...roundEnergy(acc) };
        });
      } else if (horizon === '24h') {
        const endHr = Math.floor(now / 3600000);
        for (let h = endHr - 23; h <= endHr; h++) {
          const item = hourSeriesMap.get(h);
          series.push(item || { ts: h * 3600000, ...roundEnergy(EMPTY_ENERGY()) });
        }
      } else {
        const days = horizon === '30d' ? 30 : 7;
        const dayMap = new Map();
        const cutoff = now - days * 86400e3;
        for (const [, item] of hourRawMap.entries()) {
          if (item.ts < cutoff) continue;
          const dKey = new Date(item.ts + 7 * 3600000).toISOString().slice(0, 10); // WIB day
          const cur = dayMap.get(dKey) || { ts: item.ts, label: dKey, ...EMPTY_ENERGY() };
          for (const k of Object.keys(EMPTY_ENERGY())) {
            if (k === 'peakPvW') cur[k] = Math.max(cur[k], item.acc[k] || 0);
            else if (k !== 'avgCosEff') cur[k] += (item.acc[k] || 0);
          }
          dayMap.set(dKey, cur);
        }
        series = [...dayMap.values()].map(d => ({ ts: d.ts, label: d.label, ...roundEnergy(d) }));
      }

      const lastRow = recRows.length ? recRows[recRows.length - 1] : null;
      const latestPvOk = !!(lastRow && Number(lastRow.pv_ok) === 1);
      const instRates = lastRow ? computePowerRates(lastRow) : computePowerRates({});
      const refH = h24h.activeHours > 0 ? h24h : (h1h.activeHours > 0 ? h1h : h1m);
      const baseH = Math.max(0.0002, refH.activeHours || 0);
      const avgPvPerH = (refH.pvWh || 0) / baseH;
      const avgTrackerPerH = ((refH.servoWh || 0) + (refH.idle12vWh || 0) + (refH.esp32Wh || 0) + (refH.sensorsWh || 0)) / baseH;
      const avgWastePerH = (refH.wasteWh || 0) / baseH;
      const r2 = (v) => Math.round(safeNum(v, 0) * 100) / 100;
      const r3 = (v) => Math.round(safeNum(v, 0) * 1000) / 1000;
      const perDayWh = r2(h7d.activeHours >= 12 ? (h7d.pvWh / Math.max(1, h7d.activeHours / 24)) : avgPvPerH * 10);
      const loadPerDayWh = r2(avgTrackerPerH * 24);

      const bodyStr = JSON.stringify({
        ok: true,
        dev,
        horizon,
        disclaimer: buildDisclaimerPayload(),
        pvOk: latestPvOk,
        pvSrc: latestPvOk ? 'INA219_0x41' : 'EST_OPTIC',
        instant: {
          pvV: r2(instRates.pvV),
          pvMa: Math.round(safeNum(instRates.pvMa, 0)),
          pvW: r2(instRates.pvW),
          pvPotentialW: r2(instRates.pvPotentialW),
          loadV: r2(instRates.measLoadV),
          loadMa: Math.round(safeNum(instRates.measLoadMa, 0)),
          load12vW: r2(instRates.load12vW),
          servoW: r2(instRates.servoW),
          idle12vW: r2(instRates.idle12vW),
          esp32W: r2(instRates.esp32W),
          sensorsW: r3(instRates.sensorsW),
          ups5vW: r3(instRates.ups5vW),
          upsOutW: r3(instRates.upsOutW),
          trackerTotalW: r2(instRates.trackerTotalW),
          battInW: r2(instRates.battInW),
          battChargeGrossW: r2(instRates.battChargeGrossW),
          battOutW: r2(instRates.battOutW),
          battNetW: r2(instRates.battInW - instRates.battOutW),
          lossAoiW: r2(instRates.lossAoiW),
          lossBuckW: r2(instRates.lossBuckW),
          lossSccW: r2(instRates.lossSccW),
          lossBattW: r2(instRates.lossBattW),
          lossUpsW: r3(instRates.lossUpsW),
          wasteW: r2(instRates.wasteW),
          usefulW: r2(instRates.usefulW),
          sysEffPct: r2(instRates.sysEffPct)
        },
        horizons: {
          '1m': roundEnergy(h1m),
          '1h': roundEnergy(h1h),
          '24h': roundEnergy(h24h),
          '7d': roundEnergy(h7d),
          '30d': roundEnergy(h30d)
        },
        rates: {
          perHourWh: r2(avgPvPerH),
          perDayWh,
          perWeekWh: r2(h30d.activeHours >= 24 ? (h30d.pvWh / Math.max(1, h30d.activeHours / 168)) : avgPvPerH * 70),
          perMonthWh: r2(h30d.activeHours >= 48 ? h30d.pvWh * (720 / h30d.activeHours) : avgPvPerH * 300),
          loadPerHourWh: r2(avgTrackerPerH),
          loadPerDayWh,
          loadPerWeekWh: r2(avgTrackerPerH * 168),
          loadPerMonthWh: r2(avgTrackerPerH * 720),
          wastePerDayWh: r2(avgWastePerH * 10),
          netPerDayWh: r2(perDayWh - loadPerDayWh)
        },
        series
      });
      energyMemCache.set(cacheKey, { ts: now, body: bodyStr });
      if (energyMemCache.size > 32) {
        energyMemCache.delete(energyMemCache.keys().next().value);
      }
      const resp = new Response(bodyStr, {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, 'Cache-Control': 'public, max-age=60' }
      });
      if (edgeCache) {
        try { await edgeCache.put(request, resp.clone()); } catch {}
      }
      return resp;
    }

    return json({ ok: false, error: 'Not found' }, 404);
  }
};
