'use strict';

/**
 * Interactive Assembly & Circuit Simulator Engine (Tinkercad / Wokwi style with IKEA safety rules).
 * Pure ES module (zero DOM/WebGL dependencies) so every stage, hazard guard, and simulation
 * equation is unit-tested via node:test and shared by docs/rig2d.js.
 */

import { clampBuildStage, getBuildStageMeta } from './rig3d-stages.js';

// Shared module boxes placed cleanly across an 820x420 workbench
const MODULE_DEFS = {
  panel: {
    id: 'panel', label: 'Panel Surya', sub: '20Wp · Voc 18–25V', img: './manual/cover_hero.webp',
    hotspotId: 'panel', x: 24, y: 20, w: 148, h: 74,
    pins: [
      { id: 'panel.pv_p', label: 'PV+', voltage: '21V', side: 'right', idx: 0, color: '#ef4444' },
      { id: 'panel.pv_n', label: 'PV−', voltage: '0V PV', side: 'right', idx: 1, color: '#1e293b' }
    ]
  },
  watt: {
    id: 'watt', label: 'Watt Meter DC', sub: 'LCD 0–60V', img: './manual/part_watt_scc.webp',
    hotspotId: 'wattmeter', x: 215, y: 20, w: 152, h: 74,
    pins: [
      { id: 'watt.src_p', label: 'SRC+', voltage: 'IN+', side: 'left', idx: 0, color: '#ef4444' },
      { id: 'watt.src_n', label: 'SRC−', voltage: 'IN−', side: 'left', idx: 1, color: '#1e293b' },
      { id: 'watt.load_p', label: 'LOAD+', voltage: 'OUT+', side: 'right', idx: 0, color: '#ef4444' },
      { id: 'watt.load_n', label: 'LOAD−', voltage: 'OUT−', side: 'right', idx: 1, color: '#1e293b' }
    ]
  },
  xl2: {
    id: 'xl2', label: 'XL4015 #2 (PV)', sub: 'Clamp ~17.0V', img: './manual/part_xl4015.webp',
    hotspotId: 'xl4015_2', x: 420, y: 18, w: 162, h: 78,
    pins: [
      { id: 'xl2.in_p', label: 'IN+', voltage: '≤36V', side: 'left', idx: 0, color: '#ef4444' },
      { id: 'xl2.in_n', label: 'IN−', voltage: 'PV−', side: 'left', idx: 1, color: '#1e293b' },
      { id: 'xl2.out_p', label: 'OUT+', voltage: '17.0V', side: 'right', idx: 0, color: '#f97316' },
      { id: 'xl2.out_n', label: 'OUT−', voltage: 'PV−', side: 'right', idx: 1, color: '#1e293b' }
    ]
  },
  ina2: {
    id: 'ina2', label: 'INA219 #2 (PV)', sub: 'I2C 0x41 (A0)', img: './manual/part_ina219.webp',
    hotspotId: 'ina219_pv', x: 632, y: 18, w: 164, h: 86,
    pins: [
      { id: 'ina2.vin_p', label: 'VIN+', voltage: 'PV+', side: 'left', idx: 0, color: '#f97316' },
      { id: 'ina2.vin_n', label: 'VIN−', voltage: 'PV+', side: 'left', idx: 1, color: '#f97316' },
      { id: 'ina2.sda', label: 'SDA', voltage: '3.3V', side: 'bottom', idx: 0, color: '#22c55e' },
      { id: 'ina2.scl', label: 'SCL', voltage: '3.3V', side: 'bottom', idx: 1, color: '#eab308' }
    ]
  },
  scc: {
    id: 'scc', label: 'SCC PWM 12V', sub: '+PV− | +BAT− | +LOAD−', img: './manual/part_watt_scc.webp',
    hotspotId: 'scc', x: 24, y: 132, w: 170, h: 108,
    pins: [
      { id: 'scc.pv_p', label: '+PV', voltage: '17V', side: 'top', idx: 0, color: '#f97316' },
      { id: 'scc.pv_n', label: '−PV', voltage: 'PV−', side: 'top', idx: 1, color: '#1e293b' },
      { id: 'scc.bat_p', label: '+BAT', voltage: '12V', side: 'bottom', idx: 0, color: '#ef4444' },
      { id: 'scc.bat_n', label: '−BAT', voltage: '0V', side: 'bottom', idx: 1, color: '#1e293b' },
      { id: 'scc.load_p', label: 'LOAD+', voltage: '12V', side: 'right', idx: 0, color: '#ef4444' },
      { id: 'scc.load_n', label: 'LOAD−', voltage: '0V', side: 'right', idx: 1, color: '#1e293b' }
    ]
  },
  bat: {
    id: 'bat', label: 'Aki VRLA 12V', sub: 'INCOE SA-20 22Ah', img: './manual/part_battery.webp',
    hotspotId: 'battery', x: 24, y: 298, w: 152, h: 86,
    pins: [
      { id: 'bat.p', label: '12V+', voltage: '12.6V', side: 'top', idx: 0, color: '#ef4444' },
      { id: 'bat.n', label: '12V−', voltage: '0V', side: 'top', idx: 1, color: '#1e293b' }
    ]
  },
  ina1: {
    id: 'ina1', label: 'INA219 #1 (Load)', sub: 'I2C 0x40', img: './manual/part_ina219.webp',
    hotspotId: 'ina219', x: 230, y: 122, w: 162, h: 102,
    pins: [
      { id: 'ina1.vin_p', label: 'VIN+', voltage: '12V', side: 'left', idx: 0, color: '#ef4444' },
      { id: 'ina1.vin_n', label: 'VIN−', voltage: '12V', side: 'right', idx: 0, color: '#ef4444' },
      { id: 'ina1.vcc', label: 'VCC', voltage: '3.3V', side: 'bottom', idx: 0, color: '#f97316' },
      { id: 'ina1.gnd', label: 'GND', voltage: '0V', side: 'bottom', idx: 1, color: '#475569' },
      { id: 'ina1.sda', label: 'SDA', voltage: '3.3V', side: 'bottom', idx: 2, color: '#22c55e' },
      { id: 'ina1.scl', label: 'SCL', voltage: '3.3V', side: 'bottom', idx: 3, color: '#eab308' }
    ]
  },
  xl1: {
    id: 'xl1', label: 'XL4015 #1 (Servo)', sub: 'Buck 12.6V→6.5V', img: './manual/part_xl4015.webp',
    hotspotId: 'xl4015', x: 422, y: 122, w: 168, h: 92,
    pins: [
      { id: 'xl1.in_p', label: 'IN+', voltage: '12V', side: 'left', idx: 0, color: '#ef4444' },
      { id: 'xl1.in_n', label: 'IN−', voltage: '0V', side: 'left', idx: 1, color: '#1e293b' },
      { id: 'xl1.out_p', label: 'OUT+', voltage: '6.5V', side: 'right', idx: 0, color: '#f97316' },
      { id: 'xl1.out_n', label: 'OUT−', voltage: '0V', side: 'right', idx: 1, color: '#1e293b' }
    ]
  },
  servo: {
    id: 'servo', label: 'Servo MG996R', sub: '15°–165° PWM', img: './manual/part_servo.webp',
    hotspotId: 'servo', x: 632, y: 122, w: 164, h: 92,
    pins: [
      { id: 'servo.vcc', label: 'VCC', voltage: '6.5V', side: 'left', idx: 0, color: '#ef4444' },
      { id: 'servo.gnd', label: 'GND', voltage: '0V', side: 'left', idx: 1, color: '#475569' },
      { id: 'servo.pwm', label: 'PWM', voltage: '3.3V', side: 'bottom', idx: 0, color: '#facc15' }
    ]
  },
  ldr: {
    id: 'ldr', label: 'LDR Timur & Barat', sub: 'Sensor Cahaya 3.3V', img: './manual/part_ldr.webp',
    hotspotId: 'ldr', x: 205, y: 298, w: 152, h: 86,
    pins: [
      { id: 'ldr.ao1', label: 'LDR1 AO', voltage: '0–3.3V', side: 'right', idx: 0, color: '#10b981' },
      { id: 'ldr.ao2', label: 'LDR2 AO', voltage: '0–3.3V', side: 'right', idx: 1, color: '#8b5cf6' }
    ]
  },
  gnd_hub: {
    id: 'gnd_hub', label: 'Common GND Hub', sub: 'Breadboard / PCB Bus', img: './manual/part_esp32.webp',
    hotspotId: 'breadboard', x: 205, y: 224, w: 158, h: 56,
    pins: [
      { id: 'gnd.bus', label: 'GND BUS', voltage: '0V', side: 'right', idx: 0, color: '#334155' }
    ]
  },
  esp: {
    id: 'esp', label: 'ESP32 GOOUUU V4', sub: 'MCU + WiFi + MQTT', img: './manual/part_esp32.webp',
    hotspotId: 'esp32', x: 405, y: 256, w: 190, h: 148,
    pins: [
      { id: 'esp.g34', label: 'GPIO34', voltage: 'ADC1', side: 'left', idx: 0, color: '#10b981' },
      { id: 'esp.g35', label: 'GPIO35', voltage: 'ADC1', side: 'left', idx: 1, color: '#8b5cf6' },
      { id: 'esp.g32', label: 'GPIO32', voltage: '≤3.3V', side: 'left', idx: 2, color: '#0ea5e9' },
      { id: 'esp.g33', label: 'GPIO33', voltage: '≤3.3V', side: 'left', idx: 3, color: '#06b6d4' },
      { id: 'esp.v33', label: '3V3', voltage: '3.3V', side: 'top', idx: 0, color: '#f97316' },
      { id: 'esp.g21', label: 'GPIO21 SDA', voltage: '3.3V', side: 'top', idx: 1, color: '#22c55e' },
      { id: 'esp.g22', label: 'GPIO22 SCL', voltage: '3.3V', side: 'top', idx: 2, color: '#eab308' },
      { id: 'esp.g18', label: 'GPIO18 PWM', voltage: '3.3V', side: 'right', idx: 0, color: '#facc15' },
      { id: 'esp.v5', label: '5V IN', voltage: '5.0V', side: 'right', idx: 1, color: '#ef4444' },
      { id: 'esp.gnd', label: 'GND', voltage: '0V', side: 'right', idx: 2, color: '#334155' }
    ]
  },
  rtc: {
    id: 'rtc', label: 'Tiny RTC DS1307', sub: 'I2C 0x68', img: './manual/part_esp32.webp',
    hotspotId: 'rtc', x: 632, y: 232, w: 164, h: 66,
    pins: [
      { id: 'rtc.sda', label: 'SDA', voltage: '3.3V', side: 'left', idx: 0, color: '#22c55e' },
      { id: 'rtc.scl', label: 'SCL', voltage: '3.3V', side: 'left', idx: 1, color: '#eab308' }
    ]
  },
  ups: {
    id: 'ups', label: 'UPS QF-M6001-2', sub: '2×18650 + USB-C 5V', img: './manual/part_ups.webp',
    hotspotId: 'ups', x: 632, y: 312, w: 164, h: 92,
    pins: [
      { id: 'ups.usbc', label: 'USB-C IN', voltage: '5V', side: 'top', idx: 0, color: '#3b82f6' },
      { id: 'ups.out_p', label: 'UPS+ (5V)', voltage: '5.0V', side: 'left', idx: 0, color: '#ef4444' },
      { id: 'ups.out_n', label: 'UPS− (GND)', voltage: '0V', side: 'left', idx: 1, color: '#1e293b' },
      { id: 'ups.bplus', label: 'B+ (4.2V)', voltage: '4.2V', side: 'bottom', idx: 0, color: '#f59e0b' },
      { id: 'ups.vin5', label: '5V+ IN', voltage: '5.0V', side: 'bottom', idx: 1, color: '#0284c7' }
    ]
  },
  adaptor: {
    id: 'adaptor', label: 'Adaptor USB-C 5V', sub: 'Charger 5V 2A', img: './manual/part_ups.webp',
    hotspotId: 'ups', x: 632, y: 232, w: 164, h: 64,
    pins: [
      { id: 'adaptor.v5', label: 'USB-C 5V', voltage: '5.0V', side: 'bottom', idx: 0, color: '#3b82f6' }
    ]
  },
  sw: {
    id: 'sw', label: 'Switch KCD11 (I/O)', sub: 'Pengaman Flash USB', img: './manual/part_switch.webp',
    hotspotId: 'ups_switch', x: 632, y: 232, w: 164, h: 66,
    pins: [
      { id: 'sw.in', label: 'IN', voltage: '5V', side: 'bottom', idx: 0, color: '#ef4444' },
      { id: 'sw.out', label: 'OUT', voltage: '5V', side: 'left', idx: 0, color: '#8b5cf6' }
    ]
  },
  div: {
    id: 'div', label: '4× Resistor 10kΩ', sub: 'Pembagi 1:1 (≤2.5V)', img: './manual/part_ups.webp',
    hotspotId: 'ups', x: 215, y: 122, w: 164, h: 94,
    pins: [
      { id: 'div.in1', label: 'R1 IN (B+)', voltage: '4.2V', side: 'bottom', idx: 0, color: '#f59e0b' },
      { id: 'div.mid1', label: 'MID1 → 32', voltage: '≤2.1V', side: 'right', idx: 0, color: '#0ea5e9' },
      { id: 'div.in2', label: 'R3 IN (5V)', voltage: '5.0V', side: 'bottom', idx: 1, color: '#0284c7' },
      { id: 'div.mid2', label: 'MID2 → 33', voltage: '~2.5V', side: 'right', idx: 1, color: '#06b6d4' }
    ]
  }
};

const STAGE_CONFIGS = {
  1: {
    moduleIds: ['panel', 'watt', 'scc', 'bat', 'ldr', 'esp', 'rtc'],
    wires: [
      { id: 's1_pv_p', from: 'panel.pv_p', to: 'watt.src_p', color: '#ef4444', label: 'Panel PV+ → Watt SRC+' },
      { id: 's1_pv_n', from: 'panel.pv_n', to: 'watt.src_n', color: '#1e293b', label: 'Panel PV− → Watt SRC−' },
      { id: 's1_bat_p', from: 'bat.p', to: 'scc.bat_p', color: '#ef4444', label: 'Aki 12V+ → SCC +BAT' },
      { id: 's1_bat_n', from: 'bat.n', to: 'scc.bat_n', color: '#1e293b', label: 'Aki 12V− → SCC −BAT' },
      { id: 's1_ldr1', from: 'ldr.ao1', to: 'esp.g34', color: '#10b981', label: 'LDR1 AO → ESP32 GPIO34' },
      { id: 's1_ldr2', from: 'ldr.ao2', to: 'esp.g35', color: '#8b5cf6', label: 'LDR2 AO → ESP32 GPIO35' },
      { id: 's1_rtc_sda', from: 'rtc.sda', to: 'esp.g21', color: '#22c55e', label: 'Tiny RTC SDA → GPIO21' },
      { id: 's1_rtc_scl', from: 'rtc.scl', to: 'esp.g22', color: '#eab308', label: 'Tiny RTC SCL → GPIO22' }
    ],
    controls: {}
  },
  2: {
    moduleIds: ['scc', 'bat', 'xl1', 'servo', 'gnd_hub', 'esp', 'ldr'],
    wires: [
      { id: 's2_ld_p', from: 'scc.load_p', to: 'xl1.in_p', color: '#ef4444', label: 'SCC LOAD+ → XL4015 #1 IN+' },
      { id: 's2_ld_n', from: 'scc.load_n', to: 'xl1.in_n', color: '#1e293b', label: 'SCC LOAD− → XL4015 #1 IN−' },
      { id: 's2_out_srv', from: 'xl1.out_p', to: 'servo.vcc', color: '#f97316', label: 'XL4015 #1 OUT+ (6.5V) → Servo VCC' },
      { id: 's2_xl_gnd', from: 'xl1.out_n', to: 'gnd.bus', color: '#334155', label: 'XL4015 #1 OUT− → Common GND' },
      { id: 's2_srv_gnd', from: 'servo.gnd', to: 'gnd.bus', color: '#334155', label: 'Servo GND → Common GND' },
      { id: 's2_esp_gnd', from: 'esp.gnd', to: 'gnd.bus', color: '#334155', label: 'ESP32 GND → Common GND' },
      { id: 's2_pwm', from: 'esp.g18', to: 'servo.pwm', color: '#facc15', label: 'ESP32 GPIO18 → Servo PWM' }
    ],
    controls: { requiresTrimpot: 'xl1' }
  },
  3: {
    moduleIds: ['scc', 'ina1', 'xl1', 'gnd_hub', 'esp'],
    wires: [
      { id: 's3_vin_p', from: 'scc.load_p', to: 'ina1.vin_p', color: '#ef4444', label: 'SCC LOAD+ → INA219 #1 VIN+' },
      { id: 's3_vin_n', from: 'ina1.vin_n', to: 'xl1.in_p', color: '#ef4444', label: 'INA219 #1 VIN− → XL4015 IN+' },
      { id: 's3_vcc', from: 'esp.v33', to: 'ina1.vcc', color: '#f97316', label: 'ESP32 3V3 → INA219 #1 VCC' },
      { id: 's3_sda', from: 'esp.g21', to: 'ina1.sda', color: '#22c55e', label: 'ESP32 GPIO21 → INA219 SDA' },
      { id: 's3_scl', from: 'esp.g22', to: 'ina1.scl', color: '#eab308', label: 'ESP32 GPIO22 → INA219 SCL' },
      { id: 's3_gnd', from: 'ina1.gnd', to: 'gnd.bus', color: '#334155', label: 'INA219 #1 GND → Common GND' }
    ],
    controls: {}
  },
  4: {
    moduleIds: ['adaptor', 'ups', 'esp'],
    wires: [
      { id: 's4_usbc', from: 'adaptor.v5', to: 'ups.usbc', color: '#3b82f6', label: 'Adaptor 5V → UPS USB-C IN' },
      { id: 's4_v5', from: 'ups.out_p', to: 'esp.v5', color: '#ef4444', label: 'UPS+ (5V) → ESP32 5V IN' },
      { id: 's4_gnd', from: 'ups.out_n', to: 'esp.gnd', color: '#1e293b', label: 'UPS− → ESP32 GND' }
    ],
    controls: { hasUsbToggle: true }
  },
  5: {
    moduleIds: ['ups', 'sw', 'esp'],
    wires: [
      { id: 's5_in', from: 'ups.out_p', to: 'sw.in', color: '#ef4444', label: 'UPS+ (5V) → Switch KCD11 IN' },
      { id: 's5_out', from: 'sw.out', to: 'esp.v5', color: '#8b5cf6', label: 'Switch KCD11 OUT → ESP32 5V' },
      { id: 's5_gnd', from: 'ups.out_n', to: 'esp.gnd', color: '#1e293b', label: 'UPS− → ESP32 GND' }
    ],
    controls: { hasSwitch: true, hasUsbToggle: true }
  },
  6: {
    moduleIds: ['div', 'ups', 'esp'],
    wires: [
      { id: 's6_b_in', from: 'ups.bplus', to: 'div.in1', color: '#f59e0b', label: 'UPS B+ → R1 10kΩ IN' },
      { id: 's6_g32', from: 'div.mid1', to: 'esp.g32', color: '#0ea5e9', label: 'Divider MID1 (≤2.1V) → GPIO32' },
      { id: 's6_v_in', from: 'ups.vin5', to: 'div.in2', color: '#0284c7', label: 'UPS 5V+ IN → R3 10kΩ IN' },
      { id: 's6_g33', from: 'div.mid2', to: 'esp.g33', color: '#06b6d4', label: 'Divider MID2 (~2.5V) → GPIO33' }
    ],
    controls: { hasSwitch: true }
  },
  7: {
    moduleIds: ['ina1', 'xl1', 'rtc', 'servo', 'gnd_hub', 'esp'],
    wires: [
      { id: 's7_ina', from: 'ina1.gnd', to: 'gnd.bus', color: '#111827', label: 'INA219 GND → Rel Timah PCB' },
      { id: 's7_xl', from: 'xl1.out_n', to: 'gnd.bus', color: '#111827', label: 'XL4015 OUT− → Rel Timah PCB' },
      { id: 's7_srv', from: 'servo.gnd', to: 'gnd.bus', color: '#111827', label: 'Servo GND → Rel Timah PCB' },
      { id: 's7_esp', from: 'esp.gnd', to: 'gnd.bus', color: '#111827', label: 'ESP32 GND → Rel Timah PCB' },
      { id: 's7_rtc_s', from: 'rtc.sda', to: 'esp.g21', color: '#22c55e', label: 'Tiny RTC (PCB) SDA → GPIO21' },
      { id: 's7_rtc_c', from: 'rtc.scl', to: 'esp.g22', color: '#eab308', label: 'Tiny RTC (PCB) SCL → GPIO22' }
    ],
    controls: {}
  },
  8: {
    moduleIds: ['watt', 'xl2', 'ina2', 'scc', 'esp'],
    wires: [
      { id: 's8_in_p', from: 'watt.load_p', to: 'xl2.in_p', color: '#ef4444', label: 'Watt LOAD+ → XL4015 #2 IN+' },
      { id: 's8_clamp', from: 'xl2.out_p', to: 'ina2.vin_p', color: '#f97316', label: 'XL4015 #2 OUT+ (17V) → INA219 #2 VIN+' },
      { id: 's8_scc_p', from: 'ina2.vin_n', to: 'scc.pv_p', color: '#f97316', label: 'INA219 #2 VIN− → SCC +PV' },
      { id: 's8_pv_n', from: 'xl2.out_n', to: 'scc.pv_n', color: '#1e293b', label: 'XL4015 #2 OUT− → SCC −PV (Terisolasi)' },
      { id: 's8_sda', from: 'esp.g21', to: 'ina2.sda', color: '#22c55e', label: 'ESP32 GPIO21 → INA219 #2 SDA' },
      { id: 's8_scl', from: 'esp.g22', to: 'ina2.scl', color: '#eab308', label: 'ESP32 GPIO22 → INA219 #2 SCL' }
    ],
    controls: { requiresTrimpot: 'xl2', requiresA0Bridge: true }
  }
};

function computePinXY(mod, pin, pinsOnSide) {
  const count = Math.max(1, pinsOnSide.length);
  const idx = Math.max(0, pinsOnSide.findIndex(p => p.id === pin.id));
  const frac = (idx + 1) / (count + 1);
  if (pin.side === 'left')   return { x: mod.x, y: Math.round(mod.y + mod.h * frac) };
  if (pin.side === 'right')  return { x: mod.x + mod.w, y: Math.round(mod.y + mod.h * frac) };
  if (pin.side === 'top')    return { x: Math.round(mod.x + mod.w * frac), y: mod.y };
  return { x: Math.round(mod.x + mod.w * frac), y: mod.y + mod.h };
}

/**
 * Return workbench modules, clickable pin terminals, required wires, and controls for a stage (1..8).
 */
export function getSimStageSpec(stage = 1) {
  const s = clampBuildStage(stage);
  const cfg = STAGE_CONFIGS[s] || STAGE_CONFIGS[1];
  const stageMeta = getBuildStageMeta(s);

  const usedPinIds = new Set();
  for (const w of cfg.wires) {
    usedPinIds.add(w.from);
    usedPinIds.add(w.to);
  }
  // Keep hazardous target pins clickable for safety feedback training
  if (s === 2 || s === 3) {
    usedPinIds.add('esp.v33');
    usedPinIds.add('esp.v5');
    usedPinIds.add('ina1.vcc');
  }
  if (s === 6) {
    usedPinIds.add('ups.bplus');
    usedPinIds.add('ups.vin5');
  }
  if (s === 8) {
    usedPinIds.add('esp.gnd');
  }

  const modules = [];
  const pins = [];

  for (const modId of cfg.moduleIds) {
    const def = MODULE_DEFS[modId];
    if (!def) continue;
    const modLabel = (s === 7 && modId === 'gnd_hub') ? 'PCB Solder Bus' : def.label;
    modules.push({
      id: def.id,
      label: modLabel,
      sub: def.sub,
      img: def.img,
      hotspotId: def.hotspotId,
      x: def.x,
      y: def.y,
      w: def.w,
      h: def.h
    });

    const activePins = def.pins.filter(p => usedPinIds.has(p.id));
    const sides = ['left', 'right', 'top', 'bottom'];
    for (const side of sides) {
      const sidePins = activePins.filter(p => p.side === side);
      for (const p of sidePins) {
        const pt = computePinXY(def, p, sidePins);
        pins.push({
          id: p.id,
          moduleId: def.id,
          label: p.label,
          voltage: p.voltage,
          side: p.side,
          color: p.color,
          x: pt.x,
          y: pt.y
        });
      }
    }
  }

  return {
    stage: s,
    stageMeta,
    width: 820,
    height: 420,
    modules,
    pins,
    requiredWires: cfg.wires,
    controls: cfg.controls || {}
  };
}

function hasPair(a, b, p1, p2) {
  return (a === p1 && b === p2) || (a === p2 && b === p1);
}

/**
 * Evaluate a user's wire connection attempt between two pins (`pinA` ↔ `pinB`) against
 * both IKEA safety guards and stage-required connections.
 */
export function evaluateSimWireAttempt(stage, pinA, pinB, simState = {}) {
  const s = clampBuildStage(stage);
  if (!pinA || !pinB || pinA === pinB) {
    return { ok: false, kind: 'info', message: 'Pilih dua pin yang berbeda untuk menyambung kabel.' };
  }

  // 1. Over-voltage & Hardware Safety Guards (IKEA ✕ rules)
  if (hasPair(pinA, pinB, 'xl1.out_p', 'esp.v33') || hasPair(pinA, pinB, 'xl1.out_p', 'esp.v5')) {
    return {
      ok: false,
      kind: 'danger',
      code: 'OVERVOLTAGE_ESP',
      message: '✕ BAHAYA: Jangan sambungkan output XL4015 #1 (6.5V) ke pin 3V3 atau 5V ESP32!'
    };
  }
  if (hasPair(pinA, pinB, 'scc.load_p', 'ina1.vcc')) {
    return {
      ok: false,
      kind: 'danger',
      code: 'OVERVOLTAGE_INA_VCC',
      message: '✕ BAHAYA: Kabel 12V SCC LOAD+ hanya boleh ke terminal VIN+, bukan pin VCC 3.3V INA219!'
    };
  }
  if ((hasPair(pinA, pinB, 'ups.bplus', 'esp.g32') || hasPair(pinA, pinB, 'ups.vin5', 'esp.g33'))) {
    return {
      ok: false,
      kind: 'danger',
      code: 'ADC_OVER_3V3',
      message: '✕ BAHAYA: Jangan colok 4.2V / 5V langsung ke GPIO32/33! Harus lewat pembagi 4× 10kΩ.'
    };
  }
  if (hasPair(pinA, pinB, 'xl2.out_n', 'esp.gnd') || hasPair(pinA, pinB, 'xl2.out_n', 'gnd.bus')) {
    return {
      ok: false,
      kind: 'danger',
      code: 'PV_NEG_NOT_ISOLATED',
      message: '✕ BAHAYA: PV− (XL4015 #2 OUT−) harus terisolasi ke SCC −PV! Jangan gabung ke GND ESP32.'
    };
  }
  if ((hasPair(pinA, pinB, 'ups.out_p', 'esp.v5') || hasPair(pinA, pinB, 'sw.out', 'esp.v5')) &&
      simState.usbPlugged && simState.switchOn !== false) {
    return {
      ok: false,
      kind: 'danger',
      code: 'USB_UPS_CONFLICT',
      message: '✕ BAHAYA: Matikan Switch KCD11 (O) atau cabut USB laptop dulu sebelum menyambung jalur 5V UPS ke ESP32!'
    };
  }

  // 2. Match against required wires for this stage
  const spec = getSimStageSpec(s);
  const match = spec.requiredWires.find(w => hasPair(pinA, pinB, w.from, w.to));
  if (!match) {
    return {
      ok: false,
      kind: 'warn',
      message: `Koneksi ${pinA} ↔ ${pinB} tidak diperlukan di Tahap ${s}. Ikuti kabel petunjuk (Hint) atau cek tabel.`
    };
  }

  // 3. Pre-condition tuning checks (IKEA step gating)
  if (s === 2 && match.id === 's2_out_srv') {
    const xl1V = Number(simState.xl1V ?? 12.0);
    if (xl1V < 6.2 || xl1V > 6.8) {
      return {
        ok: false,
        kind: 'danger',
        code: 'XL1_NOT_TUNED',
        message: `✕ TUNDA DULU: Output XL4015 #1 masih ${xl1V.toFixed(1)}V! Putar trimpot ke 6.5V (±0.3V) dulu sebelum colok Servo!`
      };
    }
  }
  if (s === 8 && match.id === 's8_clamp') {
    const xl2V = Number(simState.xl2V ?? 24.0);
    if (xl2V < 16.0 || xl2V > 18.0) {
      return {
        ok: false,
        kind: 'danger',
        code: 'XL2_NOT_TUNED',
        message: `✕ TUNDA DULU: Output XL4015 #2 masih ${xl2V.toFixed(1)}V! Setel trimpot ke ~17.0V (16–18V) agar INA219 #2 aman (<26V)!`
      };
    }
    if (!simState.a0Bridged) {
      return {
        ok: false,
        kind: 'danger',
        code: 'A0_NOT_SOLDERED',
        message: '✕ KONFLIK I2C: Solder jembatan pad A0 di INA219 #2 dulu agar alamat berubah menjadi 0x41!'
      };
    }
  }

  return {
    ok: true,
    kind: 'ok',
    wire: match,
    message: `✓ Terpasang: ${match.label}`
  };
}

/**
 * Compute live electrical & tracking simulation state for the active stage & wiring completion.
 */
export function computeSimLiveState(stage = 1, connectedWireIds = [], simState = {}) {
  const s = clampBuildStage(stage);
  const spec = getSimStageSpec(s);
  const connectedSet = new Set(Array.isArray(connectedWireIds) ? connectedWireIds : []);
  const total = spec.requiredWires.length;
  const done = spec.requiredWires.filter(w => connectedSet.has(w.id)).length;
  const progressPct = total > 0 ? Math.round((done / total) * 100) : 100;
  const complete = done === total;

  const simRunning = Boolean(simState.simRunning) && complete;
  const sunDeg = Math.max(15, Math.min(165, Number(simState.sunDeg ?? 90)));
  const switchOn = simState.switchOn !== false;

  const powerOn = simRunning && (!spec.controls?.hasSwitch || switchOn);
  const offset = (90 - sunDeg) / 75;
  const ldr1Pct = powerOn ? Math.max(5, Math.min(98, Math.round(62 + offset * 34))) : 0;
  const ldr2Pct = powerOn ? Math.max(5, Math.min(98, Math.round(62 - offset * 34))) : 0;
  const deltaPct = ldr1Pct - ldr2Pct;

  // Hysteresis mirror: move only when |deltaPct| > 5%
  let servoDeg = 90;
  if (powerOn) {
    servoDeg = Math.abs(deltaPct) > 5 ? sunDeg : 90;
  }

  const xl1V = Number(simState.xl1V ?? 6.5);
  const xl2V = Number(simState.xl2V ?? 17.0);
  const moving = powerOn && Math.abs(deltaPct) > 5;
  const inaLoadW = powerOn && s >= 3 ? Number((moving ? 3.85 : 0.42).toFixed(2)) : 0;
  const inaPvW = powerOn && s >= 8 ? Number((Math.max(0.5, 16.5 * Math.cos(((sunDeg - 90) * Math.PI) / 180))).toFixed(2)) : 0;
  const upsPct = s >= 4 ? (simState.usbPlugged ? 98 : 84) : 0;

  let statusBanner = `Tahap ${s}/8: ${done}/${total} kabel terpasang`;
  if (complete && !simRunning) {
    statusBanner = `✓ Semua kabel Tahap ${s} lengkap! Tekan "▶ Uji Simulasi" untuk menyalakan.`;
  } else if (simRunning && !powerOn) {
    statusBanner = 'Switch KCD11 di posisi O (OFF) — nyalakan ke I (ON) untuk menjalankan ESP32.';
  } else if (powerOn) {
    statusBanner = `SIMULASI AKTIF · Servo ${servoDeg}° · LDR ${ldr1Pct}%/${ldr2Pct}% · XL1 ${xl1V.toFixed(1)}V${s === 8 ? ` · PV ${xl2V.toFixed(1)}V` : ''}`;
  }

  return {
    stage: s,
    done,
    total,
    progressPct,
    complete,
    powerOn,
    ldr1Pct,
    ldr2Pct,
    servoDeg,
    inaLoadW,
    inaPvW,
    upsPct,
    statusBanner
  };
}
