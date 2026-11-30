# AGENT.md — Post-Pull Sync, Database Setup & Zero-Glitch Verification Plan

Operational runbook for bringing up **SolarTracker (`esp32-solar-tracker-bringup`)** cleanly after pulling a new update — covering Cloudflare D1 database creation & migration, Worker API deployment, Web UI + local Node server sync, ESP32 firmware configuration/flashing, and full verification.

---

## 1. Architecture & Sync Contract (3 Tiers)

All three tiers must share matching field names, thresholds, and endpoints:

| Tier | Primary Files | Responsibilities |
|---|---|---|
| **1. Firmware (ESP32)** | `src/main.cpp`, `platformio.ini`, `include/secrets.h` | LDR ADC auto-ranging, MG996R servo control, INA219 #1 Load (`0x40`) + INA219 #2 PV (`0x41`), DS1307 RTC (`0x68`), 5V UPS estimator/ADC (`GPIO32/33`), MQTT WSS telemetry, HTTPS `POST /api/ingest` to Cloudflare Worker |
| **2. Database & Cloud API** | `worker/index.js` | Cloudflare D1 tables (`telemetry_history`, `admin_events`), HMAC admin auth (`/api/auth/login`, `/api/auth/verify`), audit log (`/api/events`), telemetry ingest (`/api/ingest`), history (`/api/history`, `/api/history.csv`), multi-horizon energy analytics (`/api/energy`) |
| **3. Web UI & Local Server** | `docs/index.html`, `docs/app.js`, `docs/energy-math.js`, `docs/rig3d*.js`, `server.js` | Single-screen macOS dashboard (Tabs 1–5 + interactive 3D digital twin), Web Serial / MQTT WSS / local simulator (`0.0.0.0:3000`), CSV/JSONL export, admin audit & RTC sync |

---

## 2. Step-by-Step Post-Pull Workflow

### Phase A — Pull & Check Local Dependencies / Automated Tests

1. Pull latest changes and install dependencies:
   ```bash
   git pull origin main
   npm install
   ```
2. Verify `.env.example` / runtime host variables (never store secrets in `.env` or `.env.example`):
   ```ini
   HOST=0.0.0.0
   PORT=3000
   ```
3. Run static checks and unit tests **before** deploying or flashing:
   ```bash
   npm run build
   npm run lint
   node --test docs/server.test.js docs/energy-math.test.js docs/rig3d-math.test.mjs worker/index.test.mjs
   ```

---

### Phase B — Create & Sync a Brand-New Cloudflare D1 Database

> **Note:** `worker/index.js` runs `ensureSchema(env.DB)` automatically on incoming requests (`CREATE TABLE IF NOT EXISTS telemetry_history`, `CREATE TABLE IF NOT EXISTS admin_events`, indexes, and idempotent `ALTER TABLE` upgrades). Even on an empty D1 database, the first `/api/ingest`, `/api/history`, `/api/energy`, or `/api/events` request initializes everything safely. Creating the schema explicitly upfront lets you validate the binding immediately.

1. **Authenticate Wrangler & create a fresh D1 database:**
   ```bash
   npx wrangler login
   npx wrangler d1 create solartracker-db
   ```
2. **Bind the new `database_id` in your Worker config (`wrangler.toml` / Cloudflare Pages Functions):**
   ```toml
   name = "solartracker-api"
   main = "worker/index.js"
   compatibility_date = "2025-01-01"

   [[d1_databases]]
   binding = "DB"
   database_name = "solartracker-db"
   database_id = "<PASTE_NEW_D1_UUID_HERE>"
   ```
3. **Configure Worker Secrets (never commit these values):**
   ```bash
   npx wrangler secret put ADMIN_USER
   npx wrangler secret put ADMIN_PASS
   npx wrangler secret put INGEST_KEY
   npx wrangler secret put TOKEN_SECRET
   ```
   - `INGEST_KEY` **must match** `CF_INGEST_KEY` compiled into `src/main.cpp` (via `include/secrets.h`).
   - `TOKEN_SECRET` should be a random >= 32-byte hex/base64 string (`openssl rand -hex 32`).
4. **Initialize & verify tables manually on remote D1 (optional pre-flight check):**
   ```bash
   npx wrangler d1 execute solartracker-db --remote --command "
   CREATE TABLE IF NOT EXISTS telemetry_history (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     ts INTEGER NOT NULL,
     dev TEXT NOT NULL DEFAULT 'rig1',
     l1_raw INTEGER DEFAULT 0, l1_mv INTEGER DEFAULT 0, l1_pct INTEGER DEFAULT 0,
     l2_raw INTEGER DEFAULT 0, l2_mv INTEGER DEFAULT 0, l2_pct INTEGER DEFAULT 0,
     srv_deg INTEGER DEFAULT 90, srv_mode TEXT DEFAULT 'AUTO', dec TEXT DEFAULT 'HOLD', delta INTEGER DEFAULT 0,
     rssi INTEGER DEFAULT 0, temp_c REAL DEFAULT 0, heap INTEGER DEFAULT 0, bo INTEGER DEFAULT 0, faults TEXT DEFAULT '',
     lux INTEGER DEFAULT 0, wm2 REAL DEFAULT 0, clr_wm2 REAL DEFAULT 0,
     astro_el REAL DEFAULT 0, astro_az REAL DEFAULT 90, aoi_deg REAL DEFAULT 0, cos_eff REAL DEFAULT 100, srv_moves INTEGER DEFAULT 0,
     pv_ok INTEGER DEFAULT 0, pv_src TEXT DEFAULT 'EST_OPTIC', pv_st TEXT DEFAULT 'DARK',
     pv_v REAL DEFAULT 0, pv_ma REAL DEFAULT 0, pv_w REAL DEFAULT 0, pv_twh REAL DEFAULT 0,
     load_v REAL DEFAULT 0, load_ma REAL DEFAULT 0, load_w REAL DEFAULT 0, load_twh REAL DEFAULT 0,
     net_wh REAL DEFAULT 0, batt_soc INTEGER DEFAULT 0, batt_st TEXT DEFAULT 'OFFLINE', mwh_mv REAL DEFAULT 0,
     sag_3v3 INTEGER DEFAULT 0, emi_sd INTEGER DEFAULT 0,
     ups_hw INTEGER DEFAULT 0, ups_bat_v REAL DEFAULT 0, ups_vin_v REAL DEFAULT 0, ups_chg INTEGER DEFAULT 0,
     ups_pct INTEGER DEFAULT 100, ups_ma REAL DEFAULT 145, ups_use_w REAL DEFAULT 0.85, ups_chg_w REAL DEFAULT 0,
     ups_today_wh REAL DEFAULT 0, ups_chg_min REAL DEFAULT 0
   );
   CREATE INDEX IF NOT EXISTS idx_telem_dev_ts ON telemetry_history(dev, ts);
   CREATE TABLE IF NOT EXISTS admin_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     ts INTEGER NOT NULL,
     dev TEXT NOT NULL DEFAULT 'rig1',
     actor TEXT NOT NULL DEFAULT 'admin',
     category TEXT NOT NULL DEFAULT 'SYS',
     detail TEXT NOT NULL DEFAULT '',
     ip TEXT DEFAULT ''
   );
   CREATE INDEX IF NOT EXISTS idx_events_ts ON admin_events(ts);
   "
   ```
   Confirm tables exist:
   ```bash
   npx wrangler d1 execute solartracker-db --remote --command "SELECT name FROM sqlite_master WHERE type='table';"
   ```
5. **Deploy the Worker API & verify live endpoints:**
   ```bash
   npx wrangler deploy
   curl -s https://<your-worker-domain>/api/health
   # Expected: {"ok":true,"service":"solartracker-api","ts":...}
   ```
6. **Reset Cloudflare D1 data cleanly whenever needed (new rig / clean slate):**
   ```bash
   npx wrangler d1 execute solartracker-db --remote --command "DELETE FROM telemetry_history; DELETE FROM admin_events;"
   ```

---

### Phase C — Sync Web UI (`docs/`) & Local Server (`server.js`) with Cloud API

1. **Sync Cloud API URL (`docs/app.js`):**
   - Check `CF_API_BASE` at top of `docs/app.js` points to your deployed Worker / Pages API URL (e.g. `https://solartracker-api.pages.dev` or `https://solartracker-api.<subdomain>.workers.dev`).
2. **Sync MQTT Broker & Device ID (`docs/app.js`):**
   - Verify `DEFAULT_MQTT_CFG` (`url`, `user`, `pass`, `dev`) matches `gMqttCfg` defaults in `src/main.cpp` (or update via the in-app **Pengaturan Cloud / MQTT** modal, stored in `localStorage` under `st_mqtt_cfg_v2`).
3. **Verify Schema & Telemetry Parity:**
   When adding new fields to `[TELEM]` in `src/main.cpp`, keep **all 5 places** synchronized:
   1. `src/main.cpp` -> `publishStructuredTelemetry()` JSON document (`doc[...]`)
   2. `worker/index.js` -> `EXTRA_COLUMNS` + `ensureSchema()` + `/api/ingest` + `/api/history` + `/api/history.csv` + `/api/energy`
   3. `server.js` -> `parseEsp32SerialLine()` + `tickSimulator()` + `pushHistorySnapshot()` + `GET /api/status` + `GET /api/history` + `GET /api/export.csv`
   4. `docs/app.js` & `docs/energy-math.js` -> live cards, energy flows, charts, thesis CSV export
   5. `docs/rig3d.js` & `docs/rig3d-textures.js` -> `stepScene()`, `refreshInspectorContent()`, LCD canvases

---

### Phase D — Sync & Flash ESP32 Firmware (`src/main.cpp`)

1. **Create/verify `include/secrets.h` (gitignored — copy from `include/secrets.example.h`):**
   ```cpp
   #pragma once
   #define WIFI_STA_SSID  "YOUR_WIFI_SSID"
   #define WIFI_STA_PASSWORD "YOUR_WIFI_PASSWORD"
   #define CF_INGEST_URL  "https://<your-worker-domain>/api/ingest"
   #define CF_INGEST_KEY  "<SAME_INGEST_KEY_AS_WORKER_SECRET>"
   ```
2. **Hardware Safety Before Connecting USB:**
   - **Flip the KCD11 5V UPS switch to `O` (OFF)** before plugging ESP32 USB into your computer so `UPS+ 5V` never back-feeds the USB port.
   - Confirm **XL4015 #1** outputs `~6.5V` (`MG996R` servo rail) and **XL4015 #2** outputs `~17.0V` (`< 26V` safe ceiling for INA219 #2 PV `0x41`).
3. **Compile & Flash Firmware:**
   ```bash
   pio run -e esp32dev
   # Release COM port if server.js is running, or click "Flash ESP32" in local Web UI:
   npm run flash
   ```
4. **Post-Flash Calibration & Time Sync:**
   - Open Web UI (`http://localhost:3000/` for USB/local or GitHub Pages via MQTT WSS) -> Log in as Admin.
   - Click **Sinkron RTC WIB** (`settime YYYY-MM-DD HH:MM:SS`) -> confirm topbar clock & `rtc.ok = true`.
   - Run `scan` in Serial/Log tab -> verify I2C devices `0x40` (INA219 #1 Load), `0x41` (INA219 #2 PV, if Stage c8 fitted), `0x68` (DS1307 RTC), `0x50` (AT24C32 EEPROM).
   - Run **Kalibrasi Gelap** (`cal dark`) & **Kalibrasi Terang** (`cal bright`) if LDR divider/placement changed.
   - Verify XL4015 calibration matches multimeter (`buck 6.5 17.0`).
   - If UPS 5V cells are freshly charged to 100%, click **UPS Penuh 100%** twice (`ups full`).

---

## 3. End-to-End Zero-Glitch Verification Checklist

Run through this checklist after every update:

- [ ] **Automated Checks:**
  - `npm run build && npm run lint` exits `0`
  - `node --test docs/server.test.js docs/energy-math.test.js docs/rig3d-math.test.mjs worker/index.test.mjs` — all tests pass
- [ ] **Local Server (`npm run dev` on `0.0.0.0:3000`):**
  - `GET /` renders without console errors or missing asset 404s
  - `GET /api/status` returns valid `ldr1`, `ldr2`, `servo`, `ina`, `pv`, `ups`, `stats`, `wifi`, `mqtt`, `lastCmd`
  - `GET /api/history?range=1h` returns local buffered points and switches seamlessly on Tab 1 (`Live / 1J / 24J / 7H`)
  - `GET /api/energy?horizon=24h` matches Tab 2 Sankey/component charts
- [ ] **Cloudflare Worker & D1:**
  - `GET /api/health` returns `{"ok":true}`
  - Firmware `POST /api/ingest` logs `Cloudflare D1 history sync aktif (HTTP 200)` (check `faults` has no recurring ingest failure)
  - `GET /api/history?dev=rig1&range=24h` & `GET /api/history.csv?dev=rig1&range=7d` include `ups_*` columns and clean row lengths
  - Admin Login -> Audit Log (`GET /api/events?limit=40`) records `LOGIN_SUCCESS` and admin `CMD` entries
- [ ] **Hardware / Firmware Stability:**
  - `LdrChannel` switches cleanly between `ADC_2_5db` (<760 mV) and `ADC_11db` (>=960 mV) without latching in direct sun
  - When INA219 #2 PV (`0x41`) is connected, dark/night resting VRLA does not false-trigger `SOLAR_CHG`; PV live `W` & `Wh` appear on both Tab 1/2 and Tab 5 3D Watt Meter LCD + `INA219 #2 PV` / `XL4015 #2` hotspots
  - Tab 5 3D stages `c1`–`c8` show all hotspots (`ina219_pv`, `xl4015_2`, `perfboard`, `ups_switch`, etc.) with live metrics and zero overlapping meshes or dead clicks
