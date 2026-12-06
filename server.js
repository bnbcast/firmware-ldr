'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MODE = process.argv.includes('--mode=prod') ? 'prod' : 'dev';
const NO_FLASH = process.argv.includes('--no-flash');
const PUBLIC_DIR = path.join(__dirname, 'docs');
const THREE_VENDOR_DIR = path.join(__dirname, 'node_modules', 'three');
const LOGS_DIR = path.join(__dirname, 'logs');
const PIO_PYTHON_DIRECT = 'C:\\Users\\User\\.platformio\\python3\\python.exe';
const PIO_SITE_PACKAGES = 'C:\\Users\\User\\.platformio\\penv\\Lib\\site-packages';
const PIO_PYTHON = 'C:\\Users\\User\\.platformio\\penv\\Scripts\\python.exe';
const BRIDGE_SCRIPT = path.join(__dirname, 'scripts', 'serial_bridge.py');
const FLASH_SCRIPT = path.join(__dirname, 'scripts', 'flash_fast.py');
const startTime = Date.now();

// Blackbox JSONL Session File
if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR, { recursive: true });
const sessionStamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const BLACKBOX_FILE = path.join(LOGS_DIR, `session-${sessionStamp}.jsonl`);

function writeBlackbox(type, payload) {
  try {
    const rec = JSON.stringify({ ts: new Date().toISOString(), type, ...payload });
    fs.appendFile(BLACKBOX_FILE, rec + '\n', () => {});
  } catch {}
}

const DEADBAND_PCT = 5;
const SAT_LOW_RAW = 180;
const SAT_HIGH_RAW = 3850;
const SAT_LOW_MV = 150;
const SAT_HIGH_MV = 3100;
const OFFLINE_TIMEOUT_MS = 5000;

const state = {
  mode: MODE,
  sourceMode: 'usb',
  hardwareConnected: false,
  espOnline: false,
  lastOnlineChangeMs: 0,
  serialPort: null,
  hardwareError: 'Mencari port USB ESP32...',
  firmwareType: 'UNKNOWN',
  firmwareVersion: '--',
  resetReason: '--',
  bootCount: 0,
  brownoutCount: 0,
  wdtCount: 0,
  panicCount: 0,
  freeHeap: 0,
  minHeap: 0,
  maxAlloc: 0,
  tempC: null,
  loopMs: null,
  i2cErr: 0,
  eeprom: false,
  pwr: { baseMv: 0, minMv: 0, sagMv: 0, emiSd: 0 },
  packetCount: 0,
  packetRateHz: 0,
  lastPacketMs: 0,
  rawDiff: 0,
  i2cAddresses: [],
  calibrated: false,
  preset: 'live',
  dark1: 500,
  bright1: 3500,
  dark2: 500,
  bright2: 3500,
  bih1: true,
  bih2: true,
  rtcOffsetMs: 0,
  rtcPresent: false,
  rtcRunning: false,
  rtcPlausible: false,
  rtcTimeStr: 'MENUNGGU DATA',
  guide: { state: 'IDLE', step: 0, phaseStart: 0, prompt: 'Siap dijalankan' },
  ldr1: { raw: 0, mv: 0, pct: 0, min: 0, max: 0, sd: 0, health: 'OK', bih: true },
  ldr2: { raw: 0, mv: 0, pct: 0, min: 0, max: 0, sd: 0, health: 'OK', bih: true },
  servo: { mode: 'AUTO', deg: 90, target: 90, trim: 0, min: 15, max: 165, ctr: 90, phys: 90, us: 1500, pwmS: 0, moves: 0, invert: false, moving: false, pwm: false, atLimit: false, locked: false, softStart: false, free: false, freeSupported: false },
  sun: { ok: false, st: 'DARK', rsn: 'TOO_DARK_NO_SUN', e1: 0, e2: 0, adv: 0, thr: 12, lx1: 0, lx2: 0 },
  park: { on: false, deg: 90, darkS: 0, thrS: 300 },
  clk: { deg: 90, day: false, pct: 0, sMin: 360, eMin: 1080, bias: 0, maxB: 15 },
  astro: { el: 0, az: 90, eot: 0, eff: 100, aoi: 0, clrWm2: 0, w: 0, logE: 0, lat: -6.2, lon: 106.82, tz: 7, step: 4 },
  light: { lux: 0, wm2: 0, deg: -1, offDeg: 0, reg: 'DARK', cm: 0 },
  ina: { ok: false, st: 'OFFLINE', busV: 0, loadV: 0, shuntMv: 0, ma: 0, avgMa: 0, idleMa: 45, peakMa: 0, w: 0, peakW: 0, soc: 0, mah: 0, wh: 0, minV: 0, maxV: 0, sagMv: 0, srv6Ma: 0, runH: 0, ovf: false, tMah: 0, tWh: 0, chgMin: 0, mwhMv: 0, sunW: 0, sunWh: 0, stall: false, bSave: false, isChg: false, needPct: 100, needWh: 0, lastChg: '--', xl1V: 6.5, car: { startV: 0, currentV: 0, deltaV: 0, storedWh: 0, pvInWh: 0, acceptancePct: 0, rawRatioPct: 0, overNominal: false, grade: 'OFFLINE', isCharging: false, usableWh: 138.6 } },
  pv: { ok: false, src: 'EST_OPTIC', st: 'DARK', busV: 0, shuntMv: 0, ma: 0, avgMa: 0, peakMa: 0, w: 0, peakW: 0, minV: 0, maxV: 0, mah: 0, wh: 0, tMah: 0, tWh: 0, netWh: 0, effPct: 0, dropV: 0, parPct: 0, xl2V: 17.0 },
  ups: { est: true, hw: false, batV: 0, vinV: 0, chg: false, pct: 100, needPct: 0, ma: 145, usedMah: 0, capMah: 4400, remH: 19, lastFull: '--', lastChg: '--', chgMin: 0, todayUsedMah: 0, todayUsedWh: 0, todayChgWh: 0, chgW: 0, useW: 0.85 },
  faults: [],
  faultHistory: {},
  events: [],
  nextEventId: 1,
  sessionStats: {
    ldr1MinRaw: 4095, ldr1MaxRaw: 0,
    ldr2MinRaw: 4095, ldr2MaxRaw: 0,
    satCycles: 0, totalCycles: 0
  },
  decision: 'HOLD',
  delta: 0,
  lastCmd: '-',
  wifi: { ok: false, ssid: '', ip: '', rssi: 0, ch: 0, disc: 0, rsn: 0, setup: false },
  mqtt: { ok: false, reconn: 0, fail: 0, rc: 0, dev: 'rig1' },
  stats: { holdS: 0, trackS: 0, satS: 0 },
  simLight: { active: false, deg: 90, elevation: 55, intensity: 0.85 },
  history: [],
  logs: [],
  nextLogId: 1
};

let serialChild = null;
let isFlashing = false;
let pktCounterWindow = 0;
let prevActiveFaults = new Set();
let prevSagPeakMv = 0;
let prevEmiPeakSd = 0;
let prevSunOk = null;
let prevSunRsn = '';
let lastEventDedup = { key: '', ts: 0 };

function computeEspOnline() {
  if (state.sourceMode === 'sim') return true;
  if (!state.hardwareConnected || state.lastPacketMs <= 0) return false;
  return (Date.now() - state.lastPacketMs) <= OFFLINE_TIMEOUT_MS;
}

function addEvent(severity, category, message, meta = null) {
  const now = Date.now();
  const dedupKey = `${severity}|${category}|${message}`;
  if (lastEventDedup.key === dedupKey && (now - lastEventDedup.ts) < 2500) return;
  lastEventDedup = { key: dedupKey, ts: now };

  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  const timeStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const ev = {
    id: state.nextEventId++,
    ts: d.toISOString(),
    time: timeStr,
    severity, // 'ERROR' | 'WARN' | 'INFO'
    category, // 'PWR' | 'CONN' | 'FAULT' | 'SRVO' | 'SYS'
    message,
    meta: meta || undefined
  };
  state.events.push(ev);
  if (state.events.length > 200) state.events.shift();
  writeBlackbox('event', ev);
}

const rateInterval = setInterval(() => {
  state.packetRateHz = pktCounterWindow;
  pktCounterWindow = 0;
  const onlineNow = computeEspOnline();
  if (onlineNow !== state.espOnline) {
    state.espOnline = onlineNow;
    state.lastOnlineChangeMs = Date.now();
    if (!onlineNow) {
      addEvent('ERROR', 'CONN', `ESP32 OFFLINE (tidak ada paket data > ${OFFLINE_TIMEOUT_MS / 1000} dtk)`);
      addLog(0, 'CONN', `ESP32 OFFLINE (tidak ada paket > ${OFFLINE_TIMEOUT_MS / 1000} dtk)`);
    } else {
      addEvent('INFO', 'CONN', `ESP32 ONLINE (${state.sourceMode === 'sim' ? 'Simulator' : (state.serialPort || 'USB')})`);
    }
  }
}, 1000);

function uptimeMs() { return Date.now() - startTime; }

function formatRtc() {
  const d = new Date(Date.now() + state.rtcOffsetMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function pushRawLog(lvl, txt, src = 'ESP32') {
  const entry = {
    id: state.nextLogId++,
    lvl,
    src,
    time: new Date().toLocaleTimeString('id-ID', { hour12: false }),
    txt
  };
  state.logs.push(entry);
  if (state.logs.length > 300) state.logs.shift();
  writeBlackbox('log', { lvl, src, txt });
}

function addLog(lvl, tag, msg) {
  const up = String(uptimeMs()).padStart(6, '0');
  const lvlNames = ['ERROR', 'WARN ', 'INFO ', 'DEBUG', 'TRACE'];
  const lvlStr = lvlNames[lvl] || 'INFO ';
  pushRawLog(lvl, `[${up}][${formatRtc()}][${lvlStr}][${tag.padEnd(4, ' ')}] ${msg}`, 'NODE');
}

function classifyHealth(raw, mv, sd) {
  if (sd > 450 || (raw === 0 && mv === 0)) return 'CHECK WIRING';
  if (raw <= SAT_LOW_RAW || mv < SAT_LOW_MV) return 'SATURATED_LOW';
  if (raw >= SAT_HIGH_RAW || mv > SAT_HIGH_MV) return 'SATURATED_HIGH';
  return 'OK';
}

function normalizePct(raw, dark, bright, bih) {
  if (bih) {
    const span = bright > dark ? bright - dark : 4095;
    return Math.max(0, Math.min(100, Math.round(((raw - dark) * 100) / span)));
  }
  const span = dark > bright ? dark - bright : 4095;
  return Math.max(0, Math.min(100, Math.round(((dark - raw) * 100) / span)));
}

function evaluateDecision(p1, p2) {
  const d = p1 - p2;
  if (d > DEADBAND_PCT) return 'LDR1 BRIGHTER';
  if (d < -DEADBAND_PCT) return 'LDR2 BRIGHTER';
  return 'HOLD';
}

function recordSessionMetrics() {
  const s = state.sessionStats;
  s.totalCycles += 1;
  if (state.ldr1.raw < s.ldr1MinRaw) s.ldr1MinRaw = state.ldr1.raw;
  if (state.ldr1.raw > s.ldr1MaxRaw) s.ldr1MaxRaw = state.ldr1.raw;
  if (state.ldr2.raw < s.ldr2MinRaw) s.ldr2MinRaw = state.ldr2.raw;
  if (state.ldr2.raw > s.ldr2MaxRaw) s.ldr2MaxRaw = state.ldr2.raw;
  if (state.ldr1.health === 'SATURATED_HIGH' && state.ldr2.health === 'SATURATED_HIGH') {
    s.satCycles += 1;
  }
}

function updateFaultHistory(faultList) {
  state.faults = faultList;
  const nextSet = new Set(faultList);
  for (const f of faultList) {
    state.faultHistory[f] = (state.faultHistory[f] || 0) + 1;
    if (!prevActiveFaults.has(f)) {
      const isPower = f.includes('BROWNOUT') || f.includes('SAG') || f.includes('EMI');
      const isErr = f.includes('BROWNOUT') || f.includes('WIRING') || f.includes('WRONG') || f.includes('NO_RESPONSE') || f.includes('SAG');
      addEvent(isErr ? 'ERROR' : 'WARN', isPower ? 'PWR' : 'FAULT', `Fault aktif: ${f}`);
    }
  }
  for (const old of prevActiveFaults) {
    if (!nextSet.has(old)) {
      addEvent('INFO', 'FAULT', `Fault pulih: ${old}`);
    }
  }
  prevActiveFaults = nextSet;
}

function buildChecklist() {
  const items = [];
  const onlineNow = computeEspOnline();
  items.push({
    id: 'usb',
    title: '1. Koneksi Kabel USB ESP32',
    status: onlineNow ? 'ok' : 'err',
    badge: onlineNow ? `ONLINE (${state.serialPort || 'SIM'})` : (state.hardwareConnected ? 'ESP32 OFFLINE' : 'PUTUS'),
    detail: onlineNow
      ? `Terhubung lancar · ${state.packetCount} data diterima (${state.packetRateHz}x/detik).`
      : 'ESP32 tidak mengirim data. Periksa kabel USB dan daya 5V.'
  });

  items.push({
    id: 'pwr',
    title: '2. Kestabilan Listrik Motor (~6.5V) & ESP32',
    status: (state.brownoutCount > 0 || state.pwr.sagMv >= 40) ? 'err' : 'ok',
    badge: state.brownoutCount > 0 ? `DROP LISTRIK (${state.brownoutCount}x)` : `AMAN (${state.resetReason})`,
    detail: state.brownoutCount > 0
      ? `ESP32 sempat mati mendadak karena tegangan turun (${state.pwr.sagMv} mV). Pastikan motor mendapat listrik ~6.5V dari penurun tegangan dan kabel minus (GND) tersambung kuat ke ESP32.`
      : `Listrik stabil tanpa reset mendadak · Penurunan jalur 3.3V ringan (${state.pwr.sagMv} mV).`
  });

  const fwOk = /^(SIM-)?([1-9]\d*|0\.[3-9]|0\.\d{2,})\./.test(state.firmwareVersion || '');
  items.push({
    id: 'fw',
    title: '3. Versi Program ESP32 (Firmware)',
    status: fwOk ? 'ok' : 'warn',
    badge: state.firmwareVersion || '--',
    detail: fwOk
      ? `Program ${state.firmwareVersion} sudah versi terbaru (mendukung motor servo, sensor daya ganda, dan jam RTC).`
      : 'Program di ESP32 masih versi lama. Klik Flash ESP32 untuk memperbarui.'
  });

  const makeLdrCheck = (idx, ldr) => {
    const side = idx === 1 ? 'Timur' : 'Barat';
    const pin = idx === 1 ? 'Pin 34' : 'Pin 35';
    if (ldr.health === 'CHECK WIRING') {
      return { id: `ldr${idx}`, title: `${idx + 3}. Sensor Cahaya ${side} (${pin})`, status: 'err', badge: 'CEK KABEL', detail: 'Sinyal sensor tidak stabil atau putus (0 mV). Periksa kabel sensor.' };
    }
    if (ldr.health === 'SATURATED_HIGH') {
      return { id: `ldr${idx}`, title: `${idx + 3}. Sensor Cahaya ${side} (${pin})`, status: 'warn', badge: `MENTOK ATAS (${ldr.raw})`, detail: 'Sensor terhubung, tetapi pembacaan mentok di batas atas.' };
    }
    if (ldr.health === 'SATURATED_LOW') {
      return { id: `ldr${idx}`, title: `${idx + 3}. Sensor Cahaya ${side} (${pin})`, status: 'warn', badge: `MENTOK BAWAH (${ldr.raw})`, detail: 'Sensor terhubung, tetapi sinyal sangat rendah (< 150 mV).' };
    }
    return { id: `ldr${idx}`, title: `${idx + 3}. Sensor Cahaya ${side} (${pin})`, status: 'ok', badge: `NORMAL (${ldr.pct}%)`, detail: `Tingkat cahaya ${ldr.pct}% (${ldr.mv} mV) · Respon ${ldr.bih ? 'naik' : 'turun'} saat makin terang.` };
  };
  items.push(makeLdrCheck(1, state.ldr1));
  items.push(makeLdrCheck(2, state.ldr2));

  items.push({
    id: 'servo',
    title: '6. Motor Penggerak Panel (Servo)',
    status: (state.faults.includes('WRONG_DIRECTION_SUSPECTED') || state.servo.locked) ? 'err' : (state.servo.mode === 'AUTO' ? 'ok' : 'warn'),
    badge: state.servo.locked ? 'DIKUNCI AMAN' : `${state.servo.mode} · ${state.servo.deg}°`,
    detail: state.servo.locked
      ? (state.faults.includes('SERVO_STALL_PROTECT')
        ? 'Motor dikunci otomatis karena tertahan (arus terlalu tinggi). Periksa engsel panel lalu klik mode Otomatis.'
        : (state.faults.includes('BROWNOUT_RESET')
          ? 'Motor dikunci sementara setelah listrik sempat drop agar ESP32 tidak restart berulang. Cek kabel ~6.5V lalu klik Otomatis.'
          : 'Motor sedang dihentikan (dikunci aman). Klik mode Otomatis untuk mengaktifkan kembali.'))
      : (state.faults.includes('WRONG_DIRECTION_SUSPECTED')
        ? 'Arah gerak panel terbalik (menjauhi cahaya). Buka Pengaturan Lanjutan lalu klik "Balik Arah".'
        : `Posisi target ${state.servo.target}° · Batas gerak aman ${state.servo.min ?? 15}° Timur – ${state.servo.max ?? 165}° Barat.`)
  });

  items.push({
    id: 'cal',
    title: '7. Kalibrasi Cahaya & Jam Alat',
    status: (state.calibrated && state.rtcPresent && state.rtcPlausible) ? 'ok' : 'warn',
    badge: state.calibrated ? `SUDAH KALIBRASI · ${state.rtcTimeStr}` : `BELUM KALIBRASI · ${state.rtcTimeStr}`,
    detail: state.calibrated
      ? `Kalibrasi aktif dan jam alat sinkron (${state.rtcTimeStr}).`
      : 'Klik "Gelap 0%" saat sensor ditutup lalu "Terang 100%" saat terkena cahaya terang.'
  });

  return items;
}

function buildExplain() {
  if (state.sourceMode === 'usb' && !computeEspOnline()) {
    return state.hardwareConnected
      ? 'ESP32 offline: kabel USB terdeteksi tetapi belum ada data masuk lebih dari 5 detik (alat mati atau sedang restart).'
      : (state.hardwareError || 'ESP32 offline: kabel USB ESP32 belum terdeteksi.');
  }
  if (state.servo.locked) {
    return 'Motor dikunci aman secara otomatis. Periksa kabel daya ~6.5V dan engsel panel, lalu klik mode Otomatis untuk mengaktifkan lagi.';
  }
  if (state.brownoutCount > 0) {
    return 'Perhatian listrik: ESP32 sempat restart karena tegangan turun. Pastikan suplai ~6.5V motor stabil dan kabel minus (GND) tersambung kuat.';
  }
  if (state.faults.includes('WRONG_DIRECTION_SUSPECTED')) {
    return 'Arah gerak motor tampak terbalik (panel menjauhi cahaya). Buka Pengaturan Lanjutan lalu klik "Balik Arah".';
  }
  if (state.sourceMode === 'usb' && !state.hardwareConnected) {
    return state.hardwareError || 'Kabel USB ESP32 belum terdeteksi.';
  }
  if (state.ldr1.health === 'CHECK WIRING' || state.ldr2.health === 'CHECK WIRING') {
    return 'Periksa kabel sensor cahaya: salah satu sensor tidak stabil atau terbaca 0 mV.';
  }
  if (state.ldr1.health === 'SATURATED_HIGH' && state.ldr2.health === 'SATURATED_HIGH') {
    return 'Kedua sensor cahaya mentok di batas atas. Coba kalibrasi ulang dengan klik "Gelap 0%" lalu "Terang 100%".';
  }
  const d = state.delta;
  const srvInfo = `Panel di ${state.servo.deg}° (target ${state.servo.target}°).`;
  if (state.decision === 'HOLD') return `Semua sensor normal. Cahaya timur dan barat sudah seimbang (${d >= 0 ? '+' : ''}${d}%). ${srvInfo}`;
  const t = state.decision === 'LDR1 BRIGHTER' ? 'Sisi Timur (LDR 1)' : 'Sisi Barat (LDR 2)';
  return `${t} lebih terang ${Math.abs(d)}%, motor mengarahkan panel mengikuti cahaya. ${srvInfo}`;
}

function buildAiDebugBundle(horizon = '1h') {
  const energyReport = buildEnergyReport(horizon);
  const statusSnap = {
    sourceMode: state.sourceMode,
    preset: state.preset,
    calibrated: state.calibrated,
    cal: {
      calibrated: state.calibrated,
      dark1: state.dark1, bright1: state.bright1, bih1: state.bih1,
      dark2: state.dark2, bright2: state.bright2, bih2: state.bih2
    },
    ldr1: state.ldr1,
    ldr2: state.ldr2,
    pwr: state.pwr,
    astro: state.astro,
    light: state.light,
    ina: state.ina,
    pv: state.pv,
    ups: state.ups,
    brownoutCount: state.brownoutCount
  };
  return {
    generatedAt: new Date().toISOString(),
    blackboxFile: path.basename(BLACKBOX_FILE),
    hardware: {
      port: state.serialPort,
      connected: state.hardwareConnected,
      firmwareVersion: state.firmwareVersion,
      resetReason: state.resetReason,
      brownoutCount: state.brownoutCount,
      freeHeap: state.freeHeap,
      i2cAddresses: state.i2cAddresses
    },
    sensors: {
      ldr1: state.ldr1,
      ldr2: state.ldr2,
      deltaPct: state.delta,
      rawDiff: state.rawDiff,
      decision: state.decision,
      calibration: statusSnap.cal
    },
    powerAndBattery: {
      ina12v: state.ina,
      pv: state.pv,
      ups5v: state.ups,
      rail3v3: state.pwr,
      astro: state.astro,
      light: state.light
    },
    servo: state.servo,
    rtc: { present: state.rtcPresent, running: state.rtcRunning, plausible: state.rtcPlausible, time: state.rtcTimeStr },
    sessionStats: state.sessionStats,
    activeFaults: state.faults,
    faultHistory: state.faultHistory,
    energyDiagnostics: buildEnergyDebugDiagnostics({
      status: statusSnap,
      energyReport,
      horizon,
      calcMode: 'live'
    }),
    events: state.events.slice(-60),
    recentLogs: state.logs.slice(-35).map((l) => l.txt)
  };
}

// ============================================================================
// Simulator Tick (only when sourceMode === 'sim')
// ============================================================================
function computeSimLightRaw(lightDeg, panelDeg, elevationDeg, intensity, invert) {
  const elevFactor = Math.max(0.12, Math.sin(Math.max(5, Math.min(90, elevationDeg)) * Math.PI / 180));
  const clampedInt = Math.max(0, Math.min(1, intensity));
  // 15 deg = Timur (LDR1), 90 deg = Tengah/Zenith, 165 deg = Barat (LDR2)
  // Positive rawDiffDeg means light is to the EAST (Timur) of the panel normal -> LDR1 illuminated, LDR2 shaded by baffle
  const rawDiffDeg = (panelDeg - lightDeg) * (invert ? -1 : 1);
  const leftLit = Math.max(0.08, Math.min(1, 0.78 + Math.sin(Math.max(-85, Math.min(85, rawDiffDeg)) * Math.PI / 180) * 0.65));
  const rightLit = Math.max(0.08, Math.min(1, 0.78 - Math.sin(Math.max(-85, Math.min(85, rawDiffDeg)) * Math.PI / 180) * 0.65));
  const baseDark = 520;
  const span = 2980;
  const r1 = Math.round(baseDark + span * clampedInt * elevFactor * leftLit);
  const r2 = Math.round(baseDark + span * clampedInt * elevFactor * rightLit);
  return { r1: Math.max(0, Math.min(4095, r1)), r2: Math.max(0, Math.min(4095, r2)) };
}

function csvCell(v) {
  const s = String(v ?? '');
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

const {
  makeEmptyEnergyAcc,
  sanitizeSensorReadings,
  computeInstantPowerFlows: computeInstantPowerFlowsPure,
  addFlowsToBucket,
  roundEnergyBucket,
  sumBucketsSince,
  computeEnergyRates,
  estimateVrlaSocExact,
  vrlaStoredWhToVoltage,
  computeChargeAcceptance,
  buildEnergyDebugDiagnostics
} = require('./docs/energy-math.js');

const simBatt = {
  startV: 12.440,
  socWh: 106.72,
  pvWh: 11.40
};

const chgTrack = {
  active: false,
  startV: 0,
  pvWh: 0,
  lastChgMs: 0,
  lastTickMs: 0
};

const ENERGY_LEDGER_FILE = path.join(LOGS_DIR, 'energy-ledger.json');
const energyLedger = {
  lastTickMs: 0,
  lastSaveMs: 0,
  secSamples: [],   // max 150 entries (~2.5 minutes at 1 Hz)
  minBuckets: [],   // max 180 entries (3 hours @ 1-min bucket)
  hourBuckets: []   // max 744 entries (31 days @ 1-hr bucket)
};

function computeInstantPowerFlows() {
  return computeInstantPowerFlowsPure(state);
}

let ledgerSaveInFlight = false;

function persistEnergyLedgerAtomic() {
  if (ledgerSaveInFlight) return;
  ledgerSaveInFlight = true;
  const tmpFile = `${ENERGY_LEDGER_FILE}.tmp`;
  const payload = JSON.stringify({
    version: 2,
    savedAt: Date.now(),
    minBuckets: energyLedger.minBuckets,
    hourBuckets: energyLedger.hourBuckets
  });
  fs.writeFile(tmpFile, payload, 'utf8', (writeErr) => {
    if (writeErr) {
      ledgerSaveInFlight = false;
      return;
    }
    fs.rename(tmpFile, ENERGY_LEDGER_FILE, () => {
      ledgerSaveInFlight = false;
    });
  });
}

function recordEnergyTick(nowMs = Date.now(), defaultDtSec = 0.25) {
  // ERP Offline Guard: never integrate phantom Watt-hours when live USB hardware is offline
  if (state.sourceMode === 'usb' && !computeEspOnline()) {
    energyLedger.lastTickMs = nowMs;
    return;
  }

  const prevMs = energyLedger.lastTickMs;
  energyLedger.lastTickMs = nowMs;
  const dtSec = (prevMs > 0 && nowMs > prevMs)
    ? Math.min(10, (nowMs - prevMs) / 1000)
    : defaultDtSec;
  if (dtSec <= 0) return;
  const dtH = dtSec / 3600;
  const flows = computeInstantPowerFlows();

  // 1-second sample bucket
  const secKey = Math.floor(nowMs / 1000) * 1000;
  let lastSec = energyLedger.secSamples[energyLedger.secSamples.length - 1];
  if (!lastSec || lastSec.ts !== secKey) {
    lastSec = { ts: secKey, ...makeEmptyEnergyAcc() };
    energyLedger.secSamples.push(lastSec);
    if (energyLedger.secSamples.length > 150) energyLedger.secSamples.shift();
  }
  addFlowsToBucket(lastSec, flows, dtH);

  // 1-minute bucket
  const minKey = Math.floor(nowMs / 60000) * 60000;
  let lastMin = energyLedger.minBuckets[energyLedger.minBuckets.length - 1];
  if (!lastMin || lastMin.ts !== minKey) {
    lastMin = { ts: minKey, ...makeEmptyEnergyAcc() };
    energyLedger.minBuckets.push(lastMin);
    if (energyLedger.minBuckets.length > 180) energyLedger.minBuckets.shift();
  }
  addFlowsToBucket(lastMin, flows, dtH);

  // 1-hour bucket (retained 31 days)
  const hrKey = Math.floor(nowMs / 3600000) * 3600000;
  let lastHr = energyLedger.hourBuckets[energyLedger.hourBuckets.length - 1];
  if (!lastHr || lastHr.ts !== hrKey) {
    lastHr = { ts: hrKey, ...makeEmptyEnergyAcc() };
    energyLedger.hourBuckets.push(lastHr);
    if (energyLedger.hourBuckets.length > 744) energyLedger.hourBuckets.shift();
  }
  addFlowsToBucket(lastHr, flows, dtH);

  if (require.main === module && (nowMs - energyLedger.lastSaveMs) >= 10000) {
    energyLedger.lastSaveMs = nowMs;
    try {
      persistEnergyLedgerAtomic();
    } catch {}
  }
}

function isValidLedgerBucket(b, cutoffMs) {
  return Boolean(
    b &&
    typeof b.ts === 'number' &&
    Number.isFinite(b.ts) &&
    b.ts >= cutoffMs &&
    Number.isFinite(Number(b.pvWh ?? 0)) &&
    Number.isFinite(Number(b.trackerWh ?? 0))
  );
}

function loadEnergyLedger() {
  try {
    if (!fs.existsSync(ENERGY_LEDGER_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(ENERGY_LEDGER_FILE, 'utf8'));
    const cutoff31d = Date.now() - 31 * 86400000;
    const cutoff3h = Date.now() - 3 * 3600000;
    if (Array.isArray(raw.minBuckets)) {
      energyLedger.minBuckets = raw.minBuckets.filter((b) => isValidLedgerBucket(b, cutoff3h)).slice(-180);
    }
    if (Array.isArray(raw.hourBuckets)) {
      energyLedger.hourBuckets = raw.hourBuckets.filter((b) => isValidLedgerBucket(b, cutoff31d)).slice(-744);
    }
  } catch {}
}

function buildEnergyReport(horizon = '24h') {
  const now = Date.now();
  const flows = computeInstantPowerFlows();
  const lastSec = energyLedger.secSamples[energyLedger.secSamples.length - 1];
  const h1s = lastSec ? roundEnergyBucket(lastSec) : roundEnergyBucket({
    ...makeEmptyEnergyAcc(),
    pvWh: flows.pvW / 3600,
    pvPotentialWh: flows.pvPotentialW / 3600,
    load12vWh: flows.load12vW / 3600,
    servoWh: flows.servoW / 3600,
    idle12vWh: flows.idle12vW / 3600,
    esp32Wh: flows.esp32W / 3600,
    sensorsWh: flows.sensorsW / 3600,
    upsOutWh: flows.upsOutW / 3600,
    trackerWh: flows.trackerTotalW / 3600,
    battInWh: flows.battInW / 3600,
    battOutWh: flows.battOutW / 3600,
    lossAoiWh: flows.lossAoiW / 3600,
    lossBuckWh: flows.lossBuckW / 3600,
    lossSccWh: flows.lossSccW / 3600,
    lossBattWh: flows.lossBattW / 3600,
    lossUpsWh: flows.lossUpsW / 3600,
    wasteWh: flows.wasteW / 3600,
    activeHours: 1 / 3600,
    peakPvW: flows.pvW
  });
  const h1m = sumBucketsSince(energyLedger.secSamples, now - 60000);
  const h1mPrev = sumBucketsSince(energyLedger.secSamples, now - 120000, now - 60000);
  const h1h = sumBucketsSince(energyLedger.minBuckets, now - 3600000);
  const h24h = sumBucketsSince(energyLedger.hourBuckets, now - 86400000);
  const h7d = sumBucketsSince(energyLedger.hourBuckets, now - 7 * 86400000);
  const h30d = sumBucketsSince(energyLedger.hourBuckets, now - 30 * 86400000);

  let series = [];
  if (horizon === '1s' || horizon === '1m') {
    series = energyLedger.secSamples
      .filter((b) => b.ts >= now - 60000)
      .map((b) => ({ ts: b.ts, ...roundEnergyBucket(b) }));
  } else if (horizon === '1h') {
    series = energyLedger.minBuckets
      .filter((b) => b.ts >= now - 3600000)
      .map((b) => ({ ts: b.ts, ...roundEnergyBucket(b) }));
  } else if (horizon === '24h') {
    const endHr = Math.floor(now / 3600000) * 3600000;
    const hrMap = new Map(energyLedger.hourBuckets.map((b) => [b.ts, b]));
    for (let t = endHr - 23 * 3600000; t <= endHr; t += 3600000) {
      const b = hrMap.get(t);
      series.push(b ? { ts: t, ...roundEnergyBucket(b) } : { ts: t, ...roundEnergyBucket(makeEmptyEnergyAcc()) });
    }
  } else {
    const days = horizon === '30d' ? 30 : 7;
    const cutoff = now - days * 86400000;
    const dayMap = new Map();
    for (const b of energyLedger.hourBuckets) {
      if (b.ts < cutoff) continue;
      const dKey = new Date(b.ts + 7 * 3600000).toISOString().slice(0, 10);
      const cur = dayMap.get(dKey) || { ts: b.ts, label: dKey, ...makeEmptyEnergyAcc() };
      for (const k of Object.keys(makeEmptyEnergyAcc())) {
        if (k === 'peakPvW') cur[k] = Math.max(cur[k], b[k] || 0);
        else cur[k] += (b[k] || 0);
      }
      dayMap.set(dKey, cur);
    }
    series = [...dayMap.values()].map((d) => ({ ts: d.ts, label: d.label, ...roundEnergyBucket(d) }));
  }

  const r3 = (v) => Math.round((v || 0) * 1000) / 1000;
  const r2 = (v) => Math.round((v || 0) * 100) / 100;

  const rawCutoffMs = horizon === '1s'
    ? (now - 15000)
    : (horizon === '1m'
      ? (now - 60000)
      : (horizon === '1h'
        ? (now - 3600000)
        : (horizon === '7d'
          ? (now - 7 * 86400000)
          : (horizon === '30d' ? (now - 30 * 86400000) : (now - 86400000)))));
  const rawFiltered = state.history.filter((h) => (h.tsMs || Date.parse(h.tsIso || '') || 0) >= rawCutoffMs);
  const rawSlice = (rawFiltered.length > 0 ? rawFiltered : state.history).slice(-80).reverse();
  const rawSeries = rawSlice.map((h) => ({
    tsMs: h.tsMs || Date.parse(h.tsIso || '') || now,
    tsIso: h.tsIso,
    raw1: h.raw1 ?? 0,
    mv1: h.mv1 ?? 0,
    pct1: h.pct1 ?? 0,
    raw2: h.raw2 ?? 0,
    mv2: h.mv2 ?? 0,
    pct2: h.pct2 ?? 0,
    loadV: h.loadV ?? 0,
    shuntMv: h.shuntMv ?? 0,
    loadMa: h.loadMa ?? 0,
    loadW: h.loadW ?? 0,
    pvOk: !!h.pvOk,
    pvV: h.pvV ?? 0,
    pvShuntMv: h.pvShuntMv ?? 0,
    pvW: h.pvW ?? 0,
    v33BaseMv: h.v33BaseMv ?? 0,
    sag3v3: h.sag3v3 ?? 0,
    deg: h.deg ?? 90,
    aoi: h.aoi ?? 0
  }));

  return {
    ok: true,
    pvOk: !!state.pv.ok,
    source: state.pv.ok ? 'INA219_0x41' : 'EST_OPTIC',
    horizon,
    instant: {
      pvW: r2(flows.pvW),
      pvPotentialW: r2(flows.pvPotentialW),
      load12vW: r2(flows.load12vW),
      servoW: r2(flows.servoW),
      idle12vW: r2(flows.idle12vW),
      esp32W: r2(flows.esp32W),
      sensorsW: r3(flows.sensorsW),
      ups5vW: r2(flows.ups5vW),
      upsOutW: r2(flows.upsOutW),
      trackerTotalW: r2(flows.trackerTotalW),
      battInW: r2(flows.battInW),
      battChargeGrossW: r2(flows.battChargeGrossW),
      battOutW: r2(flows.battOutW),
      battNetW: r2(flows.battInW - flows.battOutW),
      lossAoiW: r2(flows.lossAoiW),
      lossBuckW: r2(flows.lossBuckW),
      lossSccW: r2(flows.lossSccW),
      lossBattW: r2(flows.lossBattW),
      lossUpsW: r2(flows.lossUpsW),
      wasteW: r2(flows.wasteW),
      usefulW: r2(flows.usefulW),
      sysEffPct: Math.round(flows.sysEffPct * 10) / 10
    },
    horizons: {
      '1s': h1s,
      '1m': h1m,
      '1mPrev': h1mPrev,
      '1h': h1h,
      '24h': h24h,
      '7d': h7d,
      '30d': h30d
    },
    rates: computeEnergyRates({ '1m': h1m, '1h': h1h, '24h': h24h, '7d': h7d, '30d': h30d }),
    series,
    rawSeries
  };
}

function pushHistorySnapshot() {
  const nowMs = Date.now();
  recordEnergyTick(nowMs, state.sourceMode === 'sim' ? 0.25 : 1.0);
  const activeSunW = state.pv.ok ? state.pv.w : (state.ina.sunW || 0);
  const activeSunWh = state.pv.ok ? state.pv.tWh : (state.pv.tWh || state.ina.sunWh || 0);
  const loadTWh = state.ina.tWh || 0;
  const netWh = typeof state.pv.netWh === 'number' ? state.pv.netWh : (activeSunWh - loadTWh);
  state.history.push({
    tsMs: nowMs,
    tsIso: new Date(nowMs).toISOString(),
    uptimeMs: uptimeMs(),
    raw1: state.ldr1.raw,
    mv1: state.ldr1.mv,
    pct1: state.ldr1.pct,
    raw2: state.ldr2.raw,
    mv2: state.ldr2.mv,
    pct2: state.ldr2.pct,
    lux: state.light?.lux ?? 0,
    wm2: state.light?.wm2 ?? 0,
    clrWm2: state.astro?.clrWm2 ?? 0,
    el: state.astro?.el ?? 0,
    az: state.astro?.az ?? 90,
    aoi: state.astro?.aoi ?? 0,
    cosEff: state.astro?.eff ?? 100,
    deg: state.servo.deg,
    mode: state.servo.mode || 'AUTO',
    moves: state.servo.moves || 0,
    decision: state.decision || 'HOLD',
    delta: state.delta || 0,
    pvOk: state.pv.ok ? 1 : 0,
    pvSrc: state.pv.src || (state.pv.ok ? 'INA219_0x41' : 'EST_OPTIC'),
    pvSt: state.pv.st || 'DARK',
    pvV: state.pv.busV || 0,
    pvShuntMv: state.pv.shuntMv || 0,
    pvMa: state.pv.ma || 0,
    pvW: Number(activeSunW.toFixed(2)),
    pvTWh: Number(activeSunWh.toFixed(3)),
    loadV: state.ina.busV || 0,
    shuntMv: state.ina.shuntMv || 0,
    loadMa: state.ina.ma || 0,
    loadW: state.ina.w || 0,
    loadTWh: Number(loadTWh.toFixed(3)),
    netWh: Number(netWh.toFixed(3)),
    soc: state.ina.soc || 0,
    battSt: state.ina.st || 'OFFLINE',
    mwhMv: state.ina.mwhMv || 0,
    v33BaseMv: state.pwr?.baseMv || 0,
    sag3v3: state.pwr?.sagMv || 0,
    emiSd: state.pwr?.emiSd || 0,
    upsHw: state.ups?.hw ? 1 : 0,
    upsBatV: state.ups?.batV ?? 0,
    upsPct: state.ups?.pct ?? 100,
    upsUseW: state.ups?.useW ?? 0.85,
    tempC: state.tempC ?? 0,
    rssi: state.wifi?.ok ? (state.wifi.rssi || 0) : 0,
    bo: state.brownoutCount || 0,
    faults: Array.isArray(state.faults) ? state.faults.join(',') : ''
  });
  if (state.history.length > 2400) state.history.shift();
}

let simStatsFracMs = 0;

function tickSimulator() {
  if (state.sourceMode !== 'sim') return;
  state.firmwareType = 'SIMULATOR';
  state.firmwareVersion = 'SIM-0.7.1';
  const jitter = () => Math.round((Math.random() - 0.5) * 20);
  let r1 = 2150 + jitter(), r2 = 2100 + jitter(), sd1 = 8, sd2 = 7;

  if (state.simLight && state.simLight.active) {
    const opt = computeSimLightRaw(
      state.simLight.deg,
      state.servo.deg,
      state.simLight.elevation,
      state.simLight.intensity,
      state.servo.invert
    );
    r1 = opt.r1 + Math.round((Math.random() - 0.5) * 14);
    r2 = opt.r2 + Math.round((Math.random() - 0.5) * 14);
  } else if (state.preset === 'saturated_high') { r1 = 4095; r2 = 4095; sd1 = 0; sd2 = 0; }
  else if (state.preset === 'ldr1_brighter') { r1 = 3150 + jitter(); r2 = 1350 + jitter(); }
  else if (state.preset === 'ldr2_brighter') { r1 = 1350 + jitter(); r2 = 3150 + jitter(); }
  else if (state.preset === 'check_wiring') { r1 = 0; r2 = 2100 + Math.round((Math.random() - 0.5) * 1600); sd1 = 0; sd2 = 620; }

  r1 = Math.max(0, Math.min(4095, r1));
  r2 = Math.max(0, Math.min(4095, r2));

  state.ldr1 = { raw: r1, mv: Math.round((r1 / 4095) * 3300), pct: normalizePct(r1, state.dark1, state.bright1, state.bih1), min: Math.max(0, r1 - 12), max: Math.min(4095, r1 + 12), sd: sd1, health: classifyHealth(r1, Math.round((r1 / 4095) * 3300), sd1), bih: state.bih1 };
  state.ldr2 = { raw: r2, mv: Math.round((r2 / 4095) * 3300), pct: normalizePct(r2, state.dark2, state.bright2, state.bih2), min: Math.max(0, r2 - 12), max: Math.min(4095, r2 + 12), sd: sd2, health: classifyHealth(r2, Math.round((r2 / 4095) * 3300), sd2), bih: state.bih2 };

  state.rawDiff = r1 - r2;
  state.delta = state.ldr1.pct - state.ldr2.pct;
  state.decision = evaluateDecision(state.ldr1.pct, state.ldr2.pct);

  if (state.servo.mode === 'AUTO' && state.decision !== 'HOLD') {
    const dir = (state.decision === 'LDR1 BRIGHTER' ? -1 : 1) * (state.servo.invert ? -1 : 1);
    const step = state.simLight && state.simLight.active ? 3 : 2;
    state.servo.target = Math.max(state.servo.min ?? 15, Math.min(state.servo.max ?? 165, state.servo.target + dir * step));
  }
  if (state.servo.deg !== state.servo.target) {
    const diff = state.servo.target - state.servo.deg;
    const move = Math.sign(diff) * Math.min(Math.abs(diff), state.simLight && state.simLight.active ? 2 : 1);
    state.servo.deg += move;
    state.servo.moving = true;
    state.servo.pwm = true;
    state.servo.moves = (state.servo.moves || 0) + 1;
  } else {
    state.servo.moving = false;
    state.servo.pwm = false;
  }

  const maxPct = Math.max(state.ldr1.pct, state.ldr2.pct);
  const simSunOk = maxPct >= 15 && state.ldr1.health !== 'CHECK WIRING' && state.ldr2.health !== 'CHECK WIRING';
  const simSunRsn = (state.ldr1.health === 'CHECK WIRING' || state.ldr2.health === 'CHECK WIRING')
    ? 'WIRING_FAULT'
    : (state.ldr1.health === 'SATURATED_HIGH' && state.ldr2.health === 'SATURATED_HIGH')
      ? 'BOTH_SATURATED_EQUAL'
      : (!simSunOk
        ? 'TOO_DARK_NO_SUN'
        : (state.servo.mode === 'MANUAL'
          ? 'MANUAL_MODE'
          : (state.decision === 'LDR1 BRIGHTER'
            ? 'TRACKING_LDR1'
            : (state.decision === 'LDR2 BRIGHTER' ? 'TRACKING_LDR2' : 'BALANCED_ON_SUN'))));
  const lx1 = Math.round(state.ldr1.pct * 420);
  const lx2 = Math.round(state.ldr2.pct * 420);
  const peakLux = Math.max(lx1, lx2);
  const irrWm2 = Number((peakLux / 110).toFixed(1));
  state.sun = {
    ok: simSunOk,
    st: simSunOk ? 'SUN' : 'DARK',
    rsn: simSunRsn,
    e1: Math.max(0, state.ldr1.raw - state.dark1),
    e2: Math.max(0, state.ldr2.raw - state.dark2),
    adv: state.ldr1.pct - state.ldr2.pct,
    thr: DEADBAND_PCT,
    lx1,
    lx2
  };
  const lightDeg = (state.simLight && state.simLight.active) ? state.simLight.deg : state.servo.deg;
  const lightEl = (state.simLight && state.simLight.active) ? state.simLight.elevation : 58;
  const aoiDeg = Math.min(89, Math.abs(state.servo.deg - lightDeg));
  const cosEffPct = Number((Math.max(0, Math.cos(aoiDeg * Math.PI / 180)) * 100).toFixed(1));
  const clrWm2 = Math.round(920 * Math.max(0.1, Math.sin(lightEl * Math.PI / 180)));

  state.light = {
    lux: peakLux,
    wm2: irrWm2,
    deg: lightDeg,
    offDeg: state.servo.deg - lightDeg,
    reg: peakLux >= 30000 ? 'DIRECT_SUN' : (peakLux >= 5000 ? 'CLOUDY_SUN' : (peakLux >= 500 ? 'OVERCAST_SKY' : 'DIM_INDOOR')),
    cm: 0
  };
  state.astro = {
    ...state.astro,
    el: lightEl,
    az: 90,
    aoi: Number(aoiDeg.toFixed(1)),
    eff: cosEffPct,
    clrWm2
  };

  // Simulated 12V load & solar physics (250 ms tick -> dtH = 0.25 / 3600)
  const dtH = 0.25 / 3600;
  const estSunW = simSunOk ? Number((20 * Math.min(1, irrWm2 / 1000) * (cosEffPct / 100)).toFixed(2)) : 0;
  let loadBusV = Number(vrlaStoredWhToVoltage(simBatt.socWh, 138.6).toFixed(3));
  const loadMa = state.servo.moving ? 415 : 46;
  const loadW = Number(((loadBusV * loadMa) / 1000).toFixed(2));
  if (simSunOk) {
    simBatt.pvWh += estSunW * dtH;
    const surplusW = Math.max(0, estSunW * 0.96 - loadW - 0.14);
    simBatt.socWh = Math.min(138.6 * 1.05, simBatt.socWh + surplusW * 0.88 * dtH);
  } else {
    simBatt.socWh = Math.max(0, simBatt.socWh - (loadW + 0.14) * dtH);
  }
  loadBusV = Number(vrlaStoredWhToVoltage(simBatt.socWh, 138.6).toFixed(3));
  const nextLoadTWh = (state.ina.tWh || 0) + (loadW * dtH);
  const nextLoadTMah = (state.ina.tMah || 0) + (loadMa * dtH);
  const nextSunWh = (state.ina.sunWh || 0) + (estSunW * dtH);
  const moves = Math.max(1, state.servo.moves || 0);
  const simSocPct = Math.round(estimateVrlaSocExact(loadBusV));
  const simNeedPct = Math.max(0, 100 - simSocPct);
  const simNeedWh = Number(((138.6 * simNeedPct) / 100).toFixed(1));
  const simCar = computeChargeAcceptance({
    startV: simBatt.startV,
    currentV: loadBusV,
    pvInWh: simBatt.pvWh,
    usableWh: 138.6,
    isCharging: simSunOk
  });
  state.ina = {
    ...state.ina,
    ok: true,
    st: simSunOk ? 'SOLAR_CHG' : 'NORMAL',
    busV: loadBusV,
    loadV: Number((loadBusV + 0.02).toFixed(2)),
    shuntMv: Number((loadMa * 0.1).toFixed(1)),
    ma: loadMa,
    avgMa: 62,
    peakMa: Math.max(state.ina.peakMa || 0, loadMa),
    w: loadW,
    peakW: Math.max(state.ina.peakW || 0, loadW),
    soc: simSocPct,
    mah: Number(nextLoadTMah.toFixed(1)),
    wh: Number(nextLoadTWh.toFixed(3)),
    minV: Number(Math.min(state.ina.minV >= 5 ? state.ina.minV : loadBusV, simBatt.startV).toFixed(2)),
    maxV: Number(Math.max(state.ina.maxV || 0, loadBusV).toFixed(2)),
    sagMv: state.servo.moving ? 42 : (state.ina.sagMv || 18),
    srv6Ma: Math.round((loadW * 0.88 / 6.5) * 1000),
    runH: 142.5,
    tMah: Number(nextLoadTMah.toFixed(1)),
    tWh: Number(nextLoadTWh.toFixed(3)),
    chgMin: simSunOk ? Math.max(1, state.ina.chgMin || 12) : (state.ina.chgMin || 0),
    mwhMv: Number(((nextLoadTWh * 1000) / moves).toFixed(1)),
    sunW: Number(estSunW.toFixed(1)),
    sunWh: Number(nextSunWh.toFixed(3)),
    isChg: simSunOk,
    needPct: simNeedPct,
    needWh: simNeedWh,
    lastChg: formatRtc(),
    xl1V: 6.5,
    car: simCar
  };

  const simNetWh = Number((nextSunWh - nextLoadTWh).toFixed(3));
  const simParPct = nextSunWh >= 0.001 ? Number(Math.min(999, (nextLoadTWh / nextSunWh) * 100).toFixed(1)) : 0;
  const simPvBusV = simSunOk ? Number((17.04 - Math.min(0.35, estSunW * 0.016)).toFixed(2)) : 0.15;
  const simPvMa = simSunOk ? Math.round((estSunW / Math.max(12, simPvBusV)) * 1000) : 0;
  const simPvShuntMv = Number((simPvMa * 0.1).toFixed(1));
  const nextPvTMah = (state.pv?.tMah || 0) + (simPvMa * dtH);
  state.pv = {
    ok: true,
    src: 'INA219_0x41',
    bus: 'Wire1(25/26)',
    addr: '0x40',
    st: simSunOk ? 'PRODUCING' : 'NIGHT_CUTOFF',
    busV: simPvBusV,
    shuntMv: simPvShuntMv,
    ma: simPvMa,
    avgMa: Math.round(((state.pv?.avgMa || simPvMa) * 0.85) + (simPvMa * 0.15)),
    peakMa: Math.max(state.pv?.peakMa || 0, simPvMa),
    w: Number(estSunW.toFixed(2)),
    peakW: Number(Math.max(state.pv?.peakW || 0, estSunW).toFixed(2)),
    minV: simSunOk ? Number(Math.min(state.pv?.minV >= 5 ? state.pv.minV : simPvBusV, simPvBusV).toFixed(2)) : (state.pv?.minV || 0),
    maxV: Number(Math.max(state.pv?.maxV || 0, simPvBusV).toFixed(2)),
    mah: Number(nextPvTMah.toFixed(1)),
    wh: Number(nextSunWh.toFixed(3)),
    tMah: Number(nextPvTMah.toFixed(1)),
    tWh: Number(nextSunWh.toFixed(3)),
    netWh: simNetWh,
    effPct: Number(cosEffPct.toFixed(1)),
    dropV: simSunOk ? Number(Math.max(0, simPvBusV - loadBusV).toFixed(2)) : 0,
    parPct: simParPct,
    xl2V: 17.0
  };

  const prevUpsUsed = Number(state.ups?.usedMah || 0);
  const simUpsChg = false;
  const simUpsMa = 145;
  const simUpsUseW = Number((((simUpsMa * 5.0) / 1000) / 0.85).toFixed(2));
  const simUpsDeltaMah = simUpsChg ? 0 : (simUpsMa * (0.25 / 3600));
  const nextUpsUsed = Math.min(4400, prevUpsUsed + simUpsDeltaMah);
  const nextUpsTodayMah = Number((Number(state.ups?.todayUsedMah || 0) + simUpsDeltaMah).toFixed(2));
  const nextUpsTodayWh = Number((Number(state.ups?.todayUsedWh || 0) + (simUpsChg ? 0 : simUpsUseW * (0.25 / 3600))).toFixed(3));
  const simUpsPct = Math.max(0, Math.min(100, Math.round(((4400 - nextUpsUsed) / 4400) * 100)));
  state.ups = {
    est: true,
    hw: false,
    batV: 0,
    vinV: 0,
    chg: simUpsChg,
    pct: simUpsPct,
    needPct: 100 - simUpsPct,
    ma: simUpsMa,
    usedMah: Math.round(nextUpsUsed),
    capMah: 4400,
    remH: Number(((Math.max(0, 4400 - nextUpsUsed) / simUpsMa) * 0.63).toFixed(1)),
    lastFull: state.ups?.lastFull && state.ups.lastFull !== '--' ? state.ups.lastFull : formatRtc(),
    lastChg: simUpsChg ? formatRtc() : (state.ups?.lastChg || '--'),
    chgMin: Number((Number(state.ups?.chgMin || 0) + (simUpsChg ? (0.25 / 60) : 0)).toFixed(2)),
    todayUsedMah: nextUpsTodayMah,
    todayUsedWh: nextUpsTodayWh,
    todayChgWh: Number((Number(state.ups?.todayChgWh || 0) + (simUpsChg ? (2.5 * (0.25 / 3600)) : 0)).toFixed(3)),
    chgW: simUpsChg ? 2.5 : 0,
    useW: simUpsUseW
  };

  state.pwr = {
    baseMv: 3308,
    minMv: state.servo.moving ? 3264 : 3296,
    sagMv: state.servo.moving ? 44 : 12,
    emiSd: Math.max(state.ldr1.sd || 0, state.ldr2.sd || 0)
  };
  state.tempC = 39.2;
  state.rtcPresent = true; state.rtcRunning = true; state.rtcPlausible = true;
  state.rtcTimeStr = formatRtc();
  simStatsFracMs += 250;
  if (simStatsFracMs >= 1000) {
    simStatsFracMs -= 1000;
    const isSat = (state.ldr1.health && state.ldr1.health.startsWith('SATURATED')) ||
                  (state.ldr2.health && state.ldr2.health.startsWith('SATURATED'));
    if (isSat) state.stats.satS += 1;
    if (state.decision !== 'HOLD' && state.servo.mode === 'AUTO') state.stats.trackS += 1;
    else state.stats.holdS += 1;
  }
  state.packetCount += 1; pktCounterWindow += 1; state.lastPacketMs = Date.now();
  recordSessionMetrics();

  pushHistorySnapshot();
}
const simInterval = setInterval(tickSimulator, 250);

// ============================================================================
// Live ESP32 Serial Parser (Supports [TELEM] JSON + Text Lines)
// ============================================================================
function safeNum(v, fb = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
}

function parseEsp32SerialLine(line) {
  if (typeof line !== 'string' || !line.trim()) return;
  state.packetCount += 1;
  pktCounterWindow += 1;
  state.lastPacketMs = Date.now();

  // Structured JSON telemetry packet from v0.3.0+ (tolerates leading boot noise on same line)
  const telemIdx = line.indexOf('[TELEM] {');
  if (telemIdx !== -1) {
    try {
      const t = JSON.parse(line.slice(telemIdx + 8));
      state.firmwareType = 'NEW_BRINGUP_V3';
      state.firmwareVersion = t.fw || '0.7.0-dual-ina-xl4015';
      state.resetReason = t.rst || '--';
      if (typeof t.boot === 'number') state.bootCount = t.boot;
      if (typeof t.bo === 'number') state.brownoutCount = t.bo;
      else if (t.rst === 'BROWNOUT' && !state.faults.includes('BROWNOUT_RESET')) state.brownoutCount += 1;
      if (typeof t.wdt === 'number') state.wdtCount = t.wdt;
      if (typeof t.panic === 'number') state.panicCount = t.panic;
      state.freeHeap = t.heap || 0;
      if (typeof t.minHeap === 'number') state.minHeap = t.minHeap;
      if (typeof t.maxAlloc === 'number') state.maxAlloc = t.maxAlloc;
      if (typeof t.tempC === 'number') state.tempC = t.tempC;
      if (typeof t.loopMs === 'number') state.loopMs = t.loopMs;
      if (typeof t.i2cErr === 'number') state.i2cErr = t.i2cErr;
      if (typeof t.eeprom === 'boolean') state.eeprom = t.eeprom;
      if (typeof t.lastCmd === 'string' && t.lastCmd) state.lastCmd = t.lastCmd;
      if (t.wifi) {
        state.wifi = {
          ok: !!t.wifi.ok,
          ssid: t.wifi.ssid || '',
          ip: t.wifi.ip || '',
          rssi: t.wifi.rssi ?? 0,
          ch: t.wifi.ch ?? 0,
          disc: t.wifi.disc ?? 0,
          rsn: t.wifi.rsn ?? 0,
          setup: !!t.wifi.setup
        };
      }
      if (t.mqtt) {
        state.mqtt = {
          ok: !!t.mqtt.ok,
          reconn: t.mqtt.reconn ?? 0,
          fail: t.mqtt.fail ?? 0,
          rc: t.mqtt.rc ?? 0,
          dev: t.mqtt.dev || 'rig1'
        };
      }
      if (t.stats) {
        state.stats = {
          holdS: t.stats.holdS ?? state.stats.holdS ?? 0,
          trackS: t.stats.trackS ?? state.stats.trackS ?? 0,
          satS: t.stats.satS ?? state.stats.satS ?? 0
        };
      }

      if (t.pwr) {
        state.pwr = {
          baseMv: t.pwr.baseMv || 0,
          minMv: t.pwr.minMv || 0,
          sagMv: t.pwr.sagMv || 0,
          emiSd: t.pwr.emiSd || 0
        };
        if (state.pwr.sagMv >= 40 && state.pwr.sagMv > prevSagPeakMv) {
          prevSagPeakMv = state.pwr.sagMv;
          addEvent('ERROR', 'PWR', `Tegangan 3.3V drop -${state.pwr.sagMv} mV (base ${state.pwr.baseMv} mV -> min ${state.pwr.minMv} mV)`);
        }
        if (state.pwr.emiSd >= 35 && state.pwr.emiSd > prevEmiPeakSd) {
          prevEmiPeakSd = state.pwr.emiSd;
          addEvent('WARN', 'PWR', `Lonjakan noise EMI/ground bounce +${state.pwr.emiSd} SD saat servo aktif`);
        }
      }

      if (t.l1) {
        state.ldr1 = { raw: t.l1.raw, mv: t.l1.mv, pct: t.l1.pct, min: t.l1.min, max: t.l1.max, sd: t.l1.sd, health: t.l1.h, bih: t.l1.bih };
        state.bih1 = t.l1.bih;
      }
      if (t.l2) {
        state.ldr2 = { raw: t.l2.raw, mv: t.l2.mv, pct: t.l2.pct, min: t.l2.min, max: t.l2.max, sd: t.l2.sd, health: t.l2.h, bih: t.l2.bih };
        state.bih2 = t.l2.bih;
      }
      if (t.cal) {
        state.dark1 = t.cal.d1; state.bright1 = t.cal.b1;
        state.dark2 = t.cal.d2; state.bright2 = t.cal.b2;
        state.calibrated = !!t.cal.ok;
      }
      state.decision = t.dec || 'HOLD';
      state.delta = t.delta || 0;
      state.rawDiff = state.ldr1.raw - state.ldr2.raw;

      if (t.rtc) {
        state.rtcTimeStr = t.rtc.t; state.rtcPresent = !!t.rtc.p;
        state.rtcRunning = !!t.rtc.r; state.rtcPlausible = !!t.rtc.ok;
      }
      if (t.srv) {
        state.servo = {
          mode: t.srv.mode || 'AUTO', deg: t.srv.deg ?? 90, target: t.srv.target ?? 90,
          trim: t.srv.trim ?? 0,
          min: t.srv.min ?? 15, max: t.srv.max ?? 165, ctr: t.srv.ctr ?? 90,
          phys: t.srv.phys ?? (t.srv.deg ?? 90),
          us: t.srv.us ?? 1500, pwmS: t.srv.pwmS ?? 0, moves: t.srv.moves ?? 0,
          invert: !!t.srv.inv, moving: !!t.srv.mov, pwm: !!t.srv.pwm, atLimit: !!t.srv.lim,
          locked: !!t.srv.lock, softStart: !!t.srv.soft,
          free: !!t.srv.free, freeSupported: typeof t.srv.free === 'boolean'
        };
      }
      if (t.sun) {
        state.sun = {
          ok: !!t.sun.ok, st: t.sun.st || 'DARK', rsn: t.sun.rsn || 'TOO_DARK_NO_SUN',
          e1: t.sun.e1 || 0, e2: t.sun.e2 || 0, adv: t.sun.adv || 0, thr: t.sun.thr || 10,
          lx1: t.sun.lx1 || 0, lx2: t.sun.lx2 || 0
        };
        if (prevSunOk !== null && state.sun.ok !== prevSunOk) {
          if (state.sun.ok) {
            addEvent('INFO', 'SUN', `Cahaya/Matahari terdeteksi! LDR1=${state.ldr1.pct}% (${state.sun.lx1} lx, exc=${state.sun.e1}) · LDR2=${state.ldr2.pct}% (${state.sun.lx2} lx, exc=${state.sun.e2})`);
          } else {
            addEvent('INFO', 'SUN', `Cahaya hilang / gelap (HOLD · raw ${state.ldr1.raw}/${state.ldr2.raw})`);
          }
        }
        if (state.sun.rsn === 'BOTH_SATURATED_EQUAL' && prevSunRsn !== 'BOTH_SATURATED_EQUAL') {
          addEvent('WARN', 'SUN', `Kedua LDR mentok cahaya sama kuat (raw ${state.ldr1.raw}/${state.ldr2.raw}) — pasang sekat pemisah LDR`);
        }
        prevSunOk = state.sun.ok;
        prevSunRsn = state.sun.rsn;
      }
      if (t.park) {
        state.park = {
          on: !!t.park.on,
          deg: t.park.deg ?? 90,
          darkS: t.park.darkS || 0,
          thrS: t.park.thrS || 300
        };
      }
      if (t.clk) {
        state.clk = {
          deg: t.clk.deg ?? 90,
          day: !!t.clk.day,
          pct: t.clk.pct || 0,
          sMin: t.clk.sMin ?? 360,
          eMin: t.clk.eMin ?? 1080,
          bias: t.clk.bias || 0,
          maxB: t.clk.maxB ?? 15
        };
      }
      if (t.astro) {
        state.astro = {
          el: t.astro.el ?? 0, az: t.astro.az ?? 90, eot: t.astro.eot ?? 0,
          eff: t.astro.eff ?? 100, aoi: t.astro.aoi ?? 0, clrWm2: t.astro.clrWm2 ?? 0,
          w: t.astro.w ?? 0, logE: t.astro.logE ?? 0,
          lat: t.astro.lat ?? -6.2, lon: t.astro.lon ?? 106.82, tz: t.astro.tz ?? 7,
          step: t.astro.step ?? 4
        };
      }
      if (t.light) {
        state.light = {
          lux: t.light.lux ?? 0,
          wm2: t.light.wm2 ?? 0,
          deg: t.light.deg ?? -1,
          offDeg: t.light.offDeg ?? 0,
          reg: t.light.reg || 'DARK',
          cm: t.light.cm ?? 0
        };
      }
      if (t.ina) {
        state.ina = {
          ok: !!t.ina.ok, st: t.ina.st || 'OFFLINE',
          busV: t.ina.busV ?? 0, loadV: t.ina.loadV ?? 0, shuntMv: t.ina.shuntMv ?? 0,
          ma: t.ina.ma ?? 0, avgMa: t.ina.avgMa ?? 0, idleMa: t.ina.idleMa ?? state.ina.idleMa ?? 45, peakMa: t.ina.peakMa ?? 0,
          w: t.ina.w ?? 0, peakW: t.ina.peakW ?? 0,
          soc: t.ina.soc ?? 0, mah: t.ina.mah ?? 0, wh: t.ina.wh ?? 0,
          minV: t.ina.minV ?? 0, maxV: t.ina.maxV ?? 0, sagMv: t.ina.sagMv ?? 0,
          srv6Ma: t.ina.srv6Ma ?? 0, runH: t.ina.runH ?? 0, ovf: !!t.ina.ovf,
          tMah: t.ina.tMah ?? 0, tWh: t.ina.tWh ?? 0, chgMin: t.ina.chgMin ?? 0,
          mwhMv: t.ina.mwhMv ?? 0, sunW: t.ina.sunW ?? 0, sunWh: t.ina.sunWh ?? 0,
          stall: !!t.ina.stall, bSave: !!t.ina.bSave,
          isChg: !!t.ina.isChg, needPct: t.ina.needPct ?? 100,
          needWh: t.ina.needWh ?? 0, lastChg: t.ina.lastChg || '--',
          xl1V: t.ina.xl1V ?? state.ina.xl1V ?? 6.5
        };
      }
      if (t.pv) {
        state.pv = {
          ok: !!t.pv.ok,
          src: t.pv.src || (t.pv.ok ? 'INA219_0x41' : 'EST_OPTIC'),
          st: t.pv.st || 'DARK',
          busV: t.pv.busV ?? 0,
          shuntMv: t.pv.shuntMv ?? 0,
          ma: t.pv.ma ?? 0,
          avgMa: t.pv.avgMa ?? 0,
          peakMa: t.pv.peakMa ?? 0,
          w: t.pv.w ?? state.ina.sunW ?? 0,
          peakW: t.pv.peakW ?? 0,
          minV: t.pv.minV ?? 0,
          maxV: t.pv.maxV ?? 0,
          mah: t.pv.mah ?? 0,
          wh: t.pv.wh ?? 0,
          tMah: t.pv.tMah ?? 0,
          tWh: t.pv.tWh ?? state.ina.sunWh ?? 0,
          netWh: t.pv.netWh ?? ((state.ina.sunWh ?? 0) - (state.ina.tWh ?? 0)),
          effPct: t.pv.effPct ?? 0,
          dropV: t.pv.dropV ?? 0,
          parPct: t.pv.parPct ?? 0,
          xl2V: t.pv.xl2V ?? state.pv.xl2V ?? 17.0
        };
      } else {
        const estWh = state.ina.sunWh ?? 0;
        const loadWh = state.ina.tWh ?? 0;
        state.pv = {
          ok: false, src: 'EST_OPTIC', st: state.sun.ok ? 'EST_SUN' : 'DARK',
          busV: 0, shuntMv: 0, ma: 0, avgMa: 0, peakMa: 0,
          w: state.ina.sunW ?? 0, peakW: 0, minV: 0, maxV: 0,
          mah: 0, wh: 0, tMah: 0, tWh: estWh,
          netWh: Number((estWh - loadWh).toFixed(2)),
          effPct: 0, dropV: 0,
          parPct: estWh >= 0.05 ? Number(Math.min(999, (loadWh / estWh) * 100).toFixed(1)) : 0,
          xl2V: state.pv.xl2V ?? 17.0
        };
      }
      if (t.ups) {
        const hwDetected = !!(t.ups.hw || t.ups.est === false);
        const pct = Math.max(0, Math.min(100, Math.round(safeNum(t.ups.pct, 100))));
        const maVal = Math.max(0, Math.round(safeNum(t.ups.ma, 145)));
        const isChg = !!t.ups.chg;
        const useW = Number(safeNum(t.ups.useW, ((maVal * 5.0) / 1000) / 0.85).toFixed(2));
        const chgW = isChg && pct < 100 ? Number(safeNum(t.ups.chgW, 2.5).toFixed(2)) : 0;
        const nowMs = Date.now();
        const prevUpsMs = Number(state.ups?._lastTickMs || 0);
        const dtSec = prevUpsMs > 0 ? Math.min(10, Math.max(0, (nowMs - prevUpsMs) / 1000)) : 1.0;
        const dtH = dtSec / 3600;
        const prevChgMin = Number(state.ups?.chgMin || 0);
        const prevTodayMah = Number(state.ups?.todayUsedMah || 0);
        const prevTodayWh = Number(state.ups?.todayUsedWh || 0);
        const prevTodayChgWh = Number(state.ups?.todayChgWh || 0);
        state.ups = {
          est: !hwDetected,
          hw: hwDetected,
          batV: Number(safeNum(t.ups.batV, 0).toFixed(2)),
          vinV: Number(safeNum(t.ups.vinV, 0).toFixed(2)),
          chg: isChg,
          pct,
          needPct: Math.max(0, Math.min(100, Math.round(safeNum(t.ups.needPct, 100 - pct)))),
          ma: maVal,
          usedMah: Math.max(0, Math.round(safeNum(t.ups.usedMah, 0))),
          capMah: Math.max(100, Math.round(safeNum(t.ups.capMah, 4400))),
          remH: Number(Math.max(0, safeNum(t.ups.remH, 0)).toFixed(1)),
          lastFull: t.ups.lastFull || state.ups?.lastFull || '--',
          lastChg: t.ups.lastChg || (isChg ? formatRtc() : (state.ups?.lastChg || '--')),
          chgMin: Number(safeNum(t.ups.chgMin, prevChgMin + (isChg ? (dtSec / 60) : 0)).toFixed(2)),
          todayUsedMah: Number(safeNum(t.ups.todayUsedMah, prevTodayMah + (isChg ? 0 : maVal * dtH)).toFixed(2)),
          todayUsedWh: Number(safeNum(t.ups.todayUsedWh, prevTodayWh + (isChg ? 0 : useW * dtH)).toFixed(3)),
          todayChgWh: Number(safeNum(t.ups.todayChgWh, prevTodayChgWh + (chgW * dtH)).toFixed(3)),
          chgW,
          useW,
          _lastTickMs: nowMs
        };
      }
      // ERP Sensor Sanity Guard: clamp impossible hardware spikes or NaN glitches at ingestion
      const safeIngest = sanitizeSensorReadings(state);
      state.tempC = safeIngest.tempC;
      state.servo.deg = safeIngest.servoDeg;
      state.ina.busV = safeIngest.inaBusV;
      state.ina.ma = safeIngest.inaMa;
      state.ina.w = safeIngest.inaW;
      state.pv.busV = safeIngest.pvBusV;
      state.pv.ma = safeIngest.pvMa;
      state.pv.w = safeIngest.pvW;

      if (state.ina.ok && Number(state.ina.busV || 0) >= 5.0) {
        const now = Date.now();
        const dtSec = chgTrack.lastTickMs > 0 ? Math.min(10, (now - chgTrack.lastTickMs) / 1000) : 1.0;
        chgTrack.lastTickMs = now;
        const busV = Number(state.ina.busV || 0);
        const pvLiveW = Math.max(0, state.pv.ok ? Number(state.pv.w || 0) : Number(state.ina.sunW || 0));
        if (state.ina.isChg) {
          if (!chgTrack.active || (chgTrack.lastChgMs > 0 && (now - chgTrack.lastChgMs) > 600000) || chgTrack.startV < 5.0) {
            chgTrack.active = true;
            chgTrack.startV = (state.ina.minV >= 5.0 && state.ina.minV < busV && (state.ina.chgMin || 0) > 0)
              ? Number(state.ina.minV)
              : busV;
            chgTrack.pvWh = (chgTrack.startV < busV && (state.ina.chgMin || 0) > 0)
              ? Math.max(0, state.pv.ok ? Number(state.pv.tWh || 0) : Number(state.ina.sunWh || 0))
              : 0;
          }
          chgTrack.pvWh += pvLiveW * (dtSec / 3600);
          chgTrack.lastChgMs = now;
        } else {
          chgTrack.active = false;
        }
        state.ina.car = computeChargeAcceptance({
          startV: chgTrack.startV || busV,
          currentV: busV,
          pvInWh: chgTrack.pvWh,
          usableWh: 138.6,
          isCharging: !!state.ina.isChg
        });
      } else {
        chgTrack.active = false;
        state.ina.car = computeChargeAcceptance({
          startV: 0,
          currentV: 0,
          pvInWh: 0,
          usableWh: 138.6,
          isCharging: false
        });
      }
      if (!state.espOnline) {
        state.espOnline = true;
        state.lastOnlineChangeMs = Date.now();
        addEvent('INFO', 'CONN', `ESP32 ONLINE (${state.serialPort || 'USB'} · ${state.firmwareVersion})`);
      }
      updateFaultHistory(Array.isArray(t.faults) ? t.faults : []);
      recordSessionMetrics();
      writeBlackbox('telem', t);

      pushHistorySnapshot();
      return;
    } catch {}
  }

  let lvl = 2;
  if (line.includes('[ERROR]') || line.includes('BROWNOUT')) lvl = 0;
  else if (line.includes('[WARN ]') || line.includes('WARN')) lvl = 1;
  else if (line.includes('[DEBUG]')) lvl = 3;
  else if (line.includes('[TRACE]')) lvl = 4;
  pushRawLog(lvl, line, 'ESP32');

  if (lvl <= 1 || line.includes('[SUN ]') || line.includes('[PARK]') || line.includes('[CLK ]')) {
    const tagMatch = line.match(/\[(PWR|EMI|SRVO|SUN|PARK|CLK|WIFI|MQTT|RTC|I2C|LDR[12]|BOOT|HIST)\s*\]/);
    const cat = tagMatch ? tagMatch[1].trim() : (line.includes('BROWNOUT') ? 'PWR' : 'SYS');
    const cleanMsg = line.replace(/^(\[[^\]]*\]\s*)+/, '').trim() || line;
    addEvent(lvl === 0 ? 'ERROR' : (lvl === 1 ? 'WARN' : 'INFO'), cat, cleanMsg);
  }

  if (state.sourceMode === 'sim') return;

  if (line.includes('BROWNOUT')) state.brownoutCount += 1;
  const i2cMatch = line.match(/0x([0-9A-Fa-f]{2})/);
  if (line.includes('[I2C') && i2cMatch) {
    const addr = '0x' + i2cMatch[1].toUpperCase();
    if (!state.i2cAddresses.includes(addr)) state.i2cAddresses.push(addr);
  }

  // Fallback parser for v0.2.0 text format before v0.3.0 is flashed
  const ldrMatch = line.match(/\[(LDR[12])\]\s+raw=(\d+)\s+mv=(\d+)\s+light=(\d+)%\s+win\(min\/max\/sd\)=(\d+)\/(\d+)\/(\d+)\s+state=([A-Z_ ]+?)(?:\s+->|$)/);
  if (ldrMatch) {
    if (state.firmwareType === 'UNKNOWN') { state.firmwareType = 'NEW_BRINGUP_V2'; state.firmwareVersion = 'v0.2.0-singlefile-id'; }
    const target = ldrMatch[1] === 'LDR1' ? state.ldr1 : state.ldr2;
    target.raw = Number(ldrMatch[2]); target.mv = Number(ldrMatch[3]); target.pct = Number(ldrMatch[4]);
    target.min = Number(ldrMatch[5]); target.max = Number(ldrMatch[6]); target.sd = Number(ldrMatch[7]);
    target.health = classifyHealth(target.raw, target.mv, target.sd);
    state.rawDiff = state.ldr1.raw - state.ldr2.raw;
    if (ldrMatch[1] === 'LDR2') {
      recordSessionMetrics();
      pushHistorySnapshot();
    }
    return;
  }

  const diffMatch = line.match(/\[DIFF\]\s+LDR1-LDR2\s*=\s*([+-]?\d+)%\s*\|\s*(?:DRY-RUN )?decision:\s*([A-Z0-9 ]+?)\s*(?:\(|\|)/);
  if (diffMatch) { state.delta = Number(diffMatch[1]); state.decision = diffMatch[2].trim(); return; }

  const rtcMatch = line.match(/\[RTC\s*\]\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}).*?running=(yes|no)\s+plausible=(yes|no)/);
  if (rtcMatch) { state.rtcPresent = true; state.rtcTimeStr = rtcMatch[1]; state.rtcRunning = rtcMatch[2] === 'yes'; state.rtcPlausible = rtcMatch[3] === 'yes'; }

  if (line.includes('[GUIDE]')) {
    const msg = line.split('[GUIDE]').pop().trim();
    state.guide.prompt = msg;
    if (msg.includes('BERHASIL') || msg.includes('PASSED')) { state.guide.state = 'PASS'; state.calibrated = true; }
    else if (msg.includes('GAGAL') || msg.includes('FAILED')) state.guide.state = 'FAIL';
    else state.guide.state = 'ACTIVE';
  }
}

function sendSerialCommand(cmd) {
  if (serialChild && serialChild.stdin.writable) {
    serialChild.stdin.write(cmd + '\n');
    addLog(2, 'TX', `Dikirim ke ${state.serialPort || 'ESP32'}: ${cmd}`);
    return true;
  }
  return false;
}

function stopSerialBridge() {
  if (serialChild) {
    const pid = serialChild.pid;
    try {
      if (process.platform === 'win32' && pid) execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' });
      else serialChild.kill();
    } catch {}
    serialChild = null;
  }
  state.hardwareConnected = false;
}

function resolvePythonExe() {
  const useDirect = fs.existsSync(PIO_PYTHON_DIRECT) && fs.existsSync(PIO_SITE_PACKAGES);
  if (useDirect) return { pyExe: PIO_PYTHON_DIRECT, useDirect: true };
  if (fs.existsSync(PIO_PYTHON)) return { pyExe: PIO_PYTHON, useDirect: false };
  return { pyExe: process.platform === 'win32' ? 'python' : 'python3', useDirect: false };
}

function fallbackToSimIfNoHardware(reason) {
  state.hardwareConnected = false;
  state.espOnline = false;
  state.hardwareError = reason;
  addLog(1, 'USB', `Serial bridge tidak aktif: ${reason}`);
  if (MODE === 'dev' && state.sourceMode === 'usb' && state.packetCount === 0) {
    state.sourceMode = 'sim';
    state.preset = 'normal';
    addLog(2, 'SIM', 'Tidak ada perangkat USB ESP32 terdeteksi — beralih otomatis ke Simulator (mode dev).');
    addEvent('INFO', 'CONN', 'Beralih otomatis ke mode Simulator (tidak ada USB ESP32 di host)');
    tickSimulator();
  }
}

function startSerialBridge() {
  stopSerialBridge();
  const { pyExe, useDirect } = resolvePythonExe();
  const env = { ...process.env };
  if (useDirect) {
    env.PYTHONPATH = PIO_SITE_PACKAGES + (env.PYTHONPATH ? ';' + env.PYTHONPATH : '');
  }
  let child;
  try {
    child = spawn(pyExe, ['-u', BRIDGE_SCRIPT, 'AUTO', '115200'], { cwd: __dirname, env });
  } catch (err) {
    fallbackToSimIfNoHardware(err.message || 'Gagal menjalankan Python serial bridge');
    return;
  }
  serialChild = child;
  let buf = '';
  let stderrBuf = '';
  let handledError = false;

  child.on('error', (err) => {
    if (serialChild === child) serialChild = null;
    handledError = true;
    fallbackToSimIfNoHardware(`${pyExe}: ${err.code || err.message}`);
  });

  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString();
  });

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    for (const l of lines) {
      if (!l) continue;
      try {
        const msg = JSON.parse(l);
        if (msg.type === 'connected') {
          state.hardwareConnected = true; state.serialPort = msg.port; state.hardwareError = '';
          addLog(2, 'USB', `Terhubung ke ESP32 di ${msg.port} @ ${msg.baud} baud`);
        } else if (msg.type === 'line') parseEsp32SerialLine(msg.line);
        else if (msg.type === 'error') {
          handledError = true;
          fallbackToSimIfNoHardware(msg.error);
          if (state.sourceMode === 'usb') {
            addEvent('ERROR', 'CONN', `USB Serial error: ${msg.error}`);
          }
        }
      } catch {}
    }
  });

  child.on('close', (code) => {
    const wasOnline = state.espOnline;
    if (serialChild === child) serialChild = null;
    if (state.sourceMode === 'usb') {
      state.hardwareConnected = false;
      state.espOnline = false;
    }
    if (wasOnline && state.sourceMode === 'usb') {
      addEvent('ERROR', 'CONN', 'ESP32 OFFLINE (koneksi USB terputus)');
    } else if (!handledError && code && code !== 0) {
      const errLine = stderrBuf.trim().split(/\r?\n/).pop() || `exit code ${code}`;
      fallbackToSimIfNoHardware(errLine);
    }
  });
}

const usbReconnectInterval = setInterval(() => {
  if (state.sourceMode === 'usb' && !serialChild && !isFlashing) {
    startSerialBridge();
  }
}, 6000);

function runFastFlash(onDone) {
  isFlashing = true;
  stopSerialBridge();
  const { pyExe } = resolvePythonExe();
  let finished = false;
  const finish = (code) => {
    if (finished) return;
    finished = true;
    isFlashing = false;
    onDone(code);
  };
  let child;
  try {
    child = spawn(pyExe, [FLASH_SCRIPT], { cwd: __dirname });
  } catch (err) {
    addLog(0, 'FLASH', `Gagal memulai flash: ${err.message}`);
    return finish(1);
  }
  child.on('error', (err) => {
    addLog(0, 'FLASH', `Python/PlatformIO tidak tersedia (${err.code || err.message})`);
    finish(1);
  });
  child.stdout.on('data', (d) => {
    process.stdout.write(d);
    d.toString().split(/\r?\n/).filter(Boolean).forEach((l) => addLog(2, 'FLASH', l.slice(0, 180)));
  });
  child.stderr.on('data', (d) => {
    process.stderr.write(d);
    d.toString().split(/\r?\n/).filter(Boolean).forEach((l) => addLog(1, 'FLASH', l.slice(0, 180)));
  });
  child.on('close', (code) => finish(code));
}

// ============================================================================
// HTTP Server
// ============================================================================
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

function sendJson(res, status, obj) {
  res.writeHead(status, { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  const MAX_BODY_BYTES = 1048576;
  return new Promise((resolve) => {
    let data = '';
    let size = 0;
    let overflow = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        overflow = true;
        return;
      }
      data += c;
    });
    req.on('error', () => resolve({}));
    req.on('end', () => {
      if (overflow) return resolve({});
      try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); }
    });
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;

  if (req.method === 'GET' && p === '/api/status') {
    const espOnline = computeEspOnline();
    state.espOnline = espOnline;
    return sendJson(res, 200, {
      mode: MODE, sourceMode: state.sourceMode, hardwareConnected: state.hardwareConnected,
      espOnline,
      serialPort: state.serialPort, hardwareError: state.hardwareError,
      firmwareType: state.firmwareType, firmwareVersion: state.firmwareVersion,
      resetReason: state.resetReason, bootCount: state.bootCount,
      brownoutCount: state.brownoutCount, wdtCount: state.wdtCount, panicCount: state.panicCount,
      freeHeap: state.freeHeap, minHeap: state.minHeap, maxAlloc: state.maxAlloc,
      tempC: state.tempC, loopMs: state.loopMs, i2cErr: state.i2cErr, eeprom: state.eeprom,
      pwr: state.pwr,
      packetCount: state.packetCount, packetRateHz: espOnline ? state.packetRateHz : 0,
      lastRxAgoMs: state.lastPacketMs > 0 ? (Date.now() - state.lastPacketMs) : null,
      rawDiff: state.rawDiff, i2cAddresses: state.i2cAddresses, calibrated: state.calibrated,
      cal: { dark1: state.dark1, bright1: state.bright1, bih1: state.bih1, dark2: state.dark2, bright2: state.bright2, bih2: state.bih2 },
      ldr1: { ...state.ldr1, bih: state.bih1 }, ldr2: { ...state.ldr2, bih: state.bih2 },
      servo: state.servo, sun: state.sun, park: state.park, clk: state.clk, astro: state.astro, light: state.light, ina: state.ina, pv: state.pv, ups: state.ups, wifi: state.wifi, mqtt: state.mqtt, stats: state.stats, lastCmd: state.lastCmd, faults: state.faults, events: state.events.slice(-80),
      sessionStats: state.sessionStats,
      delta: state.delta, deadband: DEADBAND_PCT, decision: state.decision,
      explain: buildExplain(), checklist: buildChecklist(),
      rtc: { present: state.rtcPresent, running: state.rtcRunning, plausible: state.rtcPlausible, time: state.rtcTimeStr || formatRtc() },
      guide: state.guide, preset: state.preset, simLight: state.simLight, blackboxFile: path.basename(BLACKBOX_FILE)
    });
  }

  if (req.method === 'GET' && p === '/api/history') {
    const dev = String(url.searchParams.get('dev') || state.mqtt?.dev || 'rig1').slice(0, 24);
    const range = url.searchParams.get('range') || '24h';
    const rangeMap = { live: 15 * 60e3, '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 };
    const windowMs = rangeMap[range] || 86400e3;
    const since = Date.now() - windowMs;
    const rows = state.history.filter((h) => (h.tsMs || 0) >= since);
    const maxPts = 240;
    let points = rows;
    if (rows.length > maxPts) {
      const step = rows.length / maxPts;
      points = [];
      for (let i = 0; i < maxPts; i++) points.push(rows[Math.floor(i * step)]);
      if (points[points.length - 1] !== rows[rows.length - 1]) points.push(rows[rows.length - 1]);
    }
    let sum1 = 0, sum2 = 0, sumCos = 0, maxTemp = 0, maxBo = 0, maxPvW = 0;
    for (const r of rows) {
      sum1 += r.pct1 || 0;
      sum2 += r.pct2 || 0;
      sumCos += Number(r.cosEff ?? 100);
      if ((r.tempC || 0) > maxTemp) maxTemp = r.tempC;
      if ((r.bo || 0) > maxBo) maxBo = r.bo;
      if (Number(r.pvW || 0) > maxPvW) maxPvW = Number(r.pvW || 0);
    }
    const last = rows.length ? rows[rows.length - 1] : null;
    return sendJson(res, 200, {
      ok: true,
      dev,
      range,
      total: rows.length,
      summary: {
        avgL1: rows.length ? Math.round(sum1 / rows.length) : 0,
        avgL2: rows.length ? Math.round(sum2 / rows.length) : 0,
        avgCosEff: rows.length ? Math.round((sumCos / rows.length) * 10) / 10 : 0,
        maxPvW: Math.round(maxPvW * 100) / 100,
        latestNetWh: last ? Math.round(Number(last.netWh || 0) * 100) / 100 : 0,
        latestUpsPct: last ? Number(last.upsPct ?? 100) : 100,
        maxTemp: Math.round(maxTemp * 10) / 10,
        maxBo
      },
      points: points.map((r) => ({
        ts: r.tsMs, p1: r.pct1, p2: r.pct2, r1: r.raw1, r2: r.raw2,
        deg: r.deg, rssi: r.rssi ?? 0, tempC: r.tempC ?? 0,
        lux: r.lux ?? 0, wm2: r.wm2 ?? 0, clrWm2: r.clrWm2 ?? 0,
        el: r.el ?? 0, az: r.az ?? 90, aoi: r.aoi ?? 0, cosEff: r.cosEff ?? 100,
        pvOk: !!r.pvOk, pvV: r.pvV ?? 0, pvMa: r.pvMa ?? 0, pvW: r.pvW ?? 0, pvTWh: r.pvTWh ?? 0,
        loadV: r.loadV ?? 0, loadMa: r.loadMa ?? 0, loadW: r.loadW ?? 0, loadTWh: r.loadTWh ?? 0,
        netWh: r.netWh ?? 0, soc: r.soc ?? 0, battSt: r.battSt || 'OFFLINE',
        upsHw: !!r.upsHw, upsBatV: r.upsBatV ?? 0, upsPct: r.upsPct ?? 100, upsUseW: r.upsUseW ?? 0.85
      }))
    });
  }

  if (req.method === 'GET' && p === '/api/events') {
    const since = Number(url.searchParams.get('since') || 0);
    return sendJson(res, 200, { events: state.events.filter((e) => e.id > since).slice(-100) });
  }

  if (req.method === 'GET' && p === '/api/logs') {
    const since = Number(url.searchParams.get('since') || 0);
    return sendJson(res, 200, { logs: state.logs.filter((l) => l.id > since).slice(-60) });
  }

  if (req.method === 'GET' && p === '/api/debug-bundle') {
    const horizon = url.searchParams.get('horizon') || '1h';
    return sendJson(res, 200, buildAiDebugBundle(horizon));
  }

  if (req.method === 'POST' && p === '/api/servo') {
    const body = await readBody(req);
    const mode = body.mode || '';
    if (mode === 'manual') { state.servo.mode = 'MANUAL'; sendSerialCommand('servo manual'); }
    else if (mode === 'auto') { state.servo.mode = 'AUTO'; sendSerialCommand('servo auto'); }
    else if (mode === 'clock') { state.servo.mode = 'CLOCK'; sendSerialCommand('servo clock'); }
    else if (mode === 'hybrid') { state.servo.mode = 'HYBRID'; sendSerialCommand('servo hybrid'); }
    else if (mode === 'stop') { state.servo.mode = 'MANUAL'; state.servo.locked = true; sendSerialCommand('servo stop'); }
    else if (mode === 'unlock') { state.servo.locked = false; sendSerialCommand('servo unlock'); }
    else if (mode === 'center') { state.servo.mode = 'MANUAL'; state.servo.target = state.servo.ctr ?? 90; sendSerialCommand('servo center'); }
    else if (mode === 'park') { state.park.on = true; sendSerialCommand('servo park'); }
    else if (mode === 'unpark') { state.park.on = false; sendSerialCommand('servo unpark'); }
    else if (mode === 'setpark') { state.park.deg = state.servo.deg; sendSerialCommand('servo setpark'); }
    else if (mode === 'setcenter') { sendSerialCommand('servo setcenter'); }
    else if (mode === 'setmin') { sendSerialCommand('servo setmin'); }
    else if (mode === 'setmax') { sendSerialCommand('servo setmax'); }
    else if (mode === 'resetlim') { sendSerialCommand('servo resetlim'); }
    else if (mode === 'settrim' || mode === 'resettrim') { state.servo.trim = 0; sendSerialCommand('servo resettrim'); }
    else if (mode === 'invert') { state.servo.invert = !state.servo.invert; sendSerialCommand('servo invert'); }
    else if (mode === 'free on') { state.servo.free = true; sendSerialCommand('servo free on'); }
    else if (mode === 'free off') { state.servo.free = false; sendSerialCommand('servo free off'); }
    if (typeof body.nudge === 'number' && Number.isFinite(body.nudge)) {
      const lo = state.servo.min ?? 15;
      const hi = state.servo.max ?? 165;
      const clamped = Math.max(lo, Math.min(hi, Math.round(body.nudge)));
      state.servo.target = clamped;
      sendSerialCommand(`servo nudge ${clamped}`);
    }
    if (typeof body.trimDelta === 'number' && Number.isFinite(body.trimDelta)) {
      const nextTrim = Math.max(-45, Math.min(45, (state.servo.trim || 0) + Math.round(body.trimDelta)));
      state.servo.trim = nextTrim;
      sendSerialCommand(`servo trim ${nextTrim}`);
    }
    if (typeof body.deg === 'number' && Number.isFinite(body.deg)) {
      const lo = state.servo.min ?? 15;
      const hi = state.servo.max ?? 165;
      const clamped = Math.max(lo, Math.min(hi, Math.round(body.deg)));
      state.servo.mode = 'MANUAL';
      state.servo.target = clamped;
      sendSerialCommand(`servo ${clamped}`);
    }
    return sendJson(res, 200, { ok: true, servo: state.servo });
  }

  if (req.method === 'POST' && p === '/api/clock') {
    const body = await readBody(req);
    const start = String(body.start || '06:00').trim();
    const end = String(body.end || '18:00').trim();
    const rawBias = Number(body.bias ?? 15);
    const bias = Math.max(0, Math.min(45, Math.round(Number.isFinite(rawBias) ? rawBias : 15)));
    sendSerialCommand(`clock ${start} ${end} ${bias}`);
    if (typeof body.lat === 'number' && Number.isFinite(body.lat) && typeof body.lon === 'number' && Number.isFinite(body.lon)) {
      const tz = (typeof body.tz === 'number' && Number.isFinite(body.tz)) ? body.tz : 7;
      const rawStep = Number(body.step ?? 4);
      const step = Math.max(1, Math.min(15, Math.round(Number.isFinite(rawStep) ? rawStep : 4)));
      sendSerialCommand(`geo ${body.lat.toFixed(2)} ${body.lon.toFixed(2)} ${tz} ${step}`);
    }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/auth/superadmin') {
    const body = await readBody(req);
    const expected = process.env.SUPERADMIN_PASS || 'superadmin00';
    if (String(body.password || '') !== expected) {
      addEvent('WARN', 'OTA_AUTH', 'SUPERADMIN_OTA_AUTH_FAILED (localhost)');
      return sendJson(res, 401, { ok: false, error: 'Sandi rahasia Superadmin salah.' });
    }
    addEvent('INFO', 'OTA_AUTH', 'SUPERADMIN_OTA_AUTH_OK (localhost)');
    return sendJson(res, 200, { ok: true, role: 'superadmin', ts: Date.now() });
  }

  if (req.method === 'POST' && (p === '/api/serial/send' || p === '/api/cmd')) {
    const body = await readBody(req);
    const cmd = (body.cmd || '').trim();
    if (!cmd) return sendJson(res, 400, { ok: false });
    state.lastCmd = cmd.slice(0, 63);
    if (state.hardwareConnected && state.sourceMode === 'usb') {
      return sendJson(res, 200, { ok: sendSerialCommand(cmd) });
    }
    // Apply simulator parity when USB is not active so Web UI buttons update state immediately
    if (cmd === 'ups full') {
      state.ups.usedMah = 0; state.ups.pct = 100; state.ups.needPct = 0; state.ups.lastFull = formatRtc();
    } else if (cmd === 'ups reset') {
      state.ups.todayUsedMah = 0; state.ups.todayUsedWh = 0; state.ups.todayChgWh = 0; state.ups.chgMin = 0;
    } else if (cmd === 'energy reset') {
      state.ina.tMah = 0; state.ina.tWh = 0; state.ina.mah = 0; state.ina.wh = 0; state.ina.sunWh = 0; state.ina.chgMin = 0;
      state.pv.tMah = 0; state.pv.tWh = 0; state.pv.mah = 0; state.pv.wh = 0; state.pv.netWh = 0;
    } else if (cmd === 'resetstats') {
      state.stats = { holdS: 0, trackS: 0, satS: 0 };
      state.history = [];
    } else if (cmd.startsWith('buck ')) {
      const nums = cmd.slice(5).trim().split(/\s+/).map(Number);
      if (Number.isFinite(nums[0]) && nums[0] >= 4.8 && nums[0] <= 7.2) state.ina.xl1V = nums[0];
      if (Number.isFinite(nums[1]) && nums[1] >= 14.5 && nums[1] <= 22.0) state.pv.xl2V = nums[1];
    }
    addLog(2, 'CMD', `[SIM] ${cmd}`);
    return sendJson(res, 200, { ok: true, simulated: true });
  }

  if (req.method === 'POST' && p === '/api/cal') {
    const body = await readBody(req);
    const map = { guide: 'cal guide', dark: 'cal dark', bright: 'cal bright', reset: 'cal reset', resetstats: 'resetstats' };
    if (state.hardwareConnected && state.sourceMode === 'usb' && map[body.action]) sendSerialCommand(map[body.action]);
    if (body.action === 'dark') { state.dark1 = state.ldr1.raw; state.dark2 = state.ldr2.raw; state.calibrated = true; }
    else if (body.action === 'bright') { state.bright1 = state.ldr1.raw; state.bright2 = state.ldr2.raw; state.bih1 = state.bright1 >= state.dark1; state.bih2 = state.bright2 >= state.dark2; state.calibrated = true; }
    else if (body.action === 'reset') { state.dark1 = 500; state.bright1 = 3500; state.dark2 = 500; state.bright2 = 3500; state.bih1 = true; state.bih2 = true; state.calibrated = false; }
    else if (body.action === 'resetstats') { state.history = []; state.stats = { holdS: 0, trackS: 0, satS: 0 }; }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/rtc') {
    const body = await readBody(req);
    if (state.hardwareConnected && state.sourceMode === 'usb' && body.epoch) {
      const d = new Date(body.epoch * 1000);
      const pad = (n) => String(n).padStart(2, '0');
      sendSerialCommand(`settime ${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`);
    }
    const utcEp = Number(body.utcEpoch);
    if (Number.isFinite(utcEp) && utcEp > 0) {
      state.rtcOffsetMs = (utcEp * 1000) - Date.now();
      state.rtcTimeStr = formatRtc();
    } else if (Number.isFinite(Number(body.epoch)) && Number(body.epoch) > 0) {
      const d = new Date(Number(body.epoch) * 1000);
      const pad = (n) => String(n).padStart(2, '0');
      state.rtcTimeStr = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    }
    return sendJson(res, 200, { ok: true, rtc: state.rtcTimeStr });
  }

  if (req.method === 'POST' && p === '/api/selftest') {
    if (state.hardwareConnected && state.sourceMode === 'usb') sendSerialCommand('selftest');
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/sim/preset') {
    const body = await readBody(req);
    state.simLight.active = false;
    if (body.preset === 'live') { state.sourceMode = 'usb'; state.preset = 'live'; if (!state.hardwareConnected) startSerialBridge(); }
    else if (body.preset) { state.sourceMode = 'sim'; state.preset = body.preset; }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/sim/light') {
    const body = await readBody(req);
    const active = !!body.active;
    state.simLight.active = active;
    if (typeof body.deg === 'number' && Number.isFinite(body.deg)) {
      state.simLight.deg = Math.max(10, Math.min(170, Math.round(body.deg)));
    }
    if (typeof body.elevation === 'number' && Number.isFinite(body.elevation)) {
      state.simLight.elevation = Math.max(10, Math.min(88, Math.round(body.elevation)));
    }
    if (typeof body.intensity === 'number' && Number.isFinite(body.intensity)) {
      state.simLight.intensity = Math.max(0, Math.min(1, Number(body.intensity)));
    }
    if (active && state.sourceMode === 'sim') {
      tickSimulator();
    }
    return sendJson(res, 200, { ok: true, simLight: state.simLight });
  }

  if (req.method === 'POST' && p === '/api/pio/disconnect') {
    stopSerialBridge();
    addLog(2, 'USB', 'Port serial dilepaskan sementara untuk proses flash...');
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/pio/reconnect') {
    state.sourceMode = 'usb'; startSerialBridge();
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && p === '/api/pio/flash') {
    addLog(2, 'FLASH', 'Memulai Fast Flash ke ESP32 — TAHAN TOMBOL BOOT (IO0) SEKARANG!');
    return runFastFlash((code) => {
      setTimeout(() => startSerialBridge(), 1200);
      sendJson(res, code === 0 ? 200 : 500, { ok: code === 0 });
    });
  }

  if (req.method === 'GET' && p === '/api/export.csv') {
    const range = url.searchParams.get('range') || 'all';
    const rawSection = String(url.searchParams.get('section') || 'all').toLowerCase();
    const rangeMap = { live: 15 * 60e3, '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 };
    const since = rangeMap[range] ? (Date.now() - rangeMap[range]) : 0;
    const dev = String(state.mqtt?.dev || 'rig1').slice(0, 24);
    const rows = since > 0 ? state.history.filter((pt) => (pt.tsMs || 0) >= since) : state.history;

    const ALL_COLS = [
      ['ts_iso', pt => pt.tsIso || new Date().toISOString()], ['dev', () => dev],
      ['uptime_ms', pt => pt.uptimeMs ?? 0],
      ['ldr1_raw', pt => pt.raw1 ?? 0], ['ldr1_mv', pt => pt.mv1 ?? 0], ['ldr1_pct', pt => pt.pct1 ?? 0],
      ['ldr2_raw', pt => pt.raw2 ?? 0], ['ldr2_mv', pt => pt.mv2 ?? 0], ['ldr2_pct', pt => pt.pct2 ?? 0],
      ['lux', pt => pt.lux ?? 0], ['ldr_irr_wm2', pt => pt.wm2 ?? 0], ['clear_sky_wm2', pt => pt.clrWm2 ?? 0],
      ['astro_el_deg', pt => pt.el ?? 0], ['astro_az_deg', pt => pt.az ?? 90],
      ['aoi_deg', pt => pt.aoi ?? 0], ['cos_eff_pct', pt => pt.cosEff ?? 100],
      ['servo_deg', pt => pt.deg ?? 90], ['servo_mode', pt => pt.mode || 'AUTO'],
      ['servo_moves', pt => pt.moves ?? 0], ['decision', pt => pt.decision || 'HOLD'], ['delta_pct', pt => pt.delta ?? 0],
      ['pv_ok', pt => pt.pvOk ?? 0], ['pv_src', pt => pt.pvSrc || 'EST_OPTIC'], ['pv_st', pt => pt.pvSt || 'DARK'],
      ['pv_v', pt => pt.pvV ?? 0], ['pv_ma', pt => pt.pvMa ?? 0], ['pv_w', pt => pt.pvW ?? 0], ['pv_today_wh', pt => pt.pvTWh ?? 0],
      ['load_v', pt => pt.loadV ?? 0], ['load_ma', pt => pt.loadMa ?? 0], ['load_w', pt => pt.loadW ?? 0], ['load_today_wh', pt => pt.loadTWh ?? 0],
      ['net_wh', pt => pt.netWh ?? 0], ['batt_soc', pt => pt.soc ?? 0], ['batt_state', pt => pt.battSt || 'OFFLINE'],
      ['mwh_per_move', pt => pt.mwhMv ?? 0],
      ['ups_hw', pt => pt.upsHw ? 1 : 0], ['ups_bat_v', pt => pt.upsBatV ?? 0], ['ups_vin_v', pt => pt.upsVinV ?? 0],
      ['ups_chg', pt => pt.upsChg ? 1 : 0], ['ups_pct', pt => pt.upsPct ?? 100], ['ups_ma', pt => pt.upsMa ?? 145],
      ['ups_use_w', pt => pt.upsUseW ?? 0.85], ['ups_chg_w', pt => pt.upsChgW ?? 0],
      ['ups_today_wh', pt => pt.upsTodayWh ?? 0], ['ups_chg_min', pt => pt.upsChgMin ?? 0],
      ['rail3v3_sag_mv', pt => pt.sag3v3 ?? 0], ['emi_sd', pt => pt.emiSd ?? 0],
      ['rssi', pt => pt.rssi ?? 0], ['temp_c', pt => pt.tempC ?? 0], ['bo', pt => pt.bo ?? 0], ['faults', pt => pt.faults || '']
    ];
    const SECTION_ALLOW = {
      monitor: new Set(['ts_iso', 'dev', 'uptime_ms', 'ldr1_raw', 'ldr1_mv', 'ldr1_pct', 'ldr2_raw', 'ldr2_mv', 'ldr2_pct', 'lux', 'ldr_irr_wm2', 'clear_sky_wm2', 'astro_el_deg', 'astro_az_deg', 'aoi_deg', 'cos_eff_pct', 'rail3v3_sag_mv', 'emi_sd', 'rssi', 'temp_c', 'bo', 'faults']),
      servo: new Set(['ts_iso', 'dev', 'servo_deg', 'servo_mode', 'servo_moves', 'decision', 'delta_pct', 'ldr1_pct', 'ldr2_pct', 'cos_eff_pct', 'mwh_per_move', 'load_ma', 'load_w', 'faults']),
      energy: new Set(['ts_iso', 'dev', 'pv_ok', 'pv_src', 'pv_st', 'pv_v', 'pv_ma', 'pv_w', 'pv_today_wh', 'load_v', 'load_ma', 'load_w', 'load_today_wh', 'net_wh', 'batt_soc', 'batt_state', 'mwh_per_move', 'lux', 'clear_sky_wm2', 'cos_eff_pct']),
      ups: new Set(['ts_iso', 'dev', 'ups_hw', 'ups_bat_v', 'ups_vin_v', 'ups_chg', 'ups_pct', 'ups_ma', 'ups_use_w', 'ups_chg_w', 'ups_today_wh', 'ups_chg_min', 'rail3v3_sag_mv', 'bo'])
    };
    const section = SECTION_ALLOW[rawSection] ? rawSection : 'all';
    const cols = section === 'all' ? ALL_COLS : ALL_COLS.filter(([name]) => SECTION_ALLOW[section].has(name));
    const fname = (section === 'all' && range === 'all') ? 'solar-tracker-export.csv' : `solartracker-${dev}-${section}-${range}.csv`;

    res.writeHead(200, { ...CORS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${fname}"` });
    res.write(cols.map(([name]) => name).join(',') + '\n');
    for (const pt of rows) {
      res.write(cols.map(([, fn]) => csvCell(fn(pt))).join(',') + '\n');
    }
    return res.end();
  }

  if (req.method === 'GET' && p === '/api/energy') {
    const horizon = url.searchParams.get('horizon') || '24h';
    return sendJson(res, 200, buildEnergyReport(horizon));
  }

  if (req.method === 'GET' && p === '/api/export.jsonl') {
    if (!fs.existsSync(BLACKBOX_FILE)) { res.writeHead(404); return res.end('No session log yet'); }
    res.writeHead(200, { ...CORS, 'Content-Type': 'application/x-ndjson', 'Content-Disposition': `attachment; filename="${path.basename(BLACKBOX_FILE)}"` });
    return fs.createReadStream(BLACKBOX_FILE).pipe(res);
  }

  if (p.startsWith('/vendor/three/')) {
    const vendorRel = p.slice('/vendor/three/'.length).replace(/^\/+/, '');
    const vendorPath = path.resolve(THREE_VENDOR_DIR, vendorRel);
    if (!vendorPath.startsWith(THREE_VENDOR_DIR + path.sep) || !fs.existsSync(vendorPath) || fs.statSync(vendorPath).isDirectory()) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    res.writeHead(200, { ...CORS, 'Content-Type': MIME[path.extname(vendorPath)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=3600' });
    return fs.createReadStream(vendorPath).pipe(res);
  }

  const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, rel);
  if ((filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    return res.end('Not Found');
  }
  res.writeHead(200, { ...CORS, 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

if (require.main === module) {
  loadEnergyLedger();
  if (MODE === 'prod' && !NO_FLASH) {
    runFastFlash(() => {
      setTimeout(() => startSerialBridge(), 1200);
      server.listen(PORT, HOST, () => console.log(`SolarTracker PROD listening at http://${HOST}:${PORT}/`));
    });
  } else {
    startSerialBridge();
    server.listen(PORT, HOST, () => console.log(`SolarTracker ${MODE.toUpperCase()} + Live USB + Blackbox (${path.basename(BLACKBOX_FILE)}) at http://${HOST}:${PORT}/`));
  }
} else {
  clearInterval(simInterval);
  clearInterval(rateInterval);
  clearInterval(usbReconnectInterval);
}

module.exports = {
  server,
  state,
  classifyHealth,
  normalizePct,
  evaluateDecision,
  computeSimLightRaw,
  tickSimulator,
  parseEsp32SerialLine,
  buildEnergyReport,
  startSerialBridge,
  stopSerialBridge
};
