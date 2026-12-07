import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './index.js';

function createMockD1() {
  const tables = new Map();
  const indexes = new Set();

  function parseCreateTableColumns(sql) {
    const start = sql.indexOf('(');
    const end = sql.lastIndexOf(')');
    const body = sql.slice(start + 1, end);
    const cols = [];
    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim().replace(/,$/, '');
      if (!line) continue;
      const name = line.split(/\s+/)[0];
      if (name) cols.push(name);
    }
    return cols;
  }

  return {
    _tables: tables,
    _indexes: indexes,
    prepare(sql) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      let boundArgs = [];
      const stmt = {
        bind(...args) {
          boundArgs = args;
          return stmt;
        },
        async run() {
          if (/^CREATE TABLE IF NOT EXISTS telemetry_history/i.test(normalized)) {
            if (!tables.has('telemetry_history')) {
              tables.set('telemetry_history', { cols: parseCreateTableColumns(sql), rows: [] });
            }
            return { success: true };
          }
          if (/^CREATE TABLE IF NOT EXISTS admin_events/i.test(normalized)) {
            if (!tables.has('admin_events')) {
              tables.set('admin_events', { cols: parseCreateTableColumns(sql), rows: [] });
            }
            return { success: true };
          }
          if (/^CREATE TABLE IF NOT EXISTS energy_hourly/i.test(normalized)) {
            if (!tables.has('energy_hourly')) {
              tables.set('energy_hourly', { cols: parseCreateTableColumns(sql), rows: [] });
            }
            return { success: true };
          }
          if (/^CREATE TABLE IF NOT EXISTS measurement_disclaimers/i.test(normalized)) {
            if (!tables.has('measurement_disclaimers')) {
              tables.set('measurement_disclaimers', { cols: parseCreateTableColumns(sql), rows: [] });
            }
            return { success: true };
          }
          if (/^INSERT OR REPLACE INTO measurement_disclaimers/i.test(normalized)) {
            const tbl = tables.get('measurement_disclaimers');
            if (!tbl) throw new Error('no such table: measurement_disclaimers');
            const [key, scope, method, sensor_ref, summary, updated_at] = boundArgs;
            const idx = tbl.rows.findIndex(r => r.key === key);
            const rec = { key, scope, method, sensor_ref, summary, updated_at };
            if (idx >= 0) tbl.rows[idx] = rec;
            else tbl.rows.push(rec);
            return { success: true };
          }
          if (/^INSERT OR IGNORE INTO energy_hourly/i.test(normalized)) {
            return { success: true };
          }
          if (/^INSERT INTO energy_hourly/i.test(normalized)) {
            const tbl = tables.get('energy_hourly');
            if (!tbl) throw new Error('no such table: energy_hourly');
            const [dev, hr, pvW, , loadW, cosEff, pvOk, pvV, pvMa, loadV, loadMa, minPvTWh, maxPvTWh, minLoadTWh, maxLoadTWh, tsMin, tsMax] = boundArgs;
            let row = tbl.rows.find(r => r.dev === dev && r.hr === hr);
            if (!row) {
              row = {
                dev, hr, cnt: 1, sum_pv_w: pvW, max_pv_w: pvW, sum_load_w: loadW,
                sum_cos: cosEff, max_pv_ok: pvOk, sum_pv_v: pvV, sum_pv_ma: pvMa,
                sum_load_v: loadV, sum_load_ma: loadMa,
                min_pv_twh: minPvTWh, max_pv_twh: maxPvTWh,
                min_load_twh: minLoadTWh, max_load_twh: maxLoadTWh,
                min_ts: tsMin, max_ts: tsMax
              };
              tbl.rows.push(row);
            } else {
              row.cnt += 1;
              row.sum_pv_w += pvW;
              row.max_pv_w = Math.max(row.max_pv_w, pvW);
              row.sum_load_w += loadW;
              row.sum_cos += cosEff;
              row.max_pv_ok = Math.max(row.max_pv_ok, pvOk);
              row.sum_pv_v += pvV;
              row.sum_pv_ma += pvMa;
              row.sum_load_v += loadV;
              row.sum_load_ma += loadMa;
              row.min_pv_twh = row.min_pv_twh <= 0 ? minPvTWh : (minPvTWh <= 0 ? row.min_pv_twh : Math.min(row.min_pv_twh, minPvTWh));
              row.max_pv_twh = Math.max(row.max_pv_twh, maxPvTWh);
              row.min_load_twh = row.min_load_twh <= 0 ? minLoadTWh : (minLoadTWh <= 0 ? row.min_load_twh : Math.min(row.min_load_twh, minLoadTWh));
              row.max_load_twh = Math.max(row.max_load_twh, maxLoadTWh);
              row.min_ts = Math.min(row.min_ts, tsMin);
              row.max_ts = Math.max(row.max_ts, tsMax);
            }
            return { success: true };
          }
          if (/^ALTER TABLE energy_hourly ADD COLUMN/i.test(normalized)) {
            const tbl = tables.get('energy_hourly');
            if (!tbl) throw new Error('no such table: energy_hourly');
            const m = normalized.match(/ADD COLUMN\s+(\S+)/i);
            if (m && !tbl.cols.includes(m[1])) tbl.cols.push(m[1]);
            return { success: true };
          }
          if (/^CREATE INDEX IF NOT EXISTS/i.test(normalized)) {
            const m = normalized.match(/CREATE INDEX IF NOT EXISTS\s+(\S+)/i);
            if (m) indexes.add(m[1]);
            return { success: true };
          }
          if (/^ALTER TABLE telemetry_history ADD COLUMN/i.test(normalized)) {
            const tbl = tables.get('telemetry_history');
            if (!tbl) throw new Error('no such table: telemetry_history');
            const m = normalized.match(/ADD COLUMN\s+(\S+)/i);
            if (m && !tbl.cols.includes(m[1])) tbl.cols.push(m[1]);
            return { success: true };
          }
          if (/^INSERT INTO telemetry_history/i.test(normalized)) {
            const tbl = tables.get('telemetry_history');
            if (!tbl) throw new Error('no such table: telemetry_history');
            const colMatch = normalized.match(/\(([^)]+)\)\s+VALUES/i);
            const insertCols = colMatch[1].split(',').map(s => s.trim());
            const row = { id: tbl.rows.length + 1 };
            insertCols.forEach((c, idx) => { row[c] = boundArgs[idx]; });
            tbl.rows.push(row);
            return { success: true };
          }
          if (/^INSERT INTO admin_events/i.test(normalized)) {
            const tbl = tables.get('admin_events');
            if (!tbl) throw new Error('no such table: admin_events');
            const colMatch = normalized.match(/\(([^)]+)\)\s+VALUES/i);
            const insertCols = colMatch[1].split(',').map(s => s.trim());
            const row = { id: tbl.rows.length + 1 };
            insertCols.forEach((c, idx) => { row[c] = boundArgs[idx]; });
            tbl.rows.push(row);
            return { success: true };
          }
          if (/^DELETE FROM/i.test(normalized)) {
            return { success: true };
          }
          throw new Error(`Unsupported mock D1 run SQL: ${normalized}`);
        },
        async all() {
          if (/^PRAGMA table_info\(telemetry_history\)/i.test(normalized)) {
            const tbl = tables.get('telemetry_history');
            if (!tbl) throw new Error('no such table: telemetry_history');
            return { results: tbl.cols.map(name => ({ name })) };
          }
          if (/^PRAGMA table_info\(energy_hourly\)/i.test(normalized)) {
            const tbl = tables.get('energy_hourly');
            if (!tbl) throw new Error('no such table: energy_hourly');
            return { results: tbl.cols.map(name => ({ name })) };
          }
          if (/FROM energy_hourly/i.test(normalized)) {
            const tbl = tables.get('energy_hourly');
            if (!tbl) throw new Error('no such table: energy_hourly');
            if (/LIMIT 1$/i.test(normalized)) {
              return { results: tbl.rows.slice(0, 1) };
            }
            const [dev, sinceHr] = boundArgs;
            const results = tbl.rows
              .filter(r => r.dev === dev && r.hr >= sinceHr)
              .sort((a, b) => a.hr - b.hr)
              .map(r => ({
                hr: r.hr,
                cnt: r.cnt,
                avg_pv_w: r.sum_pv_w / Math.max(1, r.cnt),
                max_pv_w: r.max_pv_w,
                avg_load_w: r.sum_load_w / Math.max(1, r.cnt),
                avg_cos: r.sum_cos / Math.max(1, r.cnt),
                max_pv_ok: r.max_pv_ok,
                avg_pv_v: r.sum_pv_v / Math.max(1, r.cnt),
                avg_pv_ma: r.sum_pv_ma / Math.max(1, r.cnt),
                avg_load_v: r.sum_load_v / Math.max(1, r.cnt),
                avg_load_ma: (r.sum_load_ma || 0) / Math.max(1, r.cnt),
                min_pv_twh: r.min_pv_twh || 0,
                max_pv_twh: r.max_pv_twh || 0,
                min_load_twh: r.min_load_twh || 0,
                max_load_twh: r.max_load_twh || 0,
                min_ts: r.min_ts,
                max_ts: r.max_ts
              }));
            return { results };
          }
          if (/FROM admin_events/i.test(normalized)) {
            const tbl = tables.get('admin_events');
            if (!tbl) throw new Error('no such table: admin_events');
            let rows = [...tbl.rows];
            if (/WHERE dev = \?/i.test(normalized)) {
              const dev = boundArgs[0];
              rows = rows.filter(r => r.dev === dev);
            }
            rows.sort((a, b) => b.ts - a.ts);
            const limit = Number(boundArgs[boundArgs.length - 1] || 40);
            return { results: rows.slice(0, limit) };
          }
          if (/FROM measurement_disclaimers/i.test(normalized)) {
            const tbl = tables.get('measurement_disclaimers');
            if (!tbl) throw new Error('no such table: measurement_disclaimers');
            const rows = [...tbl.rows].sort((a, b) => String(a.key).localeCompare(String(b.key)));
            return { results: rows };
          }
          if (/FROM telemetry_history/i.test(normalized)) {
            const tbl = tables.get('telemetry_history');
            if (!tbl) throw new Error('no such table: telemetry_history');
            const [dev, since] = boundArgs;
            const filtered = tbl.rows.filter(r => r.dev === dev && r.ts >= since);
            if (/GROUP BY hr/i.test(normalized)) {
              const buckets = new Map();
              for (const r of filtered) {
                const hr = Math.floor(r.ts / 3600000);
                if (!buckets.has(hr)) buckets.set(hr, []);
                buckets.get(hr).push(r);
              }
              const avg = (arr, k) => arr.reduce((s, x) => s + Number(x[k] || 0), 0) / arr.length;
              const max = (arr, k) => Math.max(...arr.map(x => Number(x[k] || 0)));
              const min = (arr, k) => Math.min(...arr.map(x => Number(x[k] || 0)));
              const results = [...buckets.entries()]
                .sort((a, b) => a[0] - b[0])
                .map(([hr, arr]) => ({
                  hr,
                  cnt: arr.length,
                  avg_pv_w: avg(arr, 'pv_w'),
                  max_pv_w: max(arr, 'pv_w'),
                  avg_load_w: avg(arr, 'load_w'),
                  avg_cos: avg(arr, 'cos_eff'),
                  max_pv_ok: max(arr, 'pv_ok'),
                  avg_pv_v: avg(arr, 'pv_v'),
                  avg_pv_ma: avg(arr, 'pv_ma'),
                  avg_load_v: avg(arr, 'load_v'),
                  min_ts: min(arr, 'ts'),
                  max_ts: max(arr, 'ts')
                }));
              return { results };
            }
            const sorted = [...filtered].sort((a, b) => (/ORDER BY ts DESC/i.test(normalized) ? b.ts - a.ts : a.ts - b.ts));
            const limMatch = normalized.match(/LIMIT\s+(\d+)/i);
            const lim = limMatch ? Number(limMatch[1]) : 240;
            return { results: sorted.slice(0, lim) };
          }
          throw new Error(`Unsupported mock D1 all SQL: ${normalized}`);
        }
      };
      return stmt;
    }
  };
}

function makeEnv(db) {
  return {
    DB: db,
    ADMIN_USER: 'admin',
    ADMIN_PASS: 'secret-pass',
    SUPERADMIN_PASS: 'superadmin00',
    INGEST_KEY: 'test-ingest-key',
    TOKEN_SECRET: 'super-secret-hmac-key'
  };
}

test('Worker bootstraps brand-new D1 schema, ingests telemetry (ignoring legacy j.ups), logs admin events, and computes energy/CSV', async () => {
  const db = createMockD1();
  const env = makeEnv(db);

  // 1. Ingest into brand-new empty D1 DB must auto-create telemetry_history & admin_events (even if an older ESP32 includes j.ups)
  const ingestReq = new Request('https://example.workers.dev/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Ingest-Key': 'test-ingest-key' },
    body: JSON.stringify({
      mqtt: { dev: 'rig1' },
      l1: { raw: 2100, mv: 1690, pct: 60 },
      l2: { raw: 2050, mv: 1650, pct: 58 },
      srv: { deg: 88, mode: 'AUTO', moves: 12 },
      dec: 'HOLD',
      delta: 2,
      tempC: 39.5,
      light: { lux: 28000, wm2: 254.5 },
      astro: { el: 52, az: 110, aoi: 4, eff: 99.8, clrWm2: 720 },
      ina: { busV: 12.82, ma: 48, w: 0.62, tWh: 0.45, soc: 88, st: 'CHARGING', mwhMv: 37.5 },
      pv: { ok: true, src: 'INA219_0x41', st: 'PRODUCING', busV: 17.01, ma: 410, w: 6.97, tWh: 4.21, netWh: 3.76 },
      ups: { hw: true, batV: 3.92, vinV: 5.04, chg: true, pct: 76, ma: 160, useW: 0.94 },
      pwr: { sagMv: 18, emiSd: 7 },
      faults: []
    })
  });
  const ingestRes = await worker.fetch(ingestReq, env);
  assert.equal(ingestRes.status, 200);
  const ingestData = await ingestRes.json();
  assert.equal(ingestData.ok, true);
  assert.ok(db._tables.has('telemetry_history'));
  assert.ok(db._tables.has('admin_events'));
  assert.ok(db._tables.has('measurement_disclaimers'));
  assert.equal(db._tables.get('measurement_disclaimers').rows.length, 4);
  assert.ok(db._indexes.has('idx_telem_dev_ts'));
  assert.ok(db._indexes.has('idx_events_ts'));
  assert.ok(!db._tables.get('telemetry_history').cols.some((c) => c.startsWith('ups_')), 'No ups_* columns in D1 schema');

  // 2. Query /api/history, /api/disclaimers and verify PV sync + disclaimers without UPS fields
  const discRes = await worker.fetch(new Request('https://example.workers.dev/api/disclaimers'), env);
  assert.equal(discRes.status, 200);
  const discData = await discRes.json();
  assert.equal(discData.ok, true);
  assert.equal(discData.disclaimer.items.length, 4);
  assert.ok(discData.disclaimer.items.some((x) => x.key === 'ups_5v_rail' && x.method === 'ESTIMATED_CONSTANT'));

  const histRes = await worker.fetch(new Request('https://example.workers.dev/api/history?dev=rig1&range=24h'), env);
  assert.equal(histRes.status, 200);
  const histData = await histRes.json();
  assert.equal(histData.total, 1);
  assert.ok(histData.disclaimer?.summary);
  assert.equal(histData.disclaimer?.items?.length, 4);
  assert.equal(histData.summary.latestUpsPct, undefined);
  assert.equal(histData.points[0].upsHw, undefined);
  assert.equal(histData.points[0].upsBatV, undefined);
  assert.equal(histData.points[0].upsUseW, undefined);
  assert.equal(histData.points[0].pvW, 6.97);

  // 3. Query /api/history.csv and check disclaimer header + header/row column match without UPS columns
  const csvRes = await worker.fetch(new Request('https://example.workers.dev/api/history.csv?dev=rig1&range=7d'), env);
  assert.equal(csvRes.status, 200);
  assert.ok(/INA219/.test(csvRes.headers.get('X-Measurement-Disclaimer') || ''), 'CSV export must expose measurement disclaimer header');
  const csvText = await csvRes.text();
  const lines = csvText.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.ok(!/ups_hw|ups_bat_v|ups_pct/.test(lines[0]), 'CSV export must omit ups_* columns');
  assert.equal(lines[0].split(',').length, lines[1].split(',').length);

  // 4. Query /api/energy and verify fixed ESP32 5V baseline (145mA @ 5V = 0.725W, ~0.853W w/ boost) + disclaimer is reflected
  const energyRes = await worker.fetch(new Request('https://example.workers.dev/api/energy?dev=rig1&horizon=24h'), env);
  assert.equal(energyRes.status, 200);
  const energyData = await energyRes.json();
  assert.equal(energyData.ok, true);
  assert.ok(energyData.disclaimer?.summary);
  assert.equal(energyData.disclaimer?.items?.length, 4);
  assert.equal(energyData.instant.ups5vW, 0.725);
  assert.equal(energyData.instant.upsOutW, 0.853);
  assert.equal(energyData.instant.pvW, 6.97);

  // 5. Auth + /api/events audit flow
  const badLogin = await worker.fetch(new Request('https://example.workers.dev/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({ username: 'admin', password: 'wrong' })
  }), env);
  assert.equal(badLogin.status, 401);

  const okLogin = await worker.fetch(new Request('https://example.workers.dev/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({ username: 'admin', password: 'secret-pass' })
  }), env);
  assert.equal(okLogin.status, 200);
  const { token } = await okLogin.json();
  assert.ok(token);

  const postEv = await worker.fetch(new Request('https://example.workers.dev/api/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'CF-Connecting-IP': '1.2.3.4' },
    body: JSON.stringify({ dev: 'rig1', category: 'CMD', detail: 'servo free on' })
  }), env);
  assert.equal(postEv.status, 200);

  const getEv = await worker.fetch(new Request('https://example.workers.dev/api/events?limit=40', {
    headers: { Authorization: `Bearer ${token}` }
  }), env);
  assert.equal(getEv.status, 200);
  const evData = await getEv.json();
  assert.equal(evData.ok, true);
  assert.equal(evData.events.length, 3);
  assert.equal(evData.events[0].detail, 'servo free on');
  assert.equal(evData.events[2].detail.includes('FAILED'), true);
});

test('Worker sanitizes impossible I2C power glitches, compensates legacy SCC-drop SoC, and bucket-averages /api/history', async () => {
  const db = createMockD1();
  const env = makeEnv(db);

  // 1. Ingest glitch row matching real id=1380 (load_ma=0, load_w=24.01) + legacy SCC drop (loadV=11.58 vs pvV=12.62 @ 340mA)
  const glitchRes = await worker.fetch(new Request('https://example.workers.dev/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Ingest-Key': 'test-ingest-key' },
    body: JSON.stringify({
      mqtt: { dev: 'rig1' },
      l1: { raw: 500, mv: 380, pct: 95 },
      l2: { raw: 490, mv: 370, pct: 96 },
      srv: { deg: 90, mode: 'CLOCK', moves: 1 },
      dec: 'HOLD',
      ina: { busV: 11.58, ma: 0, w: 24.01, soc: 0, st: 'CRITICAL' },
      pv: { ok: true, src: 'INA219_0x41', st: 'PRODUCING', busV: 12.62, ma: 340, w: 4.29 }
    })
  }), env);
  assert.equal(glitchRes.status, 200);

  const histOne = await (await worker.fetch(new Request('https://example.workers.dev/api/history?dev=rig1&range=24h'), env)).json();
  assert.equal(histOne.total, 1);
  assert.equal(histOne.points[0].loadW, 0, 'Impossible 24.01W @ 0mA must be recomputed to 0W');
  assert.ok(histOne.points[0].soc >= 60 && histOne.points[0].soc <= 80, `Expected compensated SoC instead of 0%, got ${histOne.points[0].soc}`);
  assert.equal(histOne.points[0].battSt, 'SOLAR_CHG');

  // 2. Bucket averaging over >240 rows must smooth isolated spikes cleanly instead of single-point decimation
  const tbl = db._tables.get('telemetry_history');
  const now = Date.now();
  for (let i = 0; i < 480; i++) {
    tbl.rows.push({
      id: tbl.rows.length + 1,
      ts: now - (480 - i) * 60000,
      dev: 'rig2',
      l1_raw: 500, l1_pct: 90, l2_raw: 500, l2_pct: 90,
      srv_deg: 90, delta: 0, rssi: -50, temp_c: 40, bo: 0, faults: '',
      lux: 10000, wm2: 90, clr_wm2: 500, astro_el: 45, astro_az: 90, aoi_deg: 5, cos_eff: 99,
      pv_ok: 1, pv_v: 13.0, pv_ma: 400, pv_w: i === 240 ? 20.0 : 5.0, pv_twh: 5.0,
      load_v: 12.5, load_ma: 20, load_w: 0.25, load_twh: 0.5, net_wh: 4.5,
      batt_soc: 80, batt_st: 'SOLAR_CHG'
    });
  }
  const avgHist = await (await worker.fetch(new Request('https://example.workers.dev/api/history?dev=rig2&range=24h'), env)).json();
  assert.equal(avgHist.points.length, 240);
  const peakBucketPv = Math.max(...avgHist.points.map(p => p.pvW));
  assert.ok(peakBucketPv <= 12.6, `Expected 2-sample bucket average (5+20)/2=12.5W rather than raw 20W spike, got ${peakBucketPv}`);
});

test('Worker /api/auth/superadmin verifies SUPERADMIN_PASS and logs OTA_AUTH audit events', async () => {
  const db = createMockD1();
  const env = makeEnv(db);

  const badRes = await worker.fetch(new Request('https://example.workers.dev/api/auth/superadmin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.8' },
    body: JSON.stringify({ password: 'wrong-password', dev: 'rig1' })
  }), env);
  assert.equal(badRes.status, 401);
  const badData = await badRes.json();
  assert.equal(badData.ok, false);

  const okRes = await worker.fetch(new Request('https://example.workers.dev/api/auth/superadmin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '5.6.7.8' },
    body: JSON.stringify({ password: 'superadmin00', dev: 'rig1' })
  }), env);
  assert.equal(okRes.status, 200);
  const okData = await okRes.json();
  assert.equal(okData.ok, true);
  assert.equal(okData.role, 'superadmin');

  const evRows = db._tables.get('admin_events').rows;
  assert.equal(evRows.length, 2);
  assert.equal(evRows[0].detail, 'SUPERADMIN_OTA_AUTH_FAILED');
  assert.equal(evRows[1].detail, 'SUPERADMIN_OTA_AUTH_OK');
});

test('Worker /api/ingest zeroes indoor below-battery ghost PV spikes and keeps indoor /api/energy efficiency high', async () => {
  const db = createMockD1();
  const env = makeEnv(db);

  const res = await worker.fetch(new Request('https://example.workers.dev/api/ingest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Ingest-Key': 'test-ingest-key' },
    body: JSON.stringify({
      mqtt: { dev: 'rig1' },
      l1: { raw: 4050, mv: 3250, pct: 1 },
      l2: { raw: 4055, mv: 3255, pct: 1 },
      srv: { deg: 15, mode: 'MANUAL', moves: 0 },
      dec: 'MANUAL',
      light: { lux: 26, wm2: 0.2 },
      astro: { el: 36, az: 260, aoi: 88, eff: 0, clrWm2: 500 },
      ina: { busV: 12.42, ma: 14, w: 0.17, soc: 72, st: 'STANDBY' },
      pv: { ok: true, src: 'INA219_0x41', st: 'PRODUCING', busV: 12.40, ma: 252, w: 3.13 }
    })
  }), env);
  assert.equal(res.status, 200);

  const hist = await (await worker.fetch(new Request('https://example.workers.dev/api/history?dev=rig1&range=24h'), env)).json();
  assert.equal(hist.total, 1);
  assert.equal(hist.points[0].pvMa, 0, 'Indoor ghost PV current must be zeroed on ingest');
  assert.equal(hist.points[0].pvW, 0, 'Indoor ghost PV power must be zeroed on ingest');
  assert.equal(db._tables.get('telemetry_history').rows[0].pv_st, 'LOW_LIGHT');

  const energy = await (await worker.fetch(new Request('https://example.workers.dev/api/energy?dev=rig1&horizon=1h'), env)).json();
  assert.equal(energy.ok, true);
  assert.equal(energy.instant.pvW, 0);
  assert.equal(energy.instant.lossAoiW, 0, 'Indoor /api/energy must not report phantom AOI loss');
  const effPct = (energy.instant.usefulW / (energy.instant.usefulW + energy.instant.wasteW)) * 100;
  assert.ok(effPct >= 70, `Expected indoor /api/energy efficiency >= 70%, got ${effPct.toFixed(1)}%`);
});

test('Worker /api/energy 7d reconciles daily Wh with ESP32 cumulative counters and emits electrical V/mA/A/W metrics', async () => {
  const db = createMockD1();
  const env = makeEnv(db);
  // Bootstrap tables first
  await worker.fetch(new Request('https://example.workers.dev/api/health'), env);
  await worker.fetch(new Request('https://example.workers.dev/api/disclaimers'), env);

  const now = Date.now();
  // Two hours on the same recent UTC/WIB day (12h ago and 11h ago in a test day starting yesterday 02:00 UTC = 09:00 WIB)
  const dayStartUtc = Date.UTC(new Date(now - 86400e3).getUTCFullYear(), new Date(now - 86400e3).getUTCMonth(), new Date(now - 86400e3).getUTCDate(), 2, 0, 0);
  const hr1 = Math.floor(dayStartUtc / 3600000);
  const hr2 = hr1 + 1;
  const eh = db._tables.get('energy_hourly');
  eh.rows.push(
    {
      dev: 'rig1', hr: hr1, cnt: 55,
      sum_pv_w: 55 * 5.0, max_pv_w: 5.5,
      sum_load_w: 55 * 0.25, sum_cos: 55 * 95, max_pv_ok: 1,
      sum_pv_v: 55 * 12.6, sum_pv_ma: 55 * 397,
      sum_load_v: 55 * 12.5, sum_load_ma: 55 * 20,
      min_pv_twh: 0.1, max_pv_twh: 5.2,
      min_load_twh: 0.01, max_load_twh: 0.28,
      min_ts: hr1 * 3600000 + 60000, max_ts: hr1 * 3600000 + 55 * 60000
    },
    {
      dev: 'rig1', hr: hr2, cnt: 55,
      sum_pv_w: 55 * 6.0, max_pv_w: 6.4,
      sum_load_w: 55 * 0.30, sum_cos: 55 * 96, max_pv_ok: 1,
      sum_pv_v: 55 * 12.8, sum_pv_ma: 55 * 469,
      sum_load_v: 55 * 12.5, sum_load_ma: 55 * 24,
      min_pv_twh: 5.3, max_pv_twh: 11.4,
      min_load_twh: 0.29, max_load_twh: 0.62,
      min_ts: hr2 * 3600000 + 60000, max_ts: hr2 * 3600000 + 55 * 60000
    }
  );

  const res = await worker.fetch(new Request('https://example.workers.dev/api/energy?dev=rig1&horizon=7d'), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.series.length, 1);
  const d = data.series[0];
  assert.equal(d.pvWh, 11.4, '7d daily pvWh must match ESP32 max_pv_twh cumulative counter');
  assert.equal(d.load12vWh, 0.62, '7d daily load12vWh must match ESP32 max_load_twh cumulative counter');
  assert.ok(d.avgPvV >= 12.6 && d.avgPvV <= 12.8, `Expected weighted avgPvV ~12.7V, got ${d.avgPvV}`);
  assert.ok(d.avgPvMa >= 400 && d.avgPvMa <= 465, `Expected avgPvMa ~433mA, got ${d.avgPvMa}`);
  assert.ok(d.avgPvA >= 0.4 && d.avgPvA <= 0.47);
  assert.ok(d.avgPvW > 5.0);
  assert.equal(d.avgLoadV, 12.5);
  assert.equal(d.avgLoadMa, 22);
  assert.equal(d.avgLoadA, 0.022);
  assert.ok(d.avgLoadW > 0.25);
});
