'use strict';

/**
 * Pure pin-coordinate, breadboard Common GND hub, clickable pin registry,
 * and pin-to-pin wiring specs for the SolarTracker 3D Digital Twin.
 * Zero DOM/WebGL dependencies so every coordinate, pin, and wire net is
 * unit-tested via node:test and shared by rig3d-model.js and rig3d.js.
 */

import {
  FULL_BUILD_STAGE,
  clampBuildStage,
  isStageRangeActive,
  isWireNetVisibleAtStage
} from './rig3d-stages.js';

export const RIG_DIMS = {
  postHeight: 1.58,
  pivotPos: { x: 0, y: 1.58, z: 0 },
  panelWidth: 0.46,     // narrow along X (horizontal hinge axle) -> VERTICAL / PORTRAIT panel!
  panelDepth: 0.68,     // tall along Z (sweep plane: 15° facing Watt Meter +Z <-> 90° flat <-> 165° opposite -Z)
  panelThick: 0.012,
  panelFrontPitchRad: 0.0, // Symmetric 0° flat at 90° so panel flips cleanly toward +Z (Watt Meter) and -Z (opposite)!
  servoBodyPos: { x: 0.056, y: 1.40, z: -0.024 },
  hornOrigin: { x: 0.079, y: 1.425, z: -0.024 },
  hornLength: 0.052,
  bracketAnchorLocal: { x: 0.080, y: 0.022, z: -0.125 },
  deckY: 0.61,
  deckZ: 0.115
};

/**
 * Front-facing (+Z) vertical stack matching user's exact layout:
 *  TOP:    Solar Panel (front cells angled toward +Z)
 *  UPPER:  Blue Digital Watt Meter (front +Z, y = 1.13)
 *  MIDDLE: Blue PWM Solar Charge Controller (front +Z, y = 0.90)
 *  LOWER:  Horizontal White Electronics Deck (y = 0.61, z = +0.115):
 *            LDR Baffle (-0.42) | Red XL4015 (-0.21) | Breadboard Common GND (-0.04) | GOOUUU ESP32 (+0.14) | Tiny RTC (+0.30)
 *  FLOOR:  INCOE SA-20 12V Battery (y = 0)
 */
export const BOARD_ORIGINS = {
  watt:   { x: 0.0,    y: 1.13,                   z: 0.048, rotY: 0 },
  scc:    { x: 0.0,    y: 0.90,                   z: 0.056, rotY: 0 },
  ldr:    { x: -0.43,  y: RIG_DIMS.deckY + 0.010, z: RIG_DIMS.deckZ },
  ina219:    { x: -0.306, y: RIG_DIMS.deckY + 0.011, z: RIG_DIMS.deckZ + 0.004 },
  xl:        { x: -0.215, y: RIG_DIMS.deckY + 0.011, z: RIG_DIMS.deckZ + 0.004 },
  bread:     { x: -0.042, y: RIG_DIMS.deckY + 0.011, z: RIG_DIMS.deckZ + 0.004 },
  perfboard: { x: -0.170, y: RIG_DIMS.deckY + 0.0074, z: RIG_DIMS.deckZ + 0.008 },
  rtcPerf:   { x: -0.092, y: RIG_DIMS.deckY + 0.010, z: RIG_DIMS.deckZ - 0.008 },
  ina219Pv:  { x:  0.032, y: RIG_DIMS.deckY + 0.011, z: RIG_DIMS.deckZ - 0.018 },
  esp:       { x:  0.140, y: RIG_DIMS.deckY + 0.010, z: RIG_DIMS.deckZ + 0.004 },
  rtc:       { x:  0.295, y: RIG_DIMS.deckY + 0.010, z: RIG_DIMS.deckZ + 0.004 },
  xl2:       { x:  0.285, y: RIG_DIMS.deckY + 0.011, z: RIG_DIMS.deckZ + 0.006 },
  upsSwitch: { x:  0.348, y: RIG_DIMS.deckY + 0.0076, z: RIG_DIMS.deckZ - 0.048 },
  ups:       { x:  0.442, y: RIG_DIMS.deckY + 0.028, z: RIG_DIMS.deckZ + 0.004 },
  bat:       { x: -0.22,  y: 0.0,                    z: -0.14, rotY: 0.26 }
};

export const GOOUUU_FRONT_PINS = [
  '3V3', 'EN', 'VP', 'VN', '34', '35', '32', '33', '25',
  '26', '27', '14', '12', 'GND', '13', 'D2', 'D3', 'CMD', '5V'
];

export const GOOUUU_REAR_PINS = [
  'GND', '23', '22', 'TX0', 'RX0', '21', 'GND', '19', '18',
  '5', '17', '16', '4', '0', '2', '15', 'D1', 'D0', 'CLK'
];

export const GOOUUU_AUX_PINS = ['D22', 'D21', 'VCC', 'GND'];
export const INA219_PINS = ['VCC', 'GND', 'SCL', 'SDA', 'VIN-', 'VIN+'];
export const TINY_RTC_PINS = ['SQ', 'DS', 'SCL', 'SDA', 'VCC', 'GND', 'BAT'];
export const LM393_PINS = ['VCC', 'GND', 'DO', 'AO'];
export const SCC_TERMINAL_PINS = ['PV+', 'PV-', 'BAT+', 'BAT-', 'LOAD+', 'LOAD-'];

export const GOOUUU_GEO = {
  width: 0.142,
  thick: 0.006,
  depth: 0.096,
  pinPitch: 0.0052,
  pinOffsetX: -0.0175,
  // Exact real GOOUUU ESP32S 38P/V4 order moving outward from center NodeMCU:
  // Innermost = Black G (GND), Middle = Red V (3.3V/5V), Outermost = Yellow S (Signal GPIO)
  rowZ: {
    G: 0.0295,
    V: 0.0348,
    S: 0.0401
  },
  pinTopY: 0.0155
};

export const INA219_GEO = {
  width: 0.056,
  thick: 0.004,
  depth: 0.048,
  headerPitch: 0.0072,
  headerZ: 0.0172,
  pinTopY: 0.0145
};

export const UPS_GEO = {
  width: 0.102,
  thick: 0.0036,
  depth: 0.050,
  cellRadius: 0.0090,
  cellLength: 0.065,
  cellZOffsets: [-0.0110, 0.0110],
  cellYOffset: -0.0112
};

export const UPS_SWITCH_GEO = {
  width: 0.036,
  thick: 0.0032,
  depth: 0.022
};

export const BREADBOARD_GEO = {
  width: 0.112,
  thick: 0.010,
  depth: 0.072,
  gndRailZ: 0.0285, // Front blue (−) Common Ground bus rail holes!
  vccRailZ: 0.0225, // Front red (+) rail
  pinTopY: 0.0145
};

export const PERFBOARD_GEO = {
  width: 0.334,
  thick: 0.0028,
  depth: 0.124
};

function rotateYPoint(localX, localY, localZ, origin) {
  const ang = origin.rotY || 0;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return [
    origin.x + localX * c + localZ * s,
    origin.y + localY,
    origin.z - localX * s + localZ * c
  ];
}

export function getGoouuuPinPos(side, index, row = 'S') {
  const x = GOOUUU_GEO.pinOffsetX + (index - 9) * GOOUUU_GEO.pinPitch;
  const zSign = side === 'front' ? 1 : -1;
  const z = zSign * GOOUUU_GEO.rowZ[row];
  const local = [x, GOOUUU_GEO.pinTopY, z];
  const world = [
    BOARD_ORIGINS.esp.x + local[0],
    BOARD_ORIGINS.esp.y + local[1],
    BOARD_ORIGINS.esp.z + local[2]
  ];
  return { local, world };
}

/**
 * Rear-right auxiliary 2x4 header on GOOUUU ESP32S V4 (inner row: D22, D21, VCC, GND).
 */
export function getGoouuuAuxPinPos(pinName) {
  const idx = GOOUUU_AUX_PINS.indexOf(pinName);
  const k = idx >= 0 ? idx : 0;
  const local = [0.0345 + k * 0.0042, GOOUUU_GEO.pinTopY, -0.0338];
  const world = [
    BOARD_ORIGINS.esp.x + local[0],
    BOARD_ORIGINS.esp.y + local[1],
    BOARD_ORIGINS.esp.z + local[2]
  ];
  return { local, world };
}

/**
 * Front-right 2x4 power header on GOOUUU ESP32S V4 (5V | 3V top row, GND bottom row).
 */
export function getGoouuuPwrPinPos(pinName) {
  const map = {
    '5V':  [0.0338, GOOUUU_GEO.pinTopY, 0.0322],
    '3V':  [0.0414, GOOUUU_GEO.pinTopY, 0.0322],
    'GND': [0.0338, GOOUUU_GEO.pinTopY, 0.0368]
  };
  const local = map[pinName] || map['5V'];
  const world = [
    BOARD_ORIGINS.esp.x + local[0],
    BOARD_ORIGINS.esp.y + local[1],
    BOARD_ORIGINS.esp.z + local[2]
  ];
  return { local, world };
}

/**
 * QF-M6001-2 5V Boost UPS + Dual 18650 Battery Holder pads & cell positions.
 */
export function getUpsPadPos(padName) {
  const map = {
    'USBC_IN': [-0.068, 0.0046, 0.0],
    '5V+':     [-0.043, 0.0022, -0.021],
    '5V-':     [-0.043, 0.0022,  0.021],
    'B+':      [-0.0410, 0.0026, 0.0135], // Exact domed silver positive (+) solder lug of 18650 holder!
    'UPS+':    [ 0.045, 0.0022, -0.020],
    'UPS-':    [ 0.045, 0.0022,  0.020],
    'BAT1':    [ 0.0,   UPS_GEO.cellYOffset, UPS_GEO.cellZOffsets[0]],
    'BAT2':    [ 0.0,   UPS_GEO.cellYOffset, UPS_GEO.cellZOffsets[1]]
  };
  const local = map[padName] || map['UPS+'];
  return {
    local,
    world: [
      BOARD_ORIGINS.ups.x + local[0],
      BOARD_ORIGINS.ups.y + local[1],
      BOARD_ORIGINS.ups.z + local[2]
    ]
  };
}

/**
 * Inline 1:1 voltage divider nodes (2x 10k ohm resistors each, no breadboard needed)
 * placed cleanly along the front deck edge between ESP32 and UPS QF-M6001-2 (Stage c6).
 */
export function getUpsDividerPos(kind) {
  const map = {
    'BPLUS': [0.258, RIG_DIMS.deckY + 0.024, RIG_DIMS.deckZ + 0.062],
    '5VIN':  [0.312, RIG_DIMS.deckY + 0.024, RIG_DIMS.deckZ + 0.062]
  };
  const world = map[kind] || map['BPLUS'];
  return { world };
}

/**
 * Inline SPST Rocker Switch (KCD11 I/O) on the UPS+ -> GOOUUU V4 5V line so 5V UPS
 * output can be cleanly isolated before flashing ESP32 via laptop USB.
 */
export function getUpsSwitchPinPos(pinName) {
  const map = {
    'IN':  [ 0.0125, 0.0024, 0.0],
    'OUT': [-0.0125, 0.0024, 0.0]
  };
  const local = map[pinName] || map['IN'];
  return {
    local,
    world: [
      BOARD_ORIGINS.upsSwitch.x + local[0],
      BOARD_ORIGINS.upsSwitch.y + local[1],
      BOARD_ORIGINS.upsSwitch.z + local[2]
    ]
  };
}

/**
 * Breadboard Common Ground blue (−) bus rail — 4 connections:
 *  0 = XL4015 OUT− | 1 = Servo MG996R (Cokelat) | 2 = ESP32 GND | 3 = INA219 GND
 * (LDR 1, LDR 2, and Tiny RTC connect their GND straight into GOOUUU ESP32 Row G!)
 */
export function getBreadboardGndPinPos(slotIndex) {
  const xs = [-0.012, 0.012, 0.036, -0.036];
  const local = [xs[slotIndex] ?? 0, BREADBOARD_GEO.pinTopY, BREADBOARD_GEO.gndRailZ];
  const world = [
    BOARD_ORIGINS.bread.x + local[0],
    BOARD_ORIGINS.bread.y + local[1],
    BOARD_ORIGINS.bread.z + local[2]
  ];
  return { local, world };
}

/**
 * INA219 DC Current/Voltage Sensor 6-pin front (+Z) header:
 *  0=VCC, 1=GND, 2=SCL, 3=SDA, 4=VIN-, 5=VIN+
 */
export function getIna219PinPos(index) {
  const local = [(index - 2.5) * INA219_GEO.headerPitch, INA219_GEO.pinTopY, INA219_GEO.headerZ];
  const world = [
    BOARD_ORIGINS.ina219.x + local[0],
    BOARD_ORIGINS.ina219.y + local[1],
    BOARD_ORIGINS.ina219.z + local[2]
  ];
  return { local, world };
}

/**
 * INA219 2-pin blue screw terminal block on rear (-Z) edge for high-current 12V path:
 *  VIN+ (left, from SCC LOAD+) | VIN- (right, to XL4015 IN+)
 */
export function getIna219ScrewPos(pinName) {
  const map = {
    'VIN+': [-0.0068, 0.011, -0.020],
    'VIN-': [ 0.0068, 0.011, -0.020]
  };
  const local = map[pinName];
  return {
    local,
    world: [
      BOARD_ORIGINS.ina219.x + local[0],
      BOARD_ORIGINS.ina219.y + local[1],
      BOARD_ORIGINS.ina219.z + local[2]
    ]
  };
}

/**
 * INA219 #2 (0x41 · A0 bridged · Stage c8) high-side PV panel shunt sensor:
 * 6-pin front (+Z) header & 2-pin rear (-Z) blue screw terminal block.
 */
export function getIna219PvPinPos(index) {
  const local = [(index - 2.5) * INA219_GEO.headerPitch, INA219_GEO.pinTopY, INA219_GEO.headerZ];
  const world = [
    BOARD_ORIGINS.ina219Pv.x + local[0],
    BOARD_ORIGINS.ina219Pv.y + local[1],
    BOARD_ORIGINS.ina219Pv.z + local[2]
  ];
  return { local, world };
}

export function getIna219PvScrewPos(pinName) {
  const map = {
    'VIN+': [-0.0068, 0.011, -0.020],
    'VIN-': [ 0.0068, 0.011, -0.020]
  };
  const local = map[pinName];
  return {
    local,
    world: [
      BOARD_ORIGINS.ina219Pv.x + local[0],
      BOARD_ORIGINS.ina219Pv.y + local[1],
      BOARD_ORIGINS.ina219Pv.z + local[2]
    ]
  };
}

/**
 * Tiny RTC DS1307 + AT24C32 sits on the right side of GOOUUU ESP32, so its 7-pin header
 * sits along its LEFT (-X) edge facing the ESP32 I2C pins (short clean jumper runs!).
 */
export function getTinyRtcPinPos(index) {
  const pitch = 0.0062;
  const local = [-0.023, 0.0135, (index - 3) * pitch];
  const world = [
    BOARD_ORIGINS.rtc.x + local[0],
    BOARD_ORIGINS.rtc.y + local[1],
    BOARD_ORIGINS.rtc.z + local[2]
  ];
  return { local, world };
}

/**
 * Tiny RTC DS1307 soldered onto the brown phenolic perfboard in Stage c7
 * alongside INA219 and XL4015 (while ESP32 & UPS stay in their own separate places).
 */
export function getTinyRtcPerfPinPos(index) {
  const pitch = 0.0062;
  const local = [-0.023, 0.0135, (index - 3) * pitch];
  const world = [
    BOARD_ORIGINS.rtcPerf.x + local[0],
    BOARD_ORIGINS.rtcPerf.y + local[1],
    BOARD_ORIGINS.rtcPerf.z + local[2]
  ];
  return { local, world };
}

export function getLdrPinPos(sideSign, pinIndex) {
  const modCenterX = sideSign * 0.044;
  const pitch = 0.0056;
  const localInLdr = [modCenterX + (pinIndex - 1.5) * pitch, 0.0155, 0.027];
  const world = [
    BOARD_ORIGINS.ldr.x + localInLdr[0],
    BOARD_ORIGINS.ldr.y + localInLdr[1],
    BOARD_ORIGINS.ldr.z + localInLdr[2]
  ];
  return { local: localInLdr, world };
}

/**
 * Red XL4015 CC/CV 5A Buck Converter lying flat on the electronics deck (top face +Y!),
 * matching the user's uploaded photo:
 *  - Left blue 2-pin screw terminal (-X): IN+ (rear -Z), IN- (front +Z)
 *  - Right blue 2-pin screw terminal (+X): OUT+ (rear -Z), OUT- (front +Z)
 */
export function getXl4015PinPos(pinName) {
  const map = {
    'IN+':  [-0.049, 0.011, -0.010],
    'IN-':  [-0.049, 0.011,  0.004],
    'OUT+': [ 0.049, 0.011, -0.004],
    'OUT-': [ 0.049, 0.011,  0.010]
  };
  const local = map[pinName];
  return {
    local,
    world: [
      BOARD_ORIGINS.xl.x + local[0],
      BOARD_ORIGINS.xl.y + local[1],
      BOARD_ORIGINS.xl.z + local[2]
    ]
  };
}

/**
 * Red XL4015 #2 CC/CV 5A Buck Converter (Stage c8 · 12V -> 5.0V ±0.15V Off-Grid UPS Charger):
 * Identical footprint to XL4015 #1, mounted cleanly between ESP32 and UPS QF-M6001-2.
 */
export function getXl4015_2PinPos(pinName) {
  const map = {
    'IN+':  [-0.049, 0.011, -0.010],
    'IN-':  [-0.049, 0.011,  0.004],
    'OUT+': [ 0.049, 0.011, -0.004],
    'OUT-': [ 0.049, 0.011,  0.010]
  };
  const local = map[pinName];
  return {
    local,
    world: [
      BOARD_ORIGINS.xl2.x + local[0],
      BOARD_ORIGINS.xl2.y + local[1],
      BOARD_ORIGINS.xl2.z + local[2]
    ]
  };
}

export function getSccTerminalPos(index) {
  const local = [-0.055 + index * 0.022, -0.056, 0.015];
  const world = [
    BOARD_ORIGINS.scc.x + local[0],
    BOARD_ORIGINS.scc.y + local[1],
    BOARD_ORIGINS.scc.z + local[2]
  ];
  return { local, world };
}

/**
 * Watt Meter now faces FRONT (+Z, rotY = 0), mounted above Charge Controller!
 * SOURCE leads enter on LEFT (-X), LOAD leads exit on RIGHT (+X).
 */
export function getWattMeterPinPos(pinName) {
  const map = {
    'SRC+':  [-0.074,  0.012, 0.0],
    'SRC-':  [-0.074, -0.012, 0.0],
    'LOAD+': [ 0.074,  0.012, 0.0],
    'LOAD-': [ 0.074, -0.012, 0.0]
  };
  const local = map[pinName];
  return { local, world: rotateYPoint(local[0], local[1], local[2], BOARD_ORIGINS.watt) };
}

export function getBatteryClipPos(polarity) {
  const local = polarity === '+' ? [0.080, 0.258, 0.0] : [-0.080, 0.258, 0.0];
  return { local, world: rotateYPoint(local[0], local[1], local[2], BOARD_ORIGINS.bat) };
}

export const SERVO_PLUG_PINS = {
  PWM: [RIG_DIMS.servoBodyPos.x + 0.006, RIG_DIMS.servoBodyPos.y - 0.056, RIG_DIMS.servoBodyPos.z - 0.004],
  VCC: [RIG_DIMS.servoBodyPos.x,         RIG_DIMS.servoBodyPos.y - 0.056, RIG_DIMS.servoBodyPos.z - 0.004],
  GND: [RIG_DIMS.servoBodyPos.x - 0.006, RIG_DIMS.servoBodyPos.y - 0.056, RIG_DIMS.servoBodyPos.z - 0.004]
};

export const ACTIVE_DUPONT_PLUGS = {
  goouuu: [
    // Front (+Z): LDR1 (P34 S/V/G), LDR2 (P35 S/V/G), dan Common GND -> Breadboard!
    { side: 'front', index: 4, row: 'S', label: 'GPIO34 (LDR1 AO)', wireColor: 0xfacc15, minStage: 1 },
    { side: 'front', index: 4, row: 'V', label: '3.3V (LDR1 VCC)',  wireColor: 0xef4444, minStage: 1 },
    { side: 'front', index: 4, row: 'G', label: 'GND (LDR1 GND)',   wireColor: 0x1e2229, minStage: 1 },
    { side: 'front', index: 5, row: 'S', label: 'GPIO35 (LDR2 AO)', wireColor: 0xa855f7, minStage: 1 },
    { side: 'front', index: 5, row: 'V', label: '3.3V (LDR2 VCC)',  wireColor: 0xef4444, minStage: 1 },
    { side: 'front', index: 5, row: 'G', label: 'GND (LDR2 GND)',   wireColor: 0x1e2229, minStage: 1 },
    { side: 'front', index: 6, row: 'S', label: 'GPIO32 (UPS B+ ÷2)', wireColor: 0x38bdf8, minStage: 6 },
    { side: 'front', index: 6, row: 'G', label: 'GND (R2 10kΩ B+)',   wireColor: 0x1e2229, minStage: 6 },
    { side: 'front', index: 7, row: 'S', label: 'GPIO33 (UPS 5V IN ÷2)', wireColor: 0x10b981, minStage: 6 },
    { side: 'front', index: 7, row: 'G', label: 'GND (R4 10kΩ 5V IN)',   wireColor: 0x1e2229, minStage: 6 },
    { side: 'front', index: 0, row: 'G', label: 'ESP32 GND → Common GND', wireColor: 0x1e2229, minStage: 2 },
    // Rear (-Z): Tiny RTC I2C (SCL 22, SDA 21, 3.3V, GND) & Servo PWM (GPIO18)
    { side: 'rear',  index: 2, row: 'S', label: 'GPIO22 (RTC SCL)', wireColor: 0x0ea5e9, minStage: 1 },
    { side: 'rear',  index: 5, row: 'S', label: 'GPIO21 (RTC SDA)', wireColor: 0x10b981, minStage: 1 },
    { side: 'rear',  index: 5, row: 'V', label: '3.3V (RTC VCC)',   wireColor: 0xef4444, minStage: 1 },
    { side: 'rear',  index: 5, row: 'G', label: 'GND (RTC GND)',    wireColor: 0x1e2229, minStage: 1 },
    { side: 'rear',  index: 8, row: 'S', label: 'GPIO18 (Servo PWM)', wireColor: 0xf97316, minStage: 2 }
  ],
  goouuuAux: [
    { pinName: 'D22', label: 'D22 (INA219 #1 & #2 SCL)', minStage: 3 },
    { pinName: 'D21', label: 'D21 (INA219 #1 & #2 SDA)', minStage: 3 },
    { pinName: 'VCC', label: 'VCC 3.3V (INA219 #1 VCC)', minStage: 3 },
    { pinName: 'GND', label: 'GND (INA219 #2 PV GND)', minStage: 8 }
  ],
  goouuuPwr: [
    { pinName: '5V',  label: '5V ← UPS+ (QF-M6001-2 5V)', minStage: 4 },
    { pinName: 'GND', label: 'GND ← UPS− (QF-M6001-2)', minStage: 4 },
    { pinName: '3V',  label: '3.3V → INA219 #2 (0x41) VCC', minStage: 8 }
  ],
  breadboard: [
    { slot: 0, label: 'Common GND ← XL4015 OUT−', minStage: 2 },
    { slot: 1, label: 'Common GND ← Servo MG996R (Cokelat)', minStage: 2 },
    { slot: 2, label: 'Common GND ← ESP32 GND', minStage: 2 },
    { slot: 3, label: 'Common GND ← INA219 GND', minStage: 3 }
  ],
  ina219: [
    { index: 0, label: 'VCC → ESP32 3.3V (Aux)', minStage: 3 },
    { index: 1, label: 'GND → Breadboard Common GND', minStage: 3 },
    { index: 2, label: 'SCL → ESP32 GPIO22 (D22)', minStage: 3 },
    { index: 3, label: 'SDA → ESP32 GPIO21 (D21)', minStage: 3 }
  ],
  ina219Pv: [
    { index: 0, label: 'VCC → ESP32 3.3V (Header 3V)', minStage: 8 },
    { index: 1, label: 'GND → ESP32 Aux GND (Common)', minStage: 8 },
    { index: 2, label: 'SCL → ESP32 GPIO22 (D22)', minStage: 8 },
    { index: 3, label: 'SDA → ESP32 GPIO21 (D21 · 0x41)', minStage: 8 }
  ],
  rtc: [
    { index: 2, label: 'SCL → ESP32 GPIO22', minStage: 1 },
    { index: 3, label: 'SDA → ESP32 GPIO21', minStage: 1 },
    { index: 4, label: 'VCC → ESP32 3.3V', minStage: 1 },
    { index: 5, label: 'GND → ESP32 GND', minStage: 1 }
  ],
  ldr1: [
    { index: 0, label: 'VCC → ESP32 3.3V', minStage: 1 },
    { index: 1, label: 'GND → ESP32 GND', minStage: 1 },
    { index: 3, label: 'AO → ESP32 GPIO34', minStage: 1 }
  ],
  ldr2: [
    { index: 0, label: 'VCC → ESP32 3.3V', minStage: 1 },
    { index: 1, label: 'GND → ESP32 GND', minStage: 1 },
    { index: 3, label: 'AO → ESP32 GPIO35', minStage: 1 }
  ]
};

export const WIRE_NET_META = {
  pv: {
    label: 'Panel Surya → Watt Meter → SCC',
    colorHex: '#ff3b30',
    preset: 'watt_scc',
    summary: 'Listrik dari Panel Surya masuk ke Watt Meter (ukur daya), lalu lanjut ke terminal +PV− Charge Controller.',
    pins: 'Panel (+) (−) → Watt Meter → SCC +PV−'
  },
  bat: {
    label: 'Aki INCOE 12V ↔ SCC',
    colorHex: '#ef4444',
    preset: 'power',
    summary: 'Aki 12V INCOE nyambung langsung ke terminal +BAT− Charge Controller untuk simpan daya.',
    pins: 'Aki Merah (+) → SCC BAT+  |  Aki Hitam (−) → SCC BAT−'
  },
  buck12v: {
    label: 'SCC LOAD 12V → INA219 → XL4015',
    colorHex: '#ff5722',
    preset: 'xl4015',
    summary: 'Jalur 12V positif LOAD+ SCC melewati resistor shunt R100 INA219 (VIN+ → VIN−) sebelum masuk ke XL4015 IN+, sedangkan LOAD− langsung ke IN−.',
    pins: 'SCC LOAD+ → INA219 VIN+  |  INA219 VIN− → XL4015 IN+  |  SCC LOAD− → XL4015 IN−'
  },
  ina219: {
    label: 'INA219 (I2C & Shunt 12V)',
    colorHex: '#06b6d4',
    preset: 'ina219',
    summary: 'INA219 mengukur arus & tegangan jalur 12V (VIN+/VIN−) di sisi input XL4015, disuplai 3.3V, dan mengirim data via I2C (SDA 21, SCL 22).',
    pins: 'VIN+ ← SCC LOAD+ · VIN− → XL4015 IN+ · VCC→3.3V · GND→Common GND · SDA→21 · SCL→22'
  },
  servo6v: {
    label: 'XL4015 OUT+ (6V) → Servo Merah',
    colorHex: '#ff69b4',
    preset: 'xl4015',
    summary: 'Daya 6V dari XL4015 OUT+ khusus ke kabel merah Servo MG996R. Jangan sambung ke 3V3 atau 5V ESP32!',
    pins: 'XL4015 OUT+ (6V) → Servo MG996R Merah'
  },
  gnd: {
    label: 'Common GND (4 Kabel)',
    colorHex: '#00d4ff',
    preset: 'breadboard',
    summary: 'Menyatukan 4 jalur Common GND di Breadboard: INA219 GND, XL4015 OUT−, kabel cokelat Servo MG996R, dan GND ESP32 (terhubung juga dengan SCC LOAD−/IN−).',
    pins: 'INA219 GND + XL4015 OUT− + Servo Cokelat + ESP32 GND → Breadboard Common GND'
  },
  pwm: {
    label: 'ESP32 GPIO18 → Servo Oranye',
    colorHex: '#ff9f0a',
    preset: 'esp_pins',
    summary: 'Sinyal kendali gerak dari pin GPIO18 ESP32 ke kabel oranye Servo MG996R.',
    pins: 'ESP32 GPIO18 → Servo MG996R Oranye (PWM)'
  },
  i2c: {
    label: 'Bus I2C (Tiny RTC & INA219 ↔ ESP32)',
    colorHex: '#2ecc71',
    preset: 'esp_pins',
    summary: 'Tiny RTC (0x68/0x50) dan INA219 (0x40) berbagi bus I2C ESP32 pada GPIO21 (SDA), GPIO22 (SCL), dan suplai 3.3V.',
    pins: 'Tiny RTC & INA219 SDA/SCL/VCC → ESP32 GPIO21 / GPIO22 / 3.3V'
  },
  ldr: {
    label: 'LDR 1 & 2 ↔ ESP32',
    colorHex: '#a855f7',
    preset: 'ldr',
    summary: 'Semua kabel LDR 1 & LDR 2 (AO, VCC 3.3V, dan GND) nyambung langsung ke ESP32. Pin DO kosong.',
    pins: 'LDR1 → ESP32 GPIO34 / 3.3V / GND  |  LDR2 → ESP32 GPIO35 / 3.3V / GND'
  },
  usb: {
    label: 'UPS 5V → Switch → ESP32',
    colorHex: '#22c55e',
    preset: 'ups',
    summary: 'Adaptor USB-C 5V masuk ke UPS QF-M6001-2 (isi 2×18650 paralel 4.2V), lalu UPS+ melewati Switch I/O (aman diputus saat flash USB) menuju GOOUUU V4 5V & UPS− ke GND.',
    pins: 'USB-C 5V IN → QF-M6001-2 → UPS+ → Switch 5V (I/O) → GOOUUU 5V · UPS− → GND'
  },
  ups_sense: {
    label: 'Sensor UPS (4× 10kΩ → GPIO32/33)',
    colorHex: '#38bdf8',
    preset: 'ups',
    summary: '2 pembagi tegangan 1:1 inline (masing-masing 2× resistor 10kΩ, tanpa breadboard) dari UPS B+ ke GPIO32 (baca % 18650 real 1.5–2.1V) dan dari UPS 5V+ IN ke GPIO33 (deteksi CHARGING ~2.5V).',
    pins: 'UPS B+ → 2×10kΩ → GPIO32 & GND P32  |  UPS 5V+ IN → 2×10kΩ → GPIO33 & GND P33'
  },
  pv_ina2: {
    label: 'INA219 #2 PV (0x41 · A0 Disolder)',
    colorHex: '#f59e0b',
    preset: 'ina219_pv',
    summary: 'INA219 kedua (pad A0 disolder → 0x41) mengukur arus & tegangan real Panel Surya yang sudah distabilkan oleh XL4015 #2 (~17.0V aman <26V) sebelum masuk SCC PV+. Kabel PV− tetap terisolasi!',
    pins: 'XL4015 #2 OUT+ → INA2 VIN+ → VIN− → SCC PV+ · VCC→3V · GND→Aux GND · SCL→22 · SDA→21'
  },
  xl2_pv: {
    label: 'XL4015 #2 (Clamp PV 25V → 17.0V)',
    colorHex: '#ec4899',
    preset: 'xl4015_2',
    summary: 'Buck XL4015 kedua (input max 36V) menerima tegangan Panel Surya dari Watt Meter (~18–25V Voc) dan menahannya aman di ~17.0V (±0.5V) agar INA219 #2 aman (<26V) sementara SCC tetap bisa cas aki 12V hingga 14.4V.',
    pins: 'Watt LOAD+/− (25V) → XL4015 #2 IN+/IN− → OUT+ (17.0V) → INA2 VIN+ · OUT− → SCC PV−'
  }
};

export function getWireNetMetaForStage(netKey, stage = FULL_BUILD_STAGE) {
  const base = WIRE_NET_META[netKey];
  if (!base) return null;
  const s = clampBuildStage(stage);
  if (netKey === 'buck12v' && s < 3) {
    return {
      ...base,
      label: 'SCC LOAD 12V → XL4015',
      summary: 'Tahap sebelum INA219: terminal LOAD+ & LOAD− SCC masuk langsung ke XL4015 IN+ & IN− (12V DC).',
      pins: 'SCC LOAD+ → XL4015 IN+  |  SCC LOAD− → XL4015 IN−'
    };
  }
  if (netKey === 'gnd' && s < 3) {
    return {
      ...base,
      label: 'Common GND (3 Kabel)',
      summary: 'Menyatukan 3 jalur Common GND sebelum INA219 dipasang: XL4015 OUT−, kabel cokelat Servo MG996R (sebaiknya langsung ke titik distribusi GND), dan ESP32 GND.',
      pins: 'XL4015 OUT− + Servo Cokelat + ESP32 GND → Breadboard Common GND'
    };
  }
  if (netKey === 'i2c' && s < 3) {
    return {
      ...base,
      label: 'Bus I2C (Tiny RTC ↔ ESP32)',
      summary: 'Tiny RTC (0x68/0x50) terhubung ke bus I2C ESP32 pada GPIO21 (SDA), GPIO22 (SCL), 3.3V, dan GND (INA219 belum terpasang).',
      pins: 'Tiny RTC SDA/SCL/VCC/GND → ESP32 GPIO21 / GPIO22 / 3.3V / GND'
    };
  }
  if (netKey === 'i2c' && s >= 8) {
    return {
      ...base,
      label: 'Bus I2C (RTC + INA #1 0x40 + INA #2 0x41)',
      summary: 'Ketiga perangkat I2C berbagi bus GPIO21 (SDA) & GPIO22 (SCL) ESP32 tanpa konflik alamat: Tiny RTC (0x68/0x50), INA219 #1 Load (0x40), dan INA219 #2 PV (0x41, A0 disolder).',
      pins: 'RTC (0x68) + INA #1 (0x40) + INA #2 (0x41) → ESP32 GPIO21 / GPIO22 / 3.3V'
    };
  }
  if (netKey === 'pv' && s >= 8) {
    return {
      ...base,
      label: 'Panel → Watt → XL4015 #2 (17V) → INA219 #2 → SCC',
      summary: 'Tegangan panel surya (hingga ~25V Voc) masuk ke XL4015 #2 untuk ditahan aman di ~17.0V (±0.5V), lalu melewati shunt R100 INA219 #2 (0x41) sebelum masuk ke SCC +PV−.',
      pins: 'Panel → Watt → XL4015 #2 (17.0V) → INA219 #2 (0x41) → SCC +PV−'
    };
  }
  if (netKey === 'usb' && s === 4) {
    return {
      ...base,
      label: 'UPS 5V → ESP32 (Tanpa Switch)',
      summary: 'Adaptor USB-C 5V masuk ke UPS QF-M6001-2, lalu output UPS+ disambung langsung ke GOOUUU V4 5V & UPS− ke GND (Switch 5V belum dipasang).',
      pins: 'USB-C 5V IN → QF-M6001-2 → UPS+ → GOOUUU 5V · UPS− → GND'
    };
  }
  return base;
}

/**
 * Generates ALL stage-tagged pin-to-pin 3D cable splines (32 final-rig wires +
 * 2 pre-module direct bypass jumpers for c2 XL4015-only and c4 UPS-only).
 */
export function buildAllStageWireSpecs() {
  const esp34S = getGoouuuPinPos('front', 4, 'S').world;
  const esp34V = getGoouuuPinPos('front', 4, 'V').world;
  const esp34G = getGoouuuPinPos('front', 4, 'G').world;
  const esp35S = getGoouuuPinPos('front', 5, 'S').world;
  const esp35V = getGoouuuPinPos('front', 5, 'V').world;
  const esp35G = getGoouuuPinPos('front', 5, 'G').world;
  const esp32S = getGoouuuPinPos('front', 6, 'S').world;
  const esp32G = getGoouuuPinPos('front', 6, 'G').world;
  const esp33S = getGoouuuPinPos('front', 7, 'S').world;
  const esp33G = getGoouuuPinPos('front', 7, 'G').world;
  const espGndBb = getGoouuuPinPos('front', 0, 'G').world;

  const esp22S = getGoouuuPinPos('rear', 2, 'S').world;
  const esp21S = getGoouuuPinPos('rear', 5, 'S').world;
  const esp21V = getGoouuuPinPos('rear', 5, 'V').world;
  const esp21G = getGoouuuPinPos('rear', 5, 'G').world;
  const esp18S = getGoouuuPinPos('rear', 8, 'S').world;

  const espAux22  = getGoouuuAuxPinPos('D22').world;
  const espAux21  = getGoouuuAuxPinPos('D21').world;
  const espAuxVcc = getGoouuuAuxPinPos('VCC').world;
  const espAuxGnd = getGoouuuAuxPinPos('GND').world;
  const espPwr5v  = getGoouuuPwrPinPos('5V').world;
  const espPwr3v  = getGoouuuPwrPinPos('3V').world;
  const espPwrGnd = getGoouuuPwrPinPos('GND').world;

  const upsUsbIn = getUpsPadPos('USBC_IN').world;
  const ups5vIn  = getUpsPadPos('5V+').world;
  const ups5vNeg = getUpsPadPos('5V-').world;
  const upsBPlus = getUpsPadPos('B+').world;
  const upsOutP  = getUpsPadPos('UPS+').world;
  const upsOutN  = getUpsPadPos('UPS-').world;
  const divBPlus = getUpsDividerPos('BPLUS').world;
  const div5vIn  = getUpsDividerPos('5VIN').world;
  const swUpsIn  = getUpsSwitchPinPos('IN').world;
  const swUpsOut = getUpsSwitchPinPos('OUT').world;

  // Breadboard Common GND: 4 slots (XL4015 OUT−, Servo, ESP32, INA219 GND)
  const bbXl  = getBreadboardGndPinPos(0).world;
  const bbSrv = getBreadboardGndPinPos(1).world;
  const bbEsp = getBreadboardGndPinPos(2).world;
  const bbIna = getBreadboardGndPinPos(3).world;

  const inaVcc   = getIna219PinPos(0).world;
  const inaGnd   = getIna219PinPos(1).world;
  const inaScl   = getIna219PinPos(2).world;
  const inaSda   = getIna219PinPos(3).world;
  const inaVinP  = getIna219ScrewPos('VIN+').world;
  const inaVinN  = getIna219ScrewPos('VIN-').world;

  const ina2Vcc  = getIna219PvPinPos(0).world;
  const ina2Gnd  = getIna219PvPinPos(1).world;
  const ina2Scl  = getIna219PvPinPos(2).world;
  const ina2Sda  = getIna219PvPinPos(3).world;
  const ina2VinP = getIna219PvScrewPos('VIN+').world;
  const ina2VinN = getIna219PvScrewPos('VIN-').world;

  const rtcScl = getTinyRtcPinPos(2).world;
  const rtcSda = getTinyRtcPinPos(3).world;
  const rtcVcc = getTinyRtcPinPos(4).world;
  const rtcGnd = getTinyRtcPinPos(5).world;

  const rtcPerfScl = getTinyRtcPerfPinPos(2).world;
  const rtcPerfSda = getTinyRtcPerfPinPos(3).world;
  const rtcPerfVcc = getTinyRtcPerfPinPos(4).world;
  const rtcPerfGnd = getTinyRtcPerfPinPos(5).world;

  const ldr1Vcc = getLdrPinPos(-1, 0).world;
  const ldr1Gnd = getLdrPinPos(-1, 1).world;
  const ldr1Ao  = getLdrPinPos(-1, 3).world;

  const ldr2Vcc = getLdrPinPos(1, 0).world;
  const ldr2Gnd = getLdrPinPos(1, 1).world;
  const ldr2Ao  = getLdrPinPos(1, 3).world;

  const xlInP  = getXl4015PinPos('IN+').world;
  const xlInN  = getXl4015PinPos('IN-').world;
  const xlOutP = getXl4015PinPos('OUT+').world;
  const xlOutN = getXl4015PinPos('OUT-').world;

  const xl2InP  = getXl4015_2PinPos('IN+').world;
  const xl2InN  = getXl4015_2PinPos('IN-').world;
  const xl2OutP = getXl4015_2PinPos('OUT+').world;
  const xl2OutN = getXl4015_2PinPos('OUT-').world;

  const sccPvP   = getSccTerminalPos(0).world;
  const sccPvN   = getSccTerminalPos(1).world;
  const sccBatP  = getSccTerminalPos(2).world;
  const sccBatN  = getSccTerminalPos(3).world;
  const sccLoadP = getSccTerminalPos(4).world;
  const sccLoadN = getSccTerminalPos(5).world;

  const wattSrcP  = getWattMeterPinPos('SRC+').world;
  const wattSrcN  = getWattMeterPinPos('SRC-').world;
  const wattLoadP = getWattMeterPinPos('LOAD+').world;
  const wattLoadN = getWattMeterPinPos('LOAD-').world;

  const batPos = getBatteryClipPos('+').world;
  const batNeg = getBatteryClipPos('-').world;

  const lift = (p, dy = 0.012, dz = 0) => [p[0], p[1] + dy, p[2] + dz];
  const drop = (p, dy = -0.018, dz = 0) => [p[0], p[1] + dy, p[2] + dz];

  return [
    // --- A. PV POWER: Panel -> Watt Meter -> SCC +PV- ---
    {
      id: 'pv-panel-watt-pos',
      fromPin: 'Panel Surya (+)',
      toPin: 'Watt Meter SOURCE+',
      fromPinId: 'panel-pos',
      toPinId: 'watt-src-p',
      voltage: '12–18V DC',
      description: 'Nyambung dari kabel merah Panel Surya ke input SOURCE+ Watt Meter.',
      category: 'pv',
      radius: 0.0040,
      baseColor: 0xcf2626,
      highlightHex: 0xff3b30,
      points: [
        [-0.016, 1.615, -0.135],
        [-0.068, 1.410, -0.028],
        [-0.105, 1.215,  0.036],
        [wattSrcP[0] - 0.018, wattSrcP[1], wattSrcP[2]],
        wattSrcP
      ]
    },
    {
      id: 'pv-panel-watt-neg',
      fromPin: 'Panel Surya (−)',
      toPin: 'Watt Meter SOURCE−',
      fromPinId: 'panel-neg',
      toPinId: 'watt-src-n',
      voltage: '0V PV',
      description: 'Nyambung dari kabel hitam Panel Surya ke input SOURCE− Watt Meter.',
      category: 'pv',
      radius: 0.0040,
      baseColor: 0x1a1d22,
      highlightHex: 0xf97316,
      points: [
        [-0.032, 1.615, -0.135],
        [-0.082, 1.400, -0.022],
        [-0.114, 1.185,  0.038],
        [wattSrcN[0] - 0.018, wattSrcN[1], wattSrcN[2]],
        wattSrcN
      ]
    },
    {
      id: 'pv-watt-scc-pos',
      maxStage: 7,
      fromPin: 'Watt Meter LOAD+',
      toPin: 'SCC PV+',
      fromPinId: 'watt-load-p',
      toPinId: 'scc-pv-p',
      voltage: '12–18V DC',
      description: 'Nyambung dari output LOAD+ Watt Meter ke terminal PV+ Charge Controller.',
      category: 'pv',
      radius: 0.0040,
      baseColor: 0xcf2626,
      highlightHex: 0xff3b30,
      points: [
        wattLoadP,
        [wattLoadP[0] + 0.025, wattLoadP[1] - 0.015, 0.052],
        [0.112, 0.99, 0.044],
        [0.095, 0.815, 0.068],
        [-0.055, 0.808, 0.072],
        drop(sccPvP, -0.016, 0.002),
        sccPvP
      ]
    },
    {
      id: 'pv-watt-xl2-pos',
      minStage: 8,
      fromPin: 'Watt Meter LOAD+',
      toPin: 'XL4015 #2 IN+ (PV ~25V)',
      fromPinId: 'watt-load-p',
      toPinId: 'xl2-in-p',
      voltage: '18–25V DC (Panel Voc)',
      description: 'Tahap c8: output positif LOAD+ Watt Meter (~18–25V panel surya) masuk ke XL4015 #2 IN+ (max 36V) agar tegangan berlebih ditahan sebelum masuk INA219 #2.',
      category: 'pv',
      nets: ['pv', 'xl2_pv'],
      radius: 0.0038,
      baseColor: 0xdc2626,
      highlightHex: 0xec4899,
      points: [
        wattLoadP,
        [wattLoadP[0] + 0.025, wattLoadP[1] - 0.018, 0.052],
        [0.140, 0.99, 0.046],
        [0.228, 0.77, 0.062],
        [xl2InP[0] - 0.012, 0.668, xl2InP[2] - 0.012],
        [xl2InP[0] - 0.006, xl2InP[1] + 0.012, xl2InP[2] - 0.004],
        xl2InP
      ]
    },
    {
      id: 'pv-watt-xl2-neg',
      minStage: 8,
      fromPin: 'Watt Meter LOAD−',
      toPin: 'XL4015 #2 IN− (PV−)',
      fromPinId: 'watt-load-n',
      toPinId: 'xl2-in-n',
      voltage: '0V PV (Terisolasi)',
      description: 'Tahap c8: output negatif LOAD− Watt Meter masuk ke XL4015 #2 IN− (TETAP TERISOLASI — JANGAN disambung ke Common GND ESP32!).',
      category: 'pv',
      nets: ['pv', 'xl2_pv'],
      radius: 0.0036,
      baseColor: 0x1a1d22,
      highlightHex: 0xf97316,
      points: [
        wattLoadN,
        [wattLoadN[0] + 0.032, wattLoadN[1] - 0.022, 0.048],
        [0.152, 0.96, 0.042],
        [0.236, 0.75, 0.072],
        [xl2InN[0] - 0.014, 0.660, xl2InN[2] + 0.006],
        [xl2InN[0] - 0.006, xl2InN[1] + 0.011, xl2InN[2] + 0.003],
        xl2InN
      ]
    },
    {
      id: 'pv-xl2-ina2-pos',
      minStage: 8,
      fromPin: 'XL4015 #2 OUT+ (~17.0V)',
      toPin: 'INA219 #2 (0x41) VIN+',
      fromPinId: 'xl2-out-p',
      toPinId: 'ina2-vin-p-term',
      voltage: '17.0V ±0.5V DC (Aman <26V)',
      description: 'Tahap c8: keluaran XL4015 #2 OUT+ yang sudah ditahan aman di ~17.0V (±0.5V) masuk ke terminal sekrup VIN+ INA219 #2 (0x41) untuk ukur daya surya real tanpa risiko jebol 26V.',
      category: 'pv',
      nets: ['pv', 'xl2_pv', 'pv_ina2'],
      radius: 0.0036,
      baseColor: 0xec4899,
      highlightHex: 0xf472b6,
      points: [
        xl2OutP,
        [xl2OutP[0] + 0.008, xl2OutP[1] + 0.014, xl2OutP[2] - 0.016],
        [0.312, 0.662, 0.056],
        [0.145, 0.664, 0.056],
        [ina2VinP[0] + 0.004, 0.660, ina2VinP[2] - 0.018],
        [ina2VinP[0], ina2VinP[1] + 0.012, ina2VinP[2] - 0.008],
        ina2VinP
      ]
    },
    {
      id: 'pv-ina2-scc-pos',
      minStage: 8,
      fromPin: 'INA219 #2 (0x41) VIN−',
      toPin: 'SCC PV+',
      fromPinId: 'ina2-vin-n-term',
      toPinId: 'scc-pv-p',
      voltage: '17.0V ±0.5V DC (PV Shunt Out)',
      description: 'Tahap c8: keluaran shunt VIN− INA219 #2 (0x41) masuk ke terminal PV+ Solar Charge Controller (cukup >15V agar SCC tetap mengecas aki 12V hingga penuh 14.4V).',
      category: 'pv',
      nets: ['pv', 'pv_ina2'],
      radius: 0.0038,
      baseColor: 0xf59e0b,
      highlightHex: 0xfbbf24,
      points: [
        ina2VinN,
        [ina2VinN[0], ina2VinN[1] + 0.014, ina2VinN[2] - 0.012],
        [0.030, 0.695, 0.064],
        [-0.048, 0.770, 0.072],
        drop(sccPvP, -0.016, 0.002),
        sccPvP
      ]
    },
    {
      id: 'pv-xl2-scc-neg',
      minStage: 8,
      fromPin: 'XL4015 #2 OUT− (PV−)',
      toPin: 'SCC PV−',
      fromPinId: 'xl2-out-n',
      toPinId: 'scc-pv-n',
      voltage: '0V PV (Terisolasi)',
      description: 'Tahap c8: jalur balik PV negatif dari XL4015 #2 OUT− langsung menuju SCC PV− (TETAP TERISOLASI — JANGAN disambung ke Common GND ESP32!).',
      category: 'pv',
      nets: ['pv', 'xl2_pv'],
      radius: 0.0036,
      baseColor: 0x262a33,
      highlightHex: 0xf97316,
      points: [
        xl2OutN,
        [xl2OutN[0] + 0.010, xl2OutN[1] + 0.012, xl2OutN[2] - 0.022],
        [0.318, 0.656, 0.050],
        [0.145, 0.658, 0.050],
        [0.010, 0.700, 0.058],
        [-0.030, 0.775, 0.068],
        drop(sccPvN, -0.016, 0.002),
        sccPvN
      ]
    },
    {
      id: 'pv-watt-scc-neg',
      maxStage: 7,
      fromPin: 'Watt Meter LOAD−',
      toPin: 'SCC PV−',
      fromPinId: 'watt-load-n',
      toPinId: 'scc-pv-n',
      voltage: '0V PV',
      description: 'Nyambung dari output LOAD− Watt Meter ke terminal PV− Charge Controller.',
      category: 'pv',
      radius: 0.0040,
      baseColor: 0x1a1d22,
      highlightHex: 0xf97316,
      points: [
        wattLoadN,
        [wattLoadN[0] + 0.032, wattLoadN[1] - 0.022, 0.048],
        [0.122, 0.96, 0.040],
        [0.102, 0.798, 0.064],
        [-0.033, 0.796, 0.068],
        drop(sccPvN, -0.016, 0.002),
        sccPvN
      ]
    },

    // --- B. BATTERY POWER: INCOE SA-20 12V <-> SCC +BAT- ---
    {
      id: 'bat-scc-pos',
      fromPin: 'Aki INCOE (+)',
      toPin: 'SCC BAT+',
      fromPinId: 'bat-pos',
      toPinId: 'scc-bat-p',
      voltage: '12V DC',
      description: 'Nyambung dari klip merah (+) Aki INCOE ke terminal BAT+ Charge Controller.',
      category: 'bat',
      radius: 0.0046,
      baseColor: 0xd62424,
      highlightHex: 0xff453a,
      points: [
        batPos,
        [batPos[0] + 0.025, 0.42, -0.05],
        [-0.055, 0.65, 0.015],
        [-0.018, 0.785, 0.060],
        drop(sccBatP, -0.016, 0.002),
        sccBatP
      ]
    },
    {
      id: 'bat-scc-neg',
      fromPin: 'Aki INCOE (−)',
      toPin: 'SCC BAT−',
      fromPinId: 'bat-neg',
      toPinId: 'scc-bat-n',
      voltage: '0V Aki',
      description: 'Nyambung dari klip hitam (−) Aki INCOE ke terminal BAT− Charge Controller.',
      category: 'bat',
      radius: 0.0046,
      baseColor: 0x191b20,
      highlightHex: 0x94a3b8,
      points: [
        batNeg,
        [batNeg[0] + 0.025, 0.42, -0.06],
        [-0.040, 0.64, 0.008],
        [0.008, 0.778, 0.056],
        drop(sccBatN, -0.016, 0.002),
        sccBatN
      ]
    },

    // --- C. 12V BUCK INPUT: DIRECT AT c2 (BEFORE INA219), VIA INA219 SHUNT AT c3+ ---
    {
      id: 'scc-xl-load-pos',
      minStage: 2,
      maxStage: 2,
      fromPin: 'SCC LOAD+ (12V)',
      toPin: 'XL4015 IN+',
      fromPinId: 'scc-load-p',
      toPinId: 'xl-in-p',
      voltage: '12V DC (Langsung)',
      description: 'Tahap sebelum INA219: terminal LOAD+ SCC langsung masuk ke input IN+ XL4015 merah (12V DC).',
      category: 'buck12v',
      nets: ['buck12v'],
      radius: 0.0034,
      baseColor: 0xd9381e,
      highlightHex: 0xff5722,
      points: [
        sccLoadP,
        drop(sccLoadP, -0.022, 0.004),
        [-0.045, 0.755, 0.072],
        [-0.255, 0.700, 0.088],
        [xlInP[0] - 0.015, xlInP[1] + 0.010, xlInP[2] - 0.004],
        xlInP
      ]
    },
    {
      id: 'scc-ina-load-pos',
      minStage: 3,
      fromPin: 'SCC LOAD+ (12V)',
      toPin: 'INA219 VIN+',
      fromPinId: 'scc-load-p',
      toPinId: 'ina-vin-p-term',
      voltage: '12V DC',
      description: 'Nyambung dari terminal LOAD+ SCC (12V) masuk ke terminal sekrup VIN+ INA219 agar seluruh arus ke XL4015 melewati resistor shunt R100.',
      category: 'buck12v',
      nets: ['buck12v', 'ina219'],
      radius: 0.0034,
      baseColor: 0xd9381e,
      highlightHex: 0xff5722,
      points: [
        sccLoadP,
        drop(sccLoadP, -0.022, 0.004),
        [-0.045, 0.755, 0.072],
        [-0.295, 0.700, 0.082],
        [inaVinP[0], inaVinP[1] + 0.012, inaVinP[2] - 0.014],
        inaVinP
      ]
    },
    {
      id: 'ina-xl-in-pos',
      minStage: 3,
      fromPin: 'INA219 VIN−',
      toPin: 'XL4015 IN+',
      fromPinId: 'ina-vin-n-term',
      toPinId: 'xl-in-p',
      voltage: '12V DC (Shunt Out)',
      description: 'Nyambung dari terminal sekrup VIN− INA219 (keluaran shunt R100) langsung ke input IN+ XL4015 merah.',
      category: 'buck12v',
      nets: ['buck12v', 'ina219'],
      radius: 0.0034,
      baseColor: 0xea580c,
      highlightHex: 0xfb923c,
      points: [
        inaVinN,
        [inaVinN[0], inaVinN[1] + 0.004, inaVinN[2] - 0.010],
        [-0.283, 0.642, 0.090],
        [xlInP[0] - 0.012, xlInP[1] + 0.007, xlInP[2] - 0.005],
        xlInP
      ]
    },
    {
      id: 'scc-xl-load-neg',
      minStage: 2,
      fromPin: 'SCC LOAD−',
      toPin: 'XL4015 IN−',
      fromPinId: 'scc-load-n',
      toPinId: 'xl-in-n',
      voltage: '0V Input (Common GND)',
      description: 'Nyambung dari terminal LOAD− SCC ke input IN− XL4015 merah (terhubung ke Common GND).',
      category: 'buck12v',
      nets: ['buck12v'],
      radius: 0.0034,
      baseColor: 0x1d2026,
      highlightHex: 0xfb923c,
      points: [
        sccLoadN,
        drop(sccLoadN, -0.026, 0.002),
        [-0.035, 0.740, 0.068],
        [-0.268, 0.695, 0.114],
        [xlInN[0] - 0.016, xlInN[1] + 0.010, xlInN[2]],
        xlInN
      ]
    },

    // --- C2. INA219 SUPPLY & I2C BUS (VCC->3.3V, SCL->GPIO22, SDA->GPIO21) ---
    {
      id: 'ina-vcc-3v3',
      minStage: 3,
      fromPin: 'ESP32 3.3V (Aux)',
      toPin: 'INA219 VCC',
      fromPinId: 'esp-aux-vcc',
      toPinId: 'ina-vcc',
      voltage: '3.3V DC',
      description: 'Nyambung dari pin VCC 3.3V papan ekspansi GOOUUU V4 ke pin VCC INA219 (suplai chip 3–5.5V, terpisah dari 12V VIN+/VIN−).',
      category: 'ina219',
      nets: ['ina219', 'i2c'],
      radius: 0.0018,
      baseColor: 0xdc2626,
      highlightHex: 0xf87171,
      points: [
        espAuxVcc,
        lift(espAuxVcc, 0.013, -0.014),
        [0.184, 0.646, 0.062],
        [0.046, 0.646, 0.064],
        [0.038, 0.646, 0.155],
        [-0.220, 0.644, 0.158],
        [-0.324, 0.644, 0.152],
        lift(inaVcc, 0.012, 0.006),
        inaVcc
      ]
    },
    {
      id: 'ina-scl-22',
      minStage: 3,
      fromPin: 'ESP32 GPIO22 (D22)',
      toPin: 'INA219 SCL',
      fromPinId: 'esp-aux-d22',
      toPinId: 'ina-scl',
      voltage: '3.3V I2C',
      description: 'Nyambung dari GPIO22 (D22) GOOUUU V4 ke pin SCL INA219 (berbagi bus I2C dengan Tiny RTC).',
      category: 'ina219',
      nets: ['ina219', 'i2c'],
      radius: 0.0018,
      baseColor: 0x06b6d4,
      highlightHex: 0x22d3ee,
      points: [
        espAux22,
        lift(espAux22, 0.016, -0.014),
        [0.172, 0.650, 0.056],
        [0.042, 0.650, 0.058],
        [0.034, 0.649, 0.151],
        [-0.220, 0.647, 0.153],
        [-0.310, 0.646, 0.149],
        lift(inaScl, 0.013, 0.005),
        inaScl
      ]
    },
    {
      id: 'ina-sda-21',
      minStage: 3,
      fromPin: 'ESP32 GPIO21 (D21)',
      toPin: 'INA219 SDA',
      fromPinId: 'esp-aux-d21',
      toPinId: 'ina-sda',
      voltage: '3.3V I2C',
      description: 'Nyambung dari GPIO21 (D21) GOOUUU V4 ke pin SDA INA219 (alamat default I2C 0x40).',
      category: 'ina219',
      nets: ['ina219', 'i2c'],
      radius: 0.0018,
      baseColor: 0x10b981,
      highlightHex: 0x34d399,
      points: [
        espAux21,
        lift(espAux21, 0.014, -0.014),
        [0.178, 0.648, 0.059],
        [0.044, 0.648, 0.061],
        [0.036, 0.647, 0.153],
        [-0.220, 0.645, 0.155],
        [-0.302, 0.645, 0.148],
        lift(inaSda, 0.012, 0.005),
        inaSda
      ]
    },

    // --- D. 6.0V SERVO POWER: XL4015 OUT+ -> Servo MG996R Red VCC ---
    {
      id: 'xl-servo-6v',
      minStage: 2,
      fromPin: 'XL4015 OUT+ (6V)',
      toPin: 'Servo Merah (VCC)',
      fromPinId: 'xl-out-p',
      toPinId: 'servo-vcc',
      voltage: '6.0V DC',
      description: 'Nyambung dari XL4015 OUT+ (set 6V) ke kabel merah Servo MG996R. Jangan sambung ke 3V3 atau 5V ESP32!',
      category: 'servo6v',
      radius: 0.0030,
      baseColor: 0xe11d48,
      highlightHex: 0xff69b4,
      points: [
        xlOutP,
        [xlOutP[0] + 0.016, xlOutP[1] + 0.014, xlOutP[2] - 0.015],
        [-0.085, 0.67, 0.018],
        [0.048, 0.85, -0.034],
        [0.056, 1.08, -0.036],
        [SERVO_PLUG_PINS.VCC[0], SERVO_PLUG_PINS.VCC[1] - 0.024, SERVO_PLUG_PINS.VCC[2] - 0.004],
        SERVO_PLUG_PINS.VCC
      ]
    },

    // --- E. COMMON GROUND ON BREADBOARD (3 WIRES at c2; 4 WIRES at c3+ with INA219 GND) ---
    {
      id: 'gnd-xl-bb',
      minStage: 2,
      fromPin: 'XL4015 OUT−',
      toPin: 'Breadboard Common GND',
      fromPinId: 'xl-out-n',
      toPinId: 'bb-gnd-xl',
      voltage: '0V Common GND',
      description: 'Nyambung dari XL4015 OUT− ke Common GND Breadboard (disatukan dengan Servo MG996R & ESP32 GND).',
      category: 'gnd',
      radius: 0.0026,
      baseColor: 0x1e2229,
      highlightHex: 0x00d4ff,
      points: [
        xlOutN,
        [xlOutN[0] + 0.016, xlOutN[1] + 0.012, xlOutN[2] + 0.008],
        [-0.112, 0.648, 0.142],
        lift(bbXl, 0.013, 0),
        bbXl
      ]
    },
    {
      id: 'gnd-servo-bb',
      minStage: 2,
      fromPin: 'Servo Cokelat (GND)',
      toPin: 'Breadboard Common GND',
      fromPinId: 'servo-gnd',
      toPinId: 'bb-gnd-srv',
      voltage: '0V Common GND',
      description: 'Nyambung dari kabel cokelat Servo MG996R ke Common GND bersama XL4015 OUT− & ESP32. Catatan: sebaiknya langsung ke titik distribusi GND, hindari arus besar servo lewat jalur panjang breadboard.',
      category: 'gnd',
      radius: 0.0026,
      baseColor: 0x6b3e1b,
      highlightHex: 0x00d4ff,
      points: [
        SERVO_PLUG_PINS.GND,
        [SERVO_PLUG_PINS.GND[0], SERVO_PLUG_PINS.GND[1] - 0.022, SERVO_PLUG_PINS.GND[2]],
        [0.044, 1.05, -0.030],
        [0.032, 0.74, 0.015],
        [-0.034, 0.665, 0.115],
        lift(bbSrv, 0.016, -0.002),
        bbSrv
      ]
    },
    {
      id: 'gnd-esp-bb',
      minStage: 2,
      fromPin: 'ESP32 GND',
      toPin: 'Breadboard Common GND',
      fromPinId: 'esp-gnd-bb',
      toPinId: 'bb-gnd-esp',
      voltage: '0V Common GND',
      description: 'Nyambung dari pin GND ESP32 ke Common GND Breadboard supaya sinyal PWM dari ESP32 terbaca dengan benar oleh MG996R.',
      category: 'gnd',
      radius: 0.0025,
      baseColor: 0x1e2229,
      highlightHex: 0x00d4ff,
      points: [
        espGndBb,
        lift(espGndBb, 0.014, 0.002),
        [0.036, 0.652, 0.155],
        lift(bbEsp, 0.013, 0),
        bbEsp
      ]
    },
    {
      id: 'ina-gnd-bb',
      minStage: 3,
      fromPin: 'INA219 GND',
      toPin: 'Breadboard Common GND',
      fromPinId: 'ina-gnd',
      toPinId: 'bb-gnd-ina',
      voltage: '0V Common GND',
      description: 'Nyambung dari pin GND INA219 ke Common GND Breadboard (satu ground dengan Controller LOAD−, XL4015 IN−/OUT−, & ESP32) sebagai referensi ukur tegangan bus 12V.',
      category: 'gnd',
      nets: ['gnd', 'ina219'],
      radius: 0.0022,
      baseColor: 0x1e2229,
      highlightHex: 0x00d4ff,
      points: [
        inaGnd,
        lift(inaGnd, 0.011, 0.007),
        [-0.220, 0.640, 0.150],
        [-0.122, 0.641, 0.150],
        lift(bbIna, 0.013, 0),
        bbIna
      ]
    },

    // --- F. SERVO PWM SIGNAL: ESP32 GPIO18 -> Servo Orange PWM ---
    {
      id: 'pwm-esp18-servo',
      minStage: 2,
      fromPin: 'ESP32 GPIO18',
      toPin: 'Servo Oranye (PWM)',
      fromPinId: 'esp-18',
      toPinId: 'servo-pwm',
      voltage: '3.3V PWM',
      description: 'Nyambung dari pin GPIO18 ESP32 ke kabel oranye Servo MG996R untuk menggerakkan sudut panel.',
      category: 'pwm',
      radius: 0.0024,
      baseColor: 0xf97316,
      highlightHex: 0xffb300,
      points: [
        esp18S,
        lift(esp18S, 0.016, -0.006),
        [0.132, 0.74, 0.035],
        [0.072, 1.05, -0.022],
        [SERVO_PLUG_PINS.PWM[0], SERVO_PLUG_PINS.PWM[1] - 0.022, SERVO_PLUG_PINS.PWM[2]],
        SERVO_PLUG_PINS.PWM
      ]
    },

    // --- G. TINY RTC DIRECT TO ESP32 (SDA 21, SCL 22, 3.3V, GND) ---
    // Routed neatly behind the rear (-Z) edge of GOOUUU V4 so the DC6.5-16V barrel jack & silkscreen stay 100% clear!
    {
      id: 'i2c-sda-21',
      minStage: 1,
      maxStage: 6,
      fromPin: 'ESP32 GPIO21 (SDA)',
      toPin: 'Tiny RTC SDA',
      fromPinId: 'esp-21',
      toPinId: 'rtc-sda',
      voltage: '3.3V I2C',
      description: 'Nyambung dari GPIO21 ESP32 langsung ke pin SDA Tiny RTC untuk baca data jam.',
      category: 'i2c',
      radius: 0.0019,
      baseColor: 0x10b981,
      highlightHex: 0x2ecc71,
      points: [
        esp21S,
        lift(esp21S, 0.015, -0.012),
        [0.145, 0.646, 0.056],
        [0.244, 0.646, 0.058],
        [0.258, 0.644, 0.104],
        lift(rtcSda, 0.013, 0),
        rtcSda
      ]
    },
    {
      id: 'i2c-scl-22',
      minStage: 1,
      maxStage: 6,
      fromPin: 'ESP32 GPIO22 (SCL)',
      toPin: 'Tiny RTC SCL',
      fromPinId: 'esp-22',
      toPinId: 'rtc-scl',
      voltage: '3.3V I2C',
      description: 'Nyambung dari GPIO22 ESP32 langsung ke pin SCL Tiny RTC untuk jalur clock jam.',
      category: 'i2c',
      radius: 0.0019,
      baseColor: 0x0ea5e9,
      highlightHex: 0x38bdf8,
      points: [
        esp22S,
        lift(esp22S, 0.016, -0.012),
        [0.130, 0.650, 0.051],
        [0.246, 0.650, 0.053],
        [0.260, 0.646, 0.098],
        lift(rtcScl, 0.013, 0),
        rtcScl
      ]
    },
    {
      id: 'i2c-rtc-vcc',
      minStage: 1,
      maxStage: 6,
      fromPin: 'ESP32 3.3V (P21)',
      toPin: 'Tiny RTC VCC',
      fromPinId: 'esp-v33-rtc',
      toPinId: 'rtc-vcc',
      voltage: '3.3V DC',
      description: 'Nyambung dari pin 3.3V ESP32 langsung ke pin VCC Tiny RTC sebagai daya modul jam.',
      category: 'i2c',
      radius: 0.0018,
      baseColor: 0xdc2626,
      highlightHex: 0xf87171,
      points: [
        esp21V,
        lift(esp21V, 0.013, -0.014),
        [0.150, 0.642, 0.061],
        [0.242, 0.642, 0.063],
        [0.256, 0.642, 0.112],
        lift(rtcVcc, 0.012, 0),
        rtcVcc
      ]
    },
    {
      id: 'i2c-rtc-gnd',
      minStage: 1,
      maxStage: 6,
      fromPin: 'ESP32 GND (P21)',
      toPin: 'Tiny RTC GND',
      fromPinId: 'esp-gnd-rtc',
      toPinId: 'rtc-gnd',
      voltage: '0V GND',
      description: 'Nyambung dari pin GND ESP32 langsung ke pin GND Tiny RTC.',
      category: 'i2c',
      radius: 0.0018,
      baseColor: 0x1e2229,
      highlightHex: 0x64748b,
      points: [
        esp21G,
        lift(esp21G, 0.012, -0.016),
        [0.154, 0.638, 0.065],
        [0.240, 0.638, 0.067],
        [0.254, 0.640, 0.120],
        lift(rtcGnd, 0.012, 0),
        rtcGnd
      ]
    },
    // Stage c7: Tiny RTC soldered onto the brown phenolic perfboard (left-center deck), wired cleanly back to ESP32
    {
      id: 'i2c-sda-21-c7',
      minStage: 7,
      fromPin: 'ESP32 GPIO21 (SDA)',
      toPin: 'Tiny RTC SDA (PCB Solder)',
      fromPinId: 'esp-21',
      toPinId: 'rtc-sda',
      voltage: '3.3V I2C',
      description: 'Tahap c7: jalur SDA dari GPIO21 ESP32 menuju Tiny RTC yang disolder rapi di papan PCB bolong.',
      category: 'i2c',
      radius: 0.0019,
      baseColor: 0x10b981,
      highlightHex: 0x2ecc71,
      points: [
        esp21S,
        lift(esp21S, 0.015, -0.010),
        [0.032, 0.646, 0.058],
        [-0.132, 0.646, 0.062],
        [-0.132, 0.644, rtcPerfSda[2]],
        lift(rtcPerfSda, 0.012, 0),
        rtcPerfSda
      ]
    },
    {
      id: 'i2c-scl-22-c7',
      minStage: 7,
      fromPin: 'ESP32 GPIO22 (SCL)',
      toPin: 'Tiny RTC SCL (PCB Solder)',
      fromPinId: 'esp-22',
      toPinId: 'rtc-scl',
      voltage: '3.3V I2C',
      description: 'Tahap c7: jalur SCL dari GPIO22 ESP32 menuju Tiny RTC yang disolder rapi di papan PCB bolong.',
      category: 'i2c',
      radius: 0.0019,
      baseColor: 0x0ea5e9,
      highlightHex: 0x38bdf8,
      points: [
        esp22S,
        lift(esp22S, 0.016, -0.012),
        [0.028, 0.650, 0.054],
        [-0.136, 0.650, 0.058],
        [-0.136, 0.646, rtcPerfScl[2]],
        lift(rtcPerfScl, 0.012, 0),
        rtcPerfScl
      ]
    },
    {
      id: 'i2c-rtc-vcc-c7',
      minStage: 7,
      fromPin: 'ESP32 3.3V (P21)',
      toPin: 'Tiny RTC VCC (PCB Solder)',
      fromPinId: 'esp-v33-rtc',
      toPinId: 'rtc-vcc',
      voltage: '3.3V DC',
      description: 'Tahap c7: suplai 3.3V dari ESP32 menuju pin VCC Tiny RTC di papan PCB bolong.',
      category: 'i2c',
      radius: 0.0018,
      baseColor: 0xdc2626,
      highlightHex: 0xf87171,
      points: [
        esp21V,
        lift(esp21V, 0.013, -0.012),
        [0.036, 0.642, 0.062],
        [-0.128, 0.642, 0.066],
        [-0.128, 0.642, rtcPerfVcc[2]],
        lift(rtcPerfVcc, 0.012, 0),
        rtcPerfVcc
      ]
    },
    {
      id: 'i2c-rtc-gnd-c7',
      minStage: 7,
      fromPin: 'ESP32 GND (P21)',
      toPin: 'Tiny RTC GND (PCB Solder)',
      fromPinId: 'esp-gnd-rtc',
      toPinId: 'rtc-gnd',
      voltage: '0V GND',
      description: 'Tahap c7: jalur GND dari ESP32 menuju pin GND Tiny RTC di papan PCB bolong.',
      category: 'i2c',
      radius: 0.0018,
      baseColor: 0x1e2229,
      highlightHex: 0x64748b,
      points: [
        esp21G,
        lift(esp21G, 0.012, -0.014),
        [0.040, 0.638, 0.066],
        [-0.124, 0.638, 0.070],
        [-0.124, 0.640, rtcPerfGnd[2]],
        lift(rtcPerfGnd, 0.012, 0),
        rtcPerfGnd
      ]
    },

    // --- H. LDR 1 (TIMUR) & LDR 2 (BARAT) DIRECT TO ESP32 (AO, 3.3V, AND GND STRAIGHT TO ESP32!) ---
    {
      id: 'ldr1-ao-34',
      fromPin: 'ESP32 GPIO34',
      toPin: 'LDR 1 (Timur) AO',
      fromPinId: 'esp-34',
      toPinId: 'ldr1-ao',
      voltage: '0–3.3V Analog',
      description: 'Nyambung dari pin AO LDR 1 (Timur) langsung ke GPIO34 ESP32 untuk baca cahaya Timur.',
      category: 'ldr',
      radius: 0.0018,
      baseColor: 0xfacc15,
      highlightHex: 0xfef08a,
      points: [
        esp34S,
        lift(esp34S, 0.014, 0.006),
        [0.02, 0.640, 0.168],
        [-0.38, 0.637, 0.172],
        [-0.458, 0.635, 0.158],
        lift(ldr1Ao, 0.011, 0.005),
        ldr1Ao
      ]
    },
    {
      id: 'ldr1-vcc-3v3',
      fromPin: 'ESP32 3.3V (P34)',
      toPin: 'LDR 1 (Timur) VCC',
      fromPinId: 'esp-v33-ldr1',
      toPinId: 'ldr1-vcc',
      voltage: '3.3V DC',
      description: 'Nyambung dari pin 3.3V ESP32 langsung ke pin VCC LDR 1 (Timur).',
      category: 'ldr',
      radius: 0.0017,
      baseColor: 0xe11d48,
      highlightHex: 0xfb7185,
      points: [
        esp34V,
        lift(esp34V, 0.012, 0.006),
        [0.02, 0.636, 0.174],
        [-0.39, 0.634, 0.178],
        [-0.480, 0.634, 0.162],
        lift(ldr1Vcc, 0.011, 0.006),
        ldr1Vcc
      ]
    },
    {
      id: 'ldr1-gnd-esp',
      fromPin: 'ESP32 GND (P34)',
      toPin: 'LDR 1 (Timur) GND',
      fromPinId: 'esp-gnd-ldr1',
      toPinId: 'ldr1-gnd',
      voltage: '0V GND',
      description: 'Nyambung dari pin GND ESP32 langsung ke pin GND LDR 1 (Timur, bukan lewat breadboard).',
      category: 'ldr',
      radius: 0.0017,
      baseColor: 0x1e2229,
      highlightHex: 0x94a3b8,
      points: [
        esp34G,
        lift(esp34G, 0.011, 0.007),
        [0.02, 0.632, 0.182],
        [-0.40, 0.630, 0.184],
        [-0.474, 0.631, 0.168],
        lift(ldr1Gnd, 0.011, 0.006),
        ldr1Gnd
      ]
    },
    {
      id: 'ldr2-ao-35',
      fromPin: 'ESP32 GPIO35',
      toPin: 'LDR 2 (Barat) AO',
      fromPinId: 'esp-35',
      toPinId: 'ldr2-ao',
      voltage: '0–3.3V Analog',
      description: 'Nyambung dari pin AO LDR 2 (Barat) langsung ke GPIO35 ESP32 untuk baca cahaya Barat.',
      category: 'ldr',
      radius: 0.0018,
      baseColor: 0x9333ea,
      highlightHex: 0xc084fc,
      points: [
        esp35S,
        lift(esp35S, 0.015, 0.005),
        [0.02, 0.643, 0.162],
        [-0.33, 0.640, 0.164],
        lift(ldr2Ao, 0.011, 0.005),
        ldr2Ao
      ]
    },
    {
      id: 'ldr2-vcc-3v3',
      fromPin: 'ESP32 3.3V (P35)',
      toPin: 'LDR 2 (Barat) VCC',
      fromPinId: 'esp-v33-ldr2',
      toPinId: 'ldr2-vcc',
      voltage: '3.3V DC',
      description: 'Nyambung dari pin 3.3V ESP32 langsung ke pin VCC LDR 2 (Barat).',
      category: 'ldr',
      radius: 0.0017,
      baseColor: 0xdc2626,
      highlightHex: 0xf87171,
      points: [
        esp35V,
        lift(esp35V, 0.012, 0.005),
        [0.02, 0.638, 0.166],
        [-0.34, 0.636, 0.168],
        lift(ldr2Vcc, 0.011, 0.005),
        ldr2Vcc
      ]
    },
    {
      id: 'ldr2-gnd-esp',
      fromPin: 'ESP32 GND (P35)',
      toPin: 'LDR 2 (Barat) GND',
      fromPinId: 'esp-gnd-ldr2',
      toPinId: 'ldr2-gnd',
      voltage: '0V GND',
      description: 'Nyambung dari pin GND ESP32 langsung ke pin GND LDR 2 (Barat, bukan lewat breadboard).',
      category: 'ldr',
      radius: 0.0017,
      baseColor: 0x262a33,
      highlightHex: 0x94a3b8,
      points: [
        esp35G,
        lift(esp35G, 0.011, 0.006),
        [0.02, 0.633, 0.178],
        [-0.35, 0.632, 0.176],
        lift(ldr2Gnd, 0.011, 0.005),
        ldr2Gnd
      ]
    },

    // --- I. UPS 5V (QF-M6001-2 + 2x 18650 PARALLEL) POWERING ESP32 GOOUUU V4 ---
    {
      id: 'usb-ups-5v-in',
      minStage: 4,
      fromPin: 'Adaptor / Charger USB-C 5V',
      toPin: 'UPS QF-M6001-2 USB-C IN',
      fromPinId: 'usbc-host',
      toPinId: 'ups-in-usbc',
      voltage: '5V USB-C Input',
      description: 'Kabel daya USB Type-C 5V masuk ke input USB-C modul UPS QF-M6001-2 untuk mengisi 2 baterai 18650 paralel sekaligus menyuplai jalur boost 5V.',
      category: 'usb',
      radius: 0.0029,
      baseColor: 0x2a303b,
      highlightHex: 0x38bdf8,
      points: [
        [0.370, 0.025, 0.245],
        [0.362, 0.300, 0.232],
        [0.356, 0.560, 0.220],
        [0.358, 0.630, 0.190],
        [upsUsbIn[0] - 0.012, 0.640, upsUsbIn[2] + 0.014],
        [upsUsbIn[0] - 0.006, upsUsbIn[1], upsUsbIn[2]],
        upsUsbIn
      ]
    },
    {
      id: 'ups-esp-5v-direct',
      minStage: 4,
      maxStage: 4,
      fromPin: 'UPS QF-M6001-2 UPS+ (5V)',
      toPin: 'ESP32 GOOUUU V4 5V',
      fromPinId: 'ups-out-p',
      toPinId: 'esp-pwr-5v',
      voltage: '5.0V Boost DC (Langsung)',
      description: 'Tahap c4 sebelum Switch 5V dipasang: kabel merah dari pad solder UPS+ masuk langsung ke pin 5V papan ekspansi GOOUUU V4 ESP32.',
      category: 'usb',
      radius: 0.0023,
      baseColor: 0xdc2626,
      highlightHex: 0x22c55e,
      points: [
        upsOutP,
        [upsOutP[0] + 0.005, upsOutP[1] + 0.012, upsOutP[2] - 0.008],
        [0.440, 0.655, 0.072],
        [0.245, 0.656, 0.082],
        [0.215, 0.652, 0.142],
        [espPwr5v[0] + 0.012, espPwr5v[1] + 0.016, espPwr5v[2]],
        [espPwr5v[0], espPwr5v[1] + 0.013, espPwr5v[2]],
        espPwr5v
      ]
    },
    {
      id: 'ups-sw-in',
      minStage: 5,
      fromPin: 'UPS QF-M6001-2 UPS+ (5V)',
      toPin: 'Switch 5V IN (UPS+)',
      fromPinId: 'ups-out-p',
      toPinId: 'sw-ups-in',
      voltage: '5.0V Boost DC',
      description: 'Kabel merah dari pad solder UPS+ QF-M6001-2 masuk ke terminal IN saklar pengaman 5V (agar jalur 5V UPS dapat diputus sebelum flash ESP32 lewat USB laptop).',
      category: 'usb',
      radius: 0.0023,
      baseColor: 0xdc2626,
      highlightHex: 0x22c55e,
      points: [
        upsOutP,
        [upsOutP[0] + 0.005, upsOutP[1] + 0.012, upsOutP[2] - 0.008],
        [0.450, 0.655, 0.072],
        [0.395, 0.652, 0.068],
        [swUpsIn[0] + 0.008, swUpsIn[1] + 0.015, swUpsIn[2]],
        swUpsIn
      ]
    },
    {
      id: 'sw-esp-5v',
      minStage: 5,
      fromPin: 'Switch 5V OUT (5V)',
      toPin: 'ESP32 GOOUUU V4 5V',
      fromPinId: 'sw-ups-out',
      toPinId: 'esp-pwr-5v',
      voltage: '5.0V Boost DC (Tersaklar)',
      description: 'Kabel merah dari terminal OUT saklar 5V menuju pin 5V papan ekspansi GOOUUU V4 ESP32. Saat posisi OFF (O), ESP32 aman dicolok USB laptop untuk flash.',
      category: 'usb',
      radius: 0.0023,
      baseColor: 0xdc2626,
      highlightHex: 0x22c55e,
      points: [
        swUpsOut,
        [swUpsOut[0] - 0.008, swUpsOut[1] + 0.015, swUpsOut[2]],
        [0.245, 0.656, 0.076],
        [0.215, 0.652, 0.142],
        [espPwr5v[0] + 0.012, espPwr5v[1] + 0.016, espPwr5v[2]],
        [espPwr5v[0], espPwr5v[1] + 0.013, espPwr5v[2]],
        espPwr5v
      ]
    },
    {
      id: 'ups-esp-gnd',
      minStage: 4,
      fromPin: 'UPS QF-M6001-2 UPS− (GND)',
      toPin: 'ESP32 GOOUUU V4 GND',
      fromPinId: 'ups-out-n',
      toPinId: 'esp-pwr-gnd',
      voltage: '0V GND',
      description: 'Kabel hitam dari pad solder UPS− QF-M6001-2 ke pin GND header 5V/GND papan ekspansi GOOUUU V4 ESP32.',
      category: 'usb',
      radius: 0.0023,
      baseColor: 0x1e2229,
      highlightHex: 0x00d4ff,
      points: [
        upsOutN,
        [upsOutN[0] + 0.006, upsOutN[1] + 0.012, upsOutN[2] + 0.008],
        [0.420, 0.654, 0.168],
        [0.220, 0.652, 0.168],
        [espPwrGnd[0], espPwrGnd[1] + 0.013, espPwrGnd[2] + 0.004],
        espPwrGnd
      ]
    },

    // --- J. STAGE c6: UPS BATTERY % (B+ -> 2x10k -> GPIO32) & CHARGING DETECT (5V+ IN -> 2x10k -> GPIO33) ---
    {
      id: 'ups-bplus-div',
      minStage: 6,
      fromPin: 'UPS B+ (18650 3.0–4.2V)',
      toPin: 'Divider R1/R2 10kΩ (B+)',
      fromPinId: 'ups-bat-plus',
      toPinId: 'ups-div-bplus',
      voltage: '3.0–4.2V Li-Ion (In R1)',
      description: 'Kabel dari pad B+ baterai 18650 (paralel 1S2P) masuk ke kaki atas resistor R1 (10kΩ) untuk menurunkan tegangan jadi setengahnya (1.5–2.1V) sebelum ke GPIO32.',
      category: 'ups_sense',
      radius: 0.0018,
      baseColor: 0x0284c7,
      highlightHex: 0x38bdf8,
      points: [
        upsBPlus,
        [upsBPlus[0] - 0.004, upsBPlus[1] + 0.012, upsBPlus[2] + 0.014],
        [0.370, 0.648, 0.176],
        [0.310, 0.642, 0.180],
        [divBPlus[0] + 0.012, divBPlus[1] + 0.004, divBPlus[2]],
        divBPlus
      ]
    },
    {
      id: 'div-bplus-g32',
      minStage: 6,
      fromPin: 'Divider R1/R2 10kΩ (Mid B+)',
      toPin: 'ESP32 GPIO32 (S)',
      fromPinId: 'ups-div-bplus',
      toPinId: 'esp-32',
      voltage: '1.5–2.1V ADC (Aman)',
      description: 'Titik tengah antara R1 (10kΩ) dan R2 (10kΩ) menuju GPIO32 ESP32 untuk membaca % baterai pack 2×18650 secara real.',
      category: 'ups_sense',
      radius: 0.0018,
      baseColor: 0x38bdf8,
      highlightHex: 0x7dd3fc,
      points: [
        divBPlus,
        [divBPlus[0] - 0.012, divBPlus[1] + 0.006, divBPlus[2]],
        [0.165, 0.645, 0.176],
        lift(esp32S, 0.014, 0.008),
        esp32S
      ]
    },
    {
      id: 'div-bplus-gnd',
      minStage: 6,
      fromPin: 'Divider R2 10kΩ (GND B+)',
      toPin: 'ESP32 GND (P32)',
      fromPinId: 'ups-div-bplus',
      toPinId: 'esp-gnd-32',
      voltage: '0V GND (R2 10kΩ)',
      description: 'Kaki bawah resistor R2 (10kΩ) pembagi B+ langsung ke pin G (GND) persis di sebelah GPIO32 pada board ungu ESP32 (tanpa breadboard).',
      category: 'ups_sense',
      radius: 0.0016,
      baseColor: 0x262a33,
      highlightHex: 0x94a3b8,
      points: [
        divBPlus,
        [divBPlus[0] - 0.010, divBPlus[1] + 0.002, divBPlus[2] - 0.008],
        [0.165, 0.639, 0.165],
        lift(esp32G, 0.012, 0.005),
        esp32G
      ]
    },
    {
      id: 'ups-5vin-div',
      minStage: 6,
      fromPin: 'UPS Pad 5V+ (USB-C IN)',
      toPin: 'Divider R3/R4 10kΩ (5V IN)',
      fromPinId: 'ups-in-5vp',
      toPinId: 'ups-div-5vin',
      voltage: '5.0V USB-C Charger In',
      description: 'Kabel dari pad solder 5V+ (paralel input USB-C charger UPS) masuk ke kaki atas resistor R3 (10kΩ) untuk deteksi otomatis status CHARGING.',
      category: 'ups_sense',
      radius: 0.0018,
      baseColor: 0xd97706,
      highlightHex: 0xfbbf24,
      points: [
        ups5vIn,
        [ups5vIn[0] - 0.004, ups5vIn[1] + 0.014, ups5vIn[2] + 0.010],
        [0.376, 0.652, 0.145],
        [0.348, 0.646, 0.175],
        [div5vIn[0] + 0.012, div5vIn[1] + 0.004, div5vIn[2]],
        div5vIn
      ]
    },
    {
      id: 'div-5vin-g33',
      minStage: 6,
      fromPin: 'Divider R3/R4 10kΩ (Mid 5V IN)',
      toPin: 'ESP32 GPIO33 (S)',
      fromPinId: 'ups-div-5vin',
      toPinId: 'esp-33',
      voltage: '~2.5V saat Cas / 0V',
      description: 'Titik tengah antara R3 (10kΩ) dan R4 (10kΩ) menuju GPIO33 ESP32: terbaca ~2.5V (HIGH) saat kabel cas USB SCC dicolok, dan 0V (LOW) saat dicabut.',
      category: 'ups_sense',
      radius: 0.0018,
      baseColor: 0x10b981,
      highlightHex: 0x34d399,
      points: [
        div5vIn,
        [div5vIn[0] - 0.012, div5vIn[1] + 0.010, div5vIn[2] + 0.006],
        [0.180, 0.651, 0.182],
        lift(esp33S, 0.017, 0.009),
        esp33S
      ]
    },
    {
      id: 'div-5vin-gnd',
      minStage: 6,
      fromPin: 'Divider R4 10kΩ (GND 5V IN)',
      toPin: 'ESP32 GND (P33)',
      fromPinId: 'ups-div-5vin',
      toPinId: 'esp-gnd-33',
      voltage: '0V GND (R4 10kΩ)',
      description: 'Kaki bawah resistor R4 (10kΩ) pembagi 5V IN langsung ke pin G (GND) persis di sebelah GPIO33 pada board ungu ESP32 (tanpa breadboard).',
      category: 'ups_sense',
      radius: 0.0016,
      baseColor: 0x262a33,
      highlightHex: 0x94a3b8,
      points: [
        div5vIn,
        [div5vIn[0] - 0.010, div5vIn[1] + 0.004, div5vIn[2] - 0.006],
        [0.180, 0.642, 0.168],
        lift(esp33G, 0.014, 0.006),
        esp33G
      ]
    },

    // --- K. STAGE c8: INA219 #2 (0x41 PV) LOGIC/I2C & XL4015 #2 (12V -> 5.0V OFF-GRID UPS CHARGER) ---
    {
      id: 'ina2-vcc-3v3',
      minStage: 8,
      fromPin: 'ESP32 3.3V (Header 3V)',
      toPin: 'INA219 #2 (0x41) VCC',
      fromPinId: 'esp-pwr-3v',
      toPinId: 'ina2-vcc',
      voltage: '3.3V DC',
      description: 'Tahap c8: suplai chip 3.3V dari header 3V GOOUUU V4 menuju pin VCC INA219 #2 (0x41 PV).',
      category: 'pv_ina2',
      nets: ['pv_ina2', 'i2c'],
      radius: 0.0018,
      baseColor: 0xdc2626,
      highlightHex: 0xf87171,
      points: [
        espPwr3v,
        lift(espPwr3v, 0.015, 0.006),
        [0.184, 0.654, 0.162],
        [0.052, 0.652, 0.158],
        [0.018, 0.648, 0.132],
        lift(ina2Vcc, 0.012, 0.005),
        ina2Vcc
      ]
    },
    {
      id: 'ina2-gnd-esp',
      minStage: 8,
      fromPin: 'ESP32 Aux GND',
      toPin: 'INA219 #2 (0x41) GND',
      fromPinId: 'esp-aux-gnd',
      toPinId: 'ina2-gnd',
      voltage: '0V Common GND',
      description: 'Tahap c8: jalur GND INA219 #2 (0x41) menuju pin Aux GND ESP32 (sudah satu referensi Common GND dengan Aki/SCC BAT−/LOAD−).',
      category: 'pv_ina2',
      nets: ['pv_ina2', 'gnd'],
      radius: 0.0018,
      baseColor: 0x1e2229,
      highlightHex: 0x00d4ff,
      points: [
        espAuxGnd,
        lift(espAuxGnd, 0.014, -0.010),
        [0.188, 0.652, 0.068],
        [0.064, 0.650, 0.070],
        [0.022, 0.648, 0.126],
        lift(ina2Gnd, 0.012, 0.004),
        ina2Gnd
      ]
    },
    {
      id: 'ina2-scl-22',
      minStage: 8,
      fromPin: 'ESP32 GPIO22 (D22 Aux)',
      toPin: 'INA219 #2 (0x41) SCL',
      fromPinId: 'esp-aux-d22',
      toPinId: 'ina2-scl',
      voltage: '3.3V I2C (0x41)',
      description: 'Tahap c8: jalur clock I2C SCL dari GPIO22 (D22) paralel ke INA219 #2 (alamat 0x41 karena pad A0 disolder).',
      category: 'pv_ina2',
      nets: ['pv_ina2', 'i2c'],
      radius: 0.0018,
      baseColor: 0x06b6d4,
      highlightHex: 0x22d3ee,
      points: [
        espAux22,
        lift(espAux22, 0.017, -0.008),
        [0.168, 0.654, 0.062],
        [0.056, 0.652, 0.066],
        [0.029, 0.650, 0.124],
        lift(ina2Scl, 0.013, 0.004),
        ina2Scl
      ]
    },
    {
      id: 'ina2-sda-21',
      minStage: 8,
      fromPin: 'ESP32 GPIO21 (D21 Aux)',
      toPin: 'INA219 #2 (0x41) SDA',
      fromPinId: 'esp-aux-d21',
      toPinId: 'ina2-sda',
      voltage: '3.3V I2C (0x41)',
      description: 'Tahap c8: jalur data I2C SDA dari GPIO21 (D21) paralel ke INA219 #2 (alamat 0x41 dengan pad A0 disolder, bebas konflik dengan 0x40 & 0x68).',
      category: 'pv_ina2',
      nets: ['pv_ina2', 'i2c'],
      radius: 0.0018,
      baseColor: 0x10b981,
      highlightHex: 0x34d399,
      points: [
        espAux21,
        lift(espAux21, 0.016, -0.008),
        [0.174, 0.653, 0.064],
        [0.060, 0.651, 0.068],
        [0.036, 0.649, 0.124],
        lift(ina2Sda, 0.012, 0.004),
        ina2Sda
      ]
    }
  ];
}

export function buildPinAccurateWireSpecs(stage = FULL_BUILD_STAGE) {
  const s = clampBuildStage(stage);
  return buildAllStageWireSpecs().filter((w) => isStageRangeActive(s, w.minStage, w.maxStage));
}

export function resolvePinForStage(basePin, stage = FULL_BUILD_STAGE) {
  const s = clampBuildStage(stage);
  const minStage = basePin.minStage ?? 1;
  const stageVisible = s >= minStage;
  if (!stageVisible) {
    return { ...basePin, stageVisible: false, status: 'KOSONG', wireIds: [] };
  }

  let out = { ...basePin, stageVisible: true };

  // Stage c7+ perfboard relocation for Tiny RTC & Common GND solder bus
  if (s >= 7) {
    switch (basePin.id) {
      case 'rtc-sq':  out = { ...out, board: 'Tiny RTC (PCB Solder)', pos: getTinyRtcPerfPinPos(0).world }; break;
      case 'rtc-ds':  out = { ...out, board: 'Tiny RTC (PCB Solder)', pos: getTinyRtcPerfPinPos(1).world }; break;
      case 'rtc-scl': out = { ...out, board: 'Tiny RTC (PCB Solder)', pos: getTinyRtcPerfPinPos(2).world, wireIds: ['i2c-scl-22-c7'], detail: 'Tahap c7+: Tiny RTC disolder di papan PCB bolong, jalur SCL terhubung ke GPIO22 ESP32.' }; break;
      case 'rtc-sda': out = { ...out, board: 'Tiny RTC (PCB Solder)', pos: getTinyRtcPerfPinPos(3).world, wireIds: ['i2c-sda-21-c7'], detail: 'Tahap c7+: Tiny RTC disolder di papan PCB bolong, jalur SDA terhubung ke GPIO21 ESP32.' }; break;
      case 'rtc-vcc': out = { ...out, board: 'Tiny RTC (PCB Solder)', pos: getTinyRtcPerfPinPos(4).world, wireIds: ['i2c-rtc-vcc-c7'], detail: 'Tahap c7+: Tiny RTC disolder di papan PCB bolong, menerima 3.3V dari ESP32.' }; break;
      case 'rtc-gnd': out = { ...out, board: 'Tiny RTC (PCB Solder)', pos: getTinyRtcPerfPinPos(5).world, wireIds: ['i2c-rtc-gnd-c7'], detail: 'Tahap c7+: Tiny RTC disolder di papan PCB bolong, terhubung ke GND ESP32.' }; break;
      case 'rtc-bat': out = { ...out, board: 'Tiny RTC (PCB Solder)', pos: getTinyRtcPerfPinPos(6).world }; break;
      case 'esp-22':      out = { ...out, wireIds: ['i2c-scl-22-c7'], connectedTo: ['Tiny RTC SCL (PCB Solder)'] }; break;
      case 'esp-21':      out = { ...out, wireIds: ['i2c-sda-21-c7'], connectedTo: ['Tiny RTC SDA (PCB Solder)'] }; break;
      case 'esp-v33-rtc': out = { ...out, wireIds: ['i2c-rtc-vcc-c7'], connectedTo: ['Tiny RTC VCC (PCB Solder)'] }; break;
      case 'esp-gnd-rtc': out = { ...out, wireIds: ['i2c-rtc-gnd-c7'], connectedTo: ['Tiny RTC GND (PCB Solder)'] }; break;
      case 'bb-gnd-xl':
      case 'bb-gnd-srv':
      case 'bb-gnd-esp':
      case 'bb-gnd-ina':
        out = { ...out, board: 'PCB Matriks (Rel Common GND)', detail: 'Tahap c7+: disolder permanen ke rel timah Common GND di papan PCB bolong (pengganti breadboard).' };
        break;
      default:
        break;
    }
  }

  if (s >= 8) {
    return out;
  }

  // Stage c1..c7 overrides (before c8 XL4015 #2 PV Clamp & INA219 #2 PV)
  switch (basePin.id) {
    case 'watt-load-p':
      return { ...out, status: 'AKTIF', wireIds: ['pv-watt-scc-pos'], connectedTo: ['SCC PV+'], detail: 'Nyambung ke terminal PV+ Charge Controller.' };
    case 'watt-load-n':
      return { ...out, status: 'AKTIF', wireIds: ['pv-watt-scc-neg'], connectedTo: ['SCC PV−'], detail: 'Nyambung ke terminal PV− Charge Controller.' };
    case 'scc-pv-p':
      return { ...out, status: 'AKTIF', wireIds: ['pv-watt-scc-pos'], connectedTo: ['Watt Meter LOAD+'], detail: 'Nyambung dari LOAD+ Watt Meter.' };
    case 'scc-pv-n':
      return { ...out, status: 'AKTIF', wireIds: ['pv-watt-scc-neg'], connectedTo: ['Watt Meter LOAD−'], detail: 'Nyambung dari LOAD− Watt Meter.' };
    case 'esp-pwr-3v':
      return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (dipakai INA219 #2 0x41 di Tahap c8)'], detail: 'Pin 3.3V cadangan pada header power GOOUUU V4.' };
    case 'ups-in-5vp':
      if (s < 6) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Paralel dengan USB-C 5V IN (dipakai di Tahap c6)'], detail: 'Pad solder alternatif input 5V+ (paralel dengan port USB Type-C di sisi kiri PCB QF-M6001-2; disambung ke divider 10kΩ → GPIO33 di Tahap c6).' };
      }
      return out;
    case 'esp-aux-d22':
      if (s < 3) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (INA219 belum dipasang · Tahap c3)'], detail: 'Header ekspansi I2C/3.3V untuk modul INA219 pada Tahap c3.' };
      }
      return { ...out, status: 'AKTIF', wireIds: ['ina-scl-22'], connectedTo: ['INA219 SCL'], detail: 'Pin aux D22 (terhubung ke GPIO22) nyambung ke pin SCL INA219 (bus I2C).' };
    case 'esp-aux-d21':
      if (s < 3) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (INA219 belum dipasang · Tahap c3)'], detail: 'Header ekspansi I2C/3.3V untuk modul INA219 pada Tahap c3.' };
      }
      return { ...out, status: 'AKTIF', wireIds: ['ina-sda-21'], connectedTo: ['INA219 SDA'], detail: 'Pin aux D21 (terhubung ke GPIO21) nyambung ke pin SDA INA219 (alamat 0x40).' };
    case 'esp-aux-vcc':
      if (s < 3) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (INA219 belum dipasang · Tahap c3)'], detail: 'Header ekspansi I2C/3.3V untuk modul INA219 pada Tahap c3.' };
      }
      return out;
    case 'esp-aux-gnd':
      if (s < 3) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (INA219 belum dipasang · Tahap c3)'], detail: 'Pin aux GND cadangan pada header belakang GOOUUU V4 (INA219 dipasang di Tahap c3).' };
      }
      return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (INA219 #1 GND terhubung ke Common GND; dipakai INA219 #2 di c8)'], detail: 'Pin aux GND cadangan pada header belakang GOOUUU V4.' };
    default:
      break;
  }

  if (s >= 6) {
    return out;
  }

  switch (basePin.id) {
    case 'esp-gnd-bb':
      if (s < 2) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Belum terhubung (Tahap c2: Common GND)'], detail: 'Akan disambung ke Breadboard Common GND pada Tahap c2 bersama XL4015 OUT− dan Servo MG996R.' };
      }
      if (s < 3) {
        return { ...out, status: 'AKTIF', wireIds: ['gnd-esp-bb', 'gnd-xl-bb', 'gnd-servo-bb'], connectedTo: ['Breadboard Common GND'], detail: 'Nyambung ke Common GND Breadboard bersama XL4015 OUT− & kabel cokelat Servo MG996R (3 kabel).' };
      }
      return out;
    case 'esp-18':
      if (s < 2) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Belum terhubung (Tahap c2: Servo MG996R)'], detail: 'Akan disambung ke kabel oranye PWM Servo MG996R pada Tahap c2 setelah output XL4015 diset 6 V.' };
      }
      return out;
    case 'esp-usb':
      if (s < 4) {
        return { ...out, status: 'AKTIF', wireIds: [], connectedTo: ['USB Laptop / Charger 5V (Daya uji sebelum UPS)'], detail: 'Tahap sebelum UPS 5V: hubungkan ESP32 ke laptop/charger lewat USB setelah XL4015 6 V terverifikasi multimeter.' };
      }
      if (s === 4) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (daya utama langsung dari UPS QF-M6001-2 → header 5V/GND)'], detail: 'Tahap c4 (UPS terpasang langsung ke pin 5V): lepas jumper UPS+ → pin 5V terlebih dahulu sebelum mencolok kabel Micro-USB laptop.' };
      }
      return out;
    case 'esp-goouuu-usbc':
      if (s < 4) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (uji daya via Micro-USB · UPS QF-M6001-2 dipasang di Tahap c4)'], detail: 'Port USB5V Type-C GOOUUU V4 belum dipakai; selama Tahap c1–c3 ESP32 disuplai lewat port Micro-USB.' };
      }
      return out;
    case 'esp-pwr-5v':
      if (s < 4) {
        return { ...out, pinName: 'Pin 5V (Kosong)', status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (ESP32 pakai USB · UPS di Tahap c4)'], detail: 'Pin 5V dibiarkan kosong saat ESP32 disuplai USB (jangan sambung 6 V XL4015 ke sini!).' };
      }
      if (s === 4) {
        return { ...out, pinName: 'Pin 5V (dari UPS+)', status: 'AKTIF', wireIds: ['ups-esp-5v-direct'], connectedTo: ['UPS QF-M6001-2 UPS+ (5V)'], detail: 'Menerima suplai 5V langsung dari pad UPS+ QF-M6001-2 (lepas jumper ini sebelum mencolok USB laptop).' };
      }
      return out;
    case 'esp-pwr-gnd':
      if (s < 4) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (UPS di Tahap c4)'], detail: 'Akan menerima jalur balik GND dari UPS QF-M6001-2 pada Tahap c4.' };
      }
      return out;
    case 'ups-out-p':
      if (s === 4) {
        return { ...out, status: 'AKTIF', wireIds: ['ups-esp-5v-direct'], connectedTo: ['ESP32 GOOUUU V4 5V'], detail: 'Pad output positif UPS+ terhubung langsung ke pin 5V ESP32 GOOUUU V4.' };
      }
      return out;
    case 'ups-bat-1':
    case 'ups-bat-2':
      if (s === 4) {
        return { ...out, status: 'AKTIF', wireIds: ['ups-esp-5v-direct', 'ups-esp-gnd'] };
      }
      return out;
    case 'bb-gnd-xl':
    case 'bb-gnd-srv':
    case 'bb-gnd-esp':
      if (s < 2) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (Common GND di Tahap c2)'], detail: 'Slot rail Common GND Breadboard akan dipakai pada Tahap c2 (XL4015 OUT−, Servo Cokelat, ESP32 GND).' };
      }
      return out;
    case 'bb-gnd-ina':
      if (s < 3) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (INA219 belum dipasang · Tahap c3)'], detail: 'Slot Common GND ke-4 untuk INA219 GND pada Tahap c3.' };
      }
      return out;
    case 'xl-in-p':
      if (s < 3) {
        return { ...out, status: 'AKTIF', wireIds: ['scc-xl-load-pos'], connectedTo: ['SCC LOAD+ (12V)'], detail: 'Tahap sebelum INA219: menerima 12V langsung dari terminal LOAD+ Solar Charge Controller.' };
      }
      return out;
    case 'xl-out-n':
      if (s < 3) {
        return { ...out, detail: 'Nyambung ke Common GND Breadboard (satu jalur 3 kabel dengan Servo MG996R & ESP32 GND).' };
      }
      return out;
    case 'scc-load-p':
      if (s < 2) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (XL4015 dipasang di Tahap c2)'], detail: 'Terminal 12V LOAD+ SCC akan menuju XL4015 IN+ pada Tahap c2.' };
      }
      if (s < 3) {
        return { ...out, status: 'AKTIF', wireIds: ['scc-xl-load-pos'], connectedTo: ['XL4015 IN+ (Langsung)'], detail: 'Tahap sebelum INA219: menyuplai 12V langsung dari LOAD+ SCC ke XL4015 IN+.' };
      }
      return out;
    case 'scc-load-n':
      if (s < 2) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Kosong (XL4015 dipasang di Tahap c2)'], detail: 'Terminal LOAD− SCC akan menuju XL4015 IN− pada Tahap c2.' };
      }
      return out;
    case 'servo-pwm':
    case 'servo-vcc':
    case 'servo-gnd':
      if (s < 2) {
        return { ...out, status: 'KOSONG', wireIds: [], connectedTo: ['Belum disambung (ukur XL4015 = 6 V dulu di Tahap c2)'], detail: 'Jangan sambungkan kabel servo sebelum output XL4015 diukur dan diatur tepat 6 V!' };
      }
      return out;
    default:
      return out;
  }
}

/**
 * Master registry of EVERY clickable physical pin & screw terminal on the entire rig!
 * Clicking any pin in 3D highlights its exact wires & destination pin(s) and explains what it does.
 */
export function buildClickablePinRegistry(stage = FULL_BUILD_STAGE) {
  const pins = [
    // --- GOOUUU ESP32-S V4 Active Pins ---
    {
      id: 'esp-34', board: 'ESP32', pinName: 'GPIO34',
      pos: getGoouuuPinPos('front', 4, 'S').world, color: '#facc15', status: 'AKTIF',
      voltage: '0–3.3V Analog', wireIds: ['ldr1-ao-34'],
      connectedTo: ['LDR 1 (Timur) AO'],
      detail: 'Nyambung ke pin AO LDR 1 (Timur) untuk membaca cahaya Timur.'
    },
    {
      id: 'esp-v33-ldr1', board: 'ESP32', pinName: '3.3V (P34)',
      pos: getGoouuuPinPos('front', 4, 'V').world, color: '#ef4444', status: 'AKTIF',
      voltage: '3.3V DC', wireIds: ['ldr1-vcc-3v3'],
      connectedTo: ['LDR 1 (Timur) VCC'],
      detail: 'Nyambung ke pin VCC LDR 1 (Timur) sebagai daya 3.3V.'
    },
    {
      id: 'esp-gnd-ldr1', board: 'ESP32', pinName: 'GND (P34)',
      pos: getGoouuuPinPos('front', 4, 'G').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V GND', wireIds: ['ldr1-gnd-esp'],
      connectedTo: ['LDR 1 (Timur) GND'],
      detail: 'Nyambung langsung ke pin GND LDR 1 (Timur).'
    },
    {
      id: 'esp-35', board: 'ESP32', pinName: 'GPIO35',
      pos: getGoouuuPinPos('front', 5, 'S').world, color: '#a855f7', status: 'AKTIF',
      voltage: '0–3.3V Analog', wireIds: ['ldr2-ao-35'],
      connectedTo: ['LDR 2 (Barat) AO'],
      detail: 'Nyambung ke pin AO LDR 2 (Barat) untuk membaca cahaya Barat.'
    },
    {
      id: 'esp-v33-ldr2', board: 'ESP32', pinName: '3.3V (P35)',
      pos: getGoouuuPinPos('front', 5, 'V').world, color: '#ef4444', status: 'AKTIF',
      voltage: '3.3V DC', wireIds: ['ldr2-vcc-3v3'],
      connectedTo: ['LDR 2 (Barat) VCC'],
      detail: 'Nyambung ke pin VCC LDR 2 (Barat) sebagai daya 3.3V.'
    },
    {
      id: 'esp-gnd-ldr2', board: 'ESP32', pinName: 'GND (P35)',
      pos: getGoouuuPinPos('front', 5, 'G').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V GND', wireIds: ['ldr2-gnd-esp'],
      connectedTo: ['LDR 2 (Barat) GND'],
      detail: 'Nyambung langsung ke pin GND LDR 2 (Barat).'
    },
    {
      id: 'esp-32', board: 'ESP32', pinName: 'GPIO32 (UPS B+ ÷2)', minStage: 6,
      pos: getGoouuuPinPos('front', 6, 'S').world, color: '#38bdf8', status: 'AKTIF',
      voltage: '1.5–2.1V Analog (÷2)', wireIds: ['div-bplus-g32'],
      connectedTo: ['Divider R1/R2 10kΩ (dari UPS B+)'],
      detail: 'Membaca tegangan setengah dari pack 2×18650 (3.0–4.2V → 1.5–2.1V) lewat 2× resistor 10kΩ untuk % baterai UPS real.'
    },
    {
      id: 'esp-gnd-32', board: 'ESP32', pinName: 'GND (P32 · R2 10kΩ)', minStage: 6,
      pos: getGoouuuPinPos('front', 6, 'G').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V GND', wireIds: ['div-bplus-gnd'],
      connectedTo: ['Kaki bawah R2 10kΩ (Divider B+)'],
      detail: 'Pin GND tepat di sebelah GPIO32 — menjadi referensi kaki bawah resistor R2 (10kΩ) tanpa butuh breadboard.'
    },
    {
      id: 'esp-33', board: 'ESP32', pinName: 'GPIO33 (UPS 5V IN ÷2)', minStage: 6,
      pos: getGoouuuPinPos('front', 7, 'S').world, color: '#10b981', status: 'AKTIF',
      voltage: '~2.5V Cas / 0V', wireIds: ['div-5vin-g33'],
      connectedTo: ['Divider R3/R4 10kΩ (dari UPS 5V+ IN)'],
      detail: 'Mendeteksi kabel cas USB-C 5V masuk ke UPS (~2.5V saat sedang cas, 0V saat tidak dicas) lewat 2× resistor 10kΩ.'
    },
    {
      id: 'esp-gnd-33', board: 'ESP32', pinName: 'GND (P33 · R4 10kΩ)', minStage: 6,
      pos: getGoouuuPinPos('front', 7, 'G').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V GND', wireIds: ['div-5vin-gnd'],
      connectedTo: ['Kaki bawah R4 10kΩ (Divider 5V IN)'],
      detail: 'Pin GND tepat di sebelah GPIO33 — menjadi referensi kaki bawah resistor R4 (10kΩ) tanpa butuh breadboard.'
    },
    {
      id: 'esp-gnd-bb', board: 'ESP32', pinName: 'GND (Common)',
      pos: getGoouuuPinPos('front', 0, 'G').world, color: '#00d4ff', status: 'AKTIF',
      voltage: '0V Common GND', wireIds: ['gnd-esp-bb', 'gnd-xl-bb', 'gnd-servo-bb', 'ina-gnd-bb'],
      connectedTo: ['Breadboard Common GND'],
      detail: 'Nyambung ke Common GND Breadboard bersama XL4015 OUT−, Servo MG996R, & INA219 GND.'
    },
    {
      id: 'esp-aux-d22', board: 'GOOUUU V4 (Aux)', pinName: 'D22 (GPIO22 SCL)',
      pos: getGoouuuAuxPinPos('D22').world, color: '#06b6d4', status: 'AKTIF',
      voltage: '3.3V I2C', wireIds: ['ina-scl-22', 'ina2-scl-22'],
      connectedTo: ['INA219 #1 (0x40) SCL', 'INA219 #2 (0x41) SCL'],
      detail: 'Pin aux D22 (GPIO22) berbagi bus I2C SCL ke INA219 #1 (0x40 Load) dan INA219 #2 (0x41 PV).'
    },
    {
      id: 'esp-aux-d21', board: 'GOOUUU V4 (Aux)', pinName: 'D21 (GPIO21 SDA)',
      pos: getGoouuuAuxPinPos('D21').world, color: '#10b981', status: 'AKTIF',
      voltage: '3.3V I2C', wireIds: ['ina-sda-21', 'ina2-sda-21'],
      connectedTo: ['INA219 #1 (0x40) SDA', 'INA219 #2 (0x41) SDA'],
      detail: 'Pin aux D21 (GPIO21) berbagi bus I2C SDA ke INA219 #1 (0x40 Load) dan INA219 #2 (0x41 PV).'
    },
    {
      id: 'esp-aux-vcc', board: 'GOOUUU V4 (Aux)', pinName: 'VCC (3.3V JUMP)',
      pos: getGoouuuAuxPinPos('VCC').world, color: '#ef4444', status: 'AKTIF',
      voltage: '3.3V DC', wireIds: ['ina-vcc-3v3'],
      connectedTo: ['INA219 #1 (0x40) VCC'],
      detail: 'Pin aux VCC (3.3V sesuai posisi JUMP kuning) nyambung ke pin VCC INA219 #1.'
    },
    {
      id: 'esp-aux-gnd', board: 'GOOUUU V4 (Aux)', pinName: 'GND (Aux)',
      pos: getGoouuuAuxPinPos('GND').world, color: '#00d4ff', status: 'AKTIF',
      voltage: '0V Common GND', wireIds: ['ina2-gnd-esp'],
      connectedTo: ['INA219 #2 (0x41 PV) GND'],
      detail: 'Tahap c8: pin aux GND menyambungkan referensi GND INA219 #2 (0x41 PV) ke Common GND sistem.'
    },
    {
      id: 'esp-22', board: 'ESP32', pinName: 'GPIO22 (SCL)',
      pos: getGoouuuPinPos('rear', 2, 'S').world, color: '#38bdf8', status: 'AKTIF',
      voltage: '3.3V I2C', wireIds: ['i2c-scl-22'],
      connectedTo: ['Tiny RTC SCL'],
      detail: 'Nyambung ke pin SCL Tiny RTC.'
    },
    {
      id: 'esp-21', board: 'ESP32', pinName: 'GPIO21 (SDA)',
      pos: getGoouuuPinPos('rear', 5, 'S').world, color: '#2ecc71', status: 'AKTIF',
      voltage: '3.3V I2C', wireIds: ['i2c-sda-21'],
      connectedTo: ['Tiny RTC SDA'],
      detail: 'Nyambung ke pin SDA Tiny RTC.'
    },
    {
      id: 'esp-v33-rtc', board: 'ESP32', pinName: '3.3V (P21)',
      pos: getGoouuuPinPos('rear', 5, 'V').world, color: '#ef4444', status: 'AKTIF',
      voltage: '3.3V DC', wireIds: ['i2c-rtc-vcc'],
      connectedTo: ['Tiny RTC VCC'],
      detail: 'Nyambung ke pin VCC Tiny RTC.'
    },
    {
      id: 'esp-gnd-rtc', board: 'ESP32', pinName: 'GND (P21)',
      pos: getGoouuuPinPos('rear', 5, 'G').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V GND', wireIds: ['i2c-rtc-gnd'],
      connectedTo: ['Tiny RTC GND'],
      detail: 'Nyambung langsung ke pin GND Tiny RTC.'
    },
    {
      id: 'esp-18', board: 'ESP32', pinName: 'GPIO18 (PWM)',
      pos: getGoouuuPinPos('rear', 8, 'S').world, color: '#ff9f0a', status: 'AKTIF',
      voltage: '3.3V PWM', wireIds: ['pwm-esp18-servo'],
      connectedTo: ['Servo Oranye (PWM)'],
      detail: 'Nyambung ke kabel oranye Servo MG996R untuk atur gerak panel.'
    },
    {
      id: 'esp-usb', board: 'ESP32S NodeMCU', pinName: 'Port Micro-USB (Data + 5V)',
      pos: [BOARD_ORIGINS.esp.x + 0.030, BOARD_ORIGINS.esp.y + 0.0175, BOARD_ORIGINS.esp.z - 0.0006],
      color: '#94a3b8', status: 'KOSONG', voltage: '5V USB + Serial', wireIds: [],
      connectedTo: ['Kosong (daya utama dari UPS QF-M6001-2 → Switch 5V → header 5V/GND)'],
      detail: 'Port Micro-USB ESP32S (CP2102) dipakai untuk flash/serial laptop. Matikan Switch 5V UPS ke posisi OFF (O) sebelum mencolok USB laptop.'
    },
    {
      id: 'esp-dc-jack', board: 'GOOUUU V4', pinName: 'Port DC6.5-16V (Barrel Jack)',
      pos: [BOARD_ORIGINS.esp.x + 0.068, BOARD_ORIGINS.esp.y + 0.009, BOARD_ORIGINS.esp.z - 0.034],
      color: '#f59e0b', status: 'KOSONG', voltage: '6.5–16V DC In', wireIds: [],
      connectedTo: ['Opsional · Adaptor DC 6.5–16V (5.5×2.1mm)'],
      detail: 'Input daya DC barrel jack 6.5–16V di pojok belakang kanan GOOUUU V4 (diturunkan ke 5V oleh IC 1117 5.0 & 2 kapasitor CS 47 35V).'
    },
    {
      id: 'esp-goouuu-microusb', board: 'GOOUUU V4', pinName: 'Port Micro-USB (5V Power)',
      pos: [BOARD_ORIGINS.esp.x + 0.068, BOARD_ORIGINS.esp.y + 0.0055, BOARD_ORIGINS.esp.z - 0.011],
      color: '#94a3b8', status: 'KOSONG', voltage: '5V DC In', wireIds: [],
      connectedTo: ['Opsional · Power USB 5V'],
      detail: 'Port Micro-USB di sisi tengah kanan papan ekspansi GOOUUU V4 untuk suplai daya 5V (khusus power, bukan data Serial).'
    },
    {
      id: 'esp-goouuu-usbc', board: 'GOOUUU V4', pinName: 'Port USB5V (Type-C)',
      pos: [BOARD_ORIGINS.esp.x + 0.067, BOARD_ORIGINS.esp.y + 0.0055, BOARD_ORIGINS.esp.z + 0.022],
      color: '#94a3b8', status: 'KOSONG', voltage: '5V USB-C In', wireIds: [],
      connectedTo: ['Kosong (ESP32 kini disuplai lewat UPS QF-M6001-2 → header 5V/GND)'],
      detail: 'Port USB5V Type-C GOOUUU V4 bebas karena daya 5V utama sekarang disuplai tanpa putus dari modul UPS QF-M6001-2 (2×18650).'
    },
    {
      id: 'esp-pwr-5v', board: 'GOOUUU V4 (Power)', pinName: 'Pin 5V (via Switch)',
      pos: getGoouuuPwrPinPos('5V').world, color: '#ef4444', status: 'AKTIF',
      voltage: '5.0V DC (UPS)', wireIds: ['sw-esp-5v'],
      connectedTo: ['Switch 5V OUT (dari UPS+)'],
      detail: 'Menerima suplai 5V dari UPS QF-M6001-2 melalui saklar pemutus ON/OFF (Switch OUT) untuk menyalakan ESP32; lepas/matikan Switch sebelum flash USB.'
    },
    {
      id: 'esp-pwr-3v', board: 'GOOUUU V4 (Power)', pinName: 'Pin 3V (3.3V Out)',
      pos: getGoouuuPwrPinPos('3V').world, color: '#ef4444', status: 'AKTIF',
      voltage: '3.3V DC', wireIds: ['ina2-vcc-3v3'],
      connectedTo: ['INA219 #2 (0x41 PV) VCC'],
      detail: 'Tahap c8: pin header 3.3V GOOUUU V4 menyuplai chip INA219 #2 (0x41 PV) secara bersih.'
    },
    {
      id: 'esp-pwr-gnd', board: 'GOOUUU V4 (Power)', pinName: 'Pin GND (dari UPS−)',
      pos: getGoouuuPwrPinPos('GND').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V GND', wireIds: ['ups-esp-gnd'],
      connectedTo: ['UPS QF-M6001-2 UPS− (GND)'],
      detail: 'Jalur balik ground 5V dari pad output UPS− QF-M6001-2 ke header GND GOOUUU V4.'
    },
    {
      id: 'sw-ups-in', board: 'Switch 5V (KCD11)', pinName: 'Terminal IN (dari UPS+)', minStage: 5,
      pos: getUpsSwitchPinPos('IN').world, color: '#ef4444', status: 'AKTIF',
      voltage: '5.0V DC In', wireIds: ['ups-sw-in'],
      connectedTo: ['UPS QF-M6001-2 UPS+ (5V)'],
      detail: 'Terminal masuk saklar pemutus 5V yang menerima tegangan dari pad solder UPS+.'
    },
    {
      id: 'sw-ups-out', board: 'Switch 5V (KCD11)', pinName: 'Terminal OUT (ke ESP32 5V)', minStage: 5,
      pos: getUpsSwitchPinPos('OUT').world, color: '#22c55e', status: 'AKTIF',
      voltage: '5.0V DC Out', wireIds: ['sw-esp-5v'],
      connectedTo: ['ESP32 GOOUUU V4 5V'],
      detail: 'Terminal keluar saklar pemutus 5V menuju pin 5V GOOUUU V4 (posisi OFF memutus rel 5V UPS agar aman flash via USB).'
    },

    // --- UPS QF-M6001-2 (5V Boost UPS + 2x 18650 Parallel Battery Holder) ---
    {
      id: 'ups-in-usbc', board: 'UPS QF-M6001-2', pinName: 'Port USB-C 5V IN', minStage: 4,
      pos: getUpsPadPos('USBC_IN').world, color: '#38bdf8', status: 'AKTIF',
      voltage: '5V USB-C Input', wireIds: ['usb-ups-5v-in'],
      connectedTo: ['Adaptor / Charger USB-C 5V'],
      detail: 'Input USB Type-C 5V pada modul UPS QF-M6001-2 untuk mengisi 2 baterai 18650 paralel (4.2V) sekaligus menyuplai konverter boost 5V (tetap dipakai di c4–c8).'
    },
    {
      id: 'ups-in-5vp', board: 'UPS QF-M6001-2', pinName: 'Pad Solder 5V+ (USB-C IN)', minStage: 4,
      pos: getUpsPadPos('5V+').world, color: '#d97706', status: 'AKTIF',
      voltage: '5.0V USB-C Charger In', wireIds: ['ups-5vin-div'],
      connectedTo: ['Divider R3/R4 10kΩ → ESP32 GPIO33'],
      detail: 'Pad input 5V+ (paralel USB-C charger): disambung ke divider 2×10kΩ → GPIO33 agar ESP32 tahu otomatis kapan UPS sedang dicas.'
    },
    {
      id: 'ups-bat-plus', board: 'UPS QF-M6001-2', pinName: 'Pad B+ (Pack 2×18650)', minStage: 6,
      pos: getUpsPadPos('B+').world, color: '#0284c7', status: 'AKTIF',
      voltage: '3.0–4.2V Li-Ion (1S2P)', wireIds: ['ups-bplus-div'],
      connectedTo: ['Divider R1/R2 10kΩ → ESP32 GPIO32'],
      detail: 'Kutub positif B+ gabungan 2 baterai 18650 paralel: masuk ke divider 2×10kΩ (turun jadi 1.5–2.1V) → GPIO32 untuk baca % baterai real.'
    },
    {
      id: 'ups-div-bplus', board: 'Divider 10kΩ #1 (B+)', pinName: 'R1 + R2 (2× 10kΩ Inline)', minStage: 6,
      pos: getUpsDividerPos('BPLUS').world, color: '#38bdf8', status: 'AKTIF',
      voltage: '4.2V → 2.1V (÷2 · 5kΩ)', wireIds: ['ups-bplus-div', 'div-bplus-g32', 'div-bplus-gnd'],
      connectedTo: ['UPS B+', 'ESP32 GPIO32', 'ESP32 GND (P32)'],
      detail: 'Pembagi tegangan 1:1 inline (2× resistor 10kΩ Cokelat-Hitam-Oranye-Emas): membagi 3.0–4.2V menjadi 1.5–2.1V aman untuk ADC ESP32.'
    },
    {
      id: 'ups-div-5vin', board: 'Divider 10kΩ #2 (5V IN)', pinName: 'R3 + R4 (2× 10kΩ Inline)', minStage: 6,
      pos: getUpsDividerPos('5VIN').world, color: '#10b981', status: 'AKTIF',
      voltage: '5.0V → 2.5V (÷2 · Cas)', wireIds: ['ups-5vin-div', 'div-5vin-g33', 'div-5vin-gnd'],
      connectedTo: ['UPS 5V+ IN', 'ESP32 GPIO33', 'ESP32 GND (P33)'],
      detail: 'Pembagi tegangan 1:1 inline (2× resistor 10kΩ Cokelat-Hitam-Oranye-Emas): membagi 5.0V charger USB-C menjadi ~2.5V aman untuk deteksi CHARGING di GPIO33.'
    },
    {
      id: 'ups-in-5vn', board: 'UPS QF-M6001-2', pinName: 'Pad Solder 5V− (Opsional)', minStage: 4,
      pos: getUpsPadPos('5V-').world, color: '#94a3b8', status: 'KOSONG',
      voltage: 'Paralel USB-C GND', wireIds: [],
      connectedTo: ['Paralel dengan USB-C GND'],
      detail: 'Pad solder negatif input 5V− di pojok kiri bawah PCB QF-M6001-2 (cadangan paralel port USB-C).'
    },
    {
      id: 'ups-out-p', board: 'UPS QF-M6001-2', pinName: 'UPS+ (Output 5V)', minStage: 4,
      pos: getUpsPadPos('UPS+').world, color: '#22c55e', status: 'AKTIF',
      voltage: '5.0V Boost DC', wireIds: ['ups-sw-in'],
      connectedTo: ['Switch 5V IN (UPS+)'],
      detail: 'Pad solder output positif UPS+ menuju terminal IN Switch 5V sebelum masuk ke pin 5V ESP32 GOOUUU V4.'
    },
    {
      id: 'ups-out-n', board: 'UPS QF-M6001-2', pinName: 'UPS− (Output GND)', minStage: 4,
      pos: getUpsPadPos('UPS-').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V GND', wireIds: ['ups-esp-gnd'],
      connectedTo: ['ESP32 GOOUUU V4 GND'],
      detail: 'Pad solder output negatif UPS− (terhubung melalui proteksi baterai U2/U3) ke GND GOOUUU V4.'
    },
    {
      id: 'ups-bat-1', board: 'UPS QF-M6001-2', pinName: 'Baterai 18650 #1 (Belakang)', minStage: 4,
      pos: getUpsPadPos('BAT1').world, color: '#0ea5e9', status: 'AKTIF',
      voltage: '3.7–4.2V Li-Ion (Paralel)', wireIds: ['ups-sw-in', 'sw-esp-5v', 'ups-esp-gnd'],
      connectedTo: ['Bus Paralel Baterai + / −'],
      detail: 'Sel Li-Ion 18650 #1 terpasang paralel pada holder bawah PCB QF-M6001-2 (proteksi overcharge/overdischarge/short).'
    },
    {
      id: 'ups-bat-2', board: 'UPS QF-M6001-2', pinName: 'Baterai 18650 #2 (Depan)', minStage: 4,
      pos: getUpsPadPos('BAT2').world, color: '#0ea5e9', status: 'AKTIF',
      voltage: '3.7–4.2V Li-Ion (Paralel)', wireIds: ['ups-sw-in', 'sw-esp-5v', 'ups-esp-gnd'],
      connectedTo: ['Bus Paralel Baterai + / −'],
      detail: 'Sel Li-Ion 18650 #2 terpasang paralel dengan sel #1 untuk backup daya ESP32 hingga 20W max.'
    },

    // --- Breadboard Common Ground (4 SLOTS: XL4015 OUT−, Servo MG996R, ESP32, INA219) ---
    {
      id: 'bb-gnd-xl', board: 'Breadboard Common GND', pinName: 'Slot 1 (XL4015)',
      pos: getBreadboardGndPinPos(0).world, color: '#00d4ff', status: 'AKTIF',
      voltage: '0V Common GND', wireIds: ['gnd-xl-bb'],
      connectedTo: ['XL4015 OUT−'],
      detail: 'Nyambung ke XL4015 OUT− (Common GND bersama Servo & ESP32).'
    },
    {
      id: 'bb-gnd-srv', board: 'Breadboard Common GND', pinName: 'Slot 2 (Servo)',
      pos: getBreadboardGndPinPos(1).world, color: '#00d4ff', status: 'AKTIF',
      voltage: '0V Common GND', wireIds: ['gnd-servo-bb'],
      connectedTo: ['Servo Cokelat (GND)'],
      detail: 'Nyambung ke kabel cokelat Servo MG996R (Common GND; sebaiknya langsung ke titik distribusi GND agar arus besar servo tidak lewat jalur panjang breadboard).'
    },
    {
      id: 'bb-gnd-esp', board: 'Breadboard Common GND', pinName: 'Slot 3 (ESP32)',
      pos: getBreadboardGndPinPos(2).world, color: '#00d4ff', status: 'AKTIF',
      voltage: '0V Common GND', wireIds: ['gnd-esp-bb'],
      connectedTo: ['ESP32 GND'],
      detail: 'Nyambung ke GND ESP32 (Common GND supaya sinyal PWM terbaca benar oleh MG996R).'
    },
    {
      id: 'bb-gnd-ina', board: 'Breadboard Common GND', pinName: 'Slot 4 (INA219)',
      pos: getBreadboardGndPinPos(3).world, color: '#00d4ff', status: 'AKTIF',
      voltage: '0V Common GND', wireIds: ['ina-gnd-bb'],
      connectedTo: ['INA219 GND'],
      detail: 'Nyambung ke GND INA219 (Common GND bersama Controller LOAD−, XL4015 OUT−, & ESP32).'
    },

    // --- INA219 High-Side Current/Voltage Sensor (Screw Terminals + 6-Pin Header) ---
    {
      id: 'ina-vin-p-term', board: 'INA219', pinName: 'VIN+ (Sekrup 12V In)', minStage: 3,
      pos: getIna219ScrewPos('VIN+').world, color: '#ff5722', status: 'AKTIF',
      voltage: '12V DC (SCC LOAD+)', wireIds: ['scc-ina-load-pos'],
      connectedTo: ['SCC LOAD+ (12V)'],
      detail: 'Terminal sekrup sisi tinggi VIN+ menerima 12V dari terminal LOAD+ Solar Charge Controller menuju resistor shunt R100 (0.1Ω).'
    },
    {
      id: 'ina-vin-n-term', board: 'INA219 #1 (0x40)', pinName: 'VIN− (Sekrup 12V Out)', minStage: 3,
      pos: getIna219ScrewPos('VIN-').world, color: '#fb923c', status: 'AKTIF',
      voltage: '12.6V DC (Shunt Out)', wireIds: ['ina-xl-in-pos'],
      connectedTo: ['XL4015 #1 IN+ (6.5V Servo)'],
      detail: 'Terminal sekrup VIN− keluar dari sisi hilir resistor shunt R100 langsung menuju input IN+ XL4015 #1 (Servo 12.6V→6.5V).'
    },
    {
      id: 'ina-vcc', board: 'INA219 #1 (0x40)', pinName: 'VCC (3.3V)', minStage: 3,
      pos: getIna219PinPos(0).world, color: '#ef4444', status: 'AKTIF',
      voltage: '3.3V DC', wireIds: ['ina-vcc-3v3'],
      connectedTo: ['ESP32 3.3V (Aux)'],
      detail: 'Suplai chip INA219 #1 3.3V dari ESP32 (chip mendukung 3–5.5V, terpisah dari tegangan bus 12V pada VIN+/VIN−).'
    },
    {
      id: 'ina-gnd', board: 'INA219 #1 (0x40)', pinName: 'GND', minStage: 3,
      pos: getIna219PinPos(1).world, color: '#00d4ff', status: 'AKTIF',
      voltage: '0V Common GND', wireIds: ['ina-gnd-bb'],
      connectedTo: ['Breadboard Common GND'],
      detail: 'Nyambung ke Common GND (sama dengan Controller LOAD− & ESP32 GND) agar pengukuran bus voltage 0–26V akurat.'
    },
    {
      id: 'ina-scl', board: 'INA219 #1 (0x40)', pinName: 'SCL (I2C)', minStage: 3,
      pos: getIna219PinPos(2).world, color: '#06b6d4', status: 'AKTIF',
      voltage: '3.3V I2C', wireIds: ['ina-scl-22'],
      connectedTo: ['ESP32 GPIO22 (D22)'],
      detail: 'Jalur clock I2C ke GPIO22 (D22) ESP32 (bus I2C bersama Tiny RTC & INA219 #2).'
    },
    {
      id: 'ina-sda', board: 'INA219 #1 (0x40)', pinName: 'SDA (I2C)', minStage: 3,
      pos: getIna219PinPos(3).world, color: '#10b981', status: 'AKTIF',
      voltage: '3.3V I2C', wireIds: ['ina-sda-21'],
      connectedTo: ['ESP32 GPIO21 (D21)'],
      detail: 'Jalur data I2C ke GPIO21 (D21) ESP32 (alamat default I2C 0x40).'
    },
    {
      id: 'ina-vin-n-hdr', board: 'INA219 #1 (0x40)', pinName: 'VIN− (Pin Header)', minStage: 3,
      pos: getIna219PinPos(4).world, color: '#eab308', status: 'KOSONG',
      voltage: 'Paralel Sekrup VIN−', wireIds: [],
      connectedTo: ['Kosong (jalur 12V lewat terminal sekrup VIN−)'],
      detail: 'Pin header VIN− paralel secara internal dengan terminal sekrup biru VIN−; jalur arus utama memakai terminal sekrup.'
    },
    {
      id: 'ina-vin-p-hdr', board: 'INA219 #1 (0x40)', pinName: 'VIN+ (Pin Header)', minStage: 3,
      pos: getIna219PinPos(5).world, color: '#eab308', status: 'KOSONG',
      voltage: 'Paralel Sekrup VIN+', wireIds: [],
      connectedTo: ['Kosong (jalur 12V lewat terminal sekrup VIN+)'],
      detail: 'Pin header VIN+ paralel secara internal dengan terminal sekrup biru VIN+; jalur arus utama memakai terminal sekrup.'
    },

    // --- INA219 #2 (0x41 · A0 Disolder · Stage c8 High-Side PV Panel Shunt Sensor) ---
    {
      id: 'ina2-vin-p-term', board: 'INA219 #2 PV (0x41)', pinName: 'VIN+ (Sekrup PV In)', minStage: 8,
      pos: getIna219PvScrewPos('VIN+').world, color: '#ec4899', status: 'AKTIF',
      voltage: '17.0V ±0.5V DC (dari XL4015 #2)', wireIds: ['pv-xl2-ina2-pos'],
      connectedTo: ['XL4015 #2 OUT+ (~17.0V)'],
      detail: 'Terminal sekrup sisi tinggi VIN+ INA219 #2 menerima tegangan PV yang sudah distabilkan oleh XL4015 #2 (~17.0V aman jauh di bawah batas 26V INA219).'
    },
    {
      id: 'ina2-vin-n-term', board: 'INA219 #2 PV (0x41)', pinName: 'VIN− (Sekrup PV Out)', minStage: 8,
      pos: getIna219PvScrewPos('VIN-').world, color: '#fbbf24', status: 'AKTIF',
      voltage: '17.0V ±0.5V DC (PV Shunt Out)', wireIds: ['pv-ina2-scc-pos'],
      connectedTo: ['SCC PV+'],
      detail: 'Terminal sekrup VIN− keluar dari shunt R100 menuju terminal PV+ Solar Charge Controller. Kabel PV− JANGAN disambung ke GND ESP32!'
    },
    {
      id: 'ina2-vcc', board: 'INA219 #2 PV (0x41)', pinName: 'VCC (3.3V)', minStage: 8,
      pos: getIna219PvPinPos(0).world, color: '#ef4444', status: 'AKTIF',
      voltage: '3.3V DC', wireIds: ['ina2-vcc-3v3'],
      connectedTo: ['ESP32 3.3V (Header 3V)'],
      detail: 'Suplai chip INA219 #2 (0x41) dari pin 3V GOOUUU V4 (terpisah dari tegangan bus 12–21V PV pada VIN+/VIN−).'
    },
    {
      id: 'ina2-gnd', board: 'INA219 #2 PV (0x41)', pinName: 'GND (Common)', minStage: 8,
      pos: getIna219PvPinPos(1).world, color: '#00d4ff', status: 'AKTIF',
      voltage: '0V Common GND', wireIds: ['ina2-gnd-esp'],
      connectedTo: ['ESP32 Aux GND'],
      detail: 'Terhubung ke Aux GND ESP32 (Common GND sistem) sebagai referensi ukur tegangan bus PV 0–26V.'
    },
    {
      id: 'ina2-scl', board: 'INA219 #2 PV (0x41)', pinName: 'SCL (I2C · 0x41)', minStage: 8,
      pos: getIna219PvPinPos(2).world, color: '#06b6d4', status: 'AKTIF',
      voltage: '3.3V I2C', wireIds: ['ina2-scl-22'],
      connectedTo: ['ESP32 GPIO22 (D22 Aux)'],
      detail: 'Jalur clock I2C paralel ke GPIO22 (D22) ESP32.'
    },
    {
      id: 'ina2-sda', board: 'INA219 #2 PV (0x41)', pinName: 'SDA (I2C · 0x41)', minStage: 8,
      pos: getIna219PvPinPos(3).world, color: '#10b981', status: 'AKTIF',
      voltage: '3.3V I2C', wireIds: ['ina2-sda-21'],
      connectedTo: ['ESP32 GPIO21 (D21 Aux)'],
      detail: 'Jalur data I2C paralel ke GPIO21 (D21) ESP32. WAJIB solder pad A0 di PCB INA219 #2 agar alamatnya 0x41!'
    },
    {
      id: 'ina2-vin-n-hdr', board: 'INA219 #2 PV (0x41)', pinName: 'VIN− (Pin Header)', minStage: 8,
      pos: getIna219PvPinPos(4).world, color: '#eab308', status: 'KOSONG',
      voltage: 'Paralel Sekrup VIN−', wireIds: [],
      connectedTo: ['Kosong (jalur PV lewat terminal sekrup VIN−)'],
      detail: 'Pin header VIN− paralel internal dengan sekrup VIN−; arus panel surya wajib lewat terminal sekrup biru.'
    },
    {
      id: 'ina2-vin-p-hdr', board: 'INA219 #2 PV (0x41)', pinName: 'VIN+ (Pin Header)', minStage: 8,
      pos: getIna219PvPinPos(5).world, color: '#eab308', status: 'KOSONG',
      voltage: 'Paralel Sekrup VIN+', wireIds: [],
      connectedTo: ['Kosong (jalur PV lewat terminal sekrup VIN+)'],
      detail: 'Pin header VIN+ paralel internal dengan sekrup VIN+; arus panel surya wajib lewat terminal sekrup biru.'
    },

    // --- Red XL4015 #1 CC/CV 5A Screw Terminals (12.6V -> 6.5V ±0.3V Servo) ---
    {
      id: 'xl-in-p', board: 'XL4015 #1 (6.5V Servo)', pinName: 'IN+ (12.6V)', minStage: 2,
      pos: getXl4015PinPos('IN+').world, color: '#ff5722', status: 'AKTIF',
      voltage: '~12.6V DC', wireIds: ['ina-xl-in-pos'],
      connectedTo: ['INA219 #1 VIN−'],
      detail: 'Menerima ~12.6V dari keluaran shunt INA219 #1 VIN− (berasal dari SCC LOAD+).'
    },
    {
      id: 'xl-in-n', board: 'XL4015 #1 (6.5V Servo)', pinName: 'IN− (LOAD−)', minStage: 2,
      pos: getXl4015PinPos('IN-').world, color: '#fb923c', status: 'AKTIF',
      voltage: '0V Input (Common GND)', wireIds: ['scc-xl-load-neg'],
      connectedTo: ['SCC LOAD−'],
      detail: 'Menerima jalur balik 12V dari SCC LOAD−.'
    },
    {
      id: 'xl-out-p', board: 'XL4015 #1 (6.5V Servo)', pinName: 'OUT+ (6.5V ±0.3V)', minStage: 2,
      pos: getXl4015PinPos('OUT+').world, color: '#ff69b4', status: 'AKTIF',
      voltage: '6.5V ±0.3V DC', wireIds: ['xl-servo-6v'],
      connectedTo: ['Servo Merah (VCC)'],
      detail: 'Tetap seperti semula: output ~6.5V (±0.3V) khusus ke kabel merah Servo MG996R. Jangan sambung ke 3V3/5V ESP32!'
    },
    {
      id: 'xl-out-n', board: 'XL4015 #1 (6.5V Servo)', pinName: 'OUT− (GND)', minStage: 2,
      pos: getXl4015PinPos('OUT-').world, color: '#00d4ff', status: 'AKTIF',
      voltage: '0V Common GND', wireIds: ['gnd-xl-bb'],
      connectedTo: ['Breadboard Common GND'],
      detail: 'Nyambung ke Common GND (satu jalur dengan Servo, ESP32, & INA219).'
    },

    // --- Red XL4015 #2 CC/CV 5A Screw Terminals (Stage c8 · PV Voltage Clamp 25V -> 17.0V ±0.5V) ---
    {
      id: 'xl2-in-p', board: 'XL4015 #2 (Clamp PV 17V)', pinName: 'IN+ (PV ~25V)', minStage: 8,
      pos: getXl4015_2PinPos('IN+').world, color: '#dc2626', status: 'AKTIF',
      voltage: '18–25V DC (Max 36V)', wireIds: ['pv-watt-xl2-pos'],
      connectedTo: ['Watt Meter LOAD+'],
      detail: 'Menerima tegangan Panel Surya (~18–25V Voc) dari Watt Meter LOAD+. Rating input XL4015 sampai 36V sehingga aman melindungi INA219 #2 (max 26V).'
    },
    {
      id: 'xl2-in-n', board: 'XL4015 #2 (Clamp PV 17V)', pinName: 'IN− (PV−)', minStage: 8,
      pos: getXl4015_2PinPos('IN-').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V PV (Terisolasi)', wireIds: ['pv-watt-xl2-neg'],
      connectedTo: ['Watt Meter LOAD−'],
      detail: 'Menerima jalur balik PV− dari Watt Meter LOAD−. TETAP TERISOLASI — JANGAN sambung ke Common GND ESP32!'
    },
    {
      id: 'xl2-out-p', board: 'XL4015 #2 (Clamp PV 17V)', pinName: 'OUT+ (~17.0V ±0.5V)', minStage: 8,
      pos: getXl4015_2PinPos('OUT+').world, color: '#ec4899', status: 'AKTIF',
      voltage: '17.0V ±0.5V DC', wireIds: ['pv-xl2-ina2-pos'],
      connectedTo: ['INA219 #2 (0x41) VIN+'],
      detail: 'WAJIB atur trimpot ke ~17.0V (±0.5V, aman 16.0–18.0V) via multimeter SEBELUM disambung ke INA219 #2! Jangan set 6.5V atau 12.6V karena SCC butuh >15V untuk cas aki 12V sampai 14.4V!'
    },
    {
      id: 'xl2-out-n', board: 'XL4015 #2 (Clamp PV 17V)', pinName: 'OUT− (PV−)', minStage: 8,
      pos: getXl4015_2PinPos('OUT-').world, color: '#64748b', status: 'AKTIF',
      voltage: '0V PV (Terisolasi)', wireIds: ['pv-xl2-scc-neg'],
      connectedTo: ['SCC PV−'],
      detail: 'Jalur balik PV− keluar dari XL4015 #2 langsung ke terminal SCC PV− (TETAP TERISOLASI dari Common GND ESP32!).'
    },

    // --- Tiny RTC DS1307 All 7 Pins ---
    {
      id: 'rtc-sq', board: 'Tiny RTC', pinName: 'SQ',
      pos: getTinyRtcPinPos(0).world, color: '#eab308', status: 'KOSONG',
      voltage: 'Kosong', wireIds: [], connectedTo: ['Tidak dipakai'],
      detail: 'Pin kosong — tidak perlu disambung.'
    },
    {
      id: 'rtc-ds', board: 'Tiny RTC', pinName: 'DS',
      pos: getTinyRtcPinPos(1).world, color: '#eab308', status: 'KOSONG',
      voltage: 'Kosong', wireIds: [], connectedTo: ['Tidak dipakai'],
      detail: 'Pin kosong — tidak perlu disambung.'
    },
    {
      id: 'rtc-scl', board: 'Tiny RTC', pinName: 'SCL',
      pos: getTinyRtcPinPos(2).world, color: '#38bdf8', status: 'AKTIF',
      voltage: '3.3V I2C', wireIds: ['i2c-scl-22'],
      connectedTo: ['ESP32 GPIO22 (SCL)'],
      detail: 'Nyambung ke GPIO22 ESP32.'
    },
    {
      id: 'rtc-sda', board: 'Tiny RTC', pinName: 'SDA',
      pos: getTinyRtcPinPos(3).world, color: '#2ecc71', status: 'AKTIF',
      voltage: '3.3V I2C', wireIds: ['i2c-sda-21'],
      connectedTo: ['ESP32 GPIO21 (SDA)'],
      detail: 'Nyambung ke GPIO21 ESP32.'
    },
    {
      id: 'rtc-vcc', board: 'Tiny RTC', pinName: 'VCC',
      pos: getTinyRtcPinPos(4).world, color: '#ef4444', status: 'AKTIF',
      voltage: '3.3V DC', wireIds: ['i2c-rtc-vcc'],
      connectedTo: ['ESP32 3.3V (P21)'],
      detail: 'Nyambung ke pin 3.3V ESP32.'
    },
    {
      id: 'rtc-gnd', board: 'Tiny RTC', pinName: 'GND',
      pos: getTinyRtcPinPos(5).world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V GND', wireIds: ['i2c-rtc-gnd'],
      connectedTo: ['ESP32 GND (P21)'],
      detail: 'Nyambung langsung ke pin GND ESP32.'
    },
    {
      id: 'rtc-bat', board: 'Tiny RTC', pinName: 'BAT',
      pos: getTinyRtcPinPos(6).world, color: '#eab308', status: 'KOSONG',
      voltage: 'Kosong', wireIds: [], connectedTo: ['Tidak dipakai'],
      detail: 'Pin kosong — tidak perlu disambung.'
    },

    // --- LDR 1 (Timur) & LDR 2 (Barat) (All 4 pins each; ALL active pins go straight to ESP32!) ---
    {
      id: 'ldr1-vcc', board: 'LDR 1 (Timur)', pinName: 'VCC',
      pos: getLdrPinPos(-1, 0).world, color: '#ef4444', status: 'AKTIF',
      voltage: '3.3V DC', wireIds: ['ldr1-vcc-3v3'],
      connectedTo: ['ESP32 3.3V (P34)'],
      detail: 'Nyambung langsung ke pin 3.3V ESP32.'
    },
    {
      id: 'ldr1-gnd', board: 'LDR 1 (Timur)', pinName: 'GND',
      pos: getLdrPinPos(-1, 1).world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V GND', wireIds: ['ldr1-gnd-esp'],
      connectedTo: ['ESP32 GND (P34)'],
      detail: 'Nyambung langsung ke pin GND ESP32.'
    },
    {
      id: 'ldr1-do', board: 'LDR 1 (Timur)', pinName: 'DO',
      pos: getLdrPinPos(-1, 2).world, color: '#eab308', status: 'KOSONG',
      voltage: 'Kosong', wireIds: [], connectedTo: ['Tidak dipakai (pakai pin AO)'],
      detail: 'Pin DO kosong — sensor ini pakai pin AO.'
    },
    {
      id: 'ldr1-ao', board: 'LDR 1 (Timur)', pinName: 'AO',
      pos: getLdrPinPos(-1, 3).world, color: '#facc15', status: 'AKTIF',
      voltage: '0–3.3V Analog', wireIds: ['ldr1-ao-34'],
      connectedTo: ['ESP32 GPIO34'],
      detail: 'Nyambung langsung ke GPIO34 ESP32.'
    },
    {
      id: 'ldr2-vcc', board: 'LDR 2 (Barat)', pinName: 'VCC',
      pos: getLdrPinPos(1, 0).world, color: '#ef4444', status: 'AKTIF',
      voltage: '3.3V DC', wireIds: ['ldr2-vcc-3v3'],
      connectedTo: ['ESP32 3.3V (P35)'],
      detail: 'Nyambung langsung ke pin 3.3V ESP32.'
    },
    {
      id: 'ldr2-gnd', board: 'LDR 2 (Barat)', pinName: 'GND',
      pos: getLdrPinPos(1, 1).world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V GND', wireIds: ['ldr2-gnd-esp'],
      connectedTo: ['ESP32 GND (P35)'],
      detail: 'Nyambung langsung ke pin GND ESP32.'
    },
    {
      id: 'ldr2-do', board: 'LDR 2 (Barat)', pinName: 'DO',
      pos: getLdrPinPos(1, 2).world, color: '#eab308', status: 'KOSONG',
      voltage: 'Kosong', wireIds: [], connectedTo: ['Tidak dipakai (pakai pin AO)'],
      detail: 'Pin DO kosong — sensor ini pakai pin AO.'
    },
    {
      id: 'ldr2-ao', board: 'LDR 2 (Barat)', pinName: 'AO',
      pos: getLdrPinPos(1, 3).world, color: '#a855f7', status: 'AKTIF',
      voltage: '0–3.3V Analog', wireIds: ['ldr2-ao-35'],
      connectedTo: ['ESP32 GPIO35'],
      detail: 'Nyambung langsung ke GPIO35 ESP32.'
    },

    // --- SCC 6 Screw Terminals ---
    {
      id: 'scc-pv-p', board: 'Charge Controller', pinName: '+PV',
      pos: getSccTerminalPos(0).world, color: '#ff3b30', status: 'AKTIF',
      voltage: '17.0V ±0.5V DC', wireIds: ['pv-ina2-scc-pos'],
      connectedTo: ['INA219 #2 (0x41) VIN−'], detail: 'Tahap c8: menerima jalur positif PV (~17.0V dari XL4015 #2) via keluaran shunt INA219 #2 (0x41).'
    },
    {
      id: 'scc-pv-n', board: 'Charge Controller', pinName: '−PV',
      pos: getSccTerminalPos(1).world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V PV (Terisolasi)', wireIds: ['pv-xl2-scc-neg'],
      connectedTo: ['XL4015 #2 OUT−'], detail: 'Tahap c8: menerima jalur balik PV− dari XL4015 #2 OUT− (jangan sambung ke GND ESP32!).'
    },
    {
      id: 'scc-bat-p', board: 'Charge Controller', pinName: '+BAT',
      pos: getSccTerminalPos(2).world, color: '#ef4444', status: 'AKTIF',
      voltage: '12.6V DC', wireIds: ['bat-scc-pos'],
      connectedTo: ['Aki INCOE (+)'], detail: 'Nyambung ke kutub merah (+) Aki INCOE.'
    },
    {
      id: 'scc-bat-n', board: 'Charge Controller', pinName: '−BAT',
      pos: getSccTerminalPos(3).world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V Aki', wireIds: ['bat-scc-neg'],
      connectedTo: ['Aki INCOE (−)'], detail: 'Nyambung ke kutub hitam (−) Aki INCOE.'
    },
    {
      id: 'scc-load-p', board: 'Charge Controller', pinName: '+LOAD',
      pos: getSccTerminalPos(4).world, color: '#ff5722', status: 'AKTIF',
      voltage: '12.6V DC', wireIds: ['scc-ina-load-pos'],
      connectedTo: ['INA219 #1 VIN+ (12.6V)'], detail: 'Nyambung ke terminal sekrup VIN+ INA219 #1 sebelum masuk XL4015 #1 (Servo 6.5V).'
    },
    {
      id: 'scc-load-n', board: 'Charge Controller', pinName: '−LOAD',
      pos: getSccTerminalPos(5).world, color: '#fb923c', status: 'AKTIF',
      voltage: '0V Input', wireIds: ['scc-xl-load-neg'],
      connectedTo: ['XL4015 #1 IN−'], detail: 'Nyambung ke IN− XL4015 #1 merah.'
    },

    // --- Watt Meter Leads ---
    {
      id: 'watt-src-p', board: 'Watt Meter', pinName: 'SOURCE+',
      pos: getWattMeterPinPos('SRC+').world, color: '#ff3b30', status: 'AKTIF',
      voltage: '18–25V DC', wireIds: ['pv-panel-watt-pos'],
      connectedTo: ['Panel Surya (+)'], detail: 'Nyambung dari kabel merah (+) Panel Surya (bisa mencapai ~25V Voc).'
    },
    {
      id: 'watt-src-n', board: 'Watt Meter', pinName: 'SOURCE−',
      pos: getWattMeterPinPos('SRC-').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V PV', wireIds: ['pv-panel-watt-neg'],
      connectedTo: ['Panel Surya (−)'], detail: 'Nyambung dari kabel hitam (−) Panel Surya.'
    },
    {
      id: 'watt-load-p', board: 'Watt Meter', pinName: 'LOAD+',
      pos: getWattMeterPinPos('LOAD+').world, color: '#dc2626', status: 'AKTIF',
      voltage: '18–25V DC (PV Voc)', wireIds: ['pv-watt-xl2-pos'],
      connectedTo: ['XL4015 #2 IN+ (Max 36V)'], detail: 'Tahap c8: masuk dulu ke XL4015 #2 IN+ untuk menahan tegangan PV ~25V menjadi ~17.0V aman sebelum masuk INA219 #2.'
    },
    {
      id: 'watt-load-n', board: 'Watt Meter', pinName: 'LOAD−',
      pos: getWattMeterPinPos('LOAD-').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V PV', wireIds: ['pv-watt-xl2-neg'],
      connectedTo: ['XL4015 #2 IN− (PV−)'], detail: 'Tahap c8: masuk ke XL4015 #2 IN− (tetap terisolasi dari Common GND ESP32!).'
    },

    // --- Servo MG996R 3-Pin Connector ---
    {
      id: 'servo-pwm', board: 'Servo MG996R', pinName: 'Oranye (PWM)',
      pos: SERVO_PLUG_PINS.PWM, color: '#ff9f0a', status: 'AKTIF',
      voltage: '3.3V PWM', wireIds: ['pwm-esp18-servo'],
      connectedTo: ['ESP32 GPIO18'], detail: 'Nyambung dari GPIO18 ESP32 untuk atur sudut servo.'
    },
    {
      id: 'servo-vcc', board: 'Servo MG996R', pinName: 'Merah (VCC ~6.5V)',
      pos: SERVO_PLUG_PINS.VCC, color: '#ff69b4', status: 'AKTIF',
      voltage: '6.5V ±0.3V DC', wireIds: ['xl-servo-6v'],
      connectedTo: ['XL4015 #1 OUT+ (~6.5V)'], detail: 'Nyambung dari XL4015 #1 OUT+ (~6.5V ±0.3V).'
    },
    {
      id: 'servo-gnd', board: 'Servo MG996R', pinName: 'Cokelat (GND)',
      pos: SERVO_PLUG_PINS.GND, color: '#00d4ff', status: 'AKTIF',
      voltage: '0V Common GND', wireIds: ['gnd-servo-bb'],
      connectedTo: ['Common GND (Breadboard c2–c6 / PCB Solder c7–c8)'], detail: 'Nyambung ke Common GND (Breadboard c2–c6 / PCB Solder c7–c8) bersama XL4015 #1 OUT− & ESP32.'
    },

    // --- Battery Clips ---
    {
      id: 'bat-pos', board: 'Aki INCOE 12V', pinName: 'Klip Merah (+)',
      pos: getBatteryClipPos('+').world, color: '#ef4444', status: 'AKTIF',
      voltage: '12V DC', wireIds: ['bat-scc-pos'],
      connectedTo: ['SCC BAT+'], detail: 'Nyambung ke terminal BAT+ Charge Controller.'
    },
    {
      id: 'bat-neg', board: 'Aki INCOE 12V', pinName: 'Klip Hitam (−)',
      pos: getBatteryClipPos('-').world, color: '#94a3b8', status: 'AKTIF',
      voltage: '0V Aki', wireIds: ['bat-scc-neg'],
      connectedTo: ['SCC BAT−'], detail: 'Nyambung ke terminal BAT− Charge Controller.'
    }
  ];
  return pins.map((p) => resolvePinForStage(p, stage));
}

/**
 * Exact 3D anchor coordinates for crisp, well-spaced macro pin callout badges (zero overlap).
 */
export function buildMacroPinCallouts(stage = FULL_BUILD_STAGE) {
  const s = clampBuildStage(stage);
  const p34 = getGoouuuPinPos('front', 4, 'S').world;
  const p22 = getGoouuuPinPos('rear', 2, 'S').world;
  const pAux22 = getGoouuuAuxPinPos('D22').world;
  const p18 = getGoouuuPinPos('rear', 8, 'S').world;
  const pBb = getBreadboardGndPinPos(1).world;
  const pRtc = s >= 7 ? getTinyRtcPerfPinPos(3).world : getTinyRtcPinPos(3).world;
  const pInaVin = getIna219ScrewPos('VIN+').world;
  const pInaHdr = getIna219PinPos(2).world;
  const pIna2Vin = getIna219PvScrewPos('VIN+').world;
  const pIna2Hdr = getIna219PvPinPos(2).world;
  const pLdr1 = getLdrPinPos(-1, 2).world;
  const pLdr2 = getLdrPinPos(1, 2).world;
  const pXlIn = getXl4015PinPos('IN+').world;
  const pXlOut = getXl4015PinPos('OUT+').world;
  const pXl2In = getXl4015_2PinPos('IN+').world;
  const pXl2Out = getXl4015_2PinPos('OUT+').world;
  const pScc = getSccTerminalPos(2).world;
  const pWatt = getWattMeterPinPos('SRC+').world;

  const pUpsIn = getUpsPadPos('USBC_IN').world;
  const pUpsOut = getUpsPadPos('UPS+').world;
  const pUpsBat = getUpsPadPos('BAT2').world;
  const pEsp5v = getGoouuuPwrPinPos('5V').world;

  const allCallouts = [
    { id: 'pin-34-35',   minStage: 1, label: 'LDR 1 & 2 → ESP32 (AO · 3.3V · GND)', pos: [p34[0] + 0.004, p34[1] - 0.003, p34[2] + 0.015], color: '#facc15', group: 'esp' },
    { id: 'pin-3v3',     minStage: 1, label: 'JUMP 3.3V',                           pos: [BOARD_ORIGINS.esp.x + 0.053, BOARD_ORIGINS.esp.y + 0.020, BOARD_ORIGINS.esp.z + 0.028], color: '#c8d828', group: 'esp' },
    { id: 'pin-esp-5v',  minStage: 4, label: s === 4 ? '5V & GND ← UPS+ / UPS− (Langsung)' : '5V & GND ← UPS QF-M6001-2', pos: [pEsp5v[0] - 0.004, pEsp5v[1] + 0.014, pEsp5v[2] + 0.015], color: '#22c55e', group: 'esp' },
    { id: 'pin-ports',   minStage: 1, label: 'Port: DC6.5-16V · Micro-USB · USB5V Type-C', pos: [BOARD_ORIGINS.esp.x + 0.072, BOARD_ORIGINS.esp.y + 0.018, BOARD_ORIGINS.esp.z - 0.008], color: '#38bdf8', group: 'esp' },
    { id: 'pin-i2c',     minStage: 1, label: 'Tiny RTC → ESP32 (21 · 22 · 3.3V · GND)', pos: [p22[0] - 0.008, p22[1] + 0.018, p22[2] - 0.008], color: '#2ecc71', group: 'esp' },
    { id: 'pin-aux-i2c', minStage: 3, label: s >= 8 ? 'Aux I2C: D22 · D21 · VCC · GND (INA #1 & #2)' : 'Aux INA219: D22 · D21 · VCC 3.3V', pos: [pAux22[0] + 0.006, pAux22[1] + 0.020, pAux22[2] - 0.014], color: '#06b6d4', group: 'esp' },
    { id: 'pin-18',      minStage: 2, label: 'GPIO18 → Servo Oranye (PWM)',         pos: [p18[0] + 0.026, p18[1] + 0.028, p18[2] - 0.006], color: '#ff9f0a', group: 'esp' },
    { id: 'pin-rtc-i2c', minStage: 1, label: 'Tiny RTC: SCL·SDA·VCC·GND',           pos: [pRtc[0] + 0.018, pRtc[1] + 0.022, pRtc[2] - 0.010], color: '#38bdf8', group: 'esp' },
    { id: 'pin-ups-in',  minStage: 4, label: 'USB-C 5V IN → Charger U1 + Q1-Q4', pos: [pUpsIn[0] + 0.006, pUpsIn[1] + 0.010, pUpsIn[2] + 0.022], color: '#38bdf8', group: 'ups' },
    { id: 'pin-ups-ic',  minStage: 4, label: 'Boost 2R2 · U4 · 3×SS54 · 4×220µF 16V', pos: [BOARD_ORIGINS.ups.x + 0.004, BOARD_ORIGINS.ups.y + 0.028, BOARD_ORIGINS.ups.z - 0.024], color: '#22c55e', group: 'ups' },
    { id: 'pin-ups-sw',  minStage: 5, label: 'Switch 5V (I/O): Putus UPS+ saat Flash USB', pos: [BOARD_ORIGINS.upsSwitch.x - 0.024, BOARD_ORIGINS.upsSwitch.y + 0.034, BOARD_ORIGINS.upsSwitch.z - 0.012], color: '#ef4444', group: 'ups' },
    { id: 'pin-ups-out', minStage: 4, label: s === 4 ? 'UPS+ → ESP32 5V · UPS− → GND' : 'UPS+ → Switch → ESP32 5V · UPS− → GND', pos: [pUpsOut[0] - 0.034, pUpsOut[1] + 0.016, pUpsOut[2] + 0.008], color: '#ef4444', group: 'ups' },
    { id: 'pin-ups-bat', minStage: 4, label: '2× Baterai 18650 (4.2V Paralel)',     pos: [pUpsBat[0], pUpsBat[1] - 0.008, pUpsBat[2] + 0.022], color: '#0ea5e9', group: 'ups' },
    { id: 'pin-ups-sense', minStage: 6, label: '4× Resistor 10kΩ: B+→GPIO32 (2.1V) · 5V IN→GPIO33 (2.5V)', pos: [0.285, RIG_DIMS.deckY + 0.044, RIG_DIMS.deckZ + 0.068], color: '#38bdf8', group: 'ups' },
    { id: 'pin-ina-vin', minStage: 3, label: 'VIN+ ← SCC LOAD+ · VIN− → XL4015 #1 IN+', pos: [pInaVin[0] + 0.007, pInaVin[1] + 0.025, pInaVin[2] - 0.015], color: '#ff5722', group: 'ina219' },
    { id: 'pin-ina-ic',  minStage: 3, label: 'IC INA219A #1 (0x40) · Shunt R100 (0.1Ω)', pos: [BOARD_ORIGINS.ina219.x - 0.026, BOARD_ORIGINS.ina219.y + 0.018, BOARD_ORIGINS.ina219.z + 0.003], color: '#06b6d4', group: 'ina219' },
    { id: 'pin-ina-hdr', minStage: 3, label: 'VCC(3.3V) · GND · SCL(22) · SDA(21)', pos: [pInaHdr[0], pInaHdr[1] - 0.006, pInaHdr[2] + 0.018], color: '#2ecc71', group: 'ina219' },
    { id: 'pin-ina2-vin', minStage: 8, label: 'VIN+ ← XL4015 #2 OUT+ (~17V) · VIN− → SCC PV+', pos: [pIna2Vin[0] + 0.007, pIna2Vin[1] + 0.026, pIna2Vin[2] - 0.016], color: '#f59e0b', group: 'ina219_pv' },
    { id: 'pin-ina2-a0',  minStage: 8, label: 'INA219 #2 (0x41) · SOLDER PAD A0! · Shunt PV R100', pos: [BOARD_ORIGINS.ina219Pv.x + 0.014, BOARD_ORIGINS.ina219Pv.y + 0.020, BOARD_ORIGINS.ina219Pv.z + 0.002], color: '#fde047', group: 'ina219_pv' },
    { id: 'pin-ina2-hdr', minStage: 8, label: 'VCC(3V) · GND(Aux) · SCL(22) · SDA(21)', pos: [pIna2Hdr[0], pIna2Hdr[1] - 0.005, pIna2Hdr[2] + 0.018], color: '#2ecc71', group: 'ina219_pv' },
    { id: 'pin-bb-gnd',  minStage: 2, label: s >= 7 ? 'Rel Timah Common GND (PCB Bolong · 4 Jalur)' : (s < 3 ? 'Common GND (3 Kabel: XL4015 · Servo · ESP32)' : 'Common GND (4 Kabel: XL4015 · Servo · ESP32 · INA219)'), pos: [pBb[0], pBb[1] + 0.028, pBb[2] - 0.008], color: '#00d4ff', group: s >= 7 ? 'perfboard' : 'breadboard' },
    { id: 'pin-perfboard', minStage: 7, label: 'PCB Bolong Cokelat: INA219 #1 · XL4015 #1 · Tiny RTC · Rel GND', pos: [BOARD_ORIGINS.perfboard.x, BOARD_ORIGINS.perfboard.y + 0.040, BOARD_ORIGINS.perfboard.z - 0.036], color: '#f59e0b', group: 'perfboard' },
    { id: 'pin-xl-in',   minStage: 2, label: s < 3 ? 'XL4015 IN+ ← SCC LOAD+ · IN− ← LOAD−' : 'XL4015 #1 IN+ (12.6V) ← INA219 VIN− · IN− ← LOAD−', pos: [pXlIn[0] - 0.008, pXlIn[1] + 0.024, pXlIn[2] - 0.010], color: '#ff5722', group: 'xl4015' },
    { id: 'pin-xl-out',  minStage: 2, label: 'XL4015 #1 OUT+ ~6.5V (±0.3V) · OUT− GND', pos: [pXlOut[0] + 0.008, pXlOut[1] + 0.024, pXlOut[2] + 0.012], color: '#ff69b4', group: 'xl4015' },
    { id: 'pin-xl2-in',  minStage: 8, label: 'XL4015 #2 IN+/IN− ← Watt LOAD (~25V PV · Max 36V)', pos: [pXl2In[0] - 0.006, pXl2In[1] + 0.026, pXl2In[2] - 0.012], color: '#dc2626', group: 'xl4015_2' },
    { id: 'pin-xl2-out', minStage: 8, label: 'XL4015 #2 OUT+ SET ~17.0V (±0.5V) → INA2 · OUT− → SCC PV−', pos: [pXl2Out[0] + 0.006, pXl2Out[1] + 0.026, pXl2Out[2] + 0.012], color: '#ec4899', group: 'xl4015_2' },
    { id: 'pin-ldr1',    minStage: 1, label: 'LDR 1 → ESP32 (DO kosong)',           pos: [pLdr1[0] - 0.008, pLdr1[1] + 0.008, pLdr1[2] + 0.010], color: '#facc15', group: 'ldr' },
    { id: 'pin-ldr2',    minStage: 1, label: 'LDR 2 → ESP32 (DO kosong)',           pos: [pLdr2[0] + 0.008, pLdr2[1] + 0.008, pLdr2[2] + 0.010], color: '#c084fc', group: 'ldr' },
    { id: 'pin-watt',    minStage: 1, label: s >= 8 ? 'Watt Meter: Panel (~25V) → XL4015 #2 → INA2 → SCC' : 'Watt Meter: Panel → SCC', pos: [pWatt[0] + 0.074, pWatt[1] + 0.048, pWatt[2] + 0.022], color: '#38bdf8', group: 'watt_scc' },
    { id: 'pin-scc-trm', minStage: 1, label: 'SCC: +PV− · +BAT− · +LOAD−',          pos: [pScc[0] + 0.015, pScc[1] - 0.016, pScc[2] + 0.016], color: '#ff5722', group: 'watt_scc' }
  ];
  return allCallouts.filter((c) => isStageRangeActive(s, c.minStage, c.maxStage));
}

export const HOTSPOT_WIRE_NET_MAP = {
  panel:      ['pv'],
  wattmeter:  ['pv', 'xl2_pv'],
  scc:        ['pv', 'pv_ina2', 'xl2_pv', 'bat', 'buck12v'],
  ina219:     ['buck12v', 'ina219', 'gnd'],
  ina219_pv:  ['pv', 'pv_ina2', 'xl2_pv', 'i2c'],
  xl4015:     ['buck12v', 'servo6v', 'gnd'],
  xl4015_2:   ['xl2_pv', 'pv', 'pv_ina2'],
  breadboard: ['gnd'],
  perfboard:  ['buck12v', 'ina219', 'servo6v', 'gnd', 'i2c'],
  esp32:      ['usb', 'ups_sense', 'i2c', 'pv_ina2', 'ldr', 'pwm', 'gnd'],
  rtc:        ['i2c'],
  ups_switch: ['usb'],
  ups:        ['usb', 'ups_sense'],
  ldr:        ['ldr'],
  servo:      ['servo6v', 'pwm', 'gnd'],
  battery:    ['bat']
};

export function getHotspotWireNetsForStage(hotspotId, stage = FULL_BUILD_STAGE) {
  const nets = HOTSPOT_WIRE_NET_MAP[hotspotId] || [];
  return nets.filter((nk) => isWireNetVisibleAtStage(nk, stage));
}

/**
 * Picks an unobstructed camera offset when focusing on any 3D pin coordinate,
 * avoiding looking through the vertical mast or tall deck components.
 */
export function computeSmartCameraOffset(worldPoint) {
  const [, y, z] = worldPoint || [0, 0.65, 0.1];
  if (y < 0.45) {
    // Battery clips near the floor
    return [-0.14, 0.17, 0.28];
  }
  if (y > 1.15 && z < 0.01) {
    // Upper rear Servo MG996R behind the mast
    return [0.16, 0.10, -0.22];
  }
  if (y > 0.72 && z >= 0.01) {
    // Watt Meter & SCC on front of mast
    return [0.06, 0.08, 0.28];
  }
  if (z < 0.092) {
    // Rear edge of electronics deck (Switch 5V, INA219 screw terminals, GOOUUU rear pins)
    return [0.03, 0.155, 0.145];
  }
  return [0.045, 0.15, 0.20];
}

/**
 * Computes a comfortable camera position & look target that frames an entire
 * Dari -> Ke 3D cable spline cleanly in view.
 */
export function computeWireFrameCamera(points) {
  if (!Array.isArray(points) || points.length === 0) {
    return { pos: [0.35, 0.95, 0.55], target: [0, 0.7, 0.08] };
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const pt of points) {
    if (pt[0] < minX) minX = pt[0];
    if (pt[1] < minY) minY = pt[1];
    if (pt[2] < minZ) minZ = pt[2];
    if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] > maxY) maxY = pt[1];
    if (pt[2] > maxZ) maxZ = pt[2];
  }
  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const span = Math.max(0.14, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ));
  const dist = Math.min(2.2, Math.max(0.28, span * 1.45));
  const zSign = (cy > 1.15 && cz < 0.01) ? -1 : 1;
  return {
    target: [cx, cy, cz],
    pos: [cx + dist * 0.22, cy + dist * 0.42, cz + zSign * dist * 0.88]
  };
}
