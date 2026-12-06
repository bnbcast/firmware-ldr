// ============================================================================
// ESP32 Solar-Tracker Sensor & Servo MG996R Rig — Single-File Firmware v0.8.2-ota-free
// Features: LDR1(Timur)/LDR2(Barat) + DS1307 RTC + Dual INA219 (0x40 Load / 0x41 PV on shared I2C)
//           + Dual XL4015 (#1 ~6.5V Servo, #2 ~17.0V PV Clamp) + UPS 5V ADC (GPIO32/33)
//           + UPS Charge/Discharge Daily Telemetry (mAh/Wh/chgMin/lastChg/useW/chgW)
//           + MG996R Soft-Start/Slew + Brownout Safe-Lock + Captive Portal WiFi + MQTT TLS + NOAA Astro
// Board: NodeMCU-32S / esp32dev on GOOUUU ESP32-S 38-Pin V4 Expansion Board (Matches Tab 5 3D Rig IRL)
// LDR1 (Timur / 15 deg) AO -> GPIO34 (3.3V!) | LDR2 (Barat / 165 deg) AO -> GPIO35 (3.3V!)
// UPS 18650 B+ (2x10k 1:1) -> GPIO32 | UPS 5V+ IN (2x10k 1:1) -> GPIO33
// I2C-1 Bus (Wire SDA=21, SCL=22): DS1307 RTC (0x68), AT24C32 (0x50), INA219 #1 Load (0x40), INA219 #2 PV (0x41, A0 bridged)
// I2C-2 Bus (Wire1 SDA=25, SCL=26): Optional fallback for INA219 #2 PV if wired on separate bus
// Servo MG996R PWM -> GPIO18 (VCC -> XL4015 #1 ~6.5V ±0.3V, GND -> Common GND shared with ESP32)
// NOTE: MG996R start/stall current 1.2-2.5 A. Powered via XL4015 #1 from SCC 12V LOAD
//       while ESP32 runs isolated on QF-M6001-2 UPS 5V USB-C (prevents BROWNOUT reset).
// ============================================================================

#include <Arduino.h>
#include <ArduinoJson.h>
#include <DNSServer.h>
#include <HTTPClient.h>
#include <HTTPUpdate.h>
#include <Preferences.h>
#include <PubSubClient.h>
#include <RTClib.h>
#include <WebServer.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <Wire.h>
#include <esp_system.h>
#include <math.h>
#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#if __has_include("secrets.h")
#include "secrets.h"
#endif
#ifndef WIFI_STA_SSID
#define WIFI_STA_SSID ""
#endif
#ifndef WIFI_STA_PASSWORD
#define WIFI_STA_PASSWORD ""
#endif
#ifndef MQTT_HOST
#define MQTT_HOST ""
#endif
#ifndef MQTT_PORT
#define MQTT_PORT 8883
#endif
#ifndef MQTT_USER
#define MQTT_USER ""
#endif
#ifndef MQTT_PASS
#define MQTT_PASS ""
#endif
#ifndef MQTT_DEVICE_ID
#define MQTT_DEVICE_ID "rig1"
#endif
#ifndef CF_INGEST_URL
#define CF_INGEST_URL ""
#endif
#ifndef CF_INGEST_KEY
#define CF_INGEST_KEY ""
#endif

// ============================================================================
// 1. Hardware Pins & Configuration Constants
// ============================================================================
namespace Config {
constexpr const char* FIRMWARE_VERSION = "0.8.2-ota-free";
constexpr const char* PROJECT_NAME     = "Solar Tracker ESP32 + Optical & Solar Physics";
constexpr const char* DEFAULT_OTA_URL  = "https://bnbcast.github.io/firmware-ldr/firmware.bin";

constexpr uint8_t PIN_LDR1_AO     = 34; // ADC1_CH6 (input-only, WiFi-safe)
constexpr uint8_t PIN_LDR2_AO     = 35; // ADC1_CH7 (input-only, WiFi-safe)
constexpr uint8_t PIN_UPS_BAT_ADC = 32; // ADC1_CH4 (WiFi-safe, 1:1 divider -> UPS 18650 B+)
constexpr uint8_t PIN_UPS_VIN_ADC = 33; // ADC1_CH5 (WiFi-safe, 1:1 divider -> UPS 5V+ IN USB-C)
constexpr uint8_t PIN_I2C_SDA     = 21; // I2C-1 (Wire) SDA -> DS1307 (0x68), EEPROM (0x50), INA219 #1 Load (0x40), INA219 #2 PV (0x41, A0 bridged)
constexpr uint8_t PIN_I2C_SCL     = 22; // I2C-1 (Wire) SCL
constexpr uint8_t PIN_I2C2_SDA    = 25; // I2C-2 (Wire1) SDA -> Optional fallback bus for INA219 #2 PV
constexpr uint8_t PIN_I2C2_SCL    = 26; // I2C-2 (Wire1) SCL
constexpr uint8_t PIN_SERVO_PWM   = 18; // MG996R PWM signal (safe GPIO, non-strapping)
constexpr uint8_t PIN_BOOT_BTN    = 0;  // Built-in BOOT button (hold 3s -> WiFi Setup)

constexpr bool isAdc1Pin(uint8_t pin) {
    return pin == 32 || pin == 33 || pin == 34 || pin == 35 || pin == 36 || pin == 39;
}
constexpr bool isForbiddenPin(uint8_t pin) {
    return pin == 0 || pin == 2 || pin == 12 || pin == 15 || (pin >= 6 && pin <= 11);
}
static_assert(isAdc1Pin(PIN_LDR1_AO), "PIN_LDR1_AO harus pin ADC1 ESP32");
static_assert(isAdc1Pin(PIN_LDR2_AO), "PIN_LDR2_AO harus pin ADC1 ESP32");
static_assert(isAdc1Pin(PIN_UPS_BAT_ADC), "PIN_UPS_BAT_ADC harus pin ADC1 ESP32");
static_assert(isAdc1Pin(PIN_UPS_VIN_ADC), "PIN_UPS_VIN_ADC harus pin ADC1 ESP32");
static_assert(!isForbiddenPin(PIN_LDR1_AO), "PIN_LDR1_AO dilarang menggunakan pin strapping/flash");
static_assert(!isForbiddenPin(PIN_LDR2_AO), "PIN_LDR2_AO dilarang menggunakan pin strapping/flash");
static_assert(!isForbiddenPin(PIN_UPS_BAT_ADC), "PIN_UPS_BAT_ADC dilarang menggunakan pin strapping/flash");
static_assert(!isForbiddenPin(PIN_UPS_VIN_ADC), "PIN_UPS_VIN_ADC dilarang menggunakan pin strapping/flash");
static_assert(!isForbiddenPin(PIN_I2C_SDA), "PIN_I2C_SDA dilarang menggunakan pin strapping/flash");
static_assert(!isForbiddenPin(PIN_I2C_SCL), "PIN_I2C_SCL dilarang menggunakan pin strapping/flash");
static_assert(!isForbiddenPin(PIN_I2C2_SDA), "PIN_I2C2_SDA dilarang menggunakan pin strapping/flash");
static_assert(!isForbiddenPin(PIN_I2C2_SCL), "PIN_I2C2_SCL dilarang menggunakan pin strapping/flash");
static_assert(!isForbiddenPin(PIN_SERVO_PWM), "PIN_SERVO_PWM dilarang menggunakan pin strapping/flash");

constexpr uint8_t  I2C_ADDR_DS1307   = 0x68;
constexpr uint8_t  I2C_ADDR_AT24C32  = 0x50;
constexpr uint8_t  I2C_ADDR_INA219    = 0x40; // INA219 #1 High-Side 12V Load Shunt (Wire GPIO21/22, 0x40)
constexpr uint8_t  I2C_ADDR_INA219_PV = 0x41; // INA219 #2 High-Side PV Shunt (Wire1 GPIO25/26 auto-detect 0x40/0x41, atau Wire 0x41)
constexpr float    BATT_USABLE_AH     = 11.0f; // INCOE SA-20 22Ah VRLA @ 50% safe DoD
constexpr uint32_t I2C_CLOCK_HZ      = 100000;
constexpr uint16_t I2C_TIMEOUT_MS    = 50;    // Prevent stuck SDA/SCL from blocking loop()
constexpr uint16_t RTC_MIN_YEAR      = 2024;
constexpr uint16_t RTC_MAX_YEAR      = 2099;

constexpr uint8_t  ADC_BITS          = 12;
constexpr uint16_t ADC_MAX_RAW       = 4095;
constexpr uint8_t  ADC_SAMPLES       = 32;
constexpr uint8_t  WINDOW_SIZE       = 20;
constexpr uint16_t RAW_CONTRAST_MIN  = 12;    // Ultra-sensitive dark-tared raw diff for far flashlight / blazing sun
constexpr uint16_t SAT_LOW_MV        = 150;
constexpr uint16_t SAT_HIGH_MV       = 3100;
constexpr uint16_t SAT_LOW_RAW       = 180;
constexpr uint16_t SAT_HIGH_RAW      = 3850;
constexpr uint8_t  STUCK_ZERO_CYCLES = 40;
constexpr float    FLOATING_SD_RAW   = 450.0f;

constexpr uint16_t DEFAULT_DARK_RAW   = 500;
constexpr uint16_t DEFAULT_BRIGHT_RAW = 3500;
constexpr int      DEADBAND_PCT       = 5;
constexpr uint16_t GUIDE_MIN_DELTA    = 250;
constexpr uint32_t GUIDE_WAIT_MS      = 5000;

// MG996R Servo PWM & Smooth 50 Hz Microsecond Ramp Limits
constexpr uint32_t SERVO_PWM_FREQ_HZ  = 50;
constexpr uint8_t  SERVO_PWM_RES_BITS = 16;
constexpr uint32_t SERVO_MIN_PULSE_US = 500;   // 0 deg
constexpr uint32_t SERVO_MAX_PULSE_US = 2500;  // 180 deg (exact 1500 us at 90 deg)
constexpr int      SERVO_HARD_MIN_DEG = 10;    // Absolute mechanical floor
constexpr int      SERVO_HARD_MAX_DEG = 170;   // Absolute mechanical ceiling
constexpr int      SERVO_MIN_DEG      = 15;    // Default safe min (customizable via NVS)
constexpr int      SERVO_MAX_DEG      = 165;   // Default safe max (customizable via NVS)
constexpr int      SERVO_HOME_DEG     = 90;
constexpr int      SERVO_MAX_TRIM_DEG = 45;
constexpr uint32_t SERVO_FRAME_MS     = 20;    // Exact 50 Hz continuous frame (no pulse skipping!)
constexpr int      SERVO_MIN_STEP_US  = 1;     // Ultra-soft start/decel: 1 us / 20 ms (~4.5 deg/s)
constexpr int      SERVO_MAX_STEP_US  = 5;     // Smooth heavy-panel cruise: 5 us / 20 ms (~22.5 deg/s)
constexpr uint32_t SERVO_TRACK_MS     = 250;   // Auto-track update: 4 Hz
constexpr uint32_t SERVO_IDLE_OFF_MS  = 3500;  // Hold 3.5 s so small moves settle past gear backlash
constexpr uint32_t SERVO_ARM_DELAY_MS = 3000;  // No PWM until 3 s after WiFi/MQTT boot settles
constexpr uint32_t SERVO_LOCK_AUTO_MS = 60000; // Brownout safe-lock auto-release after 60 s stable
constexpr uint32_t NIGHT_PARK_DARK_MS = 300000;// 5 min continuous dark -> Auto Night-Park
constexpr uint32_t NIGHT_PARK_EVE_MS  = 60000; // 1 min dark after 18:00 (or before 05:00) RTC -> Night-Park
constexpr uint32_t NIGHT_WAKE_SUN_MS  = 10000; // 10 s sustained sunlight -> Auto-Wake from Night-Park

constexpr uint32_t SAMPLE_MS          = 50;    // 20 Hz ADC sampling
constexpr uint32_t REPORT_MS          = 1000;  // 1 Hz normal telemetry
constexpr uint32_t REPORT_MOVING_MS   = 500;   // 2 Hz telemetry while servo moves
constexpr uint32_t WIFI_CONNECT_MS        = 9000;  // Per-network connect timeout at boot
constexpr uint32_t WIFI_RECONNECT_GRACE_MS= 12000; // Wait up to 12 s per STA reconnect attempt for DHCP
constexpr uint8_t  WIFI_MAX_RETRIES       = 3;     // Retries before saved-WiFi failover -> Setup AP
constexpr uint32_t NET_RETRY_MS           = 5000;  // Non-blocking reconnect base interval
constexpr uint32_t MQTT_BACKOFF_MAX_MS    = 30000; // Cap MQTT reconnect backoff to avoid blocking loop()
constexpr uint32_t CF_INGEST_MS           = 60000; // Push 1 routine history point / minute to Cloudflare D1
constexpr uint32_t CF_SPIKE_MIN_MS        = 20000; // Min interval between spike-triggered D1 pushes (20 s, avoids TLS heap churn)
constexpr int      CF_SPIKE_DELTA_PCT     = 12;    // Immediate D1 capture if LDR1/LDR2 jumps >= 12%
constexpr uint32_t BOOT_HOLD_SETUP_MS     = 3000;  // Hold BOOT button 3 s -> Setup Portal

constexpr const char* SETUP_AP_SSID   = "SolarTracker-Setup";
constexpr const char* SETUP_AP_PASS   = "solar12345";
constexpr const char* NVS_CAL_NS      = "solar_cal";
constexpr const char* NVS_NET_NS      = "solar_net";
constexpr size_t MAX_SAVED_WIFI       = 5;
} // namespace Config

// ============================================================================
// 2. Types, Pure Logic & Filtering
// ============================================================================
enum class SensorHealth : uint8_t { OK = 0, SATURATED_LOW, SATURATED_HIGH, CHECK_WIRING };
enum class TrackingDecision : uint8_t { HOLD = 0, LDR1_BRIGHTER, LDR2_BRIGHTER };
enum class LogLevel : uint8_t { ERROR = 0, WARN = 1, INFO = 2, DEBUG = 3, TRACE = 4 };
enum class ServoMode : uint8_t { AUTO = 0, MANUAL = 1, CLOCK = 2, HYBRID = 3 };
enum class GuidedState : uint8_t {
    IDLE = 0, LDR1_STEP, LDR1_REST, LDR2_STEP, LDR2_REST, DONE_PASS, DONE_FAIL
};

class ITrackerOutput {
public:
    virtual ~ITrackerOutput() = default;
    virtual void applyTracking(TrackingDecision decision, int deltaPercent, bool sensorsValid) = 0;
};

static const char* healthToString(SensorHealth h) {
    switch (h) {
        case SensorHealth::OK:             return "OK";
        case SensorHealth::SATURATED_LOW:  return "SATURATED_LOW";
        case SensorHealth::SATURATED_HIGH: return "SATURATED_HIGH";
        case SensorHealth::CHECK_WIRING:   return "CHECK WIRING";
        default:                           return "UNKNOWN";
    }
}

static const char* decisionToString(TrackingDecision d) {
    switch (d) {
        case TrackingDecision::HOLD:          return "HOLD";
        case TrackingDecision::LDR1_BRIGHTER: return "LDR1 BRIGHTER";
        case TrackingDecision::LDR2_BRIGHTER: return "LDR2 BRIGHTER";
        default:                              return "UNKNOWN";
    }
}

static const char* servoModeToString(ServoMode m) {
    switch (m) {
        case ServoMode::MANUAL: return "MANUAL";
        case ServoMode::CLOCK:  return "CLOCK";
        case ServoMode::HYBRID: return "HYBRID";
        default:                return "AUTO";
    }
}

static const char* levelToString(LogLevel l) {
    switch (l) {
        case LogLevel::ERROR: return "ERROR";
        case LogLevel::WARN:  return "WARN ";
        case LogLevel::INFO:  return "INFO ";
        case LogLevel::DEBUG: return "DEBUG";
        case LogLevel::TRACE: return "TRACE";
        default:              return "INFO ";
    }
}

static const char* resetReasonToString(esp_reset_reason_t reason) {
    switch (reason) {
        case ESP_RST_POWERON:   return "POWERON";
        case ESP_RST_EXT:       return "EXTERNAL_PIN";
        case ESP_RST_SW:        return "SOFTWARE";
        case ESP_RST_PANIC:     return "PANIC";
        case ESP_RST_INT_WDT:   return "INT_WDT";
        case ESP_RST_TASK_WDT:  return "TASK_WDT";
        case ESP_RST_WDT:       return "OTHER_WDT";
        case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
        case ESP_RST_BROWNOUT:  return "BROWNOUT";
        case ESP_RST_SDIO:      return "SDIO";
        default:                return "UNKNOWN";
    }
}

static uint16_t medianFilteredAvg(const uint16_t* samples, size_t n) {
    if (!samples || n == 0) return 0;
    uint16_t s[32];
    if (n > 32) n = 32;
    memcpy(s, samples, n * sizeof(uint16_t));
    for (size_t i = 1; i < n; ++i) {
        uint16_t key = s[i];
        size_t j = i;
        while (j > 0 && s[j - 1] > key) { s[j] = s[j - 1]; --j; }
        s[j] = key;
    }
    size_t start = (n >= 4) ? (n / 4) : 0;
    size_t end   = (n >= 4) ? (n - n / 4) : n;
    uint32_t sum = 0;
    for (size_t i = start; i < end; ++i) sum += s[i];
    size_t kept = end - start;
    return static_cast<uint16_t>((sum + kept / 2) / kept);
}

static int normalizePercent(uint16_t raw, uint16_t dark, uint16_t bright, bool brightIsHigh) {
    int32_t low  = brightIsHigh ? dark : bright;
    int32_t high = brightIsHigh ? bright : dark;
    if (high <= low) { low = 0; high = 4095; }
    int32_t pct = brightIsHigh
        ? ((static_cast<int32_t>(raw) - low) * 100) / (high - low)
        : ((high - static_cast<int32_t>(raw)) * 100) / (high - low);
    if (pct < 0) pct = 0;
    if (pct > 100) pct = 100;
    return static_cast<int>(pct);
}

static TrackingDecision evaluateDelta(int p1, int p2) {
    int d = p1 - p2;
    if (d > Config::DEADBAND_PCT)  return TrackingDecision::LDR1_BRIGHTER;
    if (d < -Config::DEADBAND_PCT) return TrackingDecision::LDR2_BRIGHTER;
    return TrackingDecision::HOLD;
}

static bool isDatePlausible(uint16_t y, uint8_t m, uint8_t d, uint8_t hh, uint8_t mm, uint8_t ss) {
    if (y < Config::RTC_MIN_YEAR || y > Config::RTC_MAX_YEAR) return false;
    if (m < 1 || m > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) return false;
    return true;
}

// ============================================================================
// 3. Global State, LDR Channel & MG996R Servo Controller
// ============================================================================
struct SavedWifi {
    char ssid[36];
    char pass[68];
};

struct MqttConfig {
    char host[96];
    uint16_t port;
    char user[48];
    char pass[68];
    char dev[24];
};

struct LdrChannel {
    uint8_t pin;
    const char* name;
    uint16_t win[Config::WINDOW_SIZE];
    size_t winHead = 0, winCount = 0;
    uint16_t stuckZeroCycles = 0;
    uint16_t raw = 0, mv = 0, minRaw = 0, maxRaw = 0;
    float emaRaw = -1.0f;
    float sd = 0.0f;
    int pct = 0;
    bool lowRangeAttn = false; // Auto-ranging: ADC_2_5db (<850 mV direct sun) vs ADC_11db (>1050 mV)
    SensorHealth health = SensorHealth::OK;
    uint16_t lastSamples[Config::ADC_SAMPLES];

    void begin() {
        analogReadResolution(Config::ADC_BITS);
        analogSetAttenuation(ADC_11db);
        (void)analogRead(pin);
        analogSetPinAttenuation(pin, ADC_11db);
        lowRangeAttn = false;
    }

    void resetStats() { winHead = 0; winCount = 0; stuckZeroCycles = 0; emaRaw = -1.0f; }

    void sample(uint16_t dark, uint16_t bright, bool bih) {
        uint32_t mvSum = 0;
        for (uint8_t i = 0; i < Config::ADC_SAMPLES; ++i) {
            uint16_t m = static_cast<uint16_t>(analogReadMilliVolts(pin));
            mvSum += m;
            if (lowRangeAttn) {
                // Map calibrated mV onto unified 0..4095 (3145 mV) scale so calibration & charts stay seamless
                uint32_t eq = (static_cast<uint32_t>(m) * 4095UL) / 3145UL;
                lastSamples[i] = static_cast<uint16_t>(eq > 4095UL ? 4095UL : eq);
            } else {
                lastSamples[i] = static_cast<uint16_t>(analogRead(pin));
            }
        }
        uint16_t medRaw = medianFilteredAvg(lastSamples, Config::ADC_SAMPLES);
        if (emaRaw < 0.0f) emaRaw = static_cast<float>(medRaw);
        else emaRaw = (emaRaw * 0.65f) + (static_cast<float>(medRaw) * 0.35f);
        raw = static_cast<uint16_t>(emaRaw + 0.5f);
        mv  = static_cast<uint16_t>(mvSum / Config::ADC_SAMPLES);

        // Auto-ranging ESP32 ADC attenuation for 3x finer resolution in bright outdoor sunlight.
        // Keep exit threshold (960 mV) safely below ~1050 mV ADC_2_5db hardware saturation ceiling.
        if (!lowRangeAttn && mv < 760 && mv > 0) {
            analogSetPinAttenuation(pin, ADC_2_5db);
            (void)analogRead(pin);
            lowRangeAttn = true;
        } else if (lowRangeAttn && mv >= 960) {
            analogSetPinAttenuation(pin, ADC_11db);
            (void)analogRead(pin);
            lowRangeAttn = false;
        }

        win[winHead] = raw;
        winHead = (winHead + 1) % Config::WINDOW_SIZE;
        if (winCount < Config::WINDOW_SIZE) ++winCount;

        minRaw = win[0]; maxRaw = win[0];
        uint32_t sum = 0;
        for (size_t i = 0; i < winCount; ++i) {
            if (win[i] < minRaw) minRaw = win[i];
            if (win[i] > maxRaw) maxRaw = win[i];
            sum += win[i];
        }
        float mean = static_cast<float>(sum) / static_cast<float>(winCount);
        float var = 0.0f;
        for (size_t i = 0; i < winCount; ++i) {
            float diff = static_cast<float>(win[i]) - mean;
            var += diff * diff;
        }
        sd = (winCount >= 2) ? sqrtf(var / static_cast<float>(winCount)) : 0.0f;

        // Only treat stuck-at-0 mV as CHECK_WIRING when brightIsHigh==true.
        // For standard 4-pin LM393 AO (bih==false), blazing sunlight pulls AO toward 0 mV -> SATURATED_LOW, NOT wiring fault!
        if (bih && raw == 0 && mv == 0) {
            if (stuckZeroCycles < 65535) ++stuckZeroCycles;
        } else {
            stuckZeroCycles = 0;
        }

        if (stuckZeroCycles >= Config::STUCK_ZERO_CYCLES || sd > Config::FLOATING_SD_RAW) {
            health = SensorHealth::CHECK_WIRING;
        } else if (raw <= Config::SAT_LOW_RAW || mv < Config::SAT_LOW_MV) {
            health = SensorHealth::SATURATED_LOW;
        } else if (raw >= Config::SAT_HIGH_RAW || mv > Config::SAT_HIGH_MV) {
            health = SensorHealth::SATURATED_HIGH;
        } else {
            health = SensorHealth::OK;
        }
        pct = normalizePercent(raw, dark, bright, bih);
    }
};

static void logf(LogLevel lvl, const char* tag, const char* fmt, ...) __attribute__((format(printf, 3, 4)));
static void handleSerialCommand(char* line);

class ServoTrackerOutput : public ITrackerOutput {
public:
    ServoMode mode = ServoMode::AUTO;
    int currentDeg = Config::SERVO_HOME_DEG;
    int targetDeg  = Config::SERVO_HOME_DEG;
    int trimDeg    = 0;
    int minDeg     = Config::SERVO_MIN_DEG;
    int maxDeg     = Config::SERVO_MAX_DEG;
    uint32_t lastPulseUs = 1500;
    uint32_t pwmOnMs     = 0;
    uint32_t moveCount   = 0;
    uint16_t dirChgInMin = 0;
    bool huntingSuspected = false;
    bool invert    = false;
    bool pwmActive = false;
    bool atLimit   = false;
    bool wrongDirSuspected = false;
    bool noResponseSuspected = false;
    bool safeLock  = false;       // Engaged after BROWNOUT reset: no PWM until a servo command or 60 s stable
    uint32_t armAtMs = 0;         // No PWM output before this millis() (boot inrush guard)
    uint32_t lockSinceMs = 0;

    int centerDeg() const { return (minDeg + maxDeg) / 2; }

    bool outputAllowed() const {
        return !safeLock && static_cast<int32_t>(millis() - armAtMs) >= 0;
    }

    void engageSafeLock() {
        safeLock = true;
        lockSinceMs = millis();
        mode = ServoMode::MANUAL;
        targetDeg = currentDeg;
        targetUs_ = currentUs_;
        curSpeedUs_ = Config::SERVO_MIN_STEP_US;
        releasePwm();
    }

    void releaseSafeLock() {
        safeLock = false;
        lastMoveMs_ = millis();
    }

    int      savedInitDeg = -1;
    bool     posDirty     = false;

    void begin() {
        ledcAttach(Config::PIN_SERVO_PWM, Config::SERVO_PWM_FREQ_HZ, Config::SERVO_PWM_RES_BITS);
        ledcWrite(Config::PIN_SERVO_PWM, 0);
        // Restore last settled physical position from NVS so first move after reboot NEVER slams to 90 deg!
        if (savedInitDeg >= minDeg && savedInitDeg <= maxDeg) {
            currentDeg = savedInitDeg;
        } else {
            currentDeg = centerDeg();
        }
        targetDeg  = currentDeg;
        currentUs_ = degToPulseUs(currentDeg);
        targetUs_  = currentUs_;
        lastPulseUs = currentUs_;
        pwmActive = false;
        lastMoveMs_ = millis();
    }

    void releasePwm() {
        ledcWrite(Config::PIN_SERVO_PWM, 0);
        pwmActive = false;
        curSpeedUs_ = Config::SERVO_MIN_STEP_US;
    }

    int physicalDeg() const {
        int p = currentDeg + trimDeg;
        if (p < 5) p = 5;
        if (p > 175) p = 175;
        return p;
    }

    void setLimits(int lo, int hi) {
        if (lo < Config::SERVO_HARD_MIN_DEG) lo = Config::SERVO_HARD_MIN_DEG;
        if (hi > Config::SERVO_HARD_MAX_DEG) hi = Config::SERVO_HARD_MAX_DEG;
        if (lo > hi - 10) {
            lo = Config::SERVO_MIN_DEG;
            hi = Config::SERVO_MAX_DEG;
        }
        minDeg = lo;
        maxDeg = hi;
        if (targetDeg < minDeg) targetDeg = minDeg;
        if (targetDeg > maxDeg) targetDeg = maxDeg;
        targetUs_ = degToPulseUs(targetDeg);
        atLimit = (targetDeg <= minDeg || targetDeg >= maxDeg);
    }

    bool setMinHere() {
        int lo = currentDeg;
        if (lo < Config::SERVO_HARD_MIN_DEG) lo = Config::SERVO_HARD_MIN_DEG;
        if (lo > maxDeg - 10) return false;
        minDeg = lo;
        atLimit = (targetDeg <= minDeg || targetDeg >= maxDeg);
        return true;
    }

    bool setMaxHere() {
        int hi = currentDeg;
        if (hi > Config::SERVO_HARD_MAX_DEG) hi = Config::SERVO_HARD_MAX_DEG;
        if (hi < minDeg + 10) return false;
        maxDeg = hi;
        atLimit = (targetDeg <= minDeg || targetDeg >= maxDeg);
        return true;
    }

    void resetLimits() {
        setLimits(Config::SERVO_MIN_DEG, Config::SERVO_MAX_DEG);
    }

    void goToCenter() {
        setMode(ServoMode::MANUAL);
        setTargetDeg(centerDeg());
    }

    void setCenterHere() {
        int phys = currentDeg + trimDeg;
        int ctr = centerDeg();
        int newTrim = phys - ctr;
        if (newTrim < -Config::SERVO_MAX_TRIM_DEG) newTrim = -Config::SERVO_MAX_TRIM_DEG;
        if (newTrim > Config::SERVO_MAX_TRIM_DEG)  newTrim = Config::SERVO_MAX_TRIM_DEG;
        trimDeg = newTrim;
        currentDeg = ctr;
        targetDeg  = ctr;
        currentUs_ = degToPulseUs(currentDeg);
        targetUs_  = currentUs_;
        atLimit = false;
        writePulseUs(currentUs_);
        lastMoveMs_ = millis();
    }

    void setTrimDeg(int t) {
        if (t < -Config::SERVO_MAX_TRIM_DEG) t = -Config::SERVO_MAX_TRIM_DEG;
        if (t > Config::SERVO_MAX_TRIM_DEG)  t = Config::SERVO_MAX_TRIM_DEG;
        trimDeg = t;
        targetUs_ = degToPulseUs(targetDeg);
        currentUs_ = degToPulseUs(currentDeg);
        writePulseUs(currentUs_);
        lastMoveMs_ = millis();
    }

    void setTargetDeg(int deg) {
        if (deg < minDeg) deg = minDeg;
        if (deg > maxDeg) deg = maxDeg;
        targetDeg = deg;
        targetUs_ = degToPulseUs(targetDeg);
        atLimit = (targetDeg <= minDeg || targetDeg >= maxDeg);
        if (!pwmActive && outputAllowed()) {
            // Re-enable cleanly at current pulse first & hold 2 frames (40 ms) so H-bridge settles before stepping
            curSpeedUs_ = Config::SERVO_MIN_STEP_US;
            rampTick_ = 0;
            wakeHoldFrames_ = 2;
            writePulseUs(currentUs_);
        }
        lastMoveMs_ = millis();
    }

    void setMode(ServoMode newMode) {
        mode = newMode;
        wrongDirCount_ = 0;
        wrongDirSuspected = false;
        noRespCycles_ = 0;
        noResponseSuspected = false;
        lastMoveMs_ = millis();
    }

    void applyTracking(TrackingDecision decision, int deltaPercent, bool sensorsValid) override {
        if (safeLock || mode != ServoMode::AUTO || !sensorsValid) return;

        int absDelta = abs(deltaPercent);
        if (decision == TrackingDecision::HOLD) {
            wrongDirCount_ = 0;
            wrongDirSuspected = false;
            noRespCycles_ = 0;
            noResponseSuspected = false;
            prevAbsDelta_ = absDelta;
            return;
        }

        if (movedLastCycle_ && !atLimit) {
            if (absDelta > prevAbsDelta_ + 1) {
                ++wrongDirCount_;
                noRespCycles_ = 0;
                noResponseSuspected = false;
                if (wrongDirCount_ >= 5 && !wrongDirSuspected) {
                    wrongDirSuspected = true;
                    logf(LogLevel::WARN, "SRVO", "Arah servo kemungkinan terbalik! Klik 'Balik Arah' (servo invert).");
                }
            } else if (absDelta < prevAbsDelta_) {
                wrongDirCount_ = 0;
                wrongDirSuspected = false;
                noRespCycles_ = 0;
                noResponseSuspected = false;
            } else if (absDelta >= 12 && absDelta == prevAbsDelta_) {
                if (noRespCycles_ < 250) ++noRespCycles_;
                if (noRespCycles_ >= 60 && !noResponseSuspected) {
                    noResponseSuspected = true;
                    logf(LogLevel::WARN, "SRVO", "Servo bergerak tapi selisih cahaya tak berubah 15 dtk — cek tuas/kabel sinyal MG996R.");
                }
            } else {
                noRespCycles_ = 0;
                noResponseSuspected = false;
            }
        }
        prevAbsDelta_ = absDelta;

        int stepDir = (decision == TrackingDecision::LDR1_BRIGHTER) ? 1 : -1;
        if (invert) stepDir = -stepDir;
        // Proportional step: smooth 1..4 deg per 250 ms cycle (4..16 deg/s tracking)
        int stepSize = (absDelta > 35) ? 4 : ((absDelta > 15) ? 2 : 1);
        int nextTarget = targetDeg + (stepDir * stepSize);
        if (nextTarget < minDeg) nextTarget = minDeg;
        if (nextTarget > maxDeg) nextTarget = maxDeg;

        movedLastCycle_ = (nextTarget != targetDeg);
        if (movedLastCycle_) {
            setTargetDeg(nextTarget);
        } else {
            atLimit = (targetDeg <= minDeg || targetDeg >= maxDeg);
        }
    }

    void updateSlew() {
        uint32_t now = millis();
        if (!outputAllowed()) {
            lastPwmTickMs_ = 0;
            return;
        }
        if (pwmActive) {
            if (lastPwmTickMs_ > 0) pwmOnMs += (now - lastPwmTickMs_);
            lastPwmTickMs_ = now;
        } else {
            lastPwmTickMs_ = 0;
        }
        // Reset hunting counter every 60 s
        if ((now - dirWinStartMs_) >= 60000UL) {
            dirWinStartMs_ = now;
            dirChgInMin = 0;
            huntingSuspected = false;
        }

        int32_t diffUs = static_cast<int32_t>(targetUs_) - static_cast<int32_t>(currentUs_);
        if (diffUs != 0) {
            if ((now - lastFrameMs_) >= Config::SERVO_FRAME_MS) {
                lastFrameMs_ = now;
                if (wakeHoldFrames_ > 0) {
                    --wakeHoldFrames_;
                    writePulseUs(currentUs_);
                    lastMoveMs_ = now;
                    return;
                }
                int8_t dir = (diffUs > 0) ? 1 : -1;
                if (lastMoveDir_ != 0 && dir != lastMoveDir_) {
                    ++dirChgInMin;
                    curSpeedUs_ = Config::SERVO_MIN_STEP_US;
                    rampTick_ = 0;
                    if (dirChgInMin >= 6 && !huntingSuspected) {
                        huntingSuspected = true;
                        logf(LogLevel::WARN, "SRVO", "Servo hunting terdeteksi (%u balik arah/menit)!", static_cast<unsigned>(dirChgInMin));
                    }
                }
                lastMoveDir_ = dir;

                // Gentle heavy-panel S-curve velocity ramp in microseconds per 20 ms frame:
                // Accelerates +1 us/frame every 3 frames (60 ms) from 1 -> 5 us/frame, and eases over last 60 us.
                int32_t rem = abs(diffUs);
                int desiredSpeed = (rem < 60) ? max(Config::SERVO_MIN_STEP_US, static_cast<int>(rem / 12)) : Config::SERVO_MAX_STEP_US;
                if (curSpeedUs_ < desiredSpeed) {
                    if (++rampTick_ >= 3) {
                        rampTick_ = 0;
                        ++curSpeedUs_;
                    }
                } else if (curSpeedUs_ > desiredSpeed) {
                    rampTick_ = 0;
                    --curSpeedUs_;
                }
                if (curSpeedUs_ < Config::SERVO_MIN_STEP_US) curSpeedUs_ = Config::SERVO_MIN_STEP_US;

                int32_t step = (rem < curSpeedUs_) ? rem : curSpeedUs_;
                currentUs_ = static_cast<uint32_t>(static_cast<int32_t>(currentUs_) + dir * step);
                int newDeg = pulseUsToDeg(currentUs_);
                if (newDeg != currentDeg) {
                    currentDeg = newDeg;
                    ++moveCount;
                    posDirty = true;
                }
                writePulseUs(currentUs_);
                lastMoveMs_ = now;
            }
        } else {
            curSpeedUs_ = Config::SERVO_MIN_STEP_US;
            rampTick_ = 0;
            if (currentDeg != targetDeg) {
                currentDeg = targetDeg;
                posDirty = true;
            }
            if (pwmActive && (now - lastMoveMs_) >= Config::SERVO_IDLE_OFF_MS) {
                releasePwm();
            }
        }
    }

    bool isMoving() const { return currentUs_ != targetUs_; }
    bool inSoftStart() const { return isMoving() && curSpeedUs_ < Config::SERVO_MAX_STEP_US; }

private:
    uint8_t  rampTick_       = 0;
    uint8_t  wakeHoldFrames_ = 0;
    uint32_t degToPulseUs(int logicalDeg) const {
        int physDeg = logicalDeg + trimDeg;
        if (physDeg < 5) physDeg = 5;
        if (physDeg > 175) physDeg = 175;
        return Config::SERVO_MIN_PULSE_US +
            (static_cast<uint32_t>(physDeg) * (Config::SERVO_MAX_PULSE_US - Config::SERVO_MIN_PULSE_US)) / 180UL;
    }

    int pulseUsToDeg(uint32_t us) const {
        if (us <= Config::SERVO_MIN_PULSE_US) return minDeg;
        uint32_t phys = ((us - Config::SERVO_MIN_PULSE_US) * 180UL + 1000UL) /
                        (Config::SERVO_MAX_PULSE_US - Config::SERVO_MIN_PULSE_US);
        int deg = static_cast<int>(phys) - trimDeg;
        if (deg < minDeg) deg = minDeg;
        if (deg > maxDeg) deg = maxDeg;
        return deg;
    }

    void writePulseUs(uint32_t pulseUs) {
        lastPulseUs = pulseUs;
        if (!outputAllowed()) return;
        uint32_t duty = (pulseUs * 65535UL) / 20000UL;
        ledcWrite(Config::PIN_SERVO_PWM, duty);
        pwmActive = true;
    }

    uint32_t currentUs_ = 1500;
    uint32_t targetUs_  = 1500;
    int curSpeedUs_ = Config::SERVO_MIN_STEP_US;
    uint32_t lastFrameMs_ = 0;
    uint32_t lastMoveMs_ = 0;
    uint32_t lastPwmTickMs_ = 0;
    uint32_t dirWinStartMs_ = 0;
    int8_t lastMoveDir_ = 0;
    int prevAbsDelta_ = 0;
    uint8_t wrongDirCount_ = 0;
    uint8_t noRespCycles_ = 0;
    bool movedLastCycle_ = false;
};

static LdrChannel gLdr1{Config::PIN_LDR1_AO, "LDR1"};
static LdrChannel gLdr2{Config::PIN_LDR2_AO, "LDR2"};
static ServoTrackerOutput gServo;

// RTC Slow Memory Crash Blackbox (survives brownout / WDT / software resets!)
struct CrashBlackbox {
    uint32_t magic;
    uint32_t upMs;
    int16_t deg;
    int16_t target;
    int16_t rssi;
    uint8_t moving;
    char lastCmd[24];
};
static RTC_NOINIT_ATTR CrashBlackbox gCrashBox;
constexpr uint32_t CRASH_BOX_MAGIC = 0x53544242UL; // "STBB"

static esp_reset_reason_t gResetReason = ESP_RST_UNKNOWN;
static bool gBrownoutDetected = false;
static uint32_t gBootCount = 0;
static uint32_t gBrownoutTotal = 0;
static uint32_t gWdtTotal = 0;
static uint32_t gPanicTotal = 0;
static char gLastCmd[48] = "-";

// Electrical, EMI, Tracking, Frozen & Loop diagnostics
static uint16_t gRailBaseMv = 0;
static uint16_t gMinRailMv = 0;
static int16_t  gLastSagMv = 0;
static uint32_t gLastSagLogMs = 0;
static float    gIdleNoiseEma = 0.0f;
static int16_t  gEmiDeltaSd = 0;
static uint32_t gLastEmiLogMs = 0;
static uint32_t gLoopMaxMs = 0;
static uint32_t gLoopPeakMs = 0;
static uint32_t gHoldSec = 0, gTrackSec = 0, gSatSec = 0;
static uint32_t gMqttFailCount = 0;
static int      gLastMqttRc = 0;
static uint32_t gLastCfPushMs = 0;
static uint32_t gCfPushOk = 0;
static uint32_t gCfPushFail = 0;
static uint32_t gCfBackoffMs = 0;
static int      gCfLastP1 = -100;
static int      gCfLastP2 = -100;
static bool     gNtpRequested = false;
static bool     gNtpSynced = false;
static bool     gEepromPresent = false;
static uint16_t gLdr1PrevRaw = 0, gLdr2PrevRaw = 0;
static uint32_t gLdr1SameSec = 0, gLdr2SameSec = 0;
static bool     gLdr1Frozen = false, gLdr2Frozen = false;

// Auto Night-Park state (RTC + sustained-dark confirmation, auto-wake at sunrise)
static int      gParkDeg       = Config::SERVO_HOME_DEG;
static bool     gNightParked   = false;
static uint32_t gDarkSinceMs   = 0;
static uint32_t gSunSinceMs    = 0;
static uint32_t gParkDarkSec   = 0;
static uint32_t gParkThrSec    = Config::NIGHT_PARK_DARK_MS / 1000UL;

// RTC Sun-Clock, NOAA Astronomical Physics & Hybrid Fusion state (does not alter AUTO LDR logic)
static uint16_t gClockStartMin  = 360;   // Default 06:00 (minutes from midnight)
static uint16_t gClockEndMin    = 1080;  // Default 18:00 (minutes from midnight)
static int      gHybridMaxBias  = 15;    // Default +-15 deg LDR fine-tune in HYBRID mode
static float    gHybridBiasF    = 0.0f;
static int      gHybridBiasDeg  = 0;
static int      gClockDeg       = Config::SERVO_HOME_DEG;
static bool     gClockDay       = false;
static int      gClockPct       = 0;
static bool     gClockRtcWarned = false;
static bool     gClockForceSync = true;  // Immediate move on mode switch / boot
static uint32_t gLastClockDecayMs = 0;

// Site coordinates & Lambert Cosine-Law energy-optimal deadband (saved in NVS)
static float    gGeoLat         = -6.20f;   // Default Jakarta / Indonesia (S = negative)
static float    gGeoLon         = 106.82f;  // Default Jakarta (E = positive)
static float    gGeoTz          = 7.0f;     // Default WIB (UTC+7)
static int      gCosineStepDeg  = 4;        // Lambert cos(4 deg)=99.76% -> saves ~75% servo power
static bool     gServoFreeMode  = false;    // Mode Bebas: bypass BATT_SAVE_PARK, Night-Park & deadband pauses
static int      gModeTrimOffsetDeg = 0;     // User offset (+-90 deg) when nudging inside CLOCK/HYBRID modes

// Dual XL4015 calibrated output voltages (saved in NVS, editable via `buck <xl1V> [xl2V]`)
// XL4015 #1 (Servo Buck): ~12.6V aki -> ~6.5V (+-0.3V) untuk MG996R
// XL4015 #2 (PV Clamp, max 36V IN): panel ~25V Voc -> ~17.0V (+-0.5V) agar INA219 #2 (<26V) aman & SCC tetap cas aki 12V
static float    gXl1OutV        = 6.5f;
static float    gXl2OutV        = 17.0f;

// Live Astronomical & Control Physics diagnostics
static float    gAstroElevDeg   = 0.0f;     // True solar elevation above horizon (deg)
static float    gAstroAzDeg     = 90.0f;    // True solar azimuth 0=N, 90=E, 180=S, 270=W (deg)
static float    gAstroEotMin    = 0.0f;     // Equation of Time (minutes)
static float    gAstroCosEffPct = 100.0f;   // True 3D Lambert cosine capture efficiency (%)
static float    gAstroAoiDeg    = 0.0f;     // True 3D Angle of Incidence between Sun & Panel Normal (deg)
static float    gClearSkyWm2    = 0.0f;     // Kasten-Young Air-Mass + Meinel clear-sky POA irradiance (W/m2)
static float    gLdrIrrWm2      = 0.0f;     // Measured CIE radiometric irradiance from LDR Lux (W/m2)
static float    gFusionWeight   = 0.0f;     // Complementary fusion confidence w in [0..1]
static float    gLdrLogErr      = 0.0f;     // Weber-Fechner log-ratio error ln(R2/R1)
static float    gPrevLogErr     = 0.0f;
static float    gLogErrDerivEma = 0.0f;
static uint32_t gLastPdMs       = 0;

static RTC_DS1307 gRtcDev;
static bool gI2cAlive = false, gRtcPresent = false, gRtcRunning = false, gRtcPlausible = false;
static uint16_t gRtcY = 2000;
static uint8_t gRtcMo = 1, gRtcD = 1, gRtcH = 0, gRtcMi = 0, gRtcS = 0;
static uint32_t gRtcFails = 0;

// ============================================================================
// 4c. INA219 High-Side 12V Shunt Power & 12V VRLA Battery Analytics (0x40)
// ============================================================================
struct Ina219Monitor {
    bool     present      = false;
    bool     ovf          = false;
    bool     overCurrent  = false;
    bool     overVolt     = false;
    bool     battLow      = false;
    bool     battCrit     = false;
    float    busV         = 0.0f;   // 12V bus voltage at VIN- (XL4015 IN+)
    float    shuntMv      = 0.0f;   // Voltage drop across R100 (0.1 ohm) shunt
    float    loadV        = 0.0f;   // Upstream SCC LOAD+ voltage (busV + shuntMv/1000)
    float    currentMa    = 0.0f;   // Live current (+ = discharge/load, - = reverse)
    float    avgMa        = 0.0f;   // Smoothed EMA current (mA)
    float    powerW       = 0.0f;   // Live power (W)
    float    dispBusV     = 0.0f;   // Responsive EMA voltage for smooth telemetry (V)
    float    dispMa       = 0.0f;   // Responsive EMA current for smooth telemetry (mA)
    float    dispW        = 0.0f;   // Responsive EMA power for smooth telemetry (W)
    float    peakMa       = 0.0f;   // Peak current spike captured (mA)
    float    peakW        = 0.0f;   // Peak power spike captured (W)
    float    minBusV      = 0.0f;   // Lowest 12V bus voltage seen
    float    maxBusV      = 0.0f;   // Highest 12V bus voltage seen
    float    idleBaseV      = 0.0f;   // Idle 12V baseline for 12V rail sag calculation
    float    idleBaseMa     = 0.0f;   // Idle 12V standby current (mA) when servo PWM is OFF
    float    vocEma         = 0.0f;   // I*R compensated open-circuit voltage EMA for stable VRLA SoC
    float    slowAvgMa      = 0.0f;   // Slow resting current EMA (mA) for stable estRunH across servo bursts
    bool     sccLoadDrop    = false;  // True when SCC LOAD+ lags PV+ by >=0.45V under light idle load
    float    prevTrendV     = 0.0f;   // 30-second resting voltage trend for dV/dt charge detection
    uint32_t trendTickMs    = 0;
    bool     dvRising       = false;
    int      sagMv          = 0;      // Worst 12V rail sag during load (mV)
    float    totalMah       = 0.0f;   // Cumulative charge passed through INA219 (mAh)
    float    totalWh        = 0.0f;   // Cumulative energy passed through INA219 (Wh)
    uint8_t  todayDay       = 0;      // RTC day-of-month for daily midnight reset
    float    todayMah       = 0.0f;   // Today's charge passed through INA219 (mAh)
    float    todayWh        = 0.0f;   // Today's energy passed through INA219 (Wh)
    uint32_t chargeSecToday = 0;      // Seconds spent in CHARGING/FLOAT today
    uint32_t lastChgTickMs  = 0;
    uint16_t chgMsAcc       = 0;
    float    mwhPerMove     = 0.0f;   // Efficiency: today's mWh per servo move
    float    estSunW        = 0.0f;   // Physics-estimated 20W panel yield (W)
    float    estSunWh       = 0.0f;   // Today's estimated solar yield (Wh)
    bool     stallTripped   = false;  // MG996R stall/jam protect tripped (>=1000mA for >=1.5s)
    uint32_t stallStartMs   = 0;
    bool     battSaveMode   = false;  // Low-battery auto-park (<11.60V effective for 30s, resume >=12.05V or solar charging)
    uint32_t battLowStartMs = 0;
    uint32_t battSaveOverrideUntilMs = 0; // Explicit mode command grace window (5 min)
    uint32_t lastSocStepMs  = 0;      // Rate-limit SoC step to <=1% per 5s
    bool     socInitialized = false;
    float    socAnchorV     = 0.0f;   // Hysteresis anchor voltage for SoC transitions
    float    effBattV       = 0.0f;   // Slow polarization/SCC-drop compensated resting VRLA estimate
    int      socPct         = 0;      // 12V VRLA (INCOE SA-20) State of Charge (%)
    int      needFullPct    = 100;    // Remaining % needed to reach 100% full
    float    needFullWh     = 0.0f;   // Estimated Wh needed to reach 100% usable capacity
    bool     isCharging     = false;  // True when CHARGING or FLOAT
    char     lastChgStr[28] = "--";   // Last RTC timestamp (YYYY-MM-DD HH:MM:SS) when charging
    int      estServo6vMa   = 0;      // Estimated XL4015 #1 (~6.5V) MG996R current (mA)
    float    estRunH        = 0.0f;   // Estimated remaining runtime (hours @ 50% DoD = 11Ah)
    uint32_t sampleCount    = 0;
    uint32_t lastSampleMs   = 0;
    uint32_t lastProbeMs    = 0;
    uint32_t lastSaveMs     = 0;
    uint32_t lastWarnMs     = 0;
    uint8_t  i2cErrStreak   = 0;
    const char* battState   = "OFFLINE"; // CHARGING | FLOAT | NORMAL | LOW | CRITICAL | OFFLINE

    static bool writeReg16(uint8_t reg, uint16_t val) {
        Wire.beginTransmission(Config::I2C_ADDR_INA219);
        Wire.write(reg);
        Wire.write(static_cast<uint8_t>((val >> 8) & 0xFF));
        Wire.write(static_cast<uint8_t>(val & 0xFF));
        return (Wire.endTransmission() == 0);
    }

    static bool readReg16(uint8_t reg, uint16_t* out) {
        Wire.beginTransmission(Config::I2C_ADDR_INA219);
        Wire.write(reg);
        if (Wire.endTransmission() != 0) return false;
        if (Wire.requestFrom(static_cast<int>(Config::I2C_ADDR_INA219), 2) != 2) return false;
        uint16_t hi = static_cast<uint16_t>(Wire.read());
        uint16_t lo = static_cast<uint16_t>(Wire.read());
        *out = static_cast<uint16_t>((hi << 8) | lo);
        return true;
    }

    bool begin() {
        // 32V bus, +-320mV shunt, 12-bit 16-sample avg (8.51 ms), continuous shunt+bus
        if (!writeReg16(0x00, 0x3E67)) { present = false; battState = "OFFLINE"; return false; }
        // Cal = 4096 (0x1000) for R100 (0.1 ohm): Current_LSB = 0.1 mA, Power_LSB = 2 mW
        if (!writeReg16(0x05, 0x1000)) { present = false; battState = "OFFLINE"; return false; }
        present = true;
        i2cErrStreak = 0;
        lastSampleMs = millis();
        lastSaveMs = lastSampleMs;
        return true;
    }

    void resetCounters() {
        totalMah = 0.0f;
        totalWh = 0.0f;
        todayMah = 0.0f;
        todayWh = 0.0f;
        chargeSecToday = 0;
        chgMsAcc = 0;
        lastChgTickMs = 0;
        mwhPerMove = 0.0f;
        estSunWh = 0.0f;
        peakMa = 0.0f;
        peakW = 0.0f;
        minBusV = busV;
        maxBusV = busV;
        sagMv = 0;
        sampleCount = 0;
    }

    static int estimateVrlaSoc(float v) {
        // 12V VRLA (INCOE SA-20) resting/loaded voltage curve
        if (v <= 11.60f) return 0;
        if (v >= 12.75f) return 100;
        if (v < 11.90f) return static_cast<int>(roundf((v - 11.60f) / 0.30f * 25.0f));
        if (v < 12.20f) return 25 + static_cast<int>(roundf((v - 11.90f) / 0.30f * 25.0f));
        if (v < 12.50f) return 50 + static_cast<int>(roundf((v - 12.20f) / 0.30f * 25.0f));
        return 75 + static_cast<int>(roundf((v - 12.50f) / 0.25f * 25.0f));
    }

    void sample(bool servoMoving, bool pwmActive, uint32_t moveCount,
                uint8_t rtcDay, bool rtcValid, bool sunDetected,
                uint32_t maxLux, float cosEffPct,
                bool pvPresent = false, float pvBusV = 0.0f, float pvMa = 0.0f,
                bool disableBattSave = false) {
        uint32_t now = millis();
        if (!present) {
            // Auto-recover INA219 Load (0x40) every 5s after transient EMI/disconnect
            if ((now - lastProbeMs) >= 5000UL) {
                lastProbeMs = now;
                Wire.beginTransmission(Config::I2C_ADDR_INA219);
                if (Wire.endTransmission() == 0 && begin()) {
                    logf(LogLevel::INFO, "I2C", "INA219 Load (0x%02X) pulih/terdeteksi kembali — pengukuran 12V aktif!", Config::I2C_ADDR_INA219);
                }
            }
            return;
        }
        uint16_t rawShunt = 0, rawBus = 0, rawCurr = 0;
        if (!readReg16(0x01, &rawShunt) || !readReg16(0x02, &rawBus)) {
            ++i2cErrStreak;
            if (i2cErrStreak >= 3) {
                present = false;
                battState = "OFFLINE";
                lastProbeMs = now;
                logf(LogLevel::WARN, "I2C", "INA219 Load (0x%02X) gagal dibaca 3x berturut-turut — akan auto-probe ulang tiap 5 dtk.", Config::I2C_ADDR_INA219);
            }
            return;
        }
        i2cErrStreak = 0;
        // Read current register; only rewrite calibration if INA219 unexpectedly reset its cal register
        if (readReg16(0x04, &rawCurr) && rawCurr == 0 && abs(static_cast<int16_t>(rawShunt)) >= 30) {
            (void)writeReg16(0x00, 0x3E67);
            (void)writeReg16(0x05, 0x1000);
        }

        float dtH = (lastSampleMs > 0 && now > lastSampleMs) ? (static_cast<float>(now - lastSampleMs) / 3600000.0f) : 0.0f;
        if (!isfinite(dtH) || dtH > 0.05f || dtH < 0.0f) dtH = 0.0f; // guard against huge jump
        lastSampleMs = now;

        // Daily midnight auto-reset via DS1307 RTC
        if (rtcValid && rtcDay >= 1 && rtcDay <= 31) {
            if (todayDay == 0) {
                todayDay = rtcDay;
            } else if (rtcDay != todayDay) {
                todayDay = rtcDay;
                todayMah = 0.0f;
                todayWh = 0.0f;
                chargeSecToday = 0;
                chgMsAcc = 0;
                estSunWh = 0.0f;
                logf(LogLevel::INFO, "PWR", "Reset statistik harian INA219 otomatis (tanggal %u).", static_cast<unsigned>(rtcDay));
            }
        }

        ovf = (rawBus & 0x0001) != 0;
        busV = static_cast<float>(rawBus >> 3) * 0.004f;
        shuntMv = static_cast<float>(static_cast<int16_t>(rawShunt)) * 0.01f;
        // ERP Sensor Sanity Guard: reject non-finite or physically impossible I2C glitches
        if (!isfinite(busV) || busV < 0.0f) busV = 0.0f;
        if (busV > 32.0f) busV = 32.0f;
        if (!isfinite(shuntMv)) shuntMv = 0.0f;
        if (shuntMv > 320.0f) shuntMv = 320.0f;
        if (shuntMv < -320.0f) shuntMv = -320.0f;
        // Guard against floating shunt noise when 12V rail is disconnected / OFF (< 5.0V)
        bool railOn = (busV >= 5.0f);
        if (!railOn) {
            shuntMv = 0.0f;
            loadV = busV;
            currentMa = 0.0f;
            powerW = 0.0f;
            avgMa = 0.0f;
            dispBusV = busV;
            dispMa = 0.0f;
            dispW = 0.0f;
            ovf = false;
        } else {
            loadV = busV + (shuntMv / 1000.0f);
            // Compute current directly from shuntMv / 0.1 ohm (= shuntMv * 10 mA) for noise-free signed precision
            currentMa = shuntMv * 10.0f;
            if (!isfinite(currentMa)) currentMa = 0.0f;
            if (currentMa > 5000.0f) currentMa = 5000.0f;
            if (currentMa < -5000.0f) currentMa = -5000.0f;
            if (fabsf(currentMa) < 1.5f) currentMa = 0.0f; // kill sub-1.5mA zero offset jitter
            powerW = busV * fabsf(currentMa) / 1000.0f;
            if (!isfinite(powerW) || powerW < 0.0f) powerW = 0.0f;
            if (minBusV < 5.0f || busV < minBusV) minBusV = busV;
            if (busV > maxBusV) maxBusV = busV;
            avgMa = (sampleCount == 0 || avgMa <= 0.1f) ? fabsf(currentMa) : ((avgMa * 0.85f) + (fabsf(currentMa) * 0.15f));
            if (dispBusV < 5.0f) {
                dispBusV = busV;
                dispMa = currentMa;
                dispW = powerW;
            } else {
                dispBusV = dispBusV * 0.75f + busV * 0.25f;
                dispMa   = dispMa   * 0.75f + currentMa * 0.25f;
                dispW    = dispW    * 0.75f + powerW * 0.25f;
            }
            if (idleBaseV < 5.0f) idleBaseV = busV;
        }
        ++sampleCount;

        if (fabsf(currentMa) <= 3500.0f && fabsf(currentMa) > peakMa) peakMa = fabsf(currentMa);
        if (powerW <= 60.0f && powerW > peakW) peakW = powerW;

        // 12V rail sag & idle current baseline tracking (idle vs active servo move; ignore unplugged cable < 8V!)
        if (!servoMoving && busV >= 8.0f) {
            idleBaseV = (idleBaseV < 8.0f) ? busV : (idleBaseV * 0.9f + busV * 0.1f);
            if (!pwmActive) {
                float absMa = fabsf(currentMa);
                idleBaseMa = (idleBaseMa <= 0.1f) ? absMa : (idleBaseMa * 0.9f + absMa * 0.1f);
            }
        } else if (servoMoving && idleBaseV >= 8.0f && busV >= 8.0f) {
            int dropMv = static_cast<int>(roundf((idleBaseV - busV) * 1000.0f));
            if (dropMv > sagMv) sagMv = dropMv;
        }

        // Cumulative & daily charge (mAh) & energy (Wh) passed through INA219 (reject EMI spikes)
        if (railOn && dtH > 0.0f && isfinite(currentMa) && isfinite(powerW) &&
            fabsf(currentMa) <= 3500.0f && powerW <= 60.0f) {
            float dMah = fabsf(currentMa) * dtH;
            float dWh  = powerW * dtH;
            if (isfinite(dMah) && dMah >= 0.0f) { totalMah += dMah; todayMah += dMah; }
            if (isfinite(dWh)  && dWh  >= 0.0f) { totalWh  += dWh;  todayWh  += dWh; }
        }
        mwhPerMove = (moveCount > 0) ? ((todayWh * 1000.0f) / static_cast<float>(moveCount)) : 0.0f;

        if (railOn && !servoMoving) {
            float curAbs = fmaxf(15.0f, fabsf(currentMa));
            slowAvgMa = (slowAvgMa <= 1.0f) ? curAbs : (slowAvgMa * 0.995f + curAbs * 0.005f);
        }

        // 12V VRLA State of Charge (polarization + SCC LOAD+ drop compensated & rate-limited EMA)
        // Note: INA219 #1 sits on SCC LOAD+ which can dip below BAT/PV+ under light idle or loose screw terminals.
        bool pvMeasuredCharging = pvPresent && (pvBusV >= 12.25f && pvMa >= 25.0f);
        if (!railOn) {
            vocEma = 0.0f;
            effBattV = 0.0f;
            sccLoadDrop = false;
            prevTrendV = 0.0f;
            dvRising = false;
            socInitialized = false;
            socAnchorV = 0.0f;
            socPct = 0;
            battState = "NO_12V";
        } else {
            // Continuous cliff-free OCV estimate (eliminates +-0.45V boundary snap & oscillation)
            float sccDropV = (pvPresent && pvBusV >= 12.0f && pvBusV <= 15.0f) ? fmaxf(0.0f, pvBusV - busV) : 0.0f;
            sccLoadDrop = (pvPresent && pvBusV >= 12.0f && pvBusV <= 15.0f && sccDropV >= 0.30f && fabsf(currentMa) < 150.0f);
            float irComp = (fabsf(currentMa) / 1000.0f) * 0.15f;
            float rawPvPol = (pvPresent && pvMa >= 50.0f) ? fminf(0.32f, (pvMa / 1000.0f) * 0.40f) : 0.0f;
            float netPvPol = fmaxf(0.0f, rawPvPol - sccDropV);
            float vocFromLoad = busV + irComp - netPvPol;
            float vocInst = vocFromLoad;
            if (pvPresent && pvBusV >= 12.0f && pvBusV <= 15.0f && pvMa >= 20.0f && fabsf(currentMa) < 150.0f) {
                float vocFromPv = pvBusV - fminf(0.45f, 0.14f + (pvMa / 1000.0f) * 0.45f);
                if (vocFromPv > vocInst) vocInst = vocFromPv;
            }
            if (vocEma < 5.0f) {
                vocEma = vocInst;
            } else if (!servoMoving) {
                float alpha = (fabsf(vocInst - vocEma) <= 0.02f) ? 0.01f : 0.02f;
                vocEma = vocEma * (1.0f - alpha) + vocInst * alpha;
            }
            effBattV = vocEma;
            if (prevTrendV < 5.0f) {
                prevTrendV = vocEma;
                trendTickMs = now;
            } else if ((now - trendTickMs) >= 30000UL) {
                dvRising = ((vocEma - prevTrendV) >= 0.015f);
                prevTrendV = vocEma;
                trendTickMs = now;
            }
            int targetSoc = estimateVrlaSoc(vocEma);
            if (!socInitialized) {
                socPct = targetSoc;
                socInitialized = true;
                socAnchorV = vocEma;
                lastSocStepMs = now;
            } else if (targetSoc != socPct && (now - lastSocStepMs) >= 5000UL &&
                       (fabsf(vocEma - socAnchorV) >= 0.015f || abs(targetSoc - socPct) >= 2)) {
                socPct += (targetSoc > socPct) ? 1 : -1;
                socAnchorV = vocEma;
                lastSocStepMs = now;
            }
            float effBus = sccLoadDrop ? fmaxf(busV, pvBusV - 0.15f) : busV;
            bool outdoorDaySolar = (maxLux >= 600UL && (!rtcValid || gAstroElevDeg > 3.0f));
            bool solarChgCond = pvPresent ? pvMeasuredCharging : (outdoorDaySolar || dvRising);
            if (effBus >= 13.10f) {
                battState = "CHARGING";
            } else if (effBus >= 12.80f && (!pvPresent || pvMeasuredCharging || dvRising)) {
                battState = "FLOAT";
            } else if (vocEma >= 11.95f && solarChgCond) {
                battState = "SOLAR_CHG";
            } else if (vocEma >= 12.10f) {
                battState = "NORMAL";
            } else if (vocEma >= 11.70f) {
                battState = "LOW";
            } else {
                battState = "CRITICAL";
            }
        }

        // Accumulate daily charging duration (CHARGING / FLOAT / SOLAR_CHG) & record last charge timestamp
        isCharging = (strcmp(battState, "CHARGING") == 0 ||
                      strcmp(battState, "FLOAT") == 0 ||
                      strcmp(battState, "SOLAR_CHG") == 0);
        needFullPct = (socPct < 100) ? (100 - socPct) : 0;
        needFullWh  = Config::BATT_USABLE_AH * 12.6f * (static_cast<float>(needFullPct) / 100.0f);
        if (isCharging) {
            if (rtcValid) {
                snprintf(lastChgStr, sizeof(lastChgStr), "%04u-%02u-%02u %02u:%02u:%02u",
                         static_cast<unsigned>(gRtcY), static_cast<unsigned>(gRtcMo),
                         static_cast<unsigned>(gRtcD), static_cast<unsigned>(gRtcH),
                         static_cast<unsigned>(gRtcMi), static_cast<unsigned>(gRtcS));
            }
            if (lastChgTickMs > 0 && now > lastChgTickMs && (now - lastChgTickMs) <= 5000UL) {
                uint32_t acc = static_cast<uint32_t>(chgMsAcc) + (now - lastChgTickMs);
                chargeSecToday += (acc / 1000UL);
                chgMsAcc = static_cast<uint16_t>(acc % 1000UL);
            }
            lastChgTickMs = now;
        } else {
            lastChgTickMs = 0;
        }

        // Physics-based Estimated Solar Yield (20W STC @ 1000 W/m2, CIE daylight efficacy 110 lm/W, 3D cos(AOI))
        if (sunDetected && maxLux >= 50UL) {
            float irrWm2 = static_cast<float>(maxLux) / 110.0f;
            float irrFactor = fminf(1.0f, irrWm2 / 1000.0f);
            float cosFactor = fmaxf(0.0f, fminf(1.0f, cosEffPct / 100.0f));
            estSunW = 20.0f * irrFactor * cosFactor;
        } else {
            estSunW = 0.0f;
        }
        if (dtH > 0.0f && estSunW > 0.0f) {
            estSunWh += estSunW * dtH;
        }

        // MG996R Auto Stall / Jam Protection (>=1000mA on 12V rail continuously for >=1500ms while PWM active & 12V energized)
        if (railOn && pwmActive && fabsf(currentMa) >= 1000.0f) {
            if (stallStartMs == 0) stallStartMs = now;
            else if ((now - stallStartMs) >= 1500UL && !stallTripped) {
                stallTripped = true;
            }
        } else {
            stallStartMs = 0;
        }

        // Low-Battery Auto-Park & Power-Save Guard (bypassed immediately in Mode Bebas or PV charging/override)
        bool overrideActive = disableBattSave || (battSaveOverrideUntilMs != 0 && static_cast<int32_t>(now - battSaveOverrideUntilMs) < 0);
        if (!disableBattSave && railOn && effBattV >= 5.0f && effBattV < 11.60f && !pvMeasuredCharging && !overrideActive) {
            if (battLowStartMs == 0) battLowStartMs = now;
            else if ((now - battLowStartMs) >= 30000UL && !battSaveMode) {
                battSaveMode = true;
            }
        } else {
            battLowStartMs = 0;
            if (battSaveMode && (disableBattSave || effBattV >= 12.05f || pvMeasuredCharging || overrideActive)) {
                battSaveMode = false;
            }
        }

        // Estimated XL4015 #1 servo-rail current (assuming ~88% buck efficiency at calibrated gXl1OutV ~6.5V)
        estServo6vMa = static_cast<int>(roundf((powerW * 0.88f / fmaxf(4.8f, gXl1OutV)) * 1000.0f));

        // Estimated remaining runtime on INCOE SA-20 22Ah (11Ah usable @ 50% DoD) using slow baseline current
        float remAh = Config::BATT_USABLE_AH * (static_cast<float>(socPct) / 100.0f);
        float avgA = fmaxf(0.02f, ((slowAvgMa > 1.0f) ? slowAvgMa : avgMa) / 1000.0f);
        estRunH = fminf(999.0f, remAh / avgA);

        // Fault thresholds (compensated effective battery voltage; only when 12V rail is energized > 5V)
        battCrit    = (railOn && effBattV >= 5.0f && effBattV < 11.55f && !pvMeasuredCharging);
        battLow     = (railOn && effBattV >= 5.0f && effBattV < 11.85f && !pvMeasuredCharging);
        overCurrent = (fabsf(currentMa) > 2500.0f);
        overVolt    = (busV > 15.00f);

        if ((overCurrent || overVolt || battCrit) && (now - lastWarnMs) >= 10000UL) {
            lastWarnMs = now;
            if (overCurrent) {
                logf(LogLevel::ERROR, "PWR", "INA219 OVERCURRENT! %.0f mA (%.2f W) — cek servo macet/short!", currentMa, powerW);
            } else if (overVolt) {
                logf(LogLevel::ERROR, "PWR", "INA219 OVERVOLTAGE! %.2f V — cek Solar Charge Controller!", busV);
            } else if (battCrit) {
                logf(LogLevel::WARN, "PWR", "Aki 12V KRITIS! %.2f V (SoC %d%%) — segera isi ulang.", busV, socPct);
            }
        }
    }
};
static Ina219Monitor gIna;

// ============================================================================
// 4c-2. INA219 High-Side PV Solar Panel Shunt Monitor (0x41 · Plug-and-Play)
//       Measures Panel Surya -> SCC PV+ directly when connected; falls back
//       gracefully to optical irradiance + cos(AOI) estimate when absent.
// ============================================================================
struct PvIna219Monitor {
    bool     present      = false;
    bool     ovf          = false;
    bool     overVolt     = false;
    bool     overCurrent  = false;
    float    busV         = 0.0f;   // Panel Surya voltage (V)
    float    shuntMv      = 0.0f;   // Shunt voltage across 0.1 ohm R100 (mV)
    float    currentMa    = 0.0f;   // Live PV current (mA)
    float    avgMa        = 0.0f;   // Smoothed EMA PV current (mA)
    float    powerW       = 0.0f;   // Live PV electrical power (W)
    float    dispBusV     = 0.0f;   // Responsive EMA PV voltage for smooth telemetry (V)
    float    dispMa       = 0.0f;   // Responsive EMA PV current for smooth telemetry (mA)
    float    dispW        = 0.0f;   // Responsive EMA PV power for smooth telemetry (W)
    float    peakMa       = 0.0f;   // Peak PV current captured (mA)
    float    peakW        = 0.0f;   // Peak PV power captured (W)
    float    minBusV      = 0.0f;   // Min PV voltage while illuminated (>1V)
    float    maxBusV      = 0.0f;   // Max PV voltage captured (Voc peak)
    float    totalMah     = 0.0f;   // Cumulative PV charge (mAh)
    float    totalWh      = 0.0f;   // Cumulative PV energy (Wh)
    uint8_t  todayDay     = 0;      // RTC day-of-month for daily midnight reset
    float    todayMah     = 0.0f;   // Today's PV charge (mAh)
    float    todayWh      = 0.0f;   // Today's PV energy (Wh)
    uint32_t sampleCount  = 0;
    uint32_t lastSampleMs = 0;
    uint32_t lastProbeMs  = 0;
    uint32_t lastWarnMs   = 0;
    uint8_t  i2cErrStreak = 0;
    TwoWire* bus          = &Wire;                      // Shared I2C-1 (GPIO21 SDA / GPIO22 SCL, 0x41 A0 bridged) primary matching 3D IRL rig; Wire1 fallback
    uint8_t  i2cAddr      = Config::I2C_ADDR_INA219_PV; // Auto-detects 0x41 on Wire (or 0x40/0x41 on Wire1)
    const char* pvState   = "OFFLINE"; // PRODUCING | OPEN_CIRCUIT | LOW_LIGHT | NIGHT_CUTOFF | OFFLINE

    const char* busName() const {
        return (bus == &Wire1) ? "Wire1(25/26)" : "Wire(21/22)";
    }

    bool writeReg16(uint8_t reg, uint16_t val) const {
        if (!bus) return false;
        bus->beginTransmission(i2cAddr);
        bus->write(reg);
        bus->write(static_cast<uint8_t>((val >> 8) & 0xFF));
        bus->write(static_cast<uint8_t>(val & 0xFF));
        return (bus->endTransmission() == 0);
    }

    bool readReg16(uint8_t reg, uint16_t* out) const {
        if (!bus) return false;
        bus->beginTransmission(i2cAddr);
        bus->write(reg);
        if (bus->endTransmission() != 0) return false;
        if (bus->requestFrom(static_cast<int>(i2cAddr), 2) != 2) return false;
        uint16_t hi = static_cast<uint16_t>(bus->read());
        uint16_t lo = static_cast<uint16_t>(bus->read());
        *out = static_cast<uint16_t>((hi << 8) | lo);
        return true;
    }

    bool beginOn(TwoWire* targetBus, uint8_t addr) {
        bus = targetBus;
        i2cAddr = addr;
        // 32V bus range (26V chip safe max), +-320mV shunt, 12-bit 16-sample avg
        if (!writeReg16(0x00, 0x3E67)) { present = false; pvState = "OFFLINE"; return false; }
        // Cal = 4096 (0x1000) for R100 (0.1 ohm)
        if (!writeReg16(0x05, 0x1000)) { present = false; pvState = "OFFLINE"; return false; }
        present = true;
        i2cErrStreak = 0;
        lastSampleMs = millis();
        pvState = "LOW_LIGHT";
        return true;
    }

    bool probeAndBegin() {
        // Priority 1: Shared Wire (GPIO21 SDA / GPIO22 SCL) at 0x41 (A0 bridged) — matches Tab 5 3D Rig IRL wiring!
        Wire.beginTransmission(Config::I2C_ADDR_INA219_PV);
        if (Wire.endTransmission() == 0 && beginOn(&Wire, Config::I2C_ADDR_INA219_PV)) {
            return true;
        }
        // Priority 2: Optional dedicated Wire1 (GPIO25 SDA / GPIO26 SCL) at 0x40 or 0x41
        const uint8_t w1Addrs[2] = { Config::I2C_ADDR_INA219, Config::I2C_ADDR_INA219_PV };
        for (uint8_t addr : w1Addrs) {
            Wire1.beginTransmission(addr);
            if (Wire1.endTransmission() == 0 && beginOn(&Wire1, addr)) {
                return true;
            }
        }
        present = false;
        pvState = "OFFLINE";
        return false;
    }
    void resetCounters() {
        totalMah = 0.0f;
        totalWh  = 0.0f;
        todayMah = 0.0f;
        todayWh  = 0.0f;
        peakMa   = 0.0f;
        peakW    = 0.0f;
        minBusV  = busV;
        maxBusV  = busV;
        sampleCount = 0;
    }

    void sample(uint8_t rtcDay, bool rtcValid) {
        uint32_t now = millis();
        if (!present) {
            // Non-blocking hot-detect every 5s across Wire1 (GPIO25/26: 0x40/0x41) and Wire (GPIO21/22: 0x41)
            if ((now - lastProbeMs) >= 5000UL) {
                lastProbeMs = now;
                if (probeAndBegin()) {
                    logf(LogLevel::INFO, "I2C", "INA219 #2 PV (0x%02X di %s) terdeteksi aktif — pengukuran panel surya nyata dimulai!", i2cAddr, busName());
                }
            }
            return;
        }

        uint16_t rawShunt = 0, rawBus = 0, rawCurr = 0;
        if (!readReg16(0x01, &rawShunt) || !readReg16(0x02, &rawBus)) {
            ++i2cErrStreak;
            if (i2cErrStreak >= 3) {
                present = false;
                busV = 0.0f;
                shuntMv = 0.0f;
                currentMa = 0.0f;
                powerW = 0.0f;
                avgMa = 0.0f;
                ovf = false;
                pvState = "OFFLINE";
                lastProbeMs = now;
            }
            return;
        }
        i2cErrStreak = 0;
        if (readReg16(0x04, &rawCurr) && rawCurr == 0 && abs(static_cast<int16_t>(rawShunt)) >= 30) {
            (void)writeReg16(0x00, 0x3E67);
            (void)writeReg16(0x05, 0x1000);
        }

        float dtH = (lastSampleMs > 0 && now > lastSampleMs) ? (static_cast<float>(now - lastSampleMs) / 3600000.0f) : 0.0f;
        if (!isfinite(dtH) || dtH > 0.05f || dtH < 0.0f) dtH = 0.0f;
        lastSampleMs = now;

        if (rtcValid && rtcDay >= 1 && rtcDay <= 31) {
            if (todayDay == 0) {
                todayDay = rtcDay;
            } else if (rtcDay != todayDay) {
                todayDay = rtcDay;
                todayMah = 0.0f;
                todayWh  = 0.0f;
                logf(LogLevel::INFO, "PWR", "Reset statistik harian INA219 PV otomatis (tanggal %u).", static_cast<unsigned>(rtcDay));
            }
        }

        ovf     = (rawBus & 0x0001) != 0;
        busV    = static_cast<float>(rawBus >> 3) * 0.004f;
        shuntMv = static_cast<float>(static_cast<int16_t>(rawShunt)) * 0.01f;
        if (!isfinite(busV) || busV < 0.0f) busV = 0.0f;
        if (busV > 32.0f) busV = 32.0f;
        if (!isfinite(shuntMv)) shuntMv = 0.0f;
        if (shuntMv > 320.0f) shuntMv = 320.0f;
        if (shuntMv < -320.0f) shuntMv = -320.0f;

        if (busV < 1.0f) {
            shuntMv   = 0.0f;
            currentMa = 0.0f;
            powerW    = 0.0f;
            avgMa     = 0.0f;
            dispBusV  = 0.0f;
            dispMa    = 0.0f;
            dispW     = 0.0f;
            ovf       = false;
            pvState   = "NIGHT_CUTOFF";
        } else {
            // Absolute magnitude tolerates either wiring polarity on PV+ shunt
            currentMa = fabsf(shuntMv * 10.0f);
            if (!isfinite(currentMa) || currentMa < 1.5f) currentMa = 0.0f;
            if (currentMa > 5000.0f) currentMa = 5000.0f;
            powerW = busV * currentMa / 1000.0f;
            if (!isfinite(powerW) || powerW < 0.0f) powerW = 0.0f;
            if (minBusV < 1.0f || busV < minBusV) minBusV = busV;
            if (busV > maxBusV) maxBusV = busV;
            avgMa = (sampleCount == 0 || avgMa <= 0.1f) ? currentMa : ((avgMa * 0.85f) + (currentMa * 0.15f));
            if (dispBusV < 1.0f) {
                dispBusV = busV;
                dispMa   = currentMa;
                dispW    = powerW;
            } else {
                dispBusV = dispBusV * 0.75f + busV * 0.25f;
                dispMa   = dispMa   * 0.75f + currentMa * 0.25f;
                dispW    = dispW    * 0.75f + powerW * 0.25f;
            }

            if (dispBusV >= 5.0f && dispMa >= 15.0f) pvState = "PRODUCING";
            else if (dispBusV >= 15.0f && dispMa < 15.0f) pvState = "OPEN_CIRCUIT";
            else pvState = "LOW_LIGHT";
        }
        ++sampleCount;

        bool sanePv = (currentMa <= 3500.0f && powerW <= 60.0f);
        if (sanePv && dispMa > peakMa) peakMa = dispMa;
        if (sanePv && dispW > peakW) peakW = dispW;

        if (dtH > 0.0f && sanePv && powerW > 0.0f && isfinite(currentMa) && isfinite(powerW)) {
            float dMah = currentMa * dtH;
            float dWh  = powerW * dtH;
            if (isfinite(dMah) && dMah >= 0.0f) { totalMah += dMah; todayMah += dMah; }
            if (isfinite(dWh)  && dWh  >= 0.0f) { totalWh  += dWh;  todayWh  += dWh; }
        }

        overVolt    = (busV > 24.5f);
        overCurrent = (currentMa > 3100.0f);
        if ((overVolt || overCurrent) && (now - lastWarnMs) >= 10000UL) {
            lastWarnMs = now;
            if (overVolt) logf(LogLevel::ERROR, "PWR", "INA219 PV OVERVOLTAGE! %.2f V mendekati batas 26V — turunkan trimpot XL4015 #2 ke ~%.1fV!", busV, gXl2OutV);
            else logf(LogLevel::ERROR, "PWR", "INA219 PV OVERCURRENT! %.0f mA mendekati batas 3.2A shunt R100!", currentMa);
        }
    }
};
static PvIna219Monitor gPvIna;

// ============================================================================
// 4d. UPS 5V QF-M6001-2 (2x18650) Auto-Detect ADC Voltage + Software Estimator
//     Matches 3D rig Stage c6 (ups_sense):
//       - GPIO32 (ADC1_CH4): 1:1 divider (2x 10k) -> UPS 18650 B+ (3.0..4.2V)
//       - GPIO33 (ADC1_CH5): 1:1 divider (2x 10k) -> UPS 5V+ IN USB-C (~5V)
//     Auto-detects stable divider presence; safely falls back to runtime
//     software estimation on Stage c1-c5 rigs without divider wiring.
// ============================================================================
struct UpsEstimator {
    static constexpr float CAP_CELL_MAH = 4400.0f; // 2x 18650 parallel (~2200mAh each @ 3.7V)
    static constexpr float DIV_RATIO    = 2.0f;    // 10k / 10k 1:1 resistor divider
    bool     hwDetected   = false;                 // True when GPIO32 divider reads stable 18650 voltage
    bool     charging     = false;                 // True when GPIO33 divider reads >= 4.1V USB-C input
    float    batV         = 0.0f;                  // Measured 18650 cell voltage (V) when hwDetected
    float    vinV         = 0.0f;                  // Measured UPS 5V USB-C input (V) when wired
    float    usedCellMah    = 0.0f;
    uint8_t  todayDay       = 0;                   // RTC day-of-month for daily midnight reset
    float    todayUsedMah   = 0.0f;                // Daily 18650 cell mAh discharged
    float    todayUsedWh    = 0.0f;                // Daily energy drawn from 5V UPS (Wh)
    float    todayChgWh     = 0.0f;                // Daily USB-C charging energy added (Wh)
    uint32_t chargeSecToday = 0;                   // Seconds spent charging today
    uint16_t chgMsAcc       = 0;
    uint32_t lastChgTickMs  = 0;
    float    useW           = 0.85f;               // Live ESP32+boost discharge draw (W)
    float    chgW           = 0.0f;                // Live USB-C charging power (W)
    int      estMa5v        = 145;
    int      pct            = 100;
    int      needFullPct    = 0;
    float    remH           = 19.0f;
    char     lastFullStr[28] = "--";
    char     lastChgStr[28]  = "--";
    uint32_t lastTickMs     = 0;
    uint32_t lastPctStepMs  = 0;
    bool     pctInitialized = false;
    uint8_t  hwConfirmCnt   = 0;
    uint8_t  hwLossCnt      = 0;

    void begin() {
        pinMode(Config::PIN_UPS_BAT_ADC, INPUT);
        pinMode(Config::PIN_UPS_VIN_ADC, INPUT);
        analogSetPinAttenuation(Config::PIN_UPS_BAT_ADC, ADC_11db);
        analogSetPinAttenuation(Config::PIN_UPS_VIN_ADC, ADC_11db);
    }

    static uint16_t readPinMvFiltered(uint8_t pin, uint16_t* outSpreadMv) {
        uint16_t s[32];
        for (size_t i = 0; i < 32; ++i) {
            uint32_t mv = analogReadMilliVolts(pin);
            s[i] = static_cast<uint16_t>(mv > 3300UL ? 3300UL : mv);
        }
        for (size_t i = 1; i < 32; ++i) {
            uint16_t key = s[i];
            size_t j = i;
            while (j > 0 && s[j - 1] > key) { s[j] = s[j - 1]; --j; }
            s[j] = key;
        }
        if (outSpreadMv) *outSpreadMv = static_cast<uint16_t>(s[24] - s[8]);
        uint32_t sum = 0;
        for (size_t i = 8; i < 24; ++i) sum += s[i];
        return static_cast<uint16_t>((sum + 8UL) / 16UL);
    }

    static int estimateLiIon18650Soc(float v, bool isCharging) {
        // Compensate slight charging polarization rise (~80mV) while USB-C charger is active
        float vc = isCharging ? (v - 0.08f) : v;
        if (vc <= 3.00f) return 0;
        if (vc >= 4.18f) return 100;
        if (vc < 3.30f) return static_cast<int>(roundf((vc - 3.00f) / 0.30f * 10.0f));
        if (vc < 3.55f) return 10 + static_cast<int>(roundf((vc - 3.30f) / 0.25f * 15.0f));
        if (vc < 3.70f) return 25 + static_cast<int>(roundf((vc - 3.55f) / 0.15f * 25.0f));
        if (vc < 3.85f) return 50 + static_cast<int>(roundf((vc - 3.70f) / 0.15f * 20.0f));
        if (vc < 4.00f) return 70 + static_cast<int>(roundf((vc - 3.85f) / 0.15f * 15.0f));
        return 85 + static_cast<int>(roundf((vc - 4.00f) / 0.18f * 15.0f));
    }

    void resetDaily() {
        todayUsedMah   = 0.0f;
        todayUsedWh    = 0.0f;
        todayChgWh     = 0.0f;
        chargeSecToday = 0;
        chgMsAcc       = 0;
        lastChgTickMs  = 0;
    }

    void markFull(bool rtcValid) {
        usedCellMah = 0.0f;
        if (!hwDetected) {
            pct = 100;
            needFullPct = 0;
        }
        if (rtcValid) {
            snprintf(lastFullStr, sizeof(lastFullStr), "%04u-%02u-%02u %02u:%02u:%02u",
                     static_cast<unsigned>(gRtcY), static_cast<unsigned>(gRtcMo),
                     static_cast<unsigned>(gRtcD), static_cast<unsigned>(gRtcH),
                     static_cast<unsigned>(gRtcMi), static_cast<unsigned>(gRtcS));
            strncpy(lastChgStr, lastFullStr, sizeof(lastChgStr) - 1);
            lastChgStr[sizeof(lastChgStr) - 1] = '\0';
        }
    }

    void update(uint32_t now, bool wifiOk, bool setupMode, bool rtcValid = false) {
        estMa5v = setupMode ? 175 : (wifiOk ? 145 : 85);
        // Convert 5V draw to 3.7V cell draw & battery power assuming ~85% boost efficiency
        float cellMa = static_cast<float>(estMa5v) * (5.0f / 3.7f) / 0.85f;
        useW = (static_cast<float>(estMa5v) * 5.0f / 1000.0f) / 0.85f;
        float dtH = 0.0f;
        if (lastTickMs > 0 && now > lastTickMs) {
            dtH = static_cast<float>(now - lastTickMs) / 3600000.0f;
            if (!isfinite(dtH) || dtH < 0.0f || dtH >= 0.05f) dtH = 0.0f;
        }
        lastTickMs = now;

        // Automatic midnight daily reset via DS1307 RTC
        if (rtcValid && gRtcD >= 1 && gRtcD <= 31) {
            if (todayDay == 0) {
                todayDay = gRtcD;
            } else if (gRtcD != todayDay) {
                todayDay = gRtcD;
                resetDaily();
                logf(LogLevel::INFO, "UPS", "Reset statistik harian UPS 5V otomatis (tanggal %u).", static_cast<unsigned>(gRtcD));
            }
        }

        // Sample GPIO32 (UPS B+ / 2) and GPIO33 (UPS 5V IN / 2) with floating-pin noise rejection
        uint16_t batSpread = 0, vinSpread = 0;
        uint16_t batPinMv = readPinMvFiltered(Config::PIN_UPS_BAT_ADC, &batSpread);
        uint16_t vinPinMv = readPinMvFiltered(Config::PIN_UPS_VIN_ADC, &vinSpread);

        bool batPlausible = (batPinMv >= 1300U && batPinMv <= 2250U && batSpread <= 90U);
        if (batPlausible) {
            hwLossCnt = 0;
            if (hwConfirmCnt < 3) ++hwConfirmCnt;
            float instBatV = (static_cast<float>(batPinMv) / 1000.0f) * DIV_RATIO;
            batV = (batV < 2.0f) ? instBatV : (batV * 0.94f + instBatV * 0.06f);
            if (!hwDetected && hwConfirmCnt >= 3) {
                hwDetected = true;
                pctInitialized = false;
                logf(LogLevel::INFO, "UPS", "Sensor pembagi tegangan UPS (GPIO32/33) terdeteksi! B+=%.2fV", batV);
            }
        } else {
            hwConfirmCnt = 0;
            if (hwDetected) {
                ++hwLossCnt;
                if (hwLossCnt >= 5) {
                    hwDetected = false;
                    pctInitialized = false;
                    batV = 0.0f;
                    vinV = 0.0f;
                    charging = false;
                    logf(LogLevel::WARN, "UPS", "Sinyal divider UPS GPIO32 hilang -> kembali ke estimasi software.");
                }
            } else {
                batV = 0.0f;
            }
        }

        bool vinPlausible = (vinPinMv >= 2050U && vinPinMv <= 2950U && vinSpread <= 120U);
        if (hwDetected && vinSpread <= 120U) {
            float instVinV = (static_cast<float>(vinPinMv) / 1000.0f) * DIV_RATIO;
            vinV = (vinV < 0.5f || instVinV < 2.0f) ? instVinV : (vinV * 0.85f + instVinV * 0.15f);
            charging = (vinPlausible && vinV >= 4.10f);
        } else {
            if (!hwDetected || vinSpread > 120U) vinV = 0.0f;
            charging = false;
        }

        if (hwDetected) {
            int targetPct = estimateLiIon18650Soc(batV, charging);
            if (targetPct < 0) targetPct = 0;
            if (targetPct > 100) targetPct = 100;
            if (!pctInitialized) {
                pct = targetPct;
                pctInitialized = true;
                lastPctStepMs = now;
            } else if (targetPct != pct && (now - lastPctStepMs) >= 5000UL) {
                pct += (targetPct > pct) ? 1 : -1;
                lastPctStepMs = now;
            }
            usedCellMah = CAP_CELL_MAH * (static_cast<float>(100 - pct) / 100.0f);
            if (charging && pct >= 99 && rtcValid) {
                snprintf(lastFullStr, sizeof(lastFullStr), "%04u-%02u-%02u %02u:%02u:%02u",
                         static_cast<unsigned>(gRtcY), static_cast<unsigned>(gRtcMo),
                         static_cast<unsigned>(gRtcD), static_cast<unsigned>(gRtcH),
                         static_cast<unsigned>(gRtcMi), static_cast<unsigned>(gRtcS));
            }
        } else {
            if (dtH > 0.0f && !charging) {
                usedCellMah += cellMa * dtH;
                if (usedCellMah > CAP_CELL_MAH) usedCellMah = CAP_CELL_MAH;
            }
            float remMahEst = CAP_CELL_MAH - usedCellMah;
            if (remMahEst < 0.0f) remMahEst = 0.0f;
            pct = static_cast<int>(roundf((remMahEst / CAP_CELL_MAH) * 100.0f));
            if (pct < 0) pct = 0;
            if (pct > 100) pct = 100;
        }

        // Track charge vs discharge daily metrics (matches Tab 1 UPS 5V & Tab 2 ledgers)
        chgW = charging ? (pct >= 99 ? 0.25f : 2.50f) : 0.0f;
        if (charging) {
            if (rtcValid) {
                snprintf(lastChgStr, sizeof(lastChgStr), "%04u-%02u-%02u %02u:%02u:%02u",
                         static_cast<unsigned>(gRtcY), static_cast<unsigned>(gRtcMo),
                         static_cast<unsigned>(gRtcD), static_cast<unsigned>(gRtcH),
                         static_cast<unsigned>(gRtcMi), static_cast<unsigned>(gRtcS));
            }
            if (lastChgTickMs > 0 && now > lastChgTickMs) {
                uint32_t dMs = now - lastChgTickMs;
                if (dMs < 15000UL) {
                    uint32_t tot = static_cast<uint32_t>(chgMsAcc) + dMs;
                    chargeSecToday += tot / 1000UL;
                    chgMsAcc = static_cast<uint16_t>(tot % 1000UL);
                }
            }
            lastChgTickMs = now;
            if (dtH > 0.0f && isfinite(chgW)) {
                todayChgWh += chgW * dtH;
            }
        } else {
            lastChgTickMs = 0;
            if (dtH > 0.0f && isfinite(cellMa) && isfinite(useW)) {
                todayUsedMah += cellMa * dtH;
                todayUsedWh  += useW * dtH;
            }
        }

        needFullPct = 100 - pct;
        float remMah = CAP_CELL_MAH * (static_cast<float>(pct) / 100.0f);
        remH = (cellMa > 1.0f) ? (remMah / cellMa) : 0.0f;
    }
};
static UpsEstimator gUps;

static Preferences gPrefs;
static uint16_t gDark1 = Config::DEFAULT_DARK_RAW, gBright1 = Config::DEFAULT_BRIGHT_RAW;
static uint16_t gDark2 = Config::DEFAULT_DARK_RAW, gBright2 = Config::DEFAULT_BRIGHT_RAW;
static bool gBih1 = true, gBih2 = true, gCalibrated = false;

static GuidedState gGuideState = GuidedState::IDLE;
static uint32_t gGuideStartMs = 0;
static uint16_t gBase1 = 0, gBase2 = 0, gMeas1 = 0, gMeas2 = 0;
static bool gPass1 = false, gPass2 = false;
static bool gGuideIndoorMode1 = false, gGuideIndoorMode2 = false;
static char gGuidePrompt[176] = "Siap";

static LogLevel gLogLevel = LogLevel::INFO;
static bool gStreamOn = true;

// Network, Saved WiFi, Captive Portal & MQTT state
static SavedWifi gSavedWifis[Config::MAX_SAVED_WIFI];
static size_t gSavedWifiCount = 0;
static MqttConfig gMqttCfg = {"", 8883, "", "", "rig1"};

static bool gSetupMode = false;
static bool gBootSetupMode = true; // true = langsung buka SolarTracker-Setup tiap awal hidup (bisa diubah via portal / 'wifi boot auto')
static bool gPortalRoutesInit = false;
static DNSServer gDns;
static WebServer gPortalServer(80);
static bool gPendingExitSetup = false;
static uint32_t gPendingExitMs = 0;

static WiFiClientSecure gTlsClient;
static WiFiClient gPlainClient;
static PubSubClient gMqtt;
static uint32_t gMqttReconnCount = 0;
static uint32_t gWifiDiscCount = 0;
static uint32_t gLastNetCheckMs = 0;
static bool gPublishingLog = false;

// Ring buffer for pre-MQTT boot/important logs so AI/Web UI sees full boot trace after MQTT connects
constexpr size_t BOOT_LOG_CAP = 14;
static char gBootLogs[BOOT_LOG_CAP][216];
static size_t gBootLogCount = 0;
static bool gBootLogsFlushed = false;

static char gTopicStatus[64];
static char gTopicTelem[64];
static char gTopicLog[64];
static char gTopicCmd[64];

static uint32_t gBootBtnDownMs = 0;
static bool gBootBtnWasDown = false;

// ============================================================================
// 4. Logging (Serial + Important Event Forwarding to MQTT) & RTC Helpers
// ============================================================================
static void formatRtcStr(char* out, size_t n) {
    if (!gRtcPresent) { snprintf(out, n, "NO-RTC             "); return; }
    snprintf(out, n, "%04u-%02u-%02u %02u:%02u:%02u", gRtcY, gRtcMo, gRtcD, gRtcH, gRtcMi, gRtcS);
}

static bool isPeriodicTag(const char* tag) {
    return (strcmp(tag, "LDR1") == 0 || strcmp(tag, "LDR2") == 0 || strcmp(tag, "DIFF") == 0);
}

static void logf(LogLevel lvl, const char* tag, const char* fmt, ...) {
    if (static_cast<uint8_t>(lvl) > static_cast<uint8_t>(gLogLevel)) return;
    char msg[160];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(msg, sizeof(msg), fmt, ap);
    va_end(ap);

    char rtcStr[24];
    formatRtcStr(rtcStr, sizeof(rtcStr));

    char line[216];
    snprintf(line, sizeof(line), "[%06lu][%s][%s][%-4s] %s",
             static_cast<unsigned long>(millis()), rtcStr, levelToString(lvl), tag, msg);

    Serial.println(line);

    bool important = (lvl <= LogLevel::WARN) || !isPeriodicTag(tag);
    if (important && !gBootLogsFlushed && gBootLogCount < BOOT_LOG_CAP) {
        strncpy(gBootLogs[gBootLogCount], line, sizeof(gBootLogs[0]) - 1);
        gBootLogs[gBootLogCount][sizeof(gBootLogs[0]) - 1] = '\0';
        ++gBootLogCount;
    }

    // Forward all WARN/ERROR and important non-periodic events to MQTT log topic for AI debugging
    if (!gPublishingLog && !gSetupMode && gMqtt.connected() && important) {
        gPublishingLog = true;
        gMqtt.publish(gTopicLog, line, false);
        gPublishingLog = false;
    }
}

static uint8_t  gLastWifiDiscReason = 0;
static uint8_t  gWifiRetryCount     = 0;
static uint8_t  gWifiFailoverCycles = 0;
static uint32_t gWifiLastAttemptMs  = 0;
static uint32_t gMqttNextRetryMs    = 0;
static uint32_t gMqttBackoffMs      = Config::NET_RETRY_MS;
static uint32_t gLastSetupRetryMs   = 0;

static const char* wifiReasonToString(uint8_t r) {
    switch (r) {
        case 0:   return "OK";
        case 2:   return "AUTH_EXPIRE";
        case 4:   return "ASSOC_EXPIRE";
        case 8:   return "ASSOC_LEAVE";
        case 15:  return "4WAY_HANDSHAKE_TIMEOUT (cek password)";
        case 200: return "BEACON_TIMEOUT (sinyal lemah/jauh)";
        case 201: return "NO_AP_FOUND (SSID tdk ada / 5GHz?)";
        case 202: return "AUTH_FAIL (password salah)";
        case 203: return "ASSOC_FAIL";
        case 204: return "HANDSHAKE_TIMEOUT";
        case 205: return "CONNECTION_FAIL";
        default:  return "OTHER";
    }
}

static void onWiFiEvent(WiFiEvent_t event, WiFiEventInfo_t info) {
    if (event == ARDUINO_EVENT_WIFI_STA_GOT_IP) {
        gWifiRetryCount = 0;
        gWifiFailoverCycles = 0;
        gWifiLastAttemptMs = 0;
        gLastWifiDiscReason = 0;
        gMqttBackoffMs = Config::NET_RETRY_MS;
        gMqttNextRetryMs = 0;
        logf(LogLevel::INFO, "WIFI", "GOT_IP=%s GW=%s RSSI=%d dBm CH=%ld",
             WiFi.localIP().toString().c_str(), WiFi.gatewayIP().toString().c_str(),
             WiFi.RSSI(), static_cast<long>(WiFi.channel()));
    } else if (event == ARDUINO_EVENT_WIFI_STA_LOST_IP) {
        logf(LogLevel::WARN, "WIFI", "LOST_IP (DHCP lease hilang, akan mencoba pulih otomatis)");
    } else if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) {
        ++gWifiDiscCount;
        gLastWifiDiscReason = info.wifi_sta_disconnected.reason;
        logf(LogLevel::WARN, "WIFI", "DISCONNECTED (reason=%u %s, total_disc=%lu)",
             static_cast<unsigned>(gLastWifiDiscReason),
             wifiReasonToString(gLastWifiDiscReason),
             static_cast<unsigned long>(gWifiDiscCount));
    }
}

// ============================================================================
// 4b. AT24C32 (0x50) Offline Blackbox Logger (32 slots x 32 bytes = 1 KB)
// ============================================================================
constexpr uint16_t BB_MAGIC = 0x5354; // "ST"
constexpr uint16_t BB_SLOTS = 32;
constexpr uint16_t BB_REC_SZ = 32;

static bool eepromWriteBytes(uint16_t memAddr, const uint8_t* data, size_t len) {
    if (!gEepromPresent || len > 32) return false;
    Wire.beginTransmission(Config::I2C_ADDR_AT24C32);
    Wire.write(static_cast<uint8_t>(memAddr >> 8));
    Wire.write(static_cast<uint8_t>(memAddr & 0xFF));
    Wire.write(data, len);
    bool ok = (Wire.endTransmission() == 0);
    delay(6); // AT24C32 internal write cycle (5 ms max)
    return ok;
}

static bool eepromReadBytes(uint16_t memAddr, uint8_t* out, size_t len) {
    if (!gEepromPresent) return false;
    Wire.beginTransmission(Config::I2C_ADDR_AT24C32);
    Wire.write(static_cast<uint8_t>(memAddr >> 8));
    Wire.write(static_cast<uint8_t>(memAddr & 0xFF));
    if (Wire.endTransmission() != 0) return false;
    size_t got = Wire.requestFrom(static_cast<int>(Config::I2C_ADDR_AT24C32), static_cast<int>(len));
    if (got != len) return false;
    for (size_t i = 0; i < len; ++i) out[i] = static_cast<uint8_t>(Wire.read());
    return true;
}

static void eepromAppendEvent(const char* eventText) {
    if (!gEepromPresent || !eventText) return;
    uint8_t hdr[4] = {0};
    uint16_t idx = 0;
    if (eepromReadBytes(0, hdr, 4) && (static_cast<uint16_t>((hdr[0] << 8) | hdr[1]) == BB_MAGIC)) {
        idx = static_cast<uint16_t>((hdr[2] << 8) | hdr[3]);
    }
    uint16_t slot = idx % BB_SLOTS;
    char rec[BB_REC_SZ];
    memset(rec, 0, sizeof(rec));
    snprintf(rec, sizeof(rec), "%02u:%02u %s", gRtcH, gRtcMi, eventText);
    if (eepromWriteBytes(static_cast<uint16_t>(BB_REC_SZ * (slot + 1)), reinterpret_cast<const uint8_t*>(rec), BB_REC_SZ)) {
        ++idx;
        hdr[0] = static_cast<uint8_t>(BB_MAGIC >> 8);
        hdr[1] = static_cast<uint8_t>(BB_MAGIC & 0xFF);
        hdr[2] = static_cast<uint8_t>(idx >> 8);
        hdr[3] = static_cast<uint8_t>(idx & 0xFF);
        eepromWriteBytes(0, hdr, 4);
    }
}

static void eepromDumpEvents() {
    if (!gEepromPresent) { logf(LogLevel::WARN, "EPRM", "AT24C32 (0x50) tidak terdeteksi."); return; }
    uint8_t hdr[4] = {0};
    if (!eepromReadBytes(0, hdr, 4) || (static_cast<uint16_t>((hdr[0] << 8) | hdr[1]) != BB_MAGIC)) {
        logf(LogLevel::INFO, "EPRM", "Blackbox EEPROM masih kosong.");
        return;
    }
    uint16_t total = static_cast<uint16_t>((hdr[2] << 8) | hdr[3]);
    uint16_t count = (total < BB_SLOTS) ? total : BB_SLOTS;
    uint16_t start = (total >= BB_SLOTS) ? (total % BB_SLOTS) : 0;
    logf(LogLevel::INFO, "EPRM", "=== BLACKBOX EEPROM 0x50 (%u/%u event) ===", static_cast<unsigned>(count), static_cast<unsigned>(total));
    for (uint16_t i = 0; i < count; ++i) {
        uint16_t slot = (start + i) % BB_SLOTS;
        char rec[BB_REC_SZ + 1];
        memset(rec, 0, sizeof(rec));
        if (eepromReadBytes(static_cast<uint16_t>(BB_REC_SZ * (slot + 1)), reinterpret_cast<uint8_t*>(rec), BB_REC_SZ)) {
            rec[BB_REC_SZ] = '\0';
            logf(LogLevel::INFO, "EPRM", "#%02u %s", static_cast<unsigned>(i + 1), rec);
        }
    }
}

static void eepromClearEvents() {
    if (!gEepromPresent) return;
    uint8_t hdr[4] = { static_cast<uint8_t>(BB_MAGIC >> 8), static_cast<uint8_t>(BB_MAGIC & 0xFF), 0, 0 };
    eepromWriteBytes(0, hdr, 4);
    logf(LogLevel::INFO, "EPRM", "Blackbox EEPROM 0x50 dikosongkan.");
}

static bool probeI2cOn(TwoWire& wireBus, uint8_t addr) {
    wireBus.beginTransmission(addr);
    return (wireBus.endTransmission() == 0);
}

static bool probeI2c(uint8_t addr) {
    return probeI2cOn(Wire, addr);
}

static void scanI2c() {
    gRtcPresent = false;
    gEepromPresent = false;
    gIna.present = false;
    gPvIna.present = false;
    uint8_t count = 0;
    logf(LogLevel::INFO, "I2C", "Memindai bus I2C-1 Wire (SDA=%u, SCL=%u)...", Config::PIN_I2C_SDA, Config::PIN_I2C_SCL);
    for (uint8_t a = 1; a < 127; ++a) {
        if (probeI2cOn(Wire, a)) {
            ++count;
            if (a == Config::I2C_ADDR_DS1307) {
                gRtcPresent = true;
                logf(LogLevel::INFO, "I2C", "Wire(21/22): Ditemukan 0x%02X (RTC DS1307)", a);
            } else if (a == Config::I2C_ADDR_AT24C32) {
                gEepromPresent = true;
                logf(LogLevel::INFO, "I2C", "Wire(21/22): Ditemukan 0x%02X (AT24C32 EEPROM)", a);
            } else if (a == Config::I2C_ADDR_INA219) {
                if (gIna.begin()) {
                    logf(LogLevel::INFO, "I2C", "Wire(21/22): Ditemukan 0x%02X (INA219 #1 Load 12V Shunt 0.1ohm)", a);
                }
            } else if (a == Config::I2C_ADDR_INA219_PV) {
                if (gPvIna.beginOn(&Wire, a)) {
                    logf(LogLevel::INFO, "I2C", "Wire(21/22): Ditemukan 0x%02X (INA219 #2 PV Panel Surya Shunt 0.1ohm)", a);
                }
            } else {
                logf(LogLevel::INFO, "I2C", "Wire(21/22): Ditemukan perangkat di 0x%02X", a);
            }
        }
    }

    logf(LogLevel::INFO, "I2C", "Memindai bus I2C-2 Wire1 (SDA=%u, SCL=%u)...", Config::PIN_I2C2_SDA, Config::PIN_I2C2_SCL);
    for (uint8_t a = 1; a < 127; ++a) {
        if (probeI2cOn(Wire1, a)) {
            ++count;
            if (!gPvIna.present && (a == Config::I2C_ADDR_INA219 || a == Config::I2C_ADDR_INA219_PV)) {
                if (gPvIna.beginOn(&Wire1, a)) {
                    logf(LogLevel::INFO, "I2C", "Wire1(25/26): Ditemukan 0x%02X (INA219 #2 PV Panel Surya Shunt 0.1ohm)", a);
                }
            } else {
                logf(LogLevel::INFO, "I2C", "Wire1(25/26): Ditemukan perangkat di 0x%02X", a);
            }
        }
    }
    // Scan dedicated I2C1 (SDA=25, SCL=26) for INA219 #2 PV (auto-detects 0x40 or 0x41)
    logf(LogLevel::INFO, "I2C", "Memindai bus I2C2 (SDA=%u, SCL=%u) untuk INA219 PV...", Config::PIN_I2C2_SDA, Config::PIN_I2C2_SCL);
    for (uint8_t a = 1; a < 127; ++a) {
        Wire1.beginTransmission(a);
        if (Wire1.endTransmission() == 0) {
            ++count;
            if ((a == Config::I2C_ADDR_INA219 || a == Config::I2C_ADDR_INA219_PV) && !gPvIna.present) {
                if (gPvIna.beginOn(&Wire1, a)) {
                    logf(LogLevel::INFO, "I2C", "Ditemukan 0x%02X di Wire1 25/26 (INA219 #2 PV Panel Surya Shunt 0.1ohm)", a);
                }
            } else {
                logf(LogLevel::INFO, "I2C", "Ditemukan perangkat di Wire1 0x%02X", a);
            }
        }
    }
    gI2cAlive = (count > 0);
}

static void updateRtc() {
    if (!probeI2c(Config::I2C_ADDR_DS1307)) {
        ++gRtcFails;
        if (gRtcFails == 3) {
            logf(LogLevel::WARN, "RTC", "Pembacaan RTC gagal di 0x68. Cek kabel SDA=21/SCL=22.");
        }
        return;
    }
    gRtcPresent = true;
    gI2cAlive = true;
    gRtcRunning = gRtcDev.isrunning();
    DateTime now = gRtcDev.now();
    gRtcY = now.year(); gRtcMo = now.month(); gRtcD = now.day();
    gRtcH = now.hour(); gRtcMi = now.minute(); gRtcS = now.second();
    gRtcPlausible = isDatePlausible(gRtcY, gRtcMo, gRtcD, gRtcH, gRtcMi, gRtcS);
}

static bool setRtcDateTime(uint16_t y, uint8_t mo, uint8_t d, uint8_t h, uint8_t mi, uint8_t s) {
    if (!isDatePlausible(y, mo, d, h, mi, s) || !probeI2c(Config::I2C_ADDR_DS1307)) return false;
    gRtcDev.adjust(DateTime(y, mo, d, h, mi, s));
    updateRtc();
    logf(LogLevel::INFO, "RTC", "Waktu RTC diatur ke %04u-%02u-%02u %02u:%02u:%02u", gRtcY, gRtcMo, gRtcD, gRtcH, gRtcMi, gRtcS);
    return true;
}

// ============================================================================
// 5. Persistent NVS (Calibration, Boot Counters, Saved WiFi & MQTT Config)
// ============================================================================
static void loadCalAndCounters() {
    if (gPrefs.begin(Config::NVS_CAL_NS, false)) {
        gDark1         = gPrefs.getUShort("dark1", Config::DEFAULT_DARK_RAW);
        gBright1       = gPrefs.getUShort("bright1", Config::DEFAULT_BRIGHT_RAW);
        gDark2         = gPrefs.getUShort("dark2", Config::DEFAULT_DARK_RAW);
        gBright2       = gPrefs.getUShort("bright2", Config::DEFAULT_BRIGHT_RAW);
        gBih1          = gPrefs.getBool("bih1", true);
        gBih2          = gPrefs.getBool("bih2", true);
        gCalibrated    = gPrefs.getBool("cal_ok", false);
        gServo.invert  = gPrefs.getBool("srv_inv", false);
        gServo.trimDeg = gPrefs.getInt("srv_trim", 0);
        int savedMin   = gPrefs.getInt("srv_min", Config::SERVO_MIN_DEG);
        int savedMax   = gPrefs.getInt("srv_max", Config::SERVO_MAX_DEG);
        gServo.setLimits(savedMin, savedMax);
        gServo.savedInitDeg = gPrefs.getInt("srv_last", -1);
        gParkDeg       = gPrefs.getInt("srv_park", gServo.centerDeg());
        if (gParkDeg < gServo.minDeg) gParkDeg = gServo.minDeg;
        if (gParkDeg > gServo.maxDeg) gParkDeg = gServo.maxDeg;
        gClockStartMin = gPrefs.getUShort("clk_s", 360);
        gClockEndMin   = gPrefs.getUShort("clk_e", 1080);
        if (gClockStartMin >= 1440 || gClockEndMin > 1440 || gClockEndMin <= gClockStartMin + 30) {
            gClockStartMin = 360;
            gClockEndMin   = 1080;
        }
        gHybridMaxBias = gPrefs.getInt("clk_b", 15);
        if (gHybridMaxBias < 0) gHybridMaxBias = 0;
        if (gHybridMaxBias > 45) gHybridMaxBias = 45;
        gGeoLat        = gPrefs.getFloat("geo_lat", -6.20f);
        gGeoLon        = gPrefs.getFloat("geo_lon", 106.82f);
        gGeoTz         = gPrefs.getFloat("geo_tz", 7.0f);
        if (isnan(gGeoLat) || gGeoLat < -90.0f || gGeoLat > 90.0f) gGeoLat = -6.20f;
        if (isnan(gGeoLon) || gGeoLon < -180.0f || gGeoLon > 180.0f) gGeoLon = 106.82f;
        if (isnan(gGeoTz)  || gGeoTz < -12.0f || gGeoTz > 14.0f) gGeoTz = 7.0f;
        gCosineStepDeg = gPrefs.getInt("cos_stp", 4);
        if (gCosineStepDeg < 1) gCosineStepDeg = 1;
        if (gCosineStepDeg > 15) gCosineStepDeg = 15;
        gXl1OutV       = gPrefs.getFloat("xl1v", 6.5f);
        gXl2OutV       = gPrefs.getFloat("xl2v", 17.0f);
        if (isnan(gXl1OutV) || gXl1OutV < 4.8f || gXl1OutV > 7.2f) gXl1OutV = 6.5f;
        if (isnan(gXl2OutV) || gXl2OutV < 14.5f || gXl2OutV > 22.0f) gXl2OutV = 17.0f;
        gIna.totalMah       = gPrefs.getFloat("ina_mah", 0.0f);
        gIna.totalWh        = gPrefs.getFloat("ina_wh", 0.0f);
        gIna.todayMah       = gPrefs.getFloat("ina_tmah", 0.0f);
        gIna.todayWh        = gPrefs.getFloat("ina_twh", 0.0f);
        gIna.todayDay       = gPrefs.getUChar("ina_day", 0);
        gIna.chargeSecToday = gPrefs.getUInt("ina_chg", 0);
        gIna.estSunWh       = gPrefs.getFloat("ina_swh", 0.0f);
        {
            float savedVoc = gPrefs.getFloat("ina_voc", 0.0f);
            if (isfinite(savedVoc) && savedVoc >= 5.0f && savedVoc <= 15.0f) {
                gIna.vocEma = savedVoc;
                gIna.effBattV = savedVoc;
                gIna.socPct = Ina219Monitor::estimateVrlaSoc(savedVoc);
                gIna.socInitialized = true;
                gIna.socAnchorV = savedVoc;
            }
        }
        {
            String lc = gPrefs.getString("ina_lchg", "--");
            strncpy(gIna.lastChgStr, lc.c_str(), sizeof(gIna.lastChgStr) - 1);
            gIna.lastChgStr[sizeof(gIna.lastChgStr) - 1] = '\0';
        }
        gUps.usedCellMah    = gPrefs.getFloat("ups_used", 0.0f);
        gUps.todayUsedMah   = gPrefs.getFloat("ups_tdmah", 0.0f);
        gUps.todayUsedWh    = gPrefs.getFloat("ups_tdwh", 0.0f);
        gUps.todayChgWh     = gPrefs.getFloat("ups_tchg", 0.0f);
        gUps.chargeSecToday = gPrefs.getUInt("ups_csec", 0);
        gUps.todayDay       = gPrefs.getUChar("ups_day", 0);
        if (!isfinite(gUps.usedCellMah)  || gUps.usedCellMah < 0.0f)  gUps.usedCellMah = 0.0f;
        if (!isfinite(gUps.todayUsedMah) || gUps.todayUsedMah < 0.0f) gUps.todayUsedMah = 0.0f;
        if (!isfinite(gUps.todayUsedWh)  || gUps.todayUsedWh < 0.0f)  gUps.todayUsedWh = 0.0f;
        if (!isfinite(gUps.todayChgWh)   || gUps.todayChgWh < 0.0f)   gUps.todayChgWh = 0.0f;
        {
            String lf = gPrefs.getString("ups_lful", "--");
            strncpy(gUps.lastFullStr, lf.c_str(), sizeof(gUps.lastFullStr) - 1);
            gUps.lastFullStr[sizeof(gUps.lastFullStr) - 1] = '\0';
            String lc = gPrefs.getString("ups_lchg", "--");
            strncpy(gUps.lastChgStr, lc.c_str(), sizeof(gUps.lastChgStr) - 1);
            gUps.lastChgStr[sizeof(gUps.lastChgStr) - 1] = '\0';
        }
        if (isnan(gIna.totalMah) || gIna.totalMah < 0.0f) gIna.totalMah = 0.0f;
        if (isnan(gIna.totalWh)  || gIna.totalWh < 0.0f)  gIna.totalWh  = 0.0f;
        if (isnan(gIna.todayMah) || gIna.todayMah < 0.0f) gIna.todayMah = 0.0f;
        if (isnan(gIna.todayWh)  || gIna.todayWh < 0.0f)  gIna.todayWh  = 0.0f;
        if (isnan(gIna.estSunWh) || gIna.estSunWh < 0.0f) gIna.estSunWh = 0.0f;
        gPvIna.totalMah = gPrefs.getFloat("pv_mah", 0.0f);
        gPvIna.totalWh  = gPrefs.getFloat("pv_wh", 0.0f);
        gPvIna.todayMah = gPrefs.getFloat("pv_tmah", 0.0f);
        gPvIna.todayWh  = gPrefs.getFloat("pv_twh", 0.0f);
        gPvIna.todayDay = gPrefs.getUChar("pv_day", 0);
        if (isnan(gPvIna.totalMah) || gPvIna.totalMah < 0.0f) gPvIna.totalMah = 0.0f;
        if (isnan(gPvIna.totalWh)  || gPvIna.totalWh < 0.0f)  gPvIna.totalWh  = 0.0f;
        if (isnan(gPvIna.todayMah) || gPvIna.todayMah < 0.0f) gPvIna.todayMah = 0.0f;
        if (isnan(gPvIna.todayWh)  || gPvIna.todayWh < 0.0f)  gPvIna.todayWh  = 0.0f;
        uint8_t savedMode = gPrefs.getUChar("srv_mode", static_cast<uint8_t>(ServoMode::AUTO));
        if (savedMode == static_cast<uint8_t>(ServoMode::CLOCK)) gServo.mode = ServoMode::CLOCK;
        else if (savedMode == static_cast<uint8_t>(ServoMode::HYBRID)) gServo.mode = ServoMode::HYBRID;
        else gServo.mode = ServoMode::AUTO;
        gServoFreeMode = gPrefs.getBool("srv_free", false);
        gBootCount     = gPrefs.getUInt("boot_cnt", 0) + 1;
        gBrownoutTotal = gPrefs.getUInt("bo_cnt", 0) + (gBrownoutDetected ? 1 : 0);
        bool isWdt = (gResetReason == ESP_RST_INT_WDT || gResetReason == ESP_RST_TASK_WDT || gResetReason == ESP_RST_WDT);
        bool isPan = (gResetReason == ESP_RST_PANIC);
        gWdtTotal      = gPrefs.getUInt("wdt_cnt", 0) + (isWdt ? 1 : 0);
        gPanicTotal    = gPrefs.getUInt("pan_cnt", 0) + (isPan ? 1 : 0);
        gPrefs.putUInt("boot_cnt", gBootCount);
        gPrefs.putUInt("bo_cnt", gBrownoutTotal);
        gPrefs.putUInt("wdt_cnt", gWdtTotal);
        gPrefs.putUInt("pan_cnt", gPanicTotal);
        gPrefs.end();
    }
}

static void saveCal() {
    if (gPrefs.begin(Config::NVS_CAL_NS, false)) {
        gPrefs.putUShort("dark1", gDark1);
        gPrefs.putUShort("bright1", gBright1);
        gPrefs.putUShort("dark2", gDark2);
        gPrefs.putUShort("bright2", gBright2);
        gPrefs.putBool("bih1", gBih1);
        gPrefs.putBool("bih2", gBih2);
        gPrefs.putBool("cal_ok", gCalibrated);
        gPrefs.putBool("srv_inv", gServo.invert);
        gPrefs.putInt("srv_trim", gServo.trimDeg);
        gPrefs.putInt("srv_min", gServo.minDeg);
        gPrefs.putInt("srv_max", gServo.maxDeg);
        gPrefs.putInt("srv_last", gServo.currentDeg);
        gPrefs.putInt("srv_park", gParkDeg);
        gPrefs.putUShort("clk_s", gClockStartMin);
        gPrefs.putUShort("clk_e", gClockEndMin);
        gPrefs.putInt("clk_b", gHybridMaxBias);
        gPrefs.putFloat("geo_lat", gGeoLat);
        gPrefs.putFloat("geo_lon", gGeoLon);
        gPrefs.putFloat("geo_tz", gGeoTz);
        gPrefs.putInt("cos_stp", gCosineStepDeg);
        gPrefs.putFloat("xl1v", gXl1OutV);
        gPrefs.putFloat("xl2v", gXl2OutV);
        gPrefs.putFloat("ina_mah", gIna.totalMah);
        gPrefs.putFloat("ina_wh", gIna.totalWh);
        gPrefs.putFloat("ina_tmah", gIna.todayMah);
        gPrefs.putFloat("ina_twh", gIna.todayWh);
        gPrefs.putUChar("ina_day", gIna.todayDay);
        gPrefs.putUInt("ina_chg", gIna.chargeSecToday);
        gPrefs.putFloat("ina_swh", gIna.estSunWh);
        gPrefs.putFloat("ina_voc", gIna.vocEma);
        gPrefs.putString("ina_lchg", gIna.lastChgStr);
        gPrefs.putFloat("pv_mah", gPvIna.totalMah);
        gPrefs.putFloat("pv_wh", gPvIna.totalWh);
        gPrefs.putFloat("pv_tmah", gPvIna.todayMah);
        gPrefs.putFloat("pv_twh", gPvIna.todayWh);
        gPrefs.putUChar("pv_day", gPvIna.todayDay);
        gPrefs.putFloat("ups_used", gUps.usedCellMah);
        gPrefs.putFloat("ups_tdmah", gUps.todayUsedMah);
        gPrefs.putFloat("ups_tdwh", gUps.todayUsedWh);
        gPrefs.putFloat("ups_tchg", gUps.todayChgWh);
        gPrefs.putUInt("ups_csec", gUps.chargeSecToday);
        gPrefs.putUChar("ups_day", gUps.todayDay);
        gPrefs.putString("ups_lful", gUps.lastFullStr);
        gPrefs.putString("ups_lchg", gUps.lastChgStr);
        if (gServo.mode != ServoMode::MANUAL) {
            gPrefs.putUChar("srv_mode", static_cast<uint8_t>(gServo.mode));
        }
        gPrefs.putBool("srv_free", gServoFreeMode);
        gPrefs.end();
    }
}

static void saveServoModeOnly() {
    if (gPrefs.begin(Config::NVS_CAL_NS, false)) {
        if (gServo.mode != ServoMode::MANUAL) {
            gPrefs.putUChar("srv_mode", static_cast<uint8_t>(gServo.mode));
        }
        gPrefs.putBool("srv_free", gServoFreeMode);
        gPrefs.putInt("srv_last", gServo.currentDeg);
        gPrefs.end();
    }
}

static void saveServoPos() {
    if (gPrefs.begin(Config::NVS_CAL_NS, false)) {
        gPrefs.putInt("srv_last", gServo.currentDeg);
        gPrefs.end();
    }
}

static void saveNetConfig() {
    if (gPrefs.begin(Config::NVS_NET_NS, false)) {
        gPrefs.putUInt("w_cnt", static_cast<uint32_t>(gSavedWifiCount));
        for (size_t i = 0; i < Config::MAX_SAVED_WIFI; ++i) {
            char ks[8], kp[8];
            snprintf(ks, sizeof(ks), "w_s%u", static_cast<unsigned>(i));
            snprintf(kp, sizeof(kp), "w_p%u", static_cast<unsigned>(i));
            if (i < gSavedWifiCount) {
                gPrefs.putString(ks, gSavedWifis[i].ssid);
                gPrefs.putString(kp, gSavedWifis[i].pass);
            } else {
                gPrefs.remove(ks);
                gPrefs.remove(kp);
            }
        }
        gPrefs.putString("m_host", gMqttCfg.host);
        gPrefs.putUShort("m_port", gMqttCfg.port);
        gPrefs.putString("m_user", gMqttCfg.user);
        gPrefs.putString("m_pass", gMqttCfg.pass);
        gPrefs.putString("m_dev", gMqttCfg.dev);
        gPrefs.putBool("w_bset", gBootSetupMode);
        gPrefs.end();
    }
}

static bool addOrUpdateSavedWifi(const char* ssid, const char* pass) {
    if (!ssid || strlen(ssid) == 0) return false;
    // Update existing and move to index 0 (highest priority)
    for (size_t i = 0; i < gSavedWifiCount; ++i) {
        if (strcmp(gSavedWifis[i].ssid, ssid) == 0) {
            SavedWifi tmp;
            strncpy(tmp.ssid, ssid, sizeof(tmp.ssid) - 1); tmp.ssid[sizeof(tmp.ssid) - 1] = '\0';
            strncpy(tmp.pass, pass ? pass : "", sizeof(tmp.pass) - 1); tmp.pass[sizeof(tmp.pass) - 1] = '\0';
            for (size_t j = i; j > 0; --j) gSavedWifis[j] = gSavedWifis[j - 1];
            gSavedWifis[0] = tmp;
            saveNetConfig();
            return true;
        }
    }
    // Insert new at index 0
    if (gSavedWifiCount < Config::MAX_SAVED_WIFI) ++gSavedWifiCount;
    for (size_t j = gSavedWifiCount - 1; j > 0; --j) gSavedWifis[j] = gSavedWifis[j - 1];
    strncpy(gSavedWifis[0].ssid, ssid, sizeof(gSavedWifis[0].ssid) - 1);
    gSavedWifis[0].ssid[sizeof(gSavedWifis[0].ssid) - 1] = '\0';
    strncpy(gSavedWifis[0].pass, pass ? pass : "", sizeof(gSavedWifis[0].pass) - 1);
    gSavedWifis[0].pass[sizeof(gSavedWifis[0].pass) - 1] = '\0';
    saveNetConfig();
    return true;
}

static bool deleteSavedWifi(const char* ssid) {
    if (!ssid || strlen(ssid) == 0) return false;
    for (size_t i = 0; i < gSavedWifiCount; ++i) {
        if (strcmp(gSavedWifis[i].ssid, ssid) == 0) {
            for (size_t j = i; j + 1 < gSavedWifiCount; ++j) gSavedWifis[j] = gSavedWifis[j + 1];
            --gSavedWifiCount;
            saveNetConfig();
            return true;
        }
    }
    return false;
}

static void buildMqttTopics() {
    const char* dev = (strlen(gMqttCfg.dev) > 0) ? gMqttCfg.dev : "rig1";
    snprintf(gTopicStatus, sizeof(gTopicStatus), "solartracker/%s/status", dev);
    snprintf(gTopicTelem,  sizeof(gTopicTelem),  "solartracker/%s/telem",  dev);
    snprintf(gTopicLog,    sizeof(gTopicLog),    "solartracker/%s/log",    dev);
    snprintf(gTopicCmd,    sizeof(gTopicCmd),    "solartracker/%s/cmd",    dev);
}

static void loadNetConfig() {
    gSavedWifiCount = 0;
    if (gPrefs.begin(Config::NVS_NET_NS, true)) {
        uint32_t cnt = gPrefs.getUInt("w_cnt", 0);
        if (cnt > Config::MAX_SAVED_WIFI) cnt = Config::MAX_SAVED_WIFI;
        for (uint32_t i = 0; i < cnt; ++i) {
            char ks[16], kp[16];
            snprintf(ks, sizeof(ks), "w_s%u", static_cast<unsigned>(i));
            snprintf(kp, sizeof(kp), "w_p%u", static_cast<unsigned>(i));
            String s = gPrefs.getString(ks, "");
            String p = gPrefs.getString(kp, "");
            if (s.length() > 0) {
                strncpy(gSavedWifis[gSavedWifiCount].ssid, s.c_str(), sizeof(gSavedWifis[0].ssid) - 1);
                gSavedWifis[gSavedWifiCount].ssid[sizeof(gSavedWifis[0].ssid) - 1] = '\0';
                strncpy(gSavedWifis[gSavedWifiCount].pass, p.c_str(), sizeof(gSavedWifis[0].pass) - 1);
                gSavedWifis[gSavedWifiCount].pass[sizeof(gSavedWifis[0].pass) - 1] = '\0';
                ++gSavedWifiCount;
            }
        }
        String mh = gPrefs.getString("m_host", MQTT_HOST);
        String mu = gPrefs.getString("m_user", MQTT_USER);
        String mp = gPrefs.getString("m_pass", MQTT_PASS);
        String md = gPrefs.getString("m_dev",  MQTT_DEVICE_ID);
        gMqttCfg.port = gPrefs.getUShort("m_port", MQTT_PORT);
        gBootSetupMode = gPrefs.getBool("w_bset", true);
        strncpy(gMqttCfg.host, mh.c_str(), sizeof(gMqttCfg.host) - 1); gMqttCfg.host[sizeof(gMqttCfg.host) - 1] = '\0';
        strncpy(gMqttCfg.user, mu.c_str(), sizeof(gMqttCfg.user) - 1); gMqttCfg.user[sizeof(gMqttCfg.user) - 1] = '\0';
        strncpy(gMqttCfg.pass, mp.c_str(), sizeof(gMqttCfg.pass) - 1); gMqttCfg.pass[sizeof(gMqttCfg.pass) - 1] = '\0';
        strncpy(gMqttCfg.dev,  md.c_str(), sizeof(gMqttCfg.dev) - 1);  gMqttCfg.dev[sizeof(gMqttCfg.dev) - 1]   = '\0';
        gPrefs.end();
    }
    // Seed default WiFi from secrets.h if saved list is empty
    if (gSavedWifiCount == 0 && strlen(WIFI_STA_SSID) > 0) {
        addOrUpdateSavedWifi(WIFI_STA_SSID, WIFI_STA_PASSWORD);
    }
    // Fallback MQTT host from secrets.h if NVS host was empty
    if (strlen(gMqttCfg.host) == 0 && strlen(MQTT_HOST) > 0) {
        strncpy(gMqttCfg.host, MQTT_HOST, sizeof(gMqttCfg.host) - 1);
        strncpy(gMqttCfg.user, MQTT_USER, sizeof(gMqttCfg.user) - 1);
        strncpy(gMqttCfg.pass, MQTT_PASS, sizeof(gMqttCfg.pass) - 1);
        gMqttCfg.port = MQTT_PORT;
    }
    if (strlen(gMqttCfg.dev) == 0) strcpy(gMqttCfg.dev, "rig1");
    buildMqttTopics();
}

// ============================================================================
// 6. Calibration & Smart Guided Test
// ============================================================================
static void applyDarkCal(uint16_t raw1, uint16_t raw2) {
    gDark1 = raw1;
    gDark2 = raw2;
    if (gDark1 >= Config::SAT_HIGH_RAW && gBright1 >= 3000) gBright1 = 500;
    if (gDark2 >= Config::SAT_HIGH_RAW && gBright2 >= 3000) gBright2 = 500;
    gBih1 = (gBright1 >= gDark1);
    gBih2 = (gBright2 >= gDark2);
    gCalibrated = true;
    saveCal();
    logf(LogLevel::INFO, "CAL", "Titik GELAP (0%%) disimpan: LDR1=%u(bih=%s) LDR2=%u(bih=%s)",
         gDark1, gBih1 ? "true" : "false", gDark2, gBih2 ? "true" : "false");
}

static void startGuidedTest() {
    gBase1 = gLdr1.raw; gBase2 = gLdr2.raw;
    gPass1 = false; gPass2 = false;
    gGuideIndoorMode1 = (gBase1 >= Config::SAT_HIGH_RAW);
    gGuideState = GuidedState::LDR1_STEP;
    gGuideStartMs = millis();
    if (gGuideIndoorMode1) {
        snprintf(gGuidePrompt, sizeof(gGuidePrompt),
                 "LANGKAH 1/4: Ruangan redup (raw=%u) -> SOROT LDR1 (Timur) dengan senter HP selama 5 detik!", gBase1);
    } else {
        snprintf(gGuidePrompt, sizeof(gGuidePrompt),
                 "LANGKAH 1/4: TUTUP LDR1 (Timur) rapat dengan tangan selama 5 detik (awal raw=%u)", gBase1);
    }
    logf(LogLevel::INFO, "GUIDE", "%s", gGuidePrompt);
}

static void updateGuidedTest() {
    if (gGuideState < GuidedState::LDR1_STEP || gGuideState > GuidedState::LDR2_REST) return;
    if ((millis() - gGuideStartMs) < Config::GUIDE_WAIT_MS) return;

    if (gGuideState == GuidedState::LDR1_STEP) {
        gMeas1 = gLdr1.raw;
        int32_t d = static_cast<int32_t>(gBase1) - static_cast<int32_t>(gMeas1);
        gPass1 = (abs(d) >= Config::GUIDE_MIN_DELTA);
        if (gPass1) {
            if (gGuideIndoorMode1) { gDark1 = gBase1; gBright1 = gMeas1; }
            else                   { gBright1 = gBase1; gDark1 = gMeas1; }
            gBih1 = (gBright1 >= gDark1);
        }
        logf(LogLevel::INFO, "GUIDE", "Hasil LDR1 (Timur): awal=%u akhir=%u delta=%ld -> %s (bih=%s)",
             gBase1, gMeas1, static_cast<long>(d), gPass1 ? "PASS" : "FAIL", gBih1 ? "true" : "false");
        gGuideState = GuidedState::LDR1_REST;
        gGuideStartMs = millis();
        snprintf(gGuidePrompt, sizeof(gGuidePrompt),
                 gGuideIndoorMode1 ? "LANGKAH 2/4: JAUHKAN senter dari LDR1 (Timur), tunggu 5 detik..."
                                   : "LANGKAH 2/4: BUKA LDR1 (Timur) sekarang, tunggu 5 detik...");
        logf(LogLevel::INFO, "GUIDE", "%s", gGuidePrompt);
    } else if (gGuideState == GuidedState::LDR1_REST) {
        gBase2 = gLdr2.raw;
        gGuideIndoorMode2 = (gBase2 >= Config::SAT_HIGH_RAW);
        gGuideState = GuidedState::LDR2_STEP;
        gGuideStartMs = millis();
        if (gGuideIndoorMode2) {
            snprintf(gGuidePrompt, sizeof(gGuidePrompt),
                     "LANGKAH 3/4: Ruangan redup (raw=%u) -> SOROT LDR2 (Barat) dengan senter HP selama 5 detik!", gBase2);
        } else {
            snprintf(gGuidePrompt, sizeof(gGuidePrompt),
                     "LANGKAH 3/4: TUTUP LDR2 (Barat) rapat dengan tangan selama 5 detik (awal raw=%u)", gBase2);
        }
        logf(LogLevel::INFO, "GUIDE", "%s", gGuidePrompt);
    } else if (gGuideState == GuidedState::LDR2_STEP) {
        gMeas2 = gLdr2.raw;
        int32_t d = static_cast<int32_t>(gBase2) - static_cast<int32_t>(gMeas2);
        gPass2 = (abs(d) >= Config::GUIDE_MIN_DELTA);
        if (gPass2) {
            if (gGuideIndoorMode2) { gDark2 = gBase2; gBright2 = gMeas2; }
            else                   { gBright2 = gBase2; gDark2 = gMeas2; }
            gBih2 = (gBright2 >= gDark2);
        }
        logf(LogLevel::INFO, "GUIDE", "Hasil LDR2 (Barat): awal=%u akhir=%u delta=%ld -> %s (bih=%s)",
             gBase2, gMeas2, static_cast<long>(d), gPass2 ? "PASS" : "FAIL", gBih2 ? "true" : "false");
        gGuideState = GuidedState::LDR2_REST;
        gGuideStartMs = millis();
        snprintf(gGuidePrompt, sizeof(gGuidePrompt), "LANGKAH 4/4: Selesaikan (tunggu 5 detik)...");
        logf(LogLevel::INFO, "GUIDE", "%s", gGuidePrompt);
    } else if (gGuideState == GuidedState::LDR2_REST) {
        if (gPass1 && gPass2) {
            gCalibrated = true;
            saveCal();
            gGuideState = GuidedState::DONE_PASS;
            snprintf(gGuidePrompt, sizeof(gGuidePrompt),
                     "TES TERPANDU BERHASIL! Polaritas disimpan di NVS (LDR1 Timur bih=%s, LDR2 Barat bih=%s).",
                     gBih1 ? "true" : "false", gBih2 ? "true" : "false");
        } else {
            gGuideState = GuidedState::DONE_FAIL;
            snprintf(gGuidePrompt, sizeof(gGuidePrompt),
                     "TES TERPANDU GAGAL (LDR1 Timur=%s, LDR2 Barat=%s). Ubah cahaya lebih kontras.",
                     gPass1 ? "PASS" : "FAIL", gPass2 ? "PASS" : "FAIL");
        }
        logf(LogLevel::INFO, "GUIDE", "%s", gGuidePrompt);
    }
}

static bool runSelfTest() {
    scanI2c();
    updateRtc();
    bool ok1 = (gLdr1.health != SensorHealth::CHECK_WIRING);
    bool ok2 = (gLdr2.health != SensorHealth::CHECK_WIRING);
    bool all = gI2cAlive && gRtcPresent && gRtcRunning && gRtcPlausible && ok1 && ok2 && !gBrownoutDetected;
    logf(LogLevel::INFO, "TEST", "=== SELF-TEST: I2C=%s RTC=%s LDR1=%s(%umV) LDR2=%s(%umV) PWR=%s -> %s ===",
         gI2cAlive ? "PASS" : "FAIL",
         (gRtcPresent && gRtcRunning && gRtcPlausible) ? "PASS" : "FAIL",
         ok1 ? "PASS" : "FAIL", gLdr1.mv,
         ok2 ? "PASS" : "FAIL", gLdr2.mv,
         gBrownoutDetected ? "BROWNOUT!" : "OK",
         all ? "PASS" : "FAIL");
    return all;
}

// ============================================================================
// 7. Captive Portal WiFi + MQTT Provisioning UI ("SolarTracker-Setup")
// ============================================================================
static const char SETUP_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html lang="id"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SolarTracker · Setup WiFi &amp; MQTT</title>
<style>
  :root{--bg:#fcfcfd;--surf:#f4f3f4;--ink:#141314;--mut:#5c5c5c;--line:#dddddd;--btn:#111113;--ok:#16a34a;--err:#dc2626}
  *{box-sizing:border-box}
  body{margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:var(--bg);color:var(--ink);font-size:15px;line-height:1.45}
  .wrap{max-width:520px;margin:0 auto;display:flex;flex-direction:column;gap:14px}
  .hdr{display:flex;align-items:center;justify-content:space-between;padding-bottom:10px;border-bottom:1px solid var(--line)}
  .brand{display:flex;align-items:center;gap:8px;font-weight:700;font-size:1.1rem;letter-spacing:-0.02em}
  .dot{width:10px;height:10px;border-radius:50%;background:var(--ink)}
  .badge{font-size:12px;padding:4px 10px;border-radius:999px;background:var(--surf);border:1px solid var(--line);font-weight:600}
  .card{background:var(--surf);border:1px solid var(--line);border-radius:14px;padding:14px}
  .lbl{font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:var(--mut);margin-bottom:8px;display:flex;justify-content:space-between;align-items:center}
  input{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:#fff;color:var(--ink);font-size:14px;margin-bottom:8px}
  .row{display:flex;gap:8px;flex-wrap:wrap}
  .btn{border:0;border-radius:999px;padding:9px 16px;font-size:13px;font-weight:600;cursor:pointer;background:var(--btn);color:#fcfcfd}
  .btn.s{background:#fff;color:var(--ink);border:1px solid var(--line)}
  .btn.d{background:#fee2e2;color:#7f1d1d;border:1px solid #fecaca}
  .list{display:flex;flex-direction:column;gap:6px}
  .item{background:#fff;border:1px solid var(--line);border-radius:10px;padding:9px 12px;display:flex;justify-content:space-between;align-items:center;cursor:pointer}
  .item:hover{border-color:var(--ink)}
  .meta{font-size:12px;color:var(--mut);font-family:monospace}
  .msg{padding:10px 12px;border-radius:10px;font-size:13px;font-weight:500;display:none}
  .msg.ok{display:block;background:#dcfce7;color:#14532d}
  .msg.err{display:block;background:#fee2e2;color:#7f1d1d}
</style>
</head><body>
<div class="wrap">
  <div class="hdr">
    <div class="brand"><span class="dot"></span>SolarTracker Setup</div>
    <span class="badge" id="stBadge">MODE SETUP</span>
  </div>
  <div id="msgBox" class="msg"></div>

  <div class="card">
    <div class="lbl"><span>1. Pindai WiFi Sekitar</span><button class="btn s" style="padding:5px 11px;font-size:12px" onclick="scanWifi()">Scan Ulang</button></div>
    <div id="scanList" class="list"><div class="meta">Memindai jaringan WiFi...</div></div>
  </div>

  <div class="card">
    <div class="lbl"><span>2. Hubungkan &amp; Simpan WiFi</span></div>
    <input id="wSsid" placeholder="Nama WiFi (SSID)" autocomplete="off">
    <input id="wPass" type="password" placeholder="Password WiFi (kosongkan jika terbuka)">
    <div class="row">
      <button class="btn" onclick="saveWifi()">Simpan &amp; Hubungkan</button>
      <button class="btn s" onclick="togglePass('wPass')">Lihat Password</button>
    </div>
  </div>

  <div class="card">
    <div class="lbl"><span>3. WiFi Tersimpan &amp; Mode Awal Hidup</span></div>
    <div id="savedList" class="list"><div class="meta">Memuat...</div></div>
    <label style="display:flex;align-items:center;gap:8px;margin-top:10px;font-size:13px;cursor:pointer">
      <input id="chkBootSetup" type="checkbox" style="width:auto;margin:0" onchange="setBootMode(this.checked)">
      <span>Buka Setup WiFi manual setiap awal hidup</span>
    </label>
    <div class="row" style="margin-top:10px">
      <button class="btn s" onclick="exitSetup()">Selesai &amp; Mulai Normal</button>
    </div>
  </div>
</div>
<script>
function showMsg(txt,ok){const b=document.getElementById('msgBox');b.textContent=txt;b.className='msg '+(ok?'ok':'err');}
function togglePass(id){const e=document.getElementById(id);e.type=e.type==='password'?'text':'password';}
async function scanWifi(){
  const el=document.getElementById('scanList');
  el.innerHTML='<div class="meta">Memindai...</div>';
  try{
    const d=await (await fetch('/api/scan')).json();
    el.innerHTML='';
    if(!d.nets||!d.nets.length){el.innerHTML='<div class="meta">Tidak ada WiFi ditemukan.</div>';return;}
    for(const n of d.nets){
      const div=document.createElement('div');div.className='item';
      const left=document.createElement('div');
      const strong=document.createElement('strong');strong.textContent=n.ssid;
      left.appendChild(strong);
      const meta=document.createElement('div');meta.className='meta';
      meta.textContent=`${n.rssi} dBm ${n.enc?'🔒':'🔓'}`;
      div.appendChild(left);div.appendChild(meta);
      div.addEventListener('click',()=>{document.getElementById('wSsid').value=n.ssid;document.getElementById('wPass').focus();});
      el.appendChild(div);
    }
  }catch{el.innerHTML='<div class="meta">Gagal memindai.</div>';}
}
async function loadSaved(){
  const el=document.getElementById('savedList');
  try{
    const d=await (await fetch('/api/wifi/list')).json();
    document.getElementById('stBadge').textContent=d.connected?('STA: '+d.connected):'MODE SETUP';
    const chk=document.getElementById('chkBootSetup');
    if(chk&&typeof d.bootSetup==='boolean') chk.checked=d.bootSetup;
    el.innerHTML='';
    if(!d.saved||!d.saved.length){el.innerHTML='<div class="meta">Belum ada WiFi tersimpan.</div>';return;}
    for(const s of d.saved){
      const div=document.createElement('div');div.className='item';
      const left=document.createElement('div');
      const strong=document.createElement('strong');strong.textContent=s;
      left.appendChild(strong);
      const btn=document.createElement('button');btn.className='btn d';
      btn.style.cssText='padding:4px 10px;font-size:12px';btn.textContent='Hapus';
      btn.addEventListener('click',()=>delWifi(s));
      div.appendChild(left);div.appendChild(btn);
      el.appendChild(div);
    }
  }catch{}
}
async function saveWifi(){
  const ssid=document.getElementById('wSsid').value.trim();
  const pass=document.getElementById('wPass').value;
  if(!ssid){showMsg('Nama WiFi (SSID) tidak boleh kosong.',false);return;}
  showMsg('Menyimpan & mencoba hubungkan ke '+ssid+'...',true);
  const r=await fetch('/api/wifi/add',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ssid,pass})});
  const d=await r.json();
  showMsg(d.msg||(d.ok?'Berhasil!':'Gagal!'),!!d.ok);
  loadSaved();
}
async function delWifi(ssid){
  await fetch('/api/wifi/del',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ssid})});
  showMsg('WiFi '+ssid+' dihapus.',true);
  loadSaved();
}
async function setBootMode(en){
  await fetch('/api/wifi/bootmode',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({bootSetup:!!en})});
  showMsg(en?'Mode Setup WiFi aktif setiap awal hidup.':'Mode Auto-Connect aktif saat awal hidup.',true);
}
async function exitSetup(){
  showMsg('Menutup hotspot setup & beralih ke mode normal...',true);
  await fetch('/api/exit',{method:'POST'});
}
scanWifi();loadSaved();
</script>
</body></html>
)rawliteral";

static void configureWifiRadio(wifi_mode_t mode) {
    WiFi.persistent(false);
    WiFi.setHostname("solartracker-esp32");
    WiFi.mode(mode);
    WiFi.setAutoReconnect(mode == WIFI_STA);
    WiFi.setTxPower(WIFI_POWER_15dBm); // Balanced strong range + stable RF current (prevents 3.3V brownout spikes)
    WiFi.setSleep(false);
}

static void stopSetupPortal() {
    if (!gSetupMode) return;
    gDns.stop();
    gPortalServer.stop();
    WiFi.softAPdisconnect(true);
    configureWifiRadio(WIFI_STA);
    gSetupMode = false;
    gPendingExitSetup = false;
    logf(LogLevel::INFO, "WIFI", "Mode Setup Hotspot ditutup -> beralih ke WIFI_STA + MQTT.");
}

static char gActiveWifiSsid[33] = "";
static char gActiveWifiPass[65] = "";

static bool connectToWifi(const char* ssid, const char* pass, bool isOpen, uint32_t timeoutMs = Config::WIFI_CONNECT_MS) {
    if (!ssid || strlen(ssid) == 0) return false;
    logf(LogLevel::INFO, "WIFI", "Mencoba konek ke '%s' (%s)...", ssid, isOpen ? "OPEN/tanpa password" : "terenkripsi");
    WiFi.disconnect(false);
    delay(80);
    if (isOpen || !pass || strlen(pass) == 0) {
        WiFi.begin(ssid);
    } else {
        WiFi.begin(ssid, pass);
    }
    uint32_t t0 = millis();
    while (WiFi.status() != WL_CONNECTED && (millis() - t0) < timeoutMs) {
        delay(50);
        yield();
    }
    if (WiFi.status() == WL_CONNECTED) {
        gWifiRetryCount = 0;
        gWifiFailoverCycles = 0;
        gWifiLastAttemptMs = 0;
        gMqttBackoffMs = Config::NET_RETRY_MS;
        gMqttNextRetryMs = 0;
        strncpy(gActiveWifiSsid, ssid, sizeof(gActiveWifiSsid) - 1);
        gActiveWifiSsid[sizeof(gActiveWifiSsid) - 1] = '\0';
        strncpy(gActiveWifiPass, (pass && !isOpen) ? pass : "", sizeof(gActiveWifiPass) - 1);
        gActiveWifiPass[sizeof(gActiveWifiPass) - 1] = '\0';
        logf(LogLevel::INFO, "WIFI", "Terhubung ke '%s' | IP=%s | RSSI=%d dBm | CH=%ld",
             ssid, WiFi.localIP().toString().c_str(), WiFi.RSSI(), static_cast<long>(WiFi.channel()));
        return true;
    }
    logf(LogLevel::WARN, "WIFI", "Gagal terhubung ke '%s' (timeout, lastReason=%u %s).",
         ssid, static_cast<unsigned>(gLastWifiDiscReason), wifiReasonToString(gLastWifiDiscReason));
    return false;
}

static void wifiScanAndLog() {
    logf(LogLevel::INFO, "WIFI", "=== SCAN WIFI 2.4GHz SEKITAR ===");
    int n = WiFi.scanNetworks(false, false, false, 250);
    if (n <= 0) {
        logf(LogLevel::WARN, "WIFI", "Tidak ada jaringan WiFi 2.4GHz ditemukan (n=%d).", n);
        WiFi.scanDelete();
        return;
    }
    for (int i = 0; i < n && i < 20; ++i) {
        String s = WiFi.SSID(i);
        bool isOpen = (WiFi.encryptionType(i) == WIFI_AUTH_OPEN);
        bool isSaved = false;
        for (size_t k = 0; k < gSavedWifiCount; ++k) {
            if (s == gSavedWifis[k].ssid) { isSaved = true; break; }
        }
        logf(LogLevel::INFO, "WIFI", "  #%02d '%s' | %ld dBm | CH%ld | %s%s",
             i + 1, s.c_str(), static_cast<long>(WiFi.RSSI(i)), static_cast<long>(WiFi.channel(i)),
             isOpen ? "OPEN" : "WPA/LOCK", isSaved ? " [SAVED]" : "");
    }
    WiFi.scanDelete();
}

static constexpr const char* DEFAULT_WIFI_1 = "PVS5V";
static constexpr const char* DEFAULT_WIFI_2 = "Power123";

static const char* findSavedPass(const char* ssid) {
    for (size_t k = 0; k < gSavedWifiCount; ++k) {
        if (strcasecmp(gSavedWifis[k].ssid, ssid) == 0) return gSavedWifis[k].pass;
    }
    return "";
}

static bool tryConnectSavedWifis(bool keepAp = false) {
    configureWifiRadio(keepAp ? WIFI_AP_STA : WIFI_STA);

    // Full 2.4GHz scan: Priority 1) PVS5V, 2) Power123, 3) Visible Saved WiFis (strongest RSSI), 4) Other OPEN WiFis, 5) Hidden fallbacks
    logf(LogLevel::INFO, "WIFI", "Memindai WiFi 2.4GHz (prioritas: %s -> %s -> tersimpan -> OPEN)...", DEFAULT_WIFI_1, DEFAULT_WIFI_2);
    int n = WiFi.scanNetworks(false, false, false, 250);

    struct ScanCand {
        char    ssid[33];
        int32_t rssi;
        int     savedIdx;
        bool    isOpen;
    };
    ScanCand savedVis[Config::MAX_SAVED_WIFI];
    size_t savedVisCount = 0;
    ScanCand openNets[12];
    size_t openCount = 0;
    bool foundDef1 = false, foundDef2 = false;
    ScanCand def1Net = {"", -999, -1, true};
    ScanCand def2Net = {"", -999, -1, true};

    for (int i = 0; i < n; ++i) {
        String s = WiFi.SSID(i);
        if (s.length() == 0 || s == Config::SETUP_AP_SSID) continue;
        int32_t rssi = WiFi.RSSI(i);
        bool isOpen = (WiFi.encryptionType(i) == WIFI_AUTH_OPEN);
        int matchedSaved = -1;
        for (size_t k = 0; k < gSavedWifiCount; ++k) {
            if (s == gSavedWifis[k].ssid) { matchedSaved = static_cast<int>(k); break; }
        }
        logf(LogLevel::INFO, "WIFI", "  [%d] '%s' (%ld dBm, CH%ld) %s%s",
             i + 1, s.c_str(), static_cast<long>(rssi), static_cast<long>(WiFi.channel(i)),
             isOpen ? "[OPEN]" : "[LOCK]", matchedSaved >= 0 ? " [SAVED]" : "");

        if (strcasecmp(s.c_str(), DEFAULT_WIFI_1) == 0) {
            if (!foundDef1 || rssi > def1Net.rssi) {
                foundDef1 = true;
                strncpy(def1Net.ssid, s.c_str(), sizeof(def1Net.ssid) - 1);
                def1Net.ssid[sizeof(def1Net.ssid) - 1] = '\0';
                def1Net.rssi = rssi;
                def1Net.isOpen = isOpen;
                def1Net.savedIdx = matchedSaved;
            }
        }
        if (strcasecmp(s.c_str(), DEFAULT_WIFI_2) == 0) {
            if (!foundDef2 || rssi > def2Net.rssi) {
                foundDef2 = true;
                strncpy(def2Net.ssid, s.c_str(), sizeof(def2Net.ssid) - 1);
                def2Net.ssid[sizeof(def2Net.ssid) - 1] = '\0';
                def2Net.rssi = rssi;
                def2Net.isOpen = isOpen;
                def2Net.savedIdx = matchedSaved;
            }
        }

        if (matchedSaved >= 0 && savedVisCount < Config::MAX_SAVED_WIFI) {
            bool dup = false;
            for (size_t j = 0; j < savedVisCount; ++j) {
                if (savedVis[j].savedIdx == matchedSaved) {
                    if (rssi > savedVis[j].rssi) savedVis[j].rssi = rssi;
                    dup = true;
                    break;
                }
            }
            if (!dup) {
                strncpy(savedVis[savedVisCount].ssid, s.c_str(), sizeof(savedVis[0].ssid) - 1);
                savedVis[savedVisCount].ssid[sizeof(savedVis[0].ssid) - 1] = '\0';
                savedVis[savedVisCount].rssi = rssi;
                savedVis[savedVisCount].savedIdx = matchedSaved;
                savedVis[savedVisCount].isOpen = isOpen;
                ++savedVisCount;
            }
        }

        if (isOpen && openCount < 12) {
            bool dup = false;
            for (size_t j = 0; j < openCount; ++j) {
                if (strcmp(openNets[j].ssid, s.c_str()) == 0) {
                    if (rssi > openNets[j].rssi) openNets[j].rssi = rssi;
                    dup = true;
                    break;
                }
            }
            if (!dup) {
                strncpy(openNets[openCount].ssid, s.c_str(), sizeof(openNets[0].ssid) - 1);
                openNets[openCount].ssid[sizeof(openNets[0].ssid) - 1] = '\0';
                openNets[openCount].rssi = rssi;
                openNets[openCount].savedIdx = matchedSaved;
                openNets[openCount].isOpen = true;
                ++openCount;
            }
        }
    }
    WiFi.scanDelete();

    auto sortByRssi = [](ScanCand* arr, size_t cnt) {
        for (size_t i = 0; i < cnt; ++i) {
            for (size_t j = i + 1; j < cnt; ++j) {
                if (arr[j].rssi > arr[i].rssi) {
                    ScanCand tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
                }
            }
        }
    };
    sortByRssi(savedVis, savedVisCount);
    sortByRssi(openNets, openCount);

    // 1. Default #1: "PVS5V"
    if (foundDef1) {
        const char* p = def1Net.isOpen ? "" : findSavedPass(def1Net.ssid);
        if (connectToWifi(def1Net.ssid, p, def1Net.isOpen || strlen(p) == 0)) return true;
    }

    // 2. Default #2: "Power123"
    if (foundDef2) {
        const char* p = def2Net.isOpen ? "" : findSavedPass(def2Net.ssid);
        if (connectToWifi(def2Net.ssid, p, def2Net.isOpen || strlen(p) == 0)) return true;
    }

    // 3. Try visible SAVED WiFis sorted by strongest RSSI
    for (size_t i = 0; i < savedVisCount; ++i) {
        int idx = savedVis[i].savedIdx;
        if (foundDef1 && strcasecmp(gSavedWifis[idx].ssid, def1Net.ssid) == 0) continue;
        if (foundDef2 && strcasecmp(gSavedWifis[idx].ssid, def2Net.ssid) == 0) continue;
        bool openSaved = (savedVis[i].isOpen || strlen(gSavedWifis[idx].pass) == 0);
        if (connectToWifi(gSavedWifis[idx].ssid, gSavedWifis[idx].pass, openSaved)) return true;
    }

    // 4. Quick hidden/missed-beacon fallback: try PVS5V -> Power123 -> unseen saved WiFis
    //    (Do NOT auto-join unknown random OPEN WiFis — they often have captive portals/no internet
    //     which trap ESP32 offline and prevent SolarTracker-Setup from opening!)
    if (!foundDef1) {
        const char* p = findSavedPass(DEFAULT_WIFI_1);
        if (connectToWifi(DEFAULT_WIFI_1, p, strlen(p) == 0, 3500)) return true;
    }
    if (!foundDef2) {
        const char* p = findSavedPass(DEFAULT_WIFI_2);
        if (connectToWifi(DEFAULT_WIFI_2, p, strlen(p) == 0, 3500)) return true;
    }
    for (size_t k = 0; k < gSavedWifiCount; ++k) {
        bool alreadyTried = false;
        for (size_t j = 0; j < savedVisCount; ++j) {
            if (savedVis[j].savedIdx == static_cast<int>(k)) { alreadyTried = true; break; }
        }
        if (alreadyTried) continue;
        bool openSaved = (strlen(gSavedWifis[k].pass) == 0);
        if (connectToWifi(gSavedWifis[k].ssid, gSavedWifis[k].pass, openSaved, 3500)) return true;
    }
    return false;
}

static void startSetupPortal() {
    gServo.releasePwm(); // Keep servo idle during WiFi setup
    if (gMqtt.connected()) gMqtt.disconnect();
    WiFi.setAutoReconnect(false);
    WiFi.disconnect(false, true);
    delay(100);
    // Pure WIFI_AP mode with built-in default 192.168.4.1 DHCP (100% compatible with Android/iOS on Arduino-ESP32 3.x)
    configureWifiRadio(WIFI_AP);
    delay(150);
    bool apOk = WiFi.softAP(Config::SETUP_AP_SSID, Config::SETUP_AP_PASS);
    delay(150);
    gLastSetupRetryMs = millis();
    IPAddress ip = WiFi.softAPIP();
    gDns.start(53, "*", ip);

    if (!gPortalRoutesInit) {
        gPortalRoutesInit = true;

        gPortalServer.on("/", HTTP_GET, []() {
            gPortalServer.send_P(200, "text/html", SETUP_HTML);
        });

        gPortalServer.on("/api/scan", HTTP_GET, []() {
            WiFi.mode(WIFI_AP_STA);
            delay(50);
            int n = WiFi.scanNetworks(false, false, false, 200);
            JsonDocument doc;
            JsonArray arr = doc["nets"].to<JsonArray>();
            for (int i = 0; i < n && i < 15; ++i) {
                JsonObject o = arr.add<JsonObject>();
                o["ssid"] = WiFi.SSID(i);
                o["rssi"] = WiFi.RSSI(i);
                o["enc"]  = (WiFi.encryptionType(i) != WIFI_AUTH_OPEN);
            }
            WiFi.scanDelete();
            String out;
            serializeJson(doc, out);
            gPortalServer.send(200, "application/json", out);
        });

        gPortalServer.on("/api/wifi/list", HTTP_GET, []() {
            JsonDocument doc;
            doc["connected"] = (WiFi.status() == WL_CONNECTED) ? WiFi.SSID() : "";
            doc["bootSetup"] = gBootSetupMode;
            JsonArray arr = doc["saved"].to<JsonArray>();
            for (size_t i = 0; i < gSavedWifiCount; ++i) arr.add(gSavedWifis[i].ssid);
            String out;
            serializeJson(doc, out);
            gPortalServer.send(200, "application/json", out);
        });

        gPortalServer.on("/api/wifi/bootmode", HTTP_POST, []() {
            JsonDocument doc;
            deserializeJson(doc, gPortalServer.arg("plain"));
            gBootSetupMode = doc["bootSetup"] | false;
            saveNetConfig();
            logf(LogLevel::INFO, "WIFI", "Mode awal hidup disimpan: %s",
                 gBootSetupMode ? "SETUP MANUAL (SolarTracker-Setup)" : "AUTO-CONNECT");
            gPortalServer.send(200, "application/json", "{\"ok\":true}");
        });

        gPortalServer.on("/api/wifi/add", HTTP_POST, []() {
            JsonDocument doc;
            deserializeJson(doc, gPortalServer.arg("plain"));
            const char* ssid = doc["ssid"] | "";
            const char* pass = doc["pass"] | "";
            if (strlen(ssid) == 0) {
                gPortalServer.send(400, "application/json", "{\"ok\":false,\"msg\":\"SSID kosong\"}");
                return;
            }
            addOrUpdateSavedWifi(ssid, pass);
            logf(LogLevel::INFO, "WIFI", "Saved WiFi '%s' -> mencoba konek...", ssid);
            WiFi.mode(WIFI_AP_STA);
            delay(50);
            if (strlen(pass) == 0) WiFi.begin(ssid);
            else WiFi.begin(ssid, pass);
            uint32_t t0 = millis();
            while (WiFi.status() != WL_CONNECTED && (millis() - t0) < 7000) delay(100);
            if (WiFi.status() == WL_CONNECTED) {
                strncpy(gActiveWifiSsid, ssid, sizeof(gActiveWifiSsid) - 1);
                gActiveWifiSsid[sizeof(gActiveWifiSsid) - 1] = '\0';
                strncpy(gActiveWifiPass, pass, sizeof(gActiveWifiPass) - 1);
                gActiveWifiPass[sizeof(gActiveWifiPass) - 1] = '\0';
                logf(LogLevel::INFO, "WIFI", "Berhasil konek ke '%s' (%s)! Menutup portal...",
                     ssid, WiFi.localIP().toString().c_str());
                gPortalServer.send(200, "application/json",
                    "{\"ok\":true,\"msg\":\"Berhasil terhubung! Hotspot setup akan mati dalam 2 detik...\"}");
                gPendingExitSetup = true;
                gPendingExitMs = millis() + 2000;
            } else {
                // Return to pure WIFI_AP so failed STA attempts don't disrupt the setup hotspot
                WiFi.disconnect(false);
                WiFi.mode(WIFI_AP);
                gPortalServer.send(200, "application/json",
                    "{\"ok\":false,\"msg\":\"Disimpan ke NVS, tapi gagal konek. Cek password atau jangkauan WiFi.\"}");
            }
        });

        gPortalServer.on("/api/wifi/del", HTTP_POST, []() {
            JsonDocument doc;
            deserializeJson(doc, gPortalServer.arg("plain"));
            const char* ssid = doc["ssid"] | "";
            bool ok = deleteSavedWifi(ssid);
            gPortalServer.send(200, "application/json", ok ? "{\"ok\":true}" : "{\"ok\":false}");
        });

        gPortalServer.on("/api/exit", HTTP_POST, []() {
            gPortalServer.send(200, "application/json", "{\"ok\":true}");
            gPendingExitSetup = true;
            gPendingExitMs = millis() + 800;
        });

        // Captive portal redirect for Android/iOS/Windows probes
        gPortalServer.onNotFound([]() {
            gPortalServer.sendHeader("Location", "http://192.168.4.1/", true);
            gPortalServer.send(302, "text/plain", "");
        });
    }

    gPortalServer.begin();
    gSetupMode = true;
    logf(LogLevel::INFO, "WIFI", "=== MODE SETUP AKTIF (apOk=%s, ch=6) === Konek ke WiFi '%s' lalu buka http://%s/",
         apOk ? "yes" : "NO", Config::SETUP_AP_SSID, ip.toString().c_str());
}

// ============================================================================
// 8. MQTT Client (TLS 8883 / Plain 1883, LWT, Non-Blocking Reconnect)
// ============================================================================
static void onMqttMessage(char* topic, byte* payload, unsigned int length) {
    if (strcmp(topic, gTopicCmd) != 0) return;
    char buf[128];
    size_t n = (length < sizeof(buf) - 1) ? length : (sizeof(buf) - 1);
    memcpy(buf, payload, n);
    buf[n] = '\0';
    logf(LogLevel::INFO, "MQTT", "RX cmd: %s", buf);
    handleSerialCommand(buf);
}

static void initMqttClient() {
    if (strlen(gMqttCfg.host) == 0) return;
    gTlsClient.stop();
    gPlainClient.stop();
    if (gMqttCfg.port == 1883) {
        gMqtt.setClient(gPlainClient);
    } else {
        gTlsClient.setInsecure();
        gTlsClient.setHandshakeTimeout(5);
        gTlsClient.setTimeout(5);
        gMqtt.setClient(gTlsClient);
    }
    gMqtt.setServer(gMqttCfg.host, gMqttCfg.port);
    gMqtt.setBufferSize(4096);
    gMqtt.setSocketTimeout(4);
    gMqtt.setKeepAlive(20);
    gMqtt.setCallback(onMqttMessage);
}

static void ensureNetworkAndMqtt() {
    if (gSetupMode) return;
    uint32_t now = millis();
    if ((now - gLastNetCheckMs) < Config::NET_RETRY_MS) return;
    gLastNetCheckMs = now;

    if (WiFi.status() != WL_CONNECTED) {
        if (gMqtt.connected()) gMqtt.disconnect();
        // Give each STA reconnect attempt a full grace window (12s) for association + DHCP
        if (gWifiLastAttemptMs > 0 && (now - gWifiLastAttemptMs) < Config::WIFI_RECONNECT_GRACE_MS) {
            return;
        }
        if (strlen(gActiveWifiSsid) > 0 && gWifiRetryCount < Config::WIFI_MAX_RETRIES) {
            ++gWifiRetryCount;
            gWifiLastAttemptMs = now;
            logf(LogLevel::WARN, "WIFI", "WiFi terputus -> coba sambung %u/%u ke '%s' (lastRsn=%u %s)...",
                 static_cast<unsigned>(gWifiRetryCount), static_cast<unsigned>(Config::WIFI_MAX_RETRIES),
                 gActiveWifiSsid, static_cast<unsigned>(gLastWifiDiscReason), wifiReasonToString(gLastWifiDiscReason));
            if (gWifiRetryCount >= 2) {
                WiFi.disconnect(false);
                delay(60);
            }
            if (strlen(gActiveWifiPass) == 0) WiFi.begin(gActiveWifiSsid);
            else WiFi.begin(gActiveWifiSsid, gActiveWifiPass);
            return;
        }
        // Exhausted retries on active SSID -> wait for servo idle, then try scanning & failing over to another saved WiFi before AP setup
        if (gServo.isMoving()) return;
        if (gWifiFailoverCycles == 0) {
            ++gWifiFailoverCycles;
            gWifiRetryCount = 0;
            gWifiLastAttemptMs = now;
            logf(LogLevel::WARN, "WIFI", "Gagal pulih ke '%s' -> scan failover ke daftar WiFi tersimpan...", gActiveWifiSsid);
            if (tryConnectSavedWifis()) {
                return;
            }
        }
        gWifiRetryCount = 0;
        gWifiFailoverCycles = 0;
        gWifiLastAttemptMs = 0;
        logf(LogLevel::WARN, "WIFI", "Semua WiFi tersimpan tidak terjangkau -> aktifkan hotspot '%s'!", Config::SETUP_AP_SSID);
        startSetupPortal();
        return;
    }
    gWifiRetryCount = 0;
    gWifiFailoverCycles = 0;
    gWifiLastAttemptMs = 0;

    if (strlen(gMqttCfg.host) == 0) return;
    if (!gMqtt.connected()) {
        // Never block loop() with a TLS handshake while MG996R servo is actively moving or inside backoff window
        if (gServo.isMoving()) return;
        if (gMqttNextRetryMs > 0 && static_cast<int32_t>(now - gMqttNextRetryMs) < 0) return;

        initMqttClient();
        char clientId[40];
        snprintf(clientId, sizeof(clientId), "st-%s-%04X", gMqttCfg.dev, static_cast<unsigned>(ESP.getEfuseMac() & 0xFFFF));
        bool ok = false;
        if (strlen(gMqttCfg.user) > 0) {
            ok = gMqtt.connect(clientId, gMqttCfg.user, gMqttCfg.pass, gTopicStatus, 1, true, "offline");
        } else {
            ok = gMqtt.connect(clientId, gTopicStatus, 1, true, "offline");
        }
        if (ok) {
            ++gMqttReconnCount;
            gMqttBackoffMs = Config::NET_RETRY_MS;
            gMqttNextRetryMs = 0;
            gMqtt.publish(gTopicStatus, "online", true);
            gMqtt.subscribe(gTopicCmd, 1);
            // Flush buffered boot logs once so Web UI / AI gets complete boot trace
            if (!gBootLogsFlushed) {
                gBootLogsFlushed = true;
                gPublishingLog = true;
                for (size_t i = 0; i < gBootLogCount; ++i) {
                    gMqtt.publish(gTopicLog, gBootLogs[i], false);
                }
                gPublishingLog = false;
            }
            gLastMqttRc = 0;
            logf(LogLevel::INFO, "MQTT", "Terhubung ke %s:%u (topic: solartracker/%s/*, reconn=%lu)",
                 gMqttCfg.host, gMqttCfg.port, gMqttCfg.dev, static_cast<unsigned long>(gMqttReconnCount));
        } else {
            gLastMqttRc = gMqtt.state();
            gTlsClient.stop();
            gPlainClient.stop();
            gMqttNextRetryMs = millis() + gMqttBackoffMs;
            logf(LogLevel::WARN, "MQTT", "Gagal konek MQTT (rc=%d), retry %lu dtk...",
                 gLastMqttRc, static_cast<unsigned long>(gMqttBackoffMs / 1000UL));
            gMqttBackoffMs = (gMqttBackoffMs * 2UL > Config::MQTT_BACKOFF_MAX_MS)
                ? Config::MQTT_BACKOFF_MAX_MS
                : (gMqttBackoffMs * 2UL);
        }
    }
}

// ============================================================================
// 9. Structured Telemetry ([TELEM] JSON -> Serial + MQTT)
// ============================================================================
static float gLuxEma = 0.0f;

// Physics-based Lux (LM393 10k pull-up + GL5537/GL5539 power-law curve: E = 10 * (R10/R_LDR)^(1/gamma))
// Handles ESP32 ADC1 11dB saturation ceiling (~3145mV @ raw=4095) so true dark reads 0 lux (not 4 lux!)
static uint32_t estimateLuxFromMv(uint16_t mv, bool brightIsHigh, uint16_t raw = 2048) {
    if ((!brightIsHigh && raw >= 4090) || (brightIsHigh && raw <= 5)) return 0;
    constexpr float VCC_MV = 3300.0f;
    constexpr float R_REF  = 10000.0f; // 10k pull-up resistor on 4-pin LM393 LDR module
    constexpr float R_10LX = 75000.0f; // Typical GL5537/GL5539 resistance at 10 lux (~75k ohm)
    constexpr float INV_GAMMA = 1.389f; // 1 / gamma (gamma ~ 0.72)
    float v = static_cast<float>(mv);
    if (v < 15.0f) v = 15.0f;
    if (v > 3250.0f) v = 3250.0f;
    float rLdr = brightIsHigh
        ? (R_REF * (VCC_MV - v) / v)
        : (R_REF * v / (VCC_MV - v));
    if (rLdr < 60.0f) rLdr = 60.0f;
    float lux = 10.0f * powf(R_10LX / rLdr, INV_GAMMA);
    if (lux > 120000.0f) lux = 120000.0f;
    return static_cast<uint32_t>(lux + 0.5f);
}

// Best-practice Single-Axis Sunlight Tracker & Light-Debug Diagnostics
// Handles: (1) Night/Dark hold gate, (2) Hysteresis deadband (anti-hunting),
// (3) Distant weak light (meters away) via dark-tared raw excursion,
// (4) Blazing outdoor sunlight saturation contrast, (5) Exact debug reason.
struct SunDiag {
    bool sunDetected = false;
    bool highSensUsed = false;
    TrackingDecision decision = TrackingDecision::HOLD;
    const char* state  = "DARK";
    const char* reason = "TOO_DARK_NO_SUN";
    int exc1   = 0;
    int exc2   = 0;
    int adv    = 0;
    int thresh = 12;
    uint32_t lux1 = 0;
    uint32_t lux2 = 0;
};
static SunDiag gSunDiag;
static int8_t gLastTrackDir = 0;
static bool gPrevSunDetected = false;
static bool gPrevSatEqual = false;
static uint32_t gLastSunLogMs = 0;

static SunDiag evaluateSunTracking(bool logTransitions = false) {
    SunDiag s;
    s.lux1 = estimateLuxFromMv(gLdr1.mv, gBih1, gLdr1.raw);
    s.lux2 = estimateLuxFromMv(gLdr2.mv, gBih2, gLdr2.raw);

    bool wireBad = (gLdr1.health == SensorHealth::CHECK_WIRING || gLdr2.health == SensorHealth::CHECK_WIRING);
    if (wireBad) {
        s.state = "BLOCKED";
        s.reason = "WIRING_FAULT";
        gLastTrackDir = 0;
        gSunDiag = s;
        return s;
    }

    // Measure each LDR's excursion from its calibrated dark baseline (handles distant light & bright sun!)
    s.exc1 = gBih1
        ? (static_cast<int>(gLdr1.raw) - static_cast<int>(gDark1))
        : (static_cast<int>(gDark1) - static_cast<int>(gLdr1.raw));
    s.exc2 = gBih2
        ? (static_cast<int>(gLdr2.raw) - static_cast<int>(gDark2))
        : (static_cast<int>(gDark2) - static_cast<int>(gLdr2.raw));
    if (s.exc1 < 0) s.exc1 = 0;
    if (s.exc2 < 0) s.exc2 = 0;
    s.adv = s.exc1 - s.exc2;

    float maxSd = (gLdr1.sd > gLdr2.sd) ? gLdr1.sd : gLdr2.sd;
    s.thresh = static_cast<int>(maxSd * 2.5f + 0.5f);
    if (s.thresh < 10) s.thresh = 10;
    if (s.thresh > 80) s.thresh = 80; // Cap so transient servo/hand motion SD never blinds AUTO LDR tracking!

    int maxExc = (s.exc1 > s.exc2) ? s.exc1 : s.exc2;
    int maxPct = (gLdr1.pct > gLdr2.pct) ? gLdr1.pct : gLdr2.pct;
    uint32_t maxLux = (s.lux1 > s.lux2) ? s.lux1 : s.lux2;
    s.sunDetected = (maxPct >= 3) || (maxExc >= s.thresh) || (maxLux >= 20);

    // Check if both LDRs are pegged at the bright saturation rail
    bool brightSat1 = gBih1 ? (gLdr1.health == SensorHealth::SATURATED_HIGH) : (gLdr1.health == SensorHealth::SATURATED_LOW);
    bool brightSat2 = gBih2 ? (gLdr2.health == SensorHealth::SATURATED_HIGH) : (gLdr2.health == SensorHealth::SATURATED_LOW);
    bool bothBrightSat = brightSat1 && brightSat2;

    int deltaPct = gLdr1.pct - gLdr2.pct;
    int enterPct = Config::DEADBAND_PCT;      // 5% to start moving
    int exitPct  = 2;                         // 2% hysteresis to stop (prevents hunting!)
    int activePctThresh = (gLastTrackDir != 0) ? exitPct : enterPct;
    int activeRawThresh = (gLastTrackDir != 0) ? (s.thresh / 2 + 2) : s.thresh;

    if (!s.sunDetected) {
        s.decision = TrackingDecision::HOLD;
        s.state = gNightParked ? "NIGHT_PARK" : "DARK";
        s.reason = gNightParked ? "NIGHT_PARKED" : "TOO_DARK_NO_SUN";
        gLastTrackDir = 0;
    } else if (gNightParked) {
        s.decision = TrackingDecision::HOLD;
        s.state = "NIGHT_PARK";
        s.reason = "NIGHT_PARKED";
        gLastTrackDir = 0;
    } else if (deltaPct > activePctThresh) {
        s.decision = TrackingDecision::LDR1_BRIGHTER;
        gLastTrackDir = 1;
    } else if (deltaPct < -activePctThresh) {
        s.decision = TrackingDecision::LDR2_BRIGHTER;
        gLastTrackDir = -1;
    } else if (gBih1 == gBih2 && s.adv >= activeRawThresh) {
        s.decision = TrackingDecision::LDR1_BRIGHTER;
        s.highSensUsed = true;
        gLastTrackDir = 1;
    } else if (gBih1 == gBih2 && s.adv <= -activeRawThresh) {
        s.decision = TrackingDecision::LDR2_BRIGHTER;
        s.highSensUsed = true;
        gLastTrackDir = -1;
    } else {
        s.decision = TrackingDecision::HOLD;
        gLastTrackDir = 0;
    }

    if (s.decision != TrackingDecision::HOLD) {
        if (gServo.safeLock) {
            s.state = "BLOCKED";
            s.reason = "SAFE_LOCKED";
        } else if (gServo.mode == ServoMode::CLOCK) {
            s.state = "CLOCK";
            s.reason = "CLOCK_MODE";
        } else if (gServo.mode == ServoMode::HYBRID) {
            s.state = "TRACKING";
            s.reason = (s.decision == TrackingDecision::LDR1_BRIGHTER) ? "TRACKING_LDR1" : "TRACKING_LDR2";
        } else if (gServo.mode != ServoMode::AUTO) {
            s.state = "BLOCKED";
            s.reason = "MANUAL_MODE";
        } else {
            int stepDir = (s.decision == TrackingDecision::LDR1_BRIGHTER) ? 1 : -1;
            if (gServo.invert) stepDir = -stepDir;
            bool blockedByLimit = (stepDir < 0 && gServo.targetDeg <= gServo.minDeg) ||
                                  (stepDir > 0 && gServo.targetDeg >= gServo.maxDeg);
            if (blockedByLimit) {
                s.state = "AT_LIMIT";
                s.reason = "AT_LIMIT";
            } else {
                s.state = "TRACKING";
                s.reason = (s.decision == TrackingDecision::LDR1_BRIGHTER) ? "TRACKING_LDR1" : "TRACKING_LDR2";
            }
        }
    } else if (s.sunDetected && !gNightParked) {
        if (bothBrightSat) {
            s.state = "SAT_EQUAL";
            s.reason = "BOTH_SATURATED_EQUAL";
        } else if (abs(s.adv) >= 3) {
            s.state = "ALIGNED";
            s.reason = "DIFF_BELOW_THRESH";
        } else {
            s.state = "ALIGNED";
            s.reason = "BALANCED_ON_SUN";
        }
    }

    if (logTransitions) {
        uint32_t now = millis();
        if (s.sunDetected != gPrevSunDetected && (now - gLastSunLogMs) >= 2000UL) {
            gPrevSunDetected = s.sunDetected;
            gLastSunLogMs = now;
            if (s.sunDetected) {
                logf(LogLevel::INFO, "SUN", "Cahaya terdeteksi! LDR1(Timur)=%d%%(%lulux,exc=%d) LDR2(Barat)=%d%%(%lulux,exc=%d) adv=%+d thr=%d",
                     gLdr1.pct, static_cast<unsigned long>(s.lux1), s.exc1,
                     gLdr2.pct, static_cast<unsigned long>(s.lux2), s.exc2, s.adv, s.thresh);
            } else {
                logf(LogLevel::INFO, "SUN", "Cahaya hilang/gelap (HOLD). raw=%u/%u exc=%d/%d",
                     gLdr1.raw, gLdr2.raw, s.exc1, s.exc2);
            }
        }
        bool satEqNow = (strcmp(s.reason, "BOTH_SATURATED_EQUAL") == 0);
        if (satEqNow && !gPrevSatEqual) {
            logf(LogLevel::WARN, "SUN", "Kedua LDR mentok cahaya sama kuat (raw=%u/%u) — tambah sekat pemisah LDR!",
                 gLdr1.raw, gLdr2.raw);
        }
        gPrevSatEqual = satEqNow;
    }

    gSunDiag = s;
    return s;
}

static TrackingDecision evaluateSmartDecision(bool* outHighSensUsed = nullptr) {
    SunDiag s = evaluateSunTracking(false);
    if (outHighSensUsed) *outHighSensUsed = s.highSensUsed;
    return s.decision;
}

static void updateNightPark(uint32_t now) {
    if (gServoFreeMode) {
        gNightParked = false;
        gDarkSinceMs = 0;
        gParkDarkSec = 0;
        return;
    }
    if (gSetupMode || gServo.safeLock || gIna.battSaveMode) return;
    bool isEveningRtc = (gRtcPresent && gRtcPlausible && (gRtcH >= 18 || gRtcH < 5));
    uint32_t parkMs = isEveningRtc ? Config::NIGHT_PARK_EVE_MS : Config::NIGHT_PARK_DARK_MS;
    gParkThrSec = parkMs / 1000UL;

    if (gServo.mode != ServoMode::AUTO) {
        gDarkSinceMs = 0;
        gSunSinceMs = 0;
        gParkDarkSec = 0;
        return;
    }

    if (!gSunDiag.sunDetected) {
        gSunSinceMs = 0;
        if (gDarkSinceMs == 0) gDarkSinceMs = now;
        gParkDarkSec = (now - gDarkSinceMs) / 1000UL;
        if (!gNightParked && (now - gDarkSinceMs) >= parkMs) {
            gNightParked = true;
            if (gParkDeg < gServo.minDeg) gParkDeg = gServo.minDeg;
            if (gParkDeg > gServo.maxDeg) gParkDeg = gServo.maxDeg;
            gServo.setTargetDeg(gParkDeg);
            logf(LogLevel::INFO, "PARK", "Auto Night-Park aktif -> parkir ke %d deg (gelap %lu dtk%s)",
                 gParkDeg, static_cast<unsigned long>(gParkDarkSec), isEveningRtc ? ", malam RTC" : "");
        }
    } else {
        gDarkSinceMs = 0;
        gParkDarkSec = 0;
        if (gNightParked) {
            if (gSunSinceMs == 0) gSunSinceMs = now;
            if ((now - gSunSinceMs) >= Config::NIGHT_WAKE_SUN_MS) {
                gNightParked = false;
                gSunSinceMs = 0;
                logf(LogLevel::INFO, "PARK", "Cahaya matahari terdeteksi -> keluar Night-Park, lanjut AUTO TRACK!");
            }
        } else {
            gSunSinceMs = 0;
        }
    }
}

static uint16_t dayOfYear(uint16_t y, uint8_t mo, uint8_t d) {
    static const uint16_t kCumDays[12] = {0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334};
    if (mo < 1 || mo > 12) return 1;
    uint16_t doy = kCumDays[mo - 1] + d;
    bool leap = ((y % 4 == 0) && (y % 100 != 0)) || (y % 400 == 0);
    if (leap && mo > 2) ++doy;
    return doy;
}

// Weber-Fechner / Power-Law Log-Ratio LDR Error: ln(R2 / R1)
// Constant angular sensitivity from 200 lux (dawn) to 80,000 lux (noon), brightness cancels out!
static float computeLdrLogError() {
    constexpr float VCC_MV = 3300.0f;
    float v1 = fmaxf(15.0f, fminf(3250.0f, static_cast<float>(gLdr1.mv)));
    float v2 = fmaxf(15.0f, fminf(3250.0f, static_cast<float>(gLdr2.mv)));
    float r1 = gBih1 ? (10000.0f * (VCC_MV - v1) / v1) : (10000.0f * v1 / (VCC_MV - v1));
    float r2 = gBih2 ? (10000.0f * (VCC_MV - v2) / v2) : (10000.0f * v2 / (VCC_MV - v2));
    if (r1 < 50.0f) r1 = 50.0f;
    if (r2 < 50.0f) r2 = 50.0f;
    float logRatio = logf(r2 / r1); // >0 when LDR1 has lower R (brighter), <0 when LDR2 is brighter
    if (logRatio >  3.0f) logRatio =  3.0f;
    if (logRatio < -3.0f) logRatio = -3.0f;
    return logRatio;
}

// NOAA / Spencer True Astronomical Solar Position (Elevation, Azimuth, Equation of Time, Hour Angle)
static int computeClockTargetDeg(bool* outDay = nullptr, int* outPct = nullptr) {
    if (!gRtcPresent || !gRtcPlausible) {
        gAstroElevDeg = 0.0f; gAstroAzDeg = 90.0f; gAstroEotMin = 0.0f;
        if (outDay) *outDay = false;
        if (outPct) *outPct = 0;
        return gServo.centerDeg();
    }
    constexpr float D2R = 0.01745329252f;
    constexpr float R2D = 57.2957795131f;

    uint16_t doy = dayOfYear(gRtcY, gRtcMo, gRtcD);
    float hourF = static_cast<float>(gRtcH) + static_cast<float>(gRtcMi) / 60.0f + static_cast<float>(gRtcS) / 3600.0f;
    float gamma = (2.0f * 3.14159265f / 365.0f) * (static_cast<float>(doy - 1) + (hourF - 12.0f) / 24.0f);

    // 1. Equation of Time (minutes) & Solar Declination (radians)
    float eot = 229.18f * (0.000075f + 0.001868f * cosf(gamma) - 0.032077f * sinf(gamma)
                           - 0.014615f * cosf(2.0f * gamma) - 0.040849f * sinf(2.0f * gamma));
    float decl = 0.006918f - 0.399912f * cosf(gamma) + 0.070257f * sinf(gamma)
                 - 0.006758f * cosf(2.0f * gamma) + 0.000907f * sinf(2.0f * gamma)
                 - 0.002697f * cosf(3.0f * gamma) + 0.001480f * sinf(3.0f * gamma);
    gAstroEotMin = eot;

    // 2. True Solar Time & Hour Angle omega (-90 deg = solar sunrise, 0 = solar noon, +90 deg = sunset)
    float timeOffset = eot + 4.0f * gGeoLon - 60.0f * gGeoTz;
    float tstMin = hourF * 60.0f + timeOffset;
    while (tstMin < 0.0f) tstMin += 1440.0f;
    while (tstMin >= 1440.0f) tstMin -= 1440.0f;
    float haDeg = (tstMin / 4.0f) - 180.0f;
    float haRad = haDeg * D2R;
    float latRad = gGeoLat * D2R;

    // 3. True Solar Elevation & Azimuth
    float sinEl = sinf(latRad) * sinf(decl) + cosf(latRad) * cosf(decl) * cosf(haRad);
    if (sinEl >  1.0f) sinEl =  1.0f;
    if (sinEl < -1.0f) sinEl = -1.0f;
    float elRad = asinf(sinEl);
    gAstroElevDeg = elRad * R2D;

    float cosAzDen = cosf(latRad) * cosf(elRad);
    float cosAz = (fabsf(cosAzDen) > 1e-4f) ? ((sinf(decl) - sinf(latRad) * sinEl) / cosAzDen) : 0.0f;
    if (cosAz >  1.0f) cosAz =  1.0f;
    if (cosAz < -1.0f) cosAz = -1.0f;
    float azDeg = acosf(cosAz) * R2D;
    if (haDeg > 0.0f) azDeg = 360.0f - azDeg; // Afternoon -> West (180..360)
    gAstroAzDeg = azDeg;

    // 4. Daylight window check: custom schedule uses [gClockStartMin..gClockEndMin], default Astro tracks horizon > 1.5 deg
    uint32_t nowMin = static_cast<uint32_t>(gRtcH) * 60UL + gRtcMi;
    bool inWindow = (nowMin >= gClockStartMin && nowMin < gClockEndMin);
    bool customSched = (gClockStartMin != 360 || gClockEndMin != 1080);
    bool isDay = customSched ? inWindow : (gAstroElevDeg > 1.5f);

    if (!isDay) {
        if (outDay) *outDay = false;
        if (outPct) *outPct = (haDeg < 0.0f) ? 0 : 100;
        int p = gParkDeg;
        if (p < gServo.minDeg) p = gServo.minDeg;
        if (p > gServo.maxDeg) p = gServo.maxDeg;
        return p;
    }

    // 5. Optimal Single-Axis Horizontal Tracker Tilt:
    //    - Default astro schedule: NREL Marion & Dobos (2013) 3D vector projection:
    //      theta_opt = atan2(-sin(az) * cos(el), sin(el)) -> East (<0) in morning, West (>0) in afternoon
    //    - Custom schedule: linear mapping across [gClockStartMin..gClockEndMin]
    float frac;
    float fDeg;
    if (customSched) {
        float nowSec = hourF * 3600.0f;
        float sSec = static_cast<float>(gClockStartMin) * 60.0f;
        float eSec = static_cast<float>(gClockEndMin) * 60.0f;
        frac = (eSec > sSec + 60.0f) ? ((nowSec - sSec) / (eSec - sSec)) : 0.5f;
        if (frac < 0.0f) frac = 0.0f;
        if (frac > 1.0f) frac = 1.0f;
        float span = static_cast<float>(gServo.maxDeg - gServo.minDeg);
        fDeg = gServo.invert
            ? (static_cast<float>(gServo.maxDeg) - frac * span)
            : (static_cast<float>(gServo.minDeg) + frac * span);
    } else {
        float azRad = azDeg * D2R;
        float optTiltDeg = atan2f(-sinf(azRad) * cosf(elRad), fmaxf(0.01f, sinEl)) * R2D;
        // Clamp optimal tilt to mechanical half-span around centerDeg()
        float halfSpan = static_cast<float>(gServo.maxDeg - gServo.minDeg) * 0.5f;
        if (optTiltDeg < -halfSpan) optTiltDeg = -halfSpan;
        if (optTiltDeg >  halfSpan) optTiltDeg =  halfSpan;
        float dirSign = gServo.invert ? -1.0f : 1.0f;
        fDeg = static_cast<float>(gServo.centerDeg()) + dirSign * optTiltDeg;
        frac = (haDeg + 90.0f) / 180.0f;
        if (frac < 0.0f) frac = 0.0f;
        if (frac > 1.0f) frac = 1.0f;
    }
    if (outDay) *outDay = true;
    if (outPct) *outPct = static_cast<int>(frac * 100.0f + 0.5f);

    int deg = static_cast<int>(roundf(fDeg));
    if (deg < gServo.minDeg) deg = gServo.minDeg;
    if (deg > gServo.maxDeg) deg = gServo.maxDeg;
    return deg;
}

static void updateClockAndHybrid(uint32_t now) {
    bool prevDay = gClockDay;
    gClockDeg = computeClockTargetDeg(&gClockDay, &gClockPct);

    // Always update live Physics diagnostics:
    // 1. Weber-Fechner log-ratio error ln(R2/R1)
    gLdrLogErr = computeLdrLogError();

    // 2. True 3D Vector Dot-Product Angle of Incidence (AOI) & Lambert Cosine Capture Efficiency
    //    Sun unit vector: s = (cos(el)*(-sin(az)), cos(el)*cos(az), sin(el)) [X=West, Y=North, Z=Zenith]
    //    Panel normal:    n = (sin(beta), 0, cos(beta)) where beta = tilt from zenith toward West
    if (gRtcPresent && gRtcPlausible && gAstroElevDeg > 0.5f) {
        constexpr float D2R = 0.01745329252f;
        constexpr float R2D = 57.2957795131f;
        float elRad = gAstroElevDeg * D2R;
        float azRad = gAstroAzDeg * D2R;
        float dirSign = gServo.invert ? -1.0f : 1.0f;
        float betaRad = static_cast<float>(gServo.currentDeg - gServo.centerDeg()) * dirSign * D2R;
        float cosAoi = cosf(elRad) * (-sinf(azRad)) * sinf(betaRad) + sinf(elRad) * cosf(betaRad);
        if (cosAoi < 0.0f) cosAoi = 0.0f;
        if (cosAoi > 1.0f) cosAoi = 1.0f;
        gAstroCosEffPct = cosAoi * 100.0f;
        gAstroAoiDeg = acosf(cosAoi) * R2D;

        // 3. Kasten-Young (1989) Air-Mass & Meinel Clear-Sky Plane-of-Array Irradiance (W/m2)
        float amDen = sinf(elRad) + 0.50572f * powf(gAstroElevDeg + 6.07995f, -1.6364f);
        float am = (amDen > 0.02f) ? (1.0f / amDen) : 38.0f;
        if (am > 38.0f) am = 38.0f;
        float dni = 1361.0f * powf(0.7f, powf(am, 0.678f));
        gClearSkyWm2 = dni * cosAoi;
    } else {
        gAstroCosEffPct = 0.0f;
        gAstroAoiDeg = 90.0f;
        gClearSkyWm2 = 0.0f;
    }

    uint32_t maxLux = (gSunDiag.lux1 > gSunDiag.lux2) ? gSunDiag.lux1 : gSunDiag.lux2;
    float maxSd = (gLdr1.sd > gLdr2.sd) ? gLdr1.sd : gLdr2.sd;
    float luxConf = (maxLux <= 20UL) ? 0.0f : fminf(1.0f, static_cast<float>(maxLux - 20UL) / 380.0f);
    float stabConf = 1.0f / (1.0f + (maxSd / 30.0f));
    gFusionWeight = (gClockDay && gSunDiag.sunDetected) ? (luxConf * stabConf) : 0.0f;

    if (gSetupMode || gServo.safeLock || (!gServoFreeMode && gIna.battSaveMode)) return;
    if (gServo.mode != ServoMode::CLOCK && gServo.mode != ServoMode::HYBRID) return;

    if (!gRtcPresent || !gRtcPlausible) {
        if (!gClockRtcWarned) {
            gClockRtcWarned = true;
            logf(LogLevel::WARN, "CLK", "Mode %s butuh RTC valid! Klik 'Sinkron RTC WIB' dulu.", servoModeToString(gServo.mode));
        }
        return;
    }
    gClockRtcWarned = false;

    int effClockDeg = gClockDeg + gModeTrimOffsetDeg;
    if (effClockDeg < gServo.minDeg) effClockDeg = gServo.minDeg;
    if (effClockDeg > gServo.maxDeg) effClockDeg = gServo.maxDeg;

    if (gServo.mode == ServoMode::CLOCK) {
        gHybridBiasF = 0.0f;
        gHybridBiasDeg = 0;
        gNightParked = gServoFreeMode ? false : !gClockDay;
        // Lambert Cosine-Law energy-optimal deadband (bypassed to 1 deg in Mode Bebas)
        int effStep = gServoFreeMode ? 1 : gCosineStepDeg;
        bool dayChanged = (gClockDay != prevDay);
        int deltaTarget = abs(effClockDeg - gServo.targetDeg);
        if (gClockForceSync || dayChanged || deltaTarget >= effStep) {
            gClockForceSync = false;
            if (gServo.targetDeg != effClockDeg) {
                gServo.setTargetDeg(effClockDeg);
            }
        }
        return;
    }

    // HYBRID mode: Complementary Confidence-Weighted Fusion + PD Damped Log-Ratio Control
    if (!gClockDay && !gServoFreeMode) {
        gHybridBiasF = 0.0f;
        gHybridBiasDeg = 0;
        gNightParked = true;
        if (gServo.targetDeg != effClockDeg) gServo.setTargetDeg(effClockDeg);
        return;
    }

    gNightParked = false;
    float dt = (gLastPdMs > 0 && now > gLastPdMs) ? (static_cast<float>(now - gLastPdMs) / 1000.0f) : 0.25f;
    if (dt < 0.05f) dt = 0.05f;
    if (dt > 2.0f) dt = 2.0f;
    gLastPdMs = now;

    // Derivative damping term (filtered de/dt prevents overshoot & hunting!)
    float rawDeriv = (gLdrLogErr - gPrevLogErr) / dt;
    gLogErrDerivEma = (gLogErrDerivEma * 0.7f) + (rawDeriv * 0.3f);
    gPrevLogErr = gLdrLogErr;

    bool ldrOk = (gLdr1.health != SensorHealth::CHECK_WIRING) && (gLdr2.health != SensorHealth::CHECK_WIRING);
    float hybConf = gServoFreeMode ? fmaxf(0.50f, gFusionWeight) : gFusionWeight;
    int effMaxBias = gServoFreeMode ? max(gHybridMaxBias, 35) : gHybridMaxBias;
    float logDeadband = gServoFreeMode ? 0.05f : 0.12f;
    if (ldrOk && hybConf >= 0.15f && effMaxBias > 0) {
        // PD controller on Weber-Fechner log-ratio error
        float eNorm = (fabsf(gLdrLogErr) > logDeadband) ? (gLdrLogErr / 2.0f) : 0.0f;
        if (eNorm != 0.0f) {
            constexpr float KP = 3.2f;
            constexpr float KD = 0.65f;
            float u = (KP * eNorm) - (KD * (gLogErrDerivEma / 2.0f));
            if (gServo.invert) u = -u;
            if (u >  3.0f) u =  3.0f;
            if (u < -3.0f) u = -3.0f;
            gHybridBiasF += u * dt * 2.0f;
            float maxB = static_cast<float>(effMaxBias);
            if (gHybridBiasF >  maxB) gHybridBiasF =  maxB;
            if (gHybridBiasF < -maxB) gHybridBiasF = -maxB;
            gLastClockDecayMs = now;
        }
    } else if (fabsf(gHybridBiasF) > 0.2f && (now - gLastClockDecayMs) >= 2000UL) {
        // Cloudy / shaded / flickering: confidence w dropped -> smoothly relax bias back to 0 (pure astro angle)
        gLastClockDecayMs = now;
        gHybridBiasF *= 0.80f;
        if (fabsf(gHybridBiasF) < 0.3f) gHybridBiasF = 0.0f;
    }

    // Confidence-weighted fusion: target = astro + offset + w * bias
    gHybridBiasDeg = static_cast<int>(roundf(hybConf * gHybridBiasF));
    int target = effClockDeg + gHybridBiasDeg;
    if (target < gServo.minDeg) target = gServo.minDeg;
    if (target > gServo.maxDeg) target = gServo.maxDeg;

    int effHybStep = gServoFreeMode ? 1 : 2;
    int deltaTarget = abs(target - gServo.targetDeg);
    if (gClockForceSync || deltaTarget >= effHybStep) {
        gClockForceSync = false;
        if (gServo.targetDeg != target) gServo.setTargetDeg(target);
    }
}

static void publishStructuredTelemetry() {
    TrackingDecision dec = evaluateSmartDecision();
    int delta = gLdr1.pct - gLdr2.pct;
    char rtcStr[24];
    formatRtcStr(rtcStr, sizeof(rtcStr));

    JsonDocument doc;
    doc["up"]       = millis();
    doc["fw"]       = Config::FIRMWARE_VERSION;
    doc["rst"]      = resetReasonToString(gResetReason);
    doc["boot"]     = gBootCount;
    doc["bo"]       = gBrownoutTotal;
    doc["wdt"]      = gWdtTotal;
    doc["panic"]    = gPanicTotal;
    doc["heap"]     = ESP.getFreeHeap();
    doc["minHeap"]  = ESP.getMinFreeHeap();
    doc["maxAlloc"] = ESP.getMaxAllocHeap();
    float tempRaw   = temperatureRead();
    doc["tempC"]    = isfinite(tempRaw) ? (static_cast<int>(tempRaw * 10.0f) / 10.0f) : 0.0f;
    doc["loopMs"]   = gLoopMaxMs;
    doc["i2cErr"]   = gRtcFails;
    doc["eeprom"]   = gEepromPresent;
    doc["lastCmd"]  = gLastCmd;
    gLoopMaxMs = 0;

    JsonObject jp = doc["pwr"].to<JsonObject>();
    jp["baseMv"] = gRailBaseMv;
    jp["minMv"]  = gMinRailMv;
    jp["sagMv"]  = gLastSagMv;
    jp["emiSd"]  = gEmiDeltaSd;

    JsonObject j1 = doc["l1"].to<JsonObject>();
    j1["raw"] = gLdr1.raw; j1["mv"] = gLdr1.mv; j1["pct"] = gLdr1.pct;
    j1["min"] = gLdr1.minRaw; j1["max"] = gLdr1.maxRaw;
    j1["sd"]  = static_cast<int>(gLdr1.sd + 0.5f);
    j1["h"]   = healthToString(gLdr1.health);
    j1["bih"] = gBih1;

    JsonObject j2 = doc["l2"].to<JsonObject>();
    j2["raw"] = gLdr2.raw; j2["mv"] = gLdr2.mv; j2["pct"] = gLdr2.pct;
    j2["min"] = gLdr2.minRaw; j2["max"] = gLdr2.maxRaw;
    j2["sd"]  = static_cast<int>(gLdr2.sd + 0.5f);
    j2["h"]   = healthToString(gLdr2.health);
    j2["bih"] = gBih2;

    JsonObject jc = doc["cal"].to<JsonObject>();
    jc["d1"] = gDark1; jc["b1"] = gBright1;
    jc["d2"] = gDark2; jc["b2"] = gBright2;
    jc["ok"] = gCalibrated;

    doc["dec"]   = decisionToString(dec);
    doc["delta"] = delta;

    // Physics-based Optical Light Vector:
    // 1. Calibrated GL5537/GL5539 Lux (0 lux at dark ceiling) + CIE Daylight Radiometry (110 lm/W -> W/m2)
    // 2. Closed-form Lambertian Dual-LDR Angle Solver: dTheta = atan((1/tan(35 deg)) * (E1 - E2)/(E1 + E2))
    uint32_t lux1 = estimateLuxFromMv(gLdr1.mv, gBih1, gLdr1.raw);
    uint32_t lux2 = estimateLuxFromMv(gLdr2.mv, gBih2, gLdr2.raw);
    uint32_t rawPeakLux = (lux1 > lux2) ? lux1 : lux2;
    if (gLuxEma <= 0.1f) gLuxEma = static_cast<float>(rawPeakLux);
    else gLuxEma = (gLuxEma * 0.65f) + (static_cast<float>(rawPeakLux) * 0.35f);
    uint32_t smoothLux = static_cast<uint32_t>(gLuxEma + 0.5f);
    gLdrIrrWm2 = gLuxEma / 110.0f; // CIE daylight luminous efficacy ~110 lm/W

    int maxPct = (gLdr1.pct > gLdr2.pct) ? gLdr1.pct : gLdr2.pct;
    int dirSign = gServo.invert ? -1 : 1;
    float luxSum = static_cast<float>(lux1 + lux2);
    float luxRatio = (luxSum > 4.0f) ? (static_cast<float>(static_cast<int32_t>(lux1) - static_cast<int32_t>(lux2)) / luxSum) : 0.0f;
    // Exact Lambertian sensor geometry (baffle/viewing half-angle alpha = 35 deg -> 1/tan(35) = 1.4281)
    float offDegF = atanf(1.428148f * luxRatio) * 57.2957795f;
    if (offDegF >  55.0f) offDegF =  55.0f;
    if (offDegF < -55.0f) offDegF = -55.0f;
    int offDeg = static_cast<int>(roundf(offDegF));
    int estDeg = gServo.currentDeg + (dirSign * offDeg);
    if (estDeg < 0) estDeg = 0;
    if (estDeg > 180) estDeg = 180;

    // Photometric Regime Classification (IEC/CIE standard — sunlight is far-field at 1 AU, never fake cm!)
    const char* lightReg = "DARK";
    if (smoothLux >= 30000UL)      lightReg = "DIRECT_SUN";
    else if (smoothLux >= 5000UL)  lightReg = "CLOUDY_SUN";
    else if (smoothLux >= 500UL)   lightReg = "OVERCAST_SKY";
    else if (smoothLux >= 80UL)    lightReg = "INDOOR_LAMP";
    else if (smoothLux >= 5UL)     lightReg = "DIM_INDOOR";

    bool lightVisible = (maxPct > 1 || smoothLux >= 5UL);
    JsonObject jl = doc["light"].to<JsonObject>();
    jl["lux"]    = smoothLux;
    jl["wm2"]    = static_cast<int>(roundf(gLdrIrrWm2 * 10.0f)) / 10.0f;
    jl["deg"]    = lightVisible ? estDeg : -1;
    jl["offDeg"] = lightVisible ? offDeg : 0; // >0 = LDR1 side, <0 = LDR2 side
    jl["reg"]    = lightReg;
    jl["cm"]     = 0; // Far-field/radiometric mode (no misleading cm for sun/ambient)

    JsonObject jr = doc["rtc"].to<JsonObject>();
    jr["t"] = rtcStr; jr["p"] = gRtcPresent; jr["r"] = gRtcRunning; jr["ok"] = gRtcPlausible;

    JsonObject js = doc["srv"].to<JsonObject>();
    js["mode"]   = servoModeToString(gServo.mode);
    js["deg"]    = gServo.currentDeg;
    js["target"] = gServo.targetDeg;
    js["trim"]   = gServo.trimDeg;
    js["min"]    = gServo.minDeg;
    js["max"]    = gServo.maxDeg;
    js["ctr"]    = gServo.centerDeg();
    js["phys"]   = gServo.physicalDeg();
    js["us"]     = gServo.lastPulseUs;
    js["pwmS"]   = gServo.pwmOnMs / 1000UL;
    js["moves"]  = gServo.moveCount;
    js["dirChg"] = gServo.dirChgInMin;
    js["inv"]    = gServo.invert;
    js["mov"]    = gServo.isMoving();
    js["pwm"]    = gServo.pwmActive;
    js["lim"]    = gServo.atLimit;
    js["lock"]   = gServo.safeLock;
    js["soft"]   = gServo.inSoftStart();
    js["free"]   = gServoFreeMode;

    JsonObject jsun = doc["sun"].to<JsonObject>();
    jsun["ok"]  = gSunDiag.sunDetected;
    jsun["st"]  = gSunDiag.state;
    jsun["rsn"] = gSunDiag.reason;
    jsun["e1"]  = gSunDiag.exc1;
    jsun["e2"]  = gSunDiag.exc2;
    jsun["adv"] = gSunDiag.adv;
    jsun["thr"] = gSunDiag.thresh;
    jsun["lx1"] = gSunDiag.lux1;
    jsun["lx2"] = gSunDiag.lux2;

    JsonObject jpk = doc["park"].to<JsonObject>();
    jpk["on"]    = gNightParked;
    jpk["deg"]   = gParkDeg;
    jpk["darkS"] = gParkDarkSec;
    jpk["thrS"]  = gParkThrSec;

    JsonObject jclk = doc["clk"].to<JsonObject>();
    jclk["deg"]  = gClockDeg;
    jclk["day"]  = gClockDay;
    jclk["pct"]  = gClockPct;
    jclk["sMin"] = gClockStartMin;
    jclk["eMin"] = gClockEndMin;
    jclk["bias"] = gHybridBiasDeg;
    jclk["maxB"] = gHybridMaxBias;

    JsonObject jas = doc["astro"].to<JsonObject>();
    jas["el"]   = static_cast<int>(roundf(gAstroElevDeg * 10.0f)) / 10.0f;
    jas["az"]   = static_cast<int>(roundf(gAstroAzDeg));
    jas["eot"]  = static_cast<int>(roundf(gAstroEotMin * 10.0f)) / 10.0f;
    jas["eff"]    = static_cast<int>(roundf(gAstroCosEffPct * 10.0f)) / 10.0f;
    jas["aoi"]    = static_cast<int>(roundf(gAstroAoiDeg * 10.0f)) / 10.0f;
    jas["clrWm2"] = static_cast<int>(roundf(gClearSkyWm2));
    jas["w"]    = static_cast<int>(roundf(gFusionWeight * 100.0f)) / 100.0f;
    jas["logE"] = static_cast<int>(roundf(gLdrLogErr * 100.0f)) / 100.0f;
    jas["lat"]  = static_cast<int>(roundf(gGeoLat * 100.0f)) / 100.0f;
    jas["lon"]  = static_cast<int>(roundf(gGeoLon * 100.0f)) / 100.0f;
    jas["tz"]   = static_cast<int>(roundf(gGeoTz * 10.0f)) / 10.0f;
    jas["step"] = gCosineStepDeg;

    JsonObject ji = doc["ina"].to<JsonObject>();
    ji["ok"]     = gIna.present;
    ji["st"]     = gIna.battState;
    float pubInaV  = (gIna.dispBusV >= 5.0f) ? gIna.dispBusV : gIna.busV;
    float pubInaMa = (gIna.dispBusV >= 5.0f) ? gIna.dispMa   : gIna.currentMa;
    float pubInaW  = (gIna.dispBusV >= 5.0f) ? gIna.dispW    : gIna.powerW;
    ji["busV"]   = static_cast<int>(roundf(pubInaV * 100.0f)) / 100.0f;
    ji["loadV"]  = static_cast<int>(roundf(gIna.loadV * 100.0f)) / 100.0f;
    ji["shuntMv"]= static_cast<int>(roundf(gIna.shuntMv * 10.0f)) / 10.0f;
    ji["ma"]     = static_cast<int>(roundf(pubInaMa));
    ji["avgMa"]  = static_cast<int>(roundf(gIna.avgMa));
    ji["idleMa"] = static_cast<int>(roundf(gIna.idleBaseMa));
    ji["peakMa"] = static_cast<int>(roundf(gIna.peakMa));
    ji["w"]      = static_cast<int>(roundf(pubInaW * 100.0f)) / 100.0f;
    ji["peakW"]  = static_cast<int>(roundf(gIna.peakW * 100.0f)) / 100.0f;
    ji["soc"]    = gIna.socPct;
    ji["mah"]    = static_cast<int>(roundf(gIna.totalMah * 10.0f)) / 10.0f;
    ji["wh"]     = static_cast<int>(roundf(gIna.totalWh * 100.0f)) / 100.0f;
    ji["minV"]   = static_cast<int>(roundf(gIna.minBusV * 100.0f)) / 100.0f;
    ji["maxV"]   = static_cast<int>(roundf(gIna.maxBusV * 100.0f)) / 100.0f;
    ji["sagMv"]  = gIna.sagMv;
    ji["srv6Ma"] = gIna.estServo6vMa;
    ji["runH"]   = static_cast<int>(roundf(gIna.estRunH * 10.0f)) / 10.0f;
    ji["ovf"]    = gIna.ovf;
    ji["tMah"]   = static_cast<int>(roundf(gIna.todayMah * 10.0f)) / 10.0f;
    ji["tWh"]    = static_cast<int>(roundf(gIna.todayWh * 100.0f)) / 100.0f;
    ji["chgMin"] = gIna.chargeSecToday / 60UL;
    ji["mwhMv"]  = static_cast<int>(roundf(gIna.mwhPerMove * 10.0f)) / 10.0f;
    ji["sunW"]   = static_cast<int>(roundf(gIna.estSunW * 10.0f)) / 10.0f;
    ji["sunWh"]  = static_cast<int>(roundf(gIna.estSunWh * 10.0f)) / 10.0f;
    ji["stall"]  = gIna.stallTripped;
    ji["bSave"]   = gIna.battSaveMode;
    ji["effV"]    = static_cast<int>(roundf(gIna.effBattV * 100.0f)) / 100.0f;
    ji["sccDrop"] = gIna.sccLoadDrop;
    ji["isChg"]   = gIna.isCharging;
    ji["needPct"]= gIna.needFullPct;
    ji["needWh"] = static_cast<int>(roundf(gIna.needFullWh * 10.0f)) / 10.0f;
    ji["lastChg"]= gIna.lastChgStr;
    ji["xl1V"]   = static_cast<int>(roundf(gXl1OutV * 100.0f)) / 100.0f;

    float pubPvV   = gPvIna.present ? gPvIna.dispBusV : 0.0f;
    float pubPvMa  = gPvIna.present ? gPvIna.dispMa   : 0.0f;
    float pubPvW   = gPvIna.present ? gPvIna.dispW    : gIna.estSunW;
    float activeSunWh = gPvIna.present ? gPvIna.todayWh : gIna.estSunWh;
    float netWhToday  = activeSunWh - gIna.todayWh;
    float effOptPct   = (gPvIna.present && gIna.estSunW >= 0.4f)
                          ? fminf(150.0f, (pubPvW / gIna.estSunW) * 100.0f)
                          : 0.0f;
    float pvDropV     = (gPvIna.present && gIna.present && pubInaV >= 5.0f && pubPvV >= 1.0f)
                          ? (pubPvV - pubInaV)
                          : 0.0f;
    float parPct      = (activeSunWh >= 0.05f)
                          ? fminf(999.0f, (gIna.todayWh / activeSunWh) * 100.0f)
                          : 0.0f;
    JsonObject jpv = doc["pv"].to<JsonObject>();
    jpv["ok"]      = gPvIna.present;
    jpv["src"]     = gPvIna.present ? (gPvIna.i2cAddr == Config::I2C_ADDR_INA219_PV ? "INA219_0x41" : "INA219_0x40_W1") : "EST_OPTIC";
    jpv["bus"]     = gPvIna.present ? gPvIna.busName() : "NONE";
    jpv["addr"]    = gPvIna.present ? (gPvIna.i2cAddr == Config::I2C_ADDR_INA219_PV ? "0x41" : "0x40") : "--";
    jpv["st"]      = gPvIna.present ? gPvIna.pvState : (gSunDiag.sunDetected ? "EST_SUN" : "DARK");
    jpv["busV"]    = static_cast<int>(roundf(pubPvV * 100.0f)) / 100.0f;
    jpv["shuntMv"] = static_cast<int>(roundf((gPvIna.present ? gPvIna.shuntMv : 0.0f) * 10.0f)) / 10.0f;
    jpv["ma"]      = static_cast<int>(roundf(pubPvMa));
    jpv["avgMa"]   = static_cast<int>(roundf(gPvIna.present ? gPvIna.avgMa : 0.0f));
    jpv["peakMa"]  = static_cast<int>(roundf(gPvIna.present ? gPvIna.peakMa : 0.0f));
    jpv["w"]       = static_cast<int>(roundf(pubPvW * 100.0f)) / 100.0f;
    jpv["peakW"]   = static_cast<int>(roundf((gPvIna.present ? gPvIna.peakW : 0.0f) * 100.0f)) / 100.0f;
    jpv["minV"]    = static_cast<int>(roundf((gPvIna.present ? gPvIna.minBusV : 0.0f) * 100.0f)) / 100.0f;
    jpv["maxV"]    = static_cast<int>(roundf((gPvIna.present ? gPvIna.maxBusV : 0.0f) * 100.0f)) / 100.0f;
    jpv["mah"]     = static_cast<int>(roundf(gPvIna.totalMah * 10.0f)) / 10.0f;
    jpv["wh"]      = static_cast<int>(roundf(gPvIna.totalWh * 100.0f)) / 100.0f;
    jpv["tMah"]    = static_cast<int>(roundf(gPvIna.todayMah * 10.0f)) / 10.0f;
    jpv["tWh"]     = static_cast<int>(roundf(activeSunWh * 100.0f)) / 100.0f;
    jpv["netWh"]   = static_cast<int>(roundf(netWhToday * 100.0f)) / 100.0f;
    jpv["effPct"]  = static_cast<int>(roundf(effOptPct * 10.0f)) / 10.0f;
    jpv["dropV"]   = static_cast<int>(roundf(pvDropV * 100.0f)) / 100.0f;
    jpv["parPct"]  = static_cast<int>(roundf(parPct * 10.0f)) / 10.0f;
    jpv["xl2V"]    = static_cast<int>(roundf(gXl2OutV * 100.0f)) / 100.0f;

    JsonObject ju = doc["ups"].to<JsonObject>();
    ju["hw"]           = gUps.hwDetected;
    ju["est"]          = !gUps.hwDetected;
    ju["batV"]         = static_cast<int>(roundf(gUps.batV * 100.0f)) / 100.0f;
    ju["vinV"]         = static_cast<int>(roundf(gUps.vinV * 100.0f)) / 100.0f;
    ju["chg"]          = gUps.charging;
    ju["pct"]          = gUps.pct;
    ju["needPct"]      = gUps.needFullPct;
    ju["ma"]           = gUps.estMa5v;
    ju["usedMah"]      = static_cast<int>(roundf(gUps.usedCellMah));
    ju["capMah"]       = static_cast<int>(UpsEstimator::CAP_CELL_MAH);
    ju["remH"]         = static_cast<int>(roundf(gUps.remH * 10.0f)) / 10.0f;
    ju["lastFull"]     = gUps.lastFullStr;
    ju["lastChg"]      = gUps.lastChgStr;
    ju["chgMin"]       = static_cast<int>(roundf((static_cast<float>(gUps.chargeSecToday) / 60.0f) * 100.0f)) / 100.0f;
    ju["todayUsedMah"] = static_cast<int>(roundf(gUps.todayUsedMah * 100.0f)) / 100.0f;
    ju["todayUsedWh"]  = static_cast<int>(roundf(gUps.todayUsedWh * 1000.0f)) / 1000.0f;
    ju["todayChgWh"]   = static_cast<int>(roundf(gUps.todayChgWh * 1000.0f)) / 1000.0f;
    ju["chgW"]         = static_cast<int>(roundf(gUps.chgW * 100.0f)) / 100.0f;
    ju["useW"]         = static_cast<int>(roundf(gUps.useW * 100.0f)) / 100.0f;

    JsonObject jw = doc["wifi"].to<JsonObject>();
    jw["ok"]    = (WiFi.status() == WL_CONNECTED);
    jw["ssid"]  = (WiFi.status() == WL_CONNECTED) ? WiFi.SSID() : "";
    jw["ip"]    = (WiFi.status() == WL_CONNECTED) ? WiFi.localIP().toString() : "";
    jw["rssi"]  = (WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;
    jw["ch"]    = (WiFi.status() == WL_CONNECTED) ? WiFi.channel() : 0;
    jw["disc"]  = gWifiDiscCount;
    jw["rsn"]   = gLastWifiDiscReason;
    jw["setup"] = gSetupMode;

    JsonObject jm = doc["mqtt"].to<JsonObject>();
    jm["ok"]     = gMqtt.connected();
    jm["reconn"] = gMqttReconnCount;
    jm["fail"]   = gMqttFailCount;
    jm["rc"]     = gLastMqttRc;
    jm["dev"]    = gMqttCfg.dev;

    JsonObject jst = doc["stats"].to<JsonObject>();
    jst["holdS"]  = gHoldSec;
    jst["trackS"] = gTrackSec;
    jst["satS"]   = gSatSec;

    JsonArray faults = doc["faults"].to<JsonArray>();
    if (gBrownoutDetected) faults.add("BROWNOUT_RESET");
    if (gServo.safeLock && !gIna.stallTripped) {
        faults.add(gBrownoutDetected ? "SERVO_BROWNOUT_LOCK" : "SERVO_SAFE_LOCK");
    }
    if (gLastSagMv >= 40) faults.add("RAIL_3V3_SAG");
    if (gEmiDeltaSd >= 35) faults.add("SERVO_EMI_NOISE");
    if (gIna.present) {
        if (gIna.busV < 5.0f) faults.add("NO_12V_RAIL");
        if (gIna.stallTripped) faults.add("SERVO_STALL_PROTECT");
        if (gIna.battSaveMode) faults.add("BATT_SAVE_PARK");
        if (gIna.battCrit) faults.add("BATT_CRITICAL");
        else if (gIna.battLow) faults.add("BATT_LOW");
        if (gIna.overCurrent) faults.add("INA_OVERCURRENT");
        if (gIna.overVolt) faults.add("INA_OVERVOLT");
        if (gIna.ovf) faults.add("INA_SHUNT_OVF");
    }
    if (gPvIna.present) {
        if (gPvIna.overVolt) faults.add("PV_OVERVOLT");
        if (gPvIna.overCurrent) faults.add("PV_OVERCURRENT");
        if (gPvIna.ovf) faults.add("PV_SHUNT_OVF");
    }
    if (gLdr1.health == SensorHealth::CHECK_WIRING) faults.add("LDR1_CHECK_WIRING");
    if (gLdr2.health == SensorHealth::CHECK_WIRING) faults.add("LDR2_CHECK_WIRING");
    if (gLdr1Frozen) faults.add("LDR1_FROZEN");
    if (gLdr2Frozen) faults.add("LDR2_FROZEN");
    if ((gLdr1.health == SensorHealth::SATURATED_HIGH && gLdr2.health == SensorHealth::SATURATED_HIGH) ||
        (gLdr1.health == SensorHealth::SATURATED_LOW  && gLdr2.health == SensorHealth::SATURATED_LOW)) {
        faults.add("BOTH_SATURATED");
    }
    if (!gCalibrated) faults.add("UNCALIBRATED");
    if (gServo.atLimit) faults.add("SERVO_AT_LIMIT");
    if (gServo.wrongDirSuspected) faults.add("WRONG_DIRECTION_SUSPECTED");
    if (gServo.noResponseSuspected) faults.add("SERVO_NO_RESPONSE");
    if (gServo.huntingSuspected) faults.add("SERVO_HUNTING");
    if (!gRtcPresent || !gRtcRunning || !gRtcPlausible) faults.add("RTC_INVALID");
    if (ESP.getMaxAllocHeap() < 36000) faults.add("LOW_HEAP_CONTIG");

    static char payload[4096];
    size_t len = serializeJson(doc, payload, sizeof(payload));
    if (len > 0 && len < sizeof(payload) - 1) {
        Serial.print("[TELEM] ");
        Serial.println(payload);

        if (!gSetupMode && gMqtt.connected()) {
            if (!gMqtt.publish(gTopicTelem, payload, true)) {
                ++gMqttFailCount;
                gLastMqttRc = gMqtt.state();
            }
        }
    }

    // Push history snapshot to Cloudflare D1 safely on Core 1 ONLY when servo is idle & heap has >=48KB contiguous
    if (!gSetupMode && !gServo.isMoving() &&
        WiFi.status() == WL_CONNECTED &&
        ESP.getMaxAllocHeap() >= 48000 &&
        strlen(CF_INGEST_URL) > 0 && strlen(CF_INGEST_KEY) > 0 && len > 0 && len < sizeof(payload) - 1) {
        uint32_t nowMs = millis();
        bool backoffDone = (gCfBackoffMs == 0 || (nowMs - gLastCfPushMs) >= gCfBackoffMs);
        bool isSpike = (gCfLastP1 >= 0) &&
                       (abs(gLdr1.pct - gCfLastP1) >= Config::CF_SPIKE_DELTA_PCT ||
                        abs(gLdr2.pct - gCfLastP2) >= Config::CF_SPIKE_DELTA_PCT);
        bool dueRoutine = (gLastCfPushMs == 0 || (nowMs - gLastCfPushMs) >= Config::CF_INGEST_MS);
        bool dueSpike   = isSpike && ((nowMs - gLastCfPushMs) >= Config::CF_SPIKE_MIN_MS);
        if (backoffDone && (dueRoutine || dueSpike)) {
            gLastCfPushMs = nowMs;
            gCfLastP1 = gLdr1.pct;
            gCfLastP2 = gLdr2.pct;
            WiFiClientSecure cfClient;
            cfClient.setInsecure();
            cfClient.setHandshakeTimeout(6);
            HTTPClient http;
            http.setReuse(false);
            http.setConnectTimeout(4000);
            http.setTimeout(5000);
            if (http.begin(cfClient, CF_INGEST_URL)) {
                http.addHeader("Content-Type", "application/json");
                http.addHeader("X-Ingest-Key", CF_INGEST_KEY);
                int code = http.POST(reinterpret_cast<uint8_t*>(payload), len);
                http.end();
                if (code >= 200 && code < 300) {
                    ++gCfPushOk;
                    gCfBackoffMs = 0;
                    if (gCfPushOk == 1) logf(LogLevel::INFO, "HIST", "Cloudflare D1 history sync aktif (HTTP %d)", code);
                } else {
                    ++gCfPushFail;
                    gCfBackoffMs = 30000UL; // 30s backoff on failure so TLS heap doesn't thrash
                    logf(LogLevel::WARN, "HIST", "Cloudflare D1 ingest gagal (HTTP %d, fail=%lu, retry 30 dtk)",
                         code, static_cast<unsigned long>(gCfPushFail));
                }
            }
        }
    }
}

// ============================================================================
// 10. Unified Command Shell (Serial + MQTT) & Periodic Report
// ============================================================================
static char gCmdBuf[128];
static uint32_t gLastReportMs = 0;
static size_t gCmdLen = 0;

static void handleSerialCommand(char* line) {
    while (*line == ' ' || *line == '\t') ++line;
    size_t n = strlen(line);
    while (n > 0 && (line[n - 1] == ' ' || line[n - 1] == '\t')) line[--n] = '\0';
    if (n == 0) return;

    strncpy(gLastCmd, line, sizeof(gLastCmd) - 1);
    gLastCmd[sizeof(gLastCmd) - 1] = '\0';

    if (strcmp(line, "help") == 0) {
        Serial.println(F("Perintah: help | scan | energy | energy reset | buck [xl1V] [xl2V] | ups full | rtc | settime YYYY-MM-DD HH:MM:SS | cal guide|dark|bright|reset | servo stop|unlock|auto|manual|center|setcenter|setmin|setmax|min <n>|max <n>|resetlim|trim <n>|resettrim|invert|<deg> | wifi setup|status|reset | mqtt status | selftest | loglevel <lvl>"));
    } else if (strcmp(line, "scan") == 0) {
        scanI2c();
    } else if (strcmp(line, "energy") == 0) {
        if (gIna.present) {
            logf(LogLevel::INFO, "PWR", "INA219 #1 Load (0x40): %.2fV (Load %.2fV, min/max %.2f/%.2fV, sag %dmV) | %.0fmA (avg %.0f, peak %.0f, XL1=%.1fV~%dmA) | %.2fW (peak %.2fW) | Aki %d%% (%s, ~%.1fh)",
                 gIna.busV, gIna.loadV, gIna.minBusV, gIna.maxBusV, gIna.sagMv,
                 gIna.currentMa, gIna.avgMa, gIna.peakMa, gXl1OutV, gIna.estServo6vMa,
                 gIna.powerW, gIna.peakW, gIna.socPct, gIna.battState, gIna.estRunH);
            logf(LogLevel::INFO, "PWR", "Beban Harian: %.1fmAh / %.2fWh | Cas: %lu mnt | Eff: %.1fmWh/step | Est. Surya: ~%.1fW (~%.1fWh) | Total: %.1fmAh / %.2fWh | Stall=%s BattSave=%s",
                 gIna.todayMah, gIna.todayWh, static_cast<unsigned long>(gIna.chargeSecToday / 60UL),
                 gIna.mwhPerMove, gIna.estSunW, gIna.estSunWh, gIna.totalMah, gIna.totalWh,
                 gIna.stallTripped ? "YES" : "no", gIna.battSaveMode ? "YES" : "no");
        } else {
            logf(LogLevel::WARN, "PWR", "INA219 #1 Load (0x40) tidak terdeteksi di bus I2C.");
        }
        if (gPvIna.present) {
            logf(LogLevel::INFO, "PWR", "INA219 #2 PV (0x41 · %s · XL2=%.1fV): %.2fV (min/max %.2f/%.2fV) | %.0fmA (peak %.0f) | %.2fW (peak %.2fW) | Panen: %.1fmAh / %.2fWh (Total %.2fWh) | Net: %+.2fWh",
                 gPvIna.pvState, gXl2OutV, gPvIna.busV, gPvIna.minBusV, gPvIna.maxBusV,
                 gPvIna.currentMa, gPvIna.peakMa, gPvIna.powerW, gPvIna.peakW,
                 gPvIna.todayMah, gPvIna.todayWh, gPvIna.totalWh, (gPvIna.todayWh - gIna.todayWh));
            if (gPvIna.busV >= 1.0f && gPvIna.busV < 14.5f && gPvIna.currentMa < 20.0f) {
                logf(LogLevel::WARN, "PWR", "Tegangan PV %.2fV (<14.5V) — trimpot XL4015 #2 mungkin terlalu rendah untuk cas aki 12V via SCC; setel ke ~17.0V.", gPvIna.busV);
            }
        } else {
            logf(LogLevel::INFO, "PWR", "INA219 #2 PV (0x41) belum terpasang — memakai estimasi optik ~%.1fW (~%.2fWh), Net %+.2fWh",
                 gIna.estSunW, gIna.estSunWh, (gIna.estSunWh - gIna.todayWh));
        }
    } else if (strcmp(line, "energy reset") == 0) {
        gIna.resetCounters();
        gPvIna.resetCounters();
        saveCal();
        logf(LogLevel::INFO, "PWR", "Penghitung kumulatif INA219 Load & PV (mAh/Wh/peak/sag) di-reset ke 0.");
    } else if (strcmp(line, "buck") == 0) {
        logf(LogLevel::INFO, "PWR", "Kalibrasi Buck XL4015: XL1 (Servo)=%.2fV [aman 4.8-7.2V, default 6.5V] | XL2 (PV Clamp)=%.2fV [aman 14.5-22.0V, ideal ~17.0V]",
             gXl1OutV, gXl2OutV);
    } else if (strncmp(line, "buck ", 5) == 0) {
        float v1 = 0.0f, v2 = 0.0f;
        int cnt = sscanf(line + 5, "%f %f", &v1, &v2);
        if (cnt < 1 || isnan(v1) || v1 < 4.8f || v1 > 7.2f) {
            logf(LogLevel::WARN, "PWR", "Format: buck <xl1V 4.8..7.2> [xl2V 14.5..22.0] — contoh: buck 6.5 17.0");
        } else if (cnt >= 2 && (isnan(v2) || v2 < 14.5f || v2 > 22.0f)) {
            logf(LogLevel::WARN, "PWR", "XL4015 #2 (PV Clamp) harus antara 14.5V..22.0V (ideal ~17.0V agar SCC bisa cas aki 12V & INA219 aman <26V).");
        } else {
            gXl1OutV = v1;
            if (cnt >= 2) gXl2OutV = v2;
            saveCal();
            logf(LogLevel::INFO, "PWR", "Kalibrasi XL4015 tersimpan ke NVS: XL1 (Servo)=%.2fV | XL2 (PV Clamp)=%.2fV", gXl1OutV, gXl2OutV);
        }
    } else if (strcmp(line, "ups full") == 0) {
        gUps.markFull(gRtcPresent && gRtcPlausible);
        saveCal();
        logf(LogLevel::INFO, "PWR", "UPS 5V (2x18650) ditandai PENUH 100%% (terakhir penuh: %s).", gUps.lastFullStr);
    } else if (strcmp(line, "ups reset") == 0) {
        gUps.resetDaily();
        saveCal();
        logf(LogLevel::INFO, "PWR", "Statistik harian UPS 5V (mAh/Wh/lama cas) di-reset ke 0.");
    } else if (strcmp(line, "rtc") == 0) {
        updateRtc();
        logf(LogLevel::INFO, "RTC", "%04u-%02u-%02u %02u:%02u:%02u running=%s plausible=%s",
             gRtcY, gRtcMo, gRtcD, gRtcH, gRtcMi, gRtcS, gRtcRunning ? "yes" : "no", gRtcPlausible ? "yes" : "no");
    } else if (strncmp(line, "settime ", 8) == 0) {
        unsigned y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0;
        if (sscanf(line + 8, "%u-%u-%u %u:%u:%u", &y, &mo, &d, &h, &mi, &s) == 6) setRtcDateTime(y, mo, d, h, mi, s);
        else logf(LogLevel::WARN, "RTC", "Format settime salah — gunakan: settime YYYY-MM-DD HH:MM:SS");
    } else if (strcmp(line, "cal guide") == 0) {
        startGuidedTest();
    } else if (strcmp(line, "cal dark") == 0) {
        applyDarkCal(gLdr1.raw, gLdr2.raw);
    } else if (strcmp(line, "cal bright") == 0) {
        gBright1 = gLdr1.raw; gBright2 = gLdr2.raw;
        gBih1 = (gBright1 >= gDark1); gBih2 = (gBright2 >= gDark2); gCalibrated = true; saveCal();
        logf(LogLevel::INFO, "CAL", "Titik TERANG disimpan: LDR1=%u(bih=%s) LDR2=%u(bih=%s)",
             gBright1, gBih1 ? "true" : "false", gBright2, gBih2 ? "true" : "false");
    } else if (strcmp(line, "cal reset") == 0) {
        gDark1 = Config::DEFAULT_DARK_RAW; gBright1 = Config::DEFAULT_BRIGHT_RAW;
        gDark2 = Config::DEFAULT_DARK_RAW; gBright2 = Config::DEFAULT_BRIGHT_RAW;
        gBih1 = true; gBih2 = true; gCalibrated = false; saveCal();
        logf(LogLevel::INFO, "CAL", "Kalibrasi di-reset ke bawaan");
    } else if (strncmp(line, "servo ", 6) == 0) {
        const char* arg = line + 6;
        if (strcmp(arg, "stop") == 0) {
            gServo.engageSafeLock();
            logf(LogLevel::WARN, "SRVO", "EMERGENCY STOP: PWM OFF & locked di %d deg", gServo.currentDeg);
            return;
        }
        if (strcmp(arg, "unlock") == 0) {
            gServo.releaseSafeLock();
            gIna.stallTripped = false;
            gIna.stallStartMs = 0;
            gIna.battSaveMode = false;
            gIna.battLowStartMs = 0;
            gIna.battSaveOverrideUntilMs = millis() + 300000UL;
            gClockForceSync = true;
            logf(LogLevel::INFO, "SRVO", "MG996R Safe-Lock & Hemat-Aki dibuka (mode=%s, deg=%d)", servoModeToString(gServo.mode), gServo.currentDeg);
            return;
        }
        if (gServo.safeLock) {
            gServo.releaseSafeLock();
            gIna.stallTripped = false;
            gIna.stallStartMs = 0;
            logf(LogLevel::INFO, "SRVO", "MG996R Safe-Lock otomatis dibuka oleh perintah '%s'", arg);
        }
        if (strcmp(arg, "manual") == 0) { gNightParked = false; gModeTrimOffsetDeg = 0; gServo.setMode(ServoMode::MANUAL); }
        else if (strcmp(arg, "auto") == 0) {
            gIna.battSaveMode = false; gIna.battLowStartMs = 0; gIna.battSaveOverrideUntilMs = millis() + 300000UL;
            gNightParked = false; gDarkSinceMs = 0; gHybridBiasF = 0.0f; gHybridBiasDeg = 0; gLastTrackDir = 0; gModeTrimOffsetDeg = 0;
            gServo.setMode(ServoMode::AUTO); saveServoModeOnly();
            SunDiag sd = evaluateSunTracking(false);
            bool valid = (gLdr1.health != SensorHealth::CHECK_WIRING) &&
                         (gLdr2.health != SensorHealth::CHECK_WIRING) && (sd.sunDetected || gServoFreeMode);
            gServo.applyTracking(sd.decision, gLdr1.pct - gLdr2.pct, valid);
        }
        else if (strcmp(arg, "clock") == 0) {
            gIna.battSaveMode = false; gIna.battLowStartMs = 0; gIna.battSaveOverrideUntilMs = millis() + 300000UL;
            gNightParked = false; gHybridBiasF = 0.0f; gHybridBiasDeg = 0; gModeTrimOffsetDeg = 0; gClockRtcWarned = false; gClockForceSync = true;
            gServo.setMode(ServoMode::CLOCK);
            saveServoModeOnly();
            updateClockAndHybrid(millis());
            logf(LogLevel::INFO, "CLK", "Mode CLOCK (NOAA Astro) aktif: El=%.1f Az=%.0f -> target %d deg (step %d deg)",
                 gAstroElevDeg, gAstroAzDeg, gClockDeg, gCosineStepDeg);
        }
        else if (strcmp(arg, "hybrid") == 0) {
            gIna.battSaveMode = false; gIna.battLowStartMs = 0; gIna.battSaveOverrideUntilMs = millis() + 300000UL;
            gNightParked = false; gHybridBiasF = 0.0f; gHybridBiasDeg = 0; gModeTrimOffsetDeg = 0; gClockRtcWarned = false; gClockForceSync = true;
            gServo.setMode(ServoMode::HYBRID);
            saveServoModeOnly();
            updateClockAndHybrid(millis());
            logf(LogLevel::INFO, "CLK", "Mode HYBRID (Astro + PD Log-LDR +-%d deg) aktif: base %d deg",
                 gHybridMaxBias, gClockDeg);
        }
        else if (strcmp(arg, "free on") == 0 || strcmp(arg, "free off") == 0 || strcmp(arg, "free") == 0) {
            if (strcmp(arg, "free on") == 0) gServoFreeMode = true;
            else if (strcmp(arg, "free off") == 0) gServoFreeMode = false;
            else gServoFreeMode = !gServoFreeMode;
            gIna.battSaveMode = false; gIna.battLowStartMs = 0; gNightParked = false; gDarkSinceMs = 0;
            if (!gServoFreeMode) gModeTrimOffsetDeg = 0;
            gClockForceSync = true;
            saveServoModeOnly();
            updateClockAndHybrid(millis());
            if (gServo.mode == ServoMode::AUTO) {
                SunDiag sd = evaluateSunTracking(false);
                bool valid = (gLdr1.health != SensorHealth::CHECK_WIRING) &&
                             (gLdr2.health != SensorHealth::CHECK_WIRING) && (sd.sunDetected || gServoFreeMode);
                gServo.applyTracking(sd.decision, gLdr1.pct - gLdr2.pct, valid);
            }
            logf(LogLevel::INFO, "SRVO", "Mode Bebas Gerak: %s (mode=%s)", gServoFreeMode ? "AKTIF (tanpa jeda/batasan)" : "NONAKTIF (normal)", servoModeToString(gServo.mode));
        }
        else if (strncmp(arg, "nudge ", 6) == 0) {
            int deg = atoi(arg + 6);
            if (deg < gServo.minDeg) deg = gServo.minDeg;
            if (deg > gServo.maxDeg) deg = gServo.maxDeg;
            gNightParked = false; gIna.battSaveMode = false; gIna.battLowStartMs = 0;
            gIna.battSaveOverrideUntilMs = millis() + 300000UL;
            if (gServo.mode == ServoMode::CLOCK || gServo.mode == ServoMode::HYBRID) {
                gModeTrimOffsetDeg = deg - gClockDeg;
                if (gModeTrimOffsetDeg < -90) gModeTrimOffsetDeg = -90;
                if (gModeTrimOffsetDeg >  90) gModeTrimOffsetDeg =  90;
            }
            gServo.setTargetDeg(deg);
            logf(LogLevel::INFO, "SRVO", "Geser bebas di mode %s -> target %d deg (offset=%+d deg)",
                 servoModeToString(gServo.mode), deg, gModeTrimOffsetDeg);
        }
        else if (strcmp(arg, "park") == 0) {
            gNightParked = true;
            if (gParkDeg < gServo.minDeg) gParkDeg = gServo.minDeg;
            if (gParkDeg > gServo.maxDeg) gParkDeg = gServo.maxDeg;
            gServo.setMode(ServoMode::AUTO);
            gServo.setTargetDeg(gParkDeg);
            logf(LogLevel::INFO, "PARK", "Manual Night-Park aktif -> parkir ke %d deg", gParkDeg);
        }
        else if (strcmp(arg, "unpark") == 0) {
            gNightParked = false; gDarkSinceMs = 0; gSunSinceMs = 0;
            logf(LogLevel::INFO, "PARK", "Night-Park dinonaktifkan secara manual");
        }
        else if (strcmp(arg, "setpark") == 0) {
            gParkDeg = gServo.currentDeg;
            saveCal();
            logf(LogLevel::INFO, "PARK", "Posisi parkir malam disimpan: %d deg", gParkDeg);
        }
        else if (strcmp(arg, "center") == 0) { gNightParked = false; gServo.goToCenter(); }
        else if (strcmp(arg, "setcenter") == 0) { gServo.setCenterHere(); saveCal(); }
        else if (strcmp(arg, "setmin") == 0) {
            if (gServo.setMinHere()) { saveCal(); logf(LogLevel::INFO, "SRVO", "Batas MIN diatur ke %d deg (tengah=%d deg)", gServo.minDeg, gServo.centerDeg()); }
            else logf(LogLevel::WARN, "SRVO", "Gagal set MIN: posisi sekarang terlalu dekat dengan MAX (%d deg)", gServo.maxDeg);
        }
        else if (strcmp(arg, "setmax") == 0) {
            if (gServo.setMaxHere()) { saveCal(); logf(LogLevel::INFO, "SRVO", "Batas MAX diatur ke %d deg (tengah=%d deg)", gServo.maxDeg, gServo.centerDeg()); }
            else logf(LogLevel::WARN, "SRVO", "Gagal set MAX: posisi sekarang terlalu dekat dengan MIN (%d deg)", gServo.minDeg);
        }
        else if (strncmp(arg, "min ", 4) == 0) { gServo.setLimits(atoi(arg + 4), gServo.maxDeg); saveCal(); }
        else if (strncmp(arg, "max ", 4) == 0) { gServo.setLimits(gServo.minDeg, atoi(arg + 4)); saveCal(); }
        else if (strcmp(arg, "resetlim") == 0) { gServo.resetLimits(); saveCal(); }
        else if (strcmp(arg, "resettrim") == 0) { gServo.setTrimDeg(0); saveCal(); }
        else if (strncmp(arg, "trim ", 5) == 0) { gServo.setTrimDeg(atoi(arg + 5)); saveCal(); }
        else if (strcmp(arg, "invert") == 0) { gServo.invert = !gServo.invert; saveCal(); }
        else {
            char* endPtr = nullptr;
            long degL = strtol(arg, &endPtr, 10);
            if (endPtr == arg || *endPtr != '\0') {
                logf(LogLevel::WARN, "SRVO", "Argumen servo tidak valid: '%s'", arg);
                return;
            }
            int deg = static_cast<int>(degL);
            gNightParked = false;
            gServo.setMode(ServoMode::MANUAL);
            gServo.setTargetDeg(deg);
        }
        logf(LogLevel::INFO, "SRVO", "Mode=%s target=%d deg=%d lim=[%d..%d] ctr=%d trim=%+d phys=%d inv=%s lock=%s",
             servoModeToString(gServo.mode), gServo.targetDeg, gServo.currentDeg,
             gServo.minDeg, gServo.maxDeg, gServo.centerDeg(),
             gServo.trimDeg, gServo.physicalDeg(), gServo.invert ? "yes" : "no", gServo.safeLock ? "yes" : "no");
        // Queue an immediate telemetry ACK on next loop tick (non-blocking if servo already began ramping!)
        gLastReportMs = 0;
        if (!gServo.isMoving()) publishStructuredTelemetry();
    } else if (strncmp(line, "clock ", 6) == 0) {
        const char* arg = line + 6;
        unsigned sh = 0, sm = 0, eh = 0, em = 0;
        int bias = gHybridMaxBias;
        int parsed = 0;
        if (sscanf(arg, "%u:%u %u:%u %d", &sh, &sm, &eh, &em, &bias) >= 4) {
            parsed = 1;
        } else if (sscanf(arg, "%u %u %d", &sh, &eh, &bias) >= 2) {
            sm = 0; em = 0; parsed = 1;
        }
        if (parsed && sh <= 23 && sm <= 59 && eh <= 24 && em <= 59) {
            uint16_t sMin = static_cast<uint16_t>(sh * 60U + sm);
            uint16_t eMin = static_cast<uint16_t>(eh * 60U + em);
            if (eMin > 1440) eMin = 1440;
            if (eMin > sMin + 30) {
                gClockStartMin = sMin;
                gClockEndMin   = eMin;
                if (bias < 0) bias = 0;
                if (bias > 45) bias = 45;
                gHybridMaxBias = bias;
                saveCal();
                gClockForceSync = true;
                updateClockAndHybrid(millis());
                gLastReportMs = 0;
                logf(LogLevel::INFO, "CLK", "Jadwal RTC disimpan: %02u:%02u-%02u:%02u | Hybrid bias +-%d deg | Target sekarang=%d deg",
                     static_cast<unsigned>(gClockStartMin / 60), static_cast<unsigned>(gClockStartMin % 60),
                     static_cast<unsigned>(gClockEndMin / 60), static_cast<unsigned>(gClockEndMin % 60),
                     gHybridMaxBias, gClockDeg);
            } else {
                logf(LogLevel::WARN, "CLK", "Jam terbenam harus minimal 30 menit lebih besar dari jam terbit.");
            }
        } else {
            logf(LogLevel::WARN, "CLK", "Format salah. Contoh: clock 06:00 18:00 15");
        }
    } else if (strncmp(line, "geo ", 4) == 0) {
        float lat = gGeoLat, lon = gGeoLon, tz = gGeoTz;
        int step = gCosineStepDeg;
        int n = sscanf(line + 4, "%f %f %f %d", &lat, &lon, &tz, &step);
        if (n >= 2 && lat >= -90.0f && lat <= 90.0f && lon >= -180.0f && lon <= 180.0f) {
            gGeoLat = lat;
            gGeoLon = lon;
            if (n >= 3 && tz >= -12.0f && tz <= 14.0f) {
                if (fabsf(tz - gGeoTz) > 0.05f) {
                    gNtpSynced = false;
                    gNtpRequested = false;
                }
                gGeoTz = tz;
            }
            if (n >= 4) {
                if (step < 1) step = 1;
                if (step > 15) step = 15;
                gCosineStepDeg = step;
            }
            gClockForceSync = true;
            saveCal();
            updateClockAndHybrid(millis());
            gLastReportMs = 0;
            logf(LogLevel::INFO, "CLK", "Lokasi Astro disimpan: lat=%.2f lon=%.2f UTC%+.1f | CosStep=%d deg | El=%.1f Az=%.0f -> %d deg",
                 gGeoLat, gGeoLon, gGeoTz, gCosineStepDeg, gAstroElevDeg, gAstroAzDeg, gClockDeg);
        } else {
            logf(LogLevel::WARN, "CLK", "Format salah. Contoh: geo -6.20 106.82 7 4");
        }
    } else if (strcmp(line, "wifi setup") == 0) {
        startSetupPortal();
    } else if (strcmp(line, "wifi boot setup") == 0) {
        gBootSetupMode = true;
        saveNetConfig();
        logf(LogLevel::INFO, "WIFI", "Mode awal hidup: SETUP MANUAL (tiap boot buka hotspot '%s').", Config::SETUP_AP_SSID);
    } else if (strcmp(line, "wifi boot auto") == 0) {
        gBootSetupMode = false;
        saveNetConfig();
        logf(LogLevel::INFO, "WIFI", "Mode awal hidup: AUTO-CONNECT (tahan tombol BOOT saat nyala jika ingin setup manual).");
    } else if (strcmp(line, "wifi status") == 0) {
        bool ok = (WiFi.status() == WL_CONNECTED);
        logf(LogLevel::INFO, "WIFI", "connected=%s ssid='%s' ip=%s gw=%s rssi=%d dBm ch=%ld saved=%u disc=%lu lastRsn=%u(%s) setup=%s bootSetup=%s",
             ok ? "yes" : "no",
             ok ? WiFi.SSID().c_str() : gActiveWifiSsid,
             ok ? WiFi.localIP().toString().c_str() : "-",
             ok ? WiFi.gatewayIP().toString().c_str() : "-",
             ok ? WiFi.RSSI() : 0,
             ok ? static_cast<long>(WiFi.channel()) : 0L,
             static_cast<unsigned>(gSavedWifiCount),
             static_cast<unsigned long>(gWifiDiscCount),
             static_cast<unsigned>(gLastWifiDiscReason),
             wifiReasonToString(gLastWifiDiscReason),
             gSetupMode ? "yes" : "no",
             gBootSetupMode ? "manual" : "auto");
    } else if (strcmp(line, "wifi scan") == 0) {
        wifiScanAndLog();
    } else if (strcmp(line, "wifi list") == 0) {
        logf(LogLevel::INFO, "WIFI", "=== SAVED WIFI (%u/%u) | default: #1 '%s', #2 '%s' ===",
             static_cast<unsigned>(gSavedWifiCount), static_cast<unsigned>(Config::MAX_SAVED_WIFI),
             DEFAULT_WIFI_1, DEFAULT_WIFI_2);
        for (size_t i = 0; i < gSavedWifiCount; ++i) {
            logf(LogLevel::INFO, "WIFI", "  #%u '%s' (%s)",
                 static_cast<unsigned>(i + 1), gSavedWifis[i].ssid,
                 strlen(gSavedWifis[i].pass) > 0 ? "WPA" : "OPEN");
        }
    } else if (strncmp(line, "wifi add ", 9) == 0) {
        char tmp[120];
        strncpy(tmp, line + 9, sizeof(tmp) - 1);
        tmp[sizeof(tmp) - 1] = '\0';
        char* sep = strchr(tmp, '|');
        if (!sep) sep = strchr(tmp, ' ');
        const char* ssid = tmp;
        const char* pass = "";
        if (sep) {
            *sep = '\0';
            pass = sep + 1;
            while (*pass == ' ') ++pass;
        }
        if (strlen(ssid) > 0) {
            addOrUpdateSavedWifi(ssid, pass);
            if (gSetupMode) stopSetupPortal();
            connectToWifi(ssid, pass, strlen(pass) == 0);
        } else {
            logf(LogLevel::WARN, "WIFI", "Format: wifi add <SSID> [password] atau wifi add <SSID>|<password>");
        }
    } else if (strncmp(line, "wifi connect ", 13) == 0) {
        const char* target = line + 13;
        while (*target == ' ') ++target;
        const char* pass = "";
        for (size_t i = 0; i < gSavedWifiCount; ++i) {
            if (strcasecmp(gSavedWifis[i].ssid, target) == 0) { pass = gSavedWifis[i].pass; break; }
        }
        if (gSetupMode) stopSetupPortal();
        connectToWifi(target, pass, strlen(pass) == 0);
    } else if (strcmp(line, "wifi reconnect") == 0) {
        if (gSetupMode) stopSetupPortal();
        gWifiRetryCount = 0;
        if (!tryConnectSavedWifis()) startSetupPortal();
    } else if (strcmp(line, "wifi reset") == 0) {
        gSavedWifiCount = 0;
        saveNetConfig();
        logf(LogLevel::WARN, "WIFI", "Semua Saved WiFi dihapus -> masuk Mode Setup.");
        startSetupPortal();
    } else if (strcmp(line, "mqtt status") == 0) {
        logf(LogLevel::INFO, "MQTT", "connected=%s host=%s:%u dev=%s reconn=%lu fail=%lu rc=%d",
             gMqtt.connected() ? "yes" : "no", gMqttCfg.host, gMqttCfg.port, gMqttCfg.dev,
             static_cast<unsigned long>(gMqttReconnCount), static_cast<unsigned long>(gMqttFailCount), gLastMqttRc);
    } else if (strcmp(line, "blackbox") == 0) {
        eepromDumpEvents();
    } else if (strcmp(line, "blackbox clear") == 0) {
        eepromClearEvents();
    } else if (strncmp(line, "ping ", 5) == 0) {
        logf(LogLevel::INFO, "PONG", "%s", line + 5);
    } else if (strcmp(line, "resetstats") == 0) {
        gLdr1.resetStats(); gLdr2.resetStats();
        logf(LogLevel::INFO, "CMD", "Statistik sensor di-reset");
    } else if (strcmp(line, "ota") == 0 || strncmp(line, "ota ", 4) == 0) {
        const char* url = Config::DEFAULT_OTA_URL;
        if (strncmp(line, "ota ", 4) == 0) {
            const char* custom = line + 4;
            while (*custom == ' ') ++custom;
            if (*custom != '\0') url = custom;
        }
        auto emitOtaEvt = [](const char* stage, int pct, const char* txt, uint32_t cur = 0, uint32_t tot = 0) {
            char safeTxt[68];
            size_t j = 0;
            for (size_t i = 0; txt && txt[i] && j + 1 < sizeof(safeTxt); ++i) {
                char c = txt[i];
                safeTxt[j++] = (c == '"' || c == '\\' || c < 32) ? ' ' : c;
            }
            safeTxt[j] = '\0';
            logf(LogLevel::INFO, "OTA", "[OTA_EVT] {\"stage\":\"%s\",\"pct\":%d,\"cur\":%lu,\"tot\":%lu,\"msg\":\"%s\"}",
                 stage, pct, static_cast<unsigned long>(cur), static_cast<unsigned long>(tot), safeTxt);
            if (gMqtt.connected()) {
                gMqtt.loop();
                delay(40);
            }
        };
        if (WiFi.status() != WL_CONNECTED) {
            emitOtaEvt("error", 0, "Gagal: WiFi belum terhubung.");
            return;
        }
        if (strncmp(url, "https://", 8) != 0 && strncmp(url, "http://", 7) != 0) {
            emitOtaEvt("error", 0, "URL OTA tidak valid (harus https:// atau http://)");
            return;
        }
        gServo.releasePwm();
        saveCal();
        emitOtaEvt("prep", 15, "Servo PWM dimatikan & NVS disimpan");
        char connMsg[64];
        snprintf(connMsg, sizeof(connMsg), "Heap=%luB MaxBlk=%luB",
                 static_cast<unsigned long>(ESP.getFreeHeap()),
                 static_cast<unsigned long>(ESP.getMaxAllocHeap()));
        emitOtaEvt("connect", 25, connMsg);

        static uint32_t sOtaLastMs = 0;
        static int sOtaLastPct = -10;
        sOtaLastMs = 0;
        sOtaLastPct = -10;

        httpUpdate.onStart([&emitOtaEvt]() {
            emitOtaEvt("download", 30, "Koneksi OK, mulai menulis partisi OTA...");
        });
        httpUpdate.onProgress([&emitOtaEvt](int cur, int tot) {
            if (tot <= 0) return;
            int rawPct = static_cast<int>((static_cast<int64_t>(cur) * 100LL) / tot);
            if (rawPct < 0) rawPct = 0;
            if (rawPct > 100) rawPct = 100;
            uint32_t nowMs = millis();
            if (rawPct >= sOtaLastPct + 10 || rawPct == 100 || (nowMs - sOtaLastMs) >= 1500UL) {
                sOtaLastPct = rawPct;
                sOtaLastMs = nowMs;
                int uiPct = 30 + (rawPct * 60) / 100;
                char pMsg[48];
                snprintf(pMsg, sizeof(pMsg), "Mengunduh firmware %d%%", rawPct);
                emitOtaEvt("download", uiPct, pMsg, static_cast<uint32_t>(cur), static_cast<uint32_t>(tot));
            }
        });
        httpUpdate.onEnd([&emitOtaEvt]() {
            emitOtaEvt("reboot", 95, "Penulisan selesai! Restart ke firmware baru...");
        });
        httpUpdate.onError([&emitOtaEvt](int err) {
            char eMsg[56];
            snprintf(eMsg, sizeof(eMsg), "Error httpUpdate kode %d", err);
            emitOtaEvt("error", 0, eMsg);
        });

        httpUpdate.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
        httpUpdate.rebootOnUpdate(true);

        bool keepMqttForLiveProg = (ESP.getMaxAllocHeap() >= 95000UL);
        if (!keepMqttForLiveProg && gMqtt.connected()) {
            emitOtaEvt("download", 28, "Membebaskan RAM TLS MQTT sebelum unduh HTTPS...");
            gMqtt.disconnect();
            gTlsClient.stop();
            gPlainClient.stop();
            delay(100);
        }

        auto runHttpOtaAttempt = [&]() -> t_httpUpdate_return {
            if (strncmp(url, "https://", 8) == 0) {
                WiFiClientSecure otaClient;
                otaClient.setInsecure();
                otaClient.setTimeout(25);
                return httpUpdate.update(otaClient, url);
            }
            WiFiClient otaPlain;
            otaPlain.setTimeout(25);
            return httpUpdate.update(otaPlain, url);
        };

        t_httpUpdate_return ret = runHttpOtaAttempt();
        if (ret == HTTP_UPDATE_FAILED && keepMqttForLiveProg) {
            int firstErr = httpUpdate.getLastError();
            String firstStr = httpUpdate.getLastErrorString();
            logf(LogLevel::WARN, "OTA", "Percobaan 1 gagal (kode %d: %s) — melepas MQTT & ulangi...", firstErr, firstStr.c_str());
            if (gMqtt.connected()) gMqtt.disconnect();
            gTlsClient.stop();
            gPlainClient.stop();
            delay(120);
            sOtaLastPct = -10;
            ret = runHttpOtaAttempt();
        }
        if (ret == HTTP_UPDATE_FAILED) {
            int errCode = httpUpdate.getLastError();
            String errMsg = httpUpdate.getLastErrorString();
            ensureNetworkAndMqtt();
            char failTxt[68];
            snprintf(failTxt, sizeof(failTxt), "Kode %d: %.52s", errCode, errMsg.c_str());
            emitOtaEvt("error", 0, failTxt);
            logf(LogLevel::ERROR, "OTA", "OTA gagal (kode %d): %s", errCode, errMsg.c_str());
        } else if (ret == HTTP_UPDATE_NO_UPDATES) {
            ensureNetworkAndMqtt();
            emitOtaEvt("verify", 100, "Tidak ada pembaruan firmware baru.");
        }
    } else if (strcmp(line, "selftest") == 0) {
        runSelfTest();
    } else if (strncmp(line, "loglevel ", 9) == 0) {
        const char* lv = line + 9;
        if (strcasecmp(lv, "ERROR") == 0) gLogLevel = LogLevel::ERROR;
        else if (strcasecmp(lv, "WARN") == 0) gLogLevel = LogLevel::WARN;
        else if (strcasecmp(lv, "INFO") == 0) gLogLevel = LogLevel::INFO;
        else if (strcasecmp(lv, "DEBUG") == 0) gLogLevel = LogLevel::DEBUG;
        else if (strcasecmp(lv, "TRACE") == 0) gLogLevel = LogLevel::TRACE;
        logf(LogLevel::INFO, "CMD", "Log level diatur ke %s", levelToString(gLogLevel));
    }
}

static void pollSerial() {
    while (Serial.available() > 0) {
        char c = static_cast<char>(Serial.read());
        if (c == '\r' || c == '\n') {
            if (gCmdLen > 0) { gCmdBuf[gCmdLen] = '\0'; handleSerialCommand(gCmdBuf); gCmdLen = 0; }
        } else if (gCmdLen < sizeof(gCmdBuf) - 1) {
            gCmdBuf[gCmdLen++] = c;
        }
    }
}

static void pollBootButton() {
    bool down = (digitalRead(Config::PIN_BOOT_BTN) == LOW);
    if (down && !gBootBtnWasDown) {
        gBootBtnWasDown = true;
        gBootBtnDownMs = millis();
    } else if (!down && gBootBtnWasDown) {
        gBootBtnWasDown = false;
    } else if (down && gBootBtnWasDown && !gSetupMode) {
        if ((millis() - gBootBtnDownMs) >= Config::BOOT_HOLD_SETUP_MS) {
            gBootBtnWasDown = false;
            logf(LogLevel::INFO, "WIFI", "Tombol BOOT ditahan 3 detik -> membuka Mode Setup WiFi!");
            startSetupPortal();
        }
    }
}

static const char* healthNoteId(SensorHealth h) {
    switch (h) {
        case SensorHealth::SATURATED_HIGH: return " -> mentok atas ADC (gelap/terang penuh)";
        case SensorHealth::SATURATED_LOW:  return " -> mentok bawah ADC (<150mV)";
        case SensorHealth::CHECK_WIRING:   return " -> CEK KABEL (pin mengambang/noise atau 0 mV)";
        default:                           return "";
    }
}

static void printPeriodicReport() {
    TrackingDecision dec = evaluateSmartDecision();
    int delta = gLdr1.pct - gLdr2.pct;

    logf(LogLevel::INFO, "LDR1", "raw=%u mv=%u light=%d%% win(min/max/sd)=%u/%u/%.0f state=%s%s",
         gLdr1.raw, gLdr1.mv, gLdr1.pct, gLdr1.minRaw, gLdr1.maxRaw, gLdr1.sd,
         healthToString(gLdr1.health), healthNoteId(gLdr1.health));

    logf(LogLevel::INFO, "LDR2", "raw=%u mv=%u light=%d%% win(min/max/sd)=%u/%u/%.0f state=%s%s",
         gLdr2.raw, gLdr2.mv, gLdr2.pct, gLdr2.minRaw, gLdr2.maxRaw, gLdr2.sd,
         healthToString(gLdr2.health), healthNoteId(gLdr2.health));

    logf(LogLevel::INFO, "DIFF", "LDR1-LDR2 = %+d%% | decision: %s | servo=%d deg (phys=%d, %s, inv=%s)",
         delta, decisionToString(dec), gServo.currentDeg, gServo.physicalDeg(),
         servoModeToString(gServo.mode), gServo.invert ? "yes" : "no");

    publishStructuredTelemetry();
}

// ============================================================================
// 11. Runtime Diagnostics (3V3 Sag, EMI, Frozen Sensor, Tracking Audit, CrashBox)
// ============================================================================
static void updateFastDiagnostics(uint32_t now) {
    // Update RTC_NOINIT Crash Blackbox continuously
    gCrashBox.magic  = CRASH_BOX_MAGIC;
    gCrashBox.upMs   = now;
    gCrashBox.deg    = static_cast<int16_t>(gServo.currentDeg);
    gCrashBox.target = static_cast<int16_t>(gServo.targetDeg);
    gCrashBox.rssi   = static_cast<int16_t>((WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0);
    gCrashBox.moving = gServo.isMoving() ? 1 : 0;
    strncpy(gCrashBox.lastCmd, gLastCmd, sizeof(gCrashBox.lastCmd) - 1);
    gCrashBox.lastCmd[sizeof(gCrashBox.lastCmd) - 1] = '\0';

    // 1. 3.3V Rail Sag Detector (using top-rail ADC mV when LDR is saturated high)
    uint16_t topMv = 0;
    if (gLdr1.raw >= 4090 && gLdr1.mv > 2500) topMv = gLdr1.mv;
    else if (gLdr2.raw >= 4090 && gLdr2.mv > 2500) topMv = gLdr2.mv;
    if (topMv > 0) {
        if (!gServo.isMoving() && !gServo.pwmActive) {
            if (gRailBaseMv == 0) gRailBaseMv = topMv;
            else gRailBaseMv = static_cast<uint16_t>((static_cast<uint32_t>(gRailBaseMv) * 7 + topMv) / 8);
        } else if (gRailBaseMv > 0) {
            if (gMinRailMv == 0 || topMv < gMinRailMv) gMinRailMv = topMv;
            int16_t sag = static_cast<int16_t>(gRailBaseMv) - static_cast<int16_t>(topMv);
            if (sag > gLastSagMv) gLastSagMv = sag;
            if (sag >= 40 && (now - gLastSagLogMs) >= 5000UL) {
                gLastSagLogMs = now;
                logf(LogLevel::WARN, "PWR", "Rail 3.3V sag -%d mV saat servo gerak! (base=%umV, drop=%umV)",
                     static_cast<int>(sag), gRailBaseMv, topMv);
                char ev[24];
                snprintf(ev, sizeof(ev), "3V3_SAG -%dmV", static_cast<int>(sag));
                eepromAppendEvent(ev);
            }
        }
    }

    // 2. Servo EMI-to-LDR Noise Detector
    float curSd = (gLdr1.sd > gLdr2.sd) ? gLdr1.sd : gLdr2.sd;
    if (!gServo.isMoving() && !gServo.pwmActive) {
        gIdleNoiseEma = (gIdleNoiseEma == 0.0f) ? curSd : (gIdleNoiseEma * 0.9f + curSd * 0.1f);
    } else {
        int16_t diff = static_cast<int16_t>(curSd - gIdleNoiseEma);
        if (diff > gEmiDeltaSd) gEmiDeltaSd = diff;
        if (diff >= 35 && (now - gLastEmiLogMs) >= 8000UL) {
            gLastEmiLogMs = now;
            logf(LogLevel::WARN, "EMI", "Noise LDR melonjak (+%d SD) saat servo gerak (indikasi EMI/ground bounce)",
                 static_cast<int>(diff));
        }
    }
}

static void updateNtpSync() {
    if (gSetupMode || gNtpSynced || WiFi.status() != WL_CONNECTED) return;
    if (!gNtpRequested) {
        gNtpRequested = true;
        configTime(static_cast<long>(gGeoTz * 3600.0f), 0, "pool.ntp.org", "time.google.com");
        return;
    }
    struct tm ti;
    if (getLocalTime(&ti, 5)) {
        uint16_t y = static_cast<uint16_t>(ti.tm_year + 1900);
        uint8_t mo = static_cast<uint8_t>(ti.tm_mon + 1);
        uint8_t d  = static_cast<uint8_t>(ti.tm_mday);
        uint8_t h  = static_cast<uint8_t>(ti.tm_hour);
        uint8_t mi = static_cast<uint8_t>(ti.tm_min);
        uint8_t s  = static_cast<uint8_t>(ti.tm_sec);
        if (isDatePlausible(y, mo, d, h, mi, s)) {
            gNtpSynced = true;
            if (gRtcPresent) {
                int32_t rtcSec = static_cast<int32_t>(gRtcH) * 3600 + static_cast<int32_t>(gRtcMi) * 60 + gRtcS;
                int32_t ntpSec = static_cast<int32_t>(h) * 3600 + static_cast<int32_t>(mi) * 60 + s;
                bool needSync = !gRtcPlausible || !gRtcRunning || (gRtcY != y) || (gRtcMo != mo) || (gRtcD != d) || (abs(rtcSec - ntpSec) > 15);
                if (needSync) {
                    setRtcDateTime(y, mo, d, h, mi, s);
                    logf(LogLevel::INFO, "RTC", "Auto-sinkron NTP (UTC%+.1f) berhasil -> %04u-%02u-%02u %02u:%02u:%02u",
                         gGeoTz, y, mo, d, h, mi, s);
                }
            }
        }
    }
}

static void update1HzDiagnostics() {
    updateNtpSync();
    TrackingDecision dec = evaluateDelta(gLdr1.pct, gLdr2.pct);
    bool bothSat = (gLdr1.health == SensorHealth::SATURATED_HIGH && gLdr2.health == SensorHealth::SATURATED_HIGH) ||
                   (gLdr1.health == SensorHealth::SATURATED_LOW  && gLdr2.health == SensorHealth::SATURATED_LOW);
    if (bothSat) ++gSatSec;
    else if (dec == TrackingDecision::HOLD) ++gHoldSec;
    else ++gTrackSec;

    // Frozen Sensor Detector (only in linear mid-range, if one changes while other stays 100% static > 60s)
    bool l1Mid = (gLdr1.raw > Config::SAT_LOW_RAW && gLdr1.raw < Config::SAT_HIGH_RAW);
    bool l2Mid = (gLdr2.raw > Config::SAT_LOW_RAW && gLdr2.raw < Config::SAT_HIGH_RAW);
    if (l1Mid && gLdr1.raw == gLdr1PrevRaw) ++gLdr1SameSec; else { gLdr1SameSec = 0; gLdr1Frozen = false; }
    if (l2Mid && gLdr2.raw == gLdr2PrevRaw) ++gLdr2SameSec; else { gLdr2SameSec = 0; gLdr2Frozen = false; }
    if (gLdr1SameSec >= 60 && l2Mid && abs(static_cast<int>(gLdr2.raw) - static_cast<int>(gLdr2PrevRaw)) >= 25 && !gLdr1Frozen) {
        gLdr1Frozen = true;
        logf(LogLevel::WARN, "LDR1", "Sensor LDR1 kemungkinan macet/frozen (>60 dtk di raw=%u)", gLdr1.raw);
    }
    if (gLdr2SameSec >= 60 && l1Mid && abs(static_cast<int>(gLdr1.raw) - static_cast<int>(gLdr1PrevRaw)) >= 25 && !gLdr2Frozen) {
        gLdr2Frozen = true;
        logf(LogLevel::WARN, "LDR2", "Sensor LDR2 kemungkinan macet/frozen (>60 dtk di raw=%u)", gLdr2.raw);
    }
    gLdr1PrevRaw = gLdr1.raw;
    gLdr2PrevRaw = gLdr2.raw;
}

// ============================================================================
// 12. setup() & Non-Blocking loop()
// ============================================================================
static uint32_t gLastSampleMs = 0, gLastTrackMs = 0, gLast1HzDiagMs = 0;

void setup() {
    Serial.begin(115200);
    uint32_t t0 = millis();
    while (!Serial && (millis() - t0) < 300) {}

    pinMode(Config::PIN_BOOT_BTN, INPUT_PULLUP);
    gResetReason = esp_reset_reason();
    gBrownoutDetected = (gResetReason == ESP_RST_BROWNOUT);

    loadCalAndCounters();
    loadNetConfig();

    Serial.println();
    Serial.println(F("================================================================"));
    Serial.printf("  %s | v%s\n", Config::PROJECT_NAME, Config::FIRMWARE_VERSION);
    Serial.printf("  Boot #%lu | BO=%lu WDT=%lu PANIC=%lu | Reset: %s | Heap: %lu B\n",
                  static_cast<unsigned long>(gBootCount),
                  static_cast<unsigned long>(gBrownoutTotal),
                  static_cast<unsigned long>(gWdtTotal),
                  static_cast<unsigned long>(gPanicTotal),
                  resetReasonToString(gResetReason),
                  static_cast<unsigned long>(ESP.getFreeHeap()));
    Serial.printf("  LDR1=GPIO%u | LDR2=GPIO%u | UPS_BAT=GPIO%u | UPS_VIN=GPIO%u | SERVO=GPIO%u | I2C1=%u/%u | I2C2=%u/%u\n",
                  Config::PIN_LDR1_AO, Config::PIN_LDR2_AO,
                  Config::PIN_UPS_BAT_ADC, Config::PIN_UPS_VIN_ADC,
                  Config::PIN_SERVO_PWM, Config::PIN_I2C_SDA, Config::PIN_I2C_SCL,
                  Config::PIN_I2C2_SDA, Config::PIN_I2C2_SCL);
    Serial.println(F("================================================================"));

    Wire.begin(Config::PIN_I2C_SDA, Config::PIN_I2C_SCL, Config::I2C_CLOCK_HZ);
    Wire.setTimeOut(Config::I2C_TIMEOUT_MS);
    Wire1.begin(Config::PIN_I2C2_SDA, Config::PIN_I2C2_SCL, Config::I2C_CLOCK_HZ);
    Wire1.setTimeOut(Config::I2C_TIMEOUT_MS);
    scanI2c();
    if (gRtcPresent) {
        gRtcDev.begin(&Wire);
        updateRtc();
        if (!gRtcRunning || !gRtcPlausible) {
            logf(LogLevel::WARN, "RTC", "Baterai koin RTC lemah/terlepas! (running=%s, tahun=%u)",
                 gRtcRunning ? "yes" : "no", static_cast<unsigned>(gRtcY));
        }
    }

    // Check RTC_NOINIT Crash Blackbox from previous abnormal reset
    if (gResetReason != ESP_RST_POWERON && gCrashBox.magic == CRASH_BOX_MAGIC) {
        logf(LogLevel::WARN, "BOOT", "Crash Blackbox sebelum reset (%s): up=%lus srv=%d->%d mov=%u rssi=%d cmd='%s'",
             resetReasonToString(gResetReason),
             static_cast<unsigned long>(gCrashBox.upMs / 1000UL),
             static_cast<int>(gCrashBox.deg), static_cast<int>(gCrashBox.target),
             static_cast<unsigned>(gCrashBox.moving), static_cast<int>(gCrashBox.rssi), gCrashBox.lastCmd);
    }

    if (gBrownoutDetected) {
        logf(LogLevel::ERROR, "PWR", "BROWNOUT RESET TERDETEKSI! (Total=%lu) Pastikan power 5V 2A / DC 9-12V.",
             static_cast<unsigned long>(gBrownoutTotal));
        eepromAppendEvent("BROWNOUT_RESET");
    } else if (gResetReason == ESP_RST_INT_WDT || gResetReason == ESP_RST_TASK_WDT || gResetReason == ESP_RST_WDT) {
        eepromAppendEvent("WDT_RESET");
    } else if (gResetReason == ESP_RST_PANIC) {
        eepromAppendEvent("PANIC_RESET");
    }

    gLdr1.begin();
    gLdr2.begin();
    gUps.begin();
    gServo.begin();
    if (gBrownoutDetected) {
        gServo.engageSafeLock();
        logf(LogLevel::WARN, "SRVO", "MG996R SAFE-LOCK aktif pasca BROWNOUT (PWM OFF). Kirim 'servo unlock'/'servo auto' atau tunggu 60 dtk.");
    } else {
        logf(LogLevel::INFO, "SRVO", "MG996R siap (soft-start aktif, arm delay %lus, open-loop GPIO18).",
             static_cast<unsigned long>(Config::SERVO_ARM_DELAY_MS / 1000UL));
    }

    gLdr1.sample(gDark1, gBright1, gBih1);
    gLdr2.sample(gDark2, gBright2, gBih2);

    WiFi.onEvent(onWiFiEvent);
    logf(LogLevel::INFO, "BOOT", "v%s | Boot #%lu | BO=%lu WDT=%lu | Reset=%s | Heap=%lu/%lu B",
         Config::FIRMWARE_VERSION, static_cast<unsigned long>(gBootCount),
         static_cast<unsigned long>(gBrownoutTotal), static_cast<unsigned long>(gWdtTotal),
         resetReasonToString(gResetReason), static_cast<unsigned long>(ESP.getFreeHeap()),
         static_cast<unsigned long>(ESP.getMaxAllocHeap()));

    // Jika mode Setup Manual saat awal hidup aktif (atau tombol BOOT ditekan saat nyala), langsung buka hotspot SolarTracker-Setup
    if (gBootSetupMode || digitalRead(Config::PIN_BOOT_BTN) == LOW) {
        logf(LogLevel::INFO, "WIFI", "Awal hidup -> langsung buka WiFi Setup '%s' (atur manual di http://192.168.4.1/ atau klik 'Selesai & Mulai Normal').",
             Config::SETUP_AP_SSID);
        startSetupPortal();
    } else if (!tryConnectSavedWifis()) {
        startSetupPortal();
    } else {
        gLastNetCheckMs = 0;
        ensureNetworkAndMqtt();
    }

    runSelfTest();

    uint32_t now = millis();
    gServo.armAtMs = now + Config::SERVO_ARM_DELAY_MS;
    gLastSampleMs = now; gLastTrackMs = now; gLastReportMs = now; gLast1HzDiagMs = now;
}

void loop() {
    uint32_t loopStart = millis();
    uint32_t now = loopStart;
    pollSerial();
    pollBootButton();

    if (gServo.safeLock && (now - gServo.lockSinceMs) >= Config::SERVO_LOCK_AUTO_MS) {
        gServo.releaseSafeLock();
        gIna.stallTripped = false;
        gIna.stallStartMs = 0;
        logf(LogLevel::INFO, "SRVO", "MG996R Safe-Lock otomatis terbuka setelah 60 dtk stabil (mode=%s).",
             servoModeToString(gServo.mode));
    }

    if (gSetupMode) {
        gDns.processNextRequest();
        gPortalServer.handleClient();
        if (gPendingExitSetup && static_cast<int32_t>(now - gPendingExitMs) >= 0) {
            stopSetupPortal();
            if (WiFi.status() != WL_CONNECTED) {
                if (!tryConnectSavedWifis()) {
                    startSetupPortal();
                } else {
                    gLastNetCheckMs = 0;
                    ensureNetworkAndMqtt();
                }
            } else {
                gLastNetCheckMs = 0;
                ensureNetworkAndMqtt();
            }
        } else if (!gPendingExitSetup && WiFi.softAPgetStationNum() == 0 && (now - gLastSetupRetryMs) >= 120000UL) {
            // Auto-cek balik setiap 2 menit (120 dtk) jika tidak ada HP konek — cepat pulih bila router menyala lagi!
            gLastSetupRetryMs = now;
            logf(LogLevel::INFO, "WIFI", "Hotspot idle 2 mnt -> cek apakah '%s'/'%s'/WiFi tersimpan sudah aktif...",
                 DEFAULT_WIFI_1, DEFAULT_WIFI_2);
            stopSetupPortal();
            if (!tryConnectSavedWifis()) {
                startSetupPortal();
            } else {
                gLastNetCheckMs = 0;
                ensureNetworkAndMqtt();
            }
        }
    } else {
        ensureNetworkAndMqtt();
        if (gMqtt.connected()) gMqtt.loop();
        gServo.updateSlew();
        if (!gServo.pwmActive && !gServo.isMoving() && gServo.posDirty) {
            gServo.posDirty = false;
            saveServoPos();
        }
    }

    if ((now - gLastSampleMs) >= Config::SAMPLE_MS) {
        gLastSampleMs = now;
        gLdr1.sample(gDark1, gBright1, gBih1);
        gLdr2.sample(gDark2, gBright2, gBih2);
        updateGuidedTest();
        updateFastDiagnostics(now);
    }

    if ((now - gLastTrackMs) >= Config::SERVO_TRACK_MS) {
        gLastTrackMs = now;
        SunDiag sd = evaluateSunTracking(!gSetupMode);
        uint32_t maxLux = (sd.lux1 > sd.lux2) ? sd.lux1 : sd.lux2;
        bool prevStall = gIna.stallTripped;
        bool prevBSave = gIna.battSaveMode;
        gPvIna.sample(gRtcD, (gRtcPresent && gRtcPlausible));
        gIna.sample(gServo.isMoving(), gServo.pwmActive, gServo.moveCount,
                    gRtcD, (gRtcPresent && gRtcPlausible), sd.sunDetected,
                    maxLux, gAstroCosEffPct,
                    gPvIna.present, gPvIna.busV, gPvIna.currentMa, gServoFreeMode);
        if (!gSetupMode) {
            if (gIna.stallTripped && !prevStall) {
                gServo.engageSafeLock();
                logf(LogLevel::ERROR, "PWR", "SERVO STALL PROTECT! Arus 12V >= 1000mA selama 1.5 dtk (%.0fmA / %.2fW) — PWM diputus & servo dikunci!",
                     gIna.currentMa, gIna.powerW);
                eepromAppendEvent("SERVO_STALL");
            }
            if (gIna.battSaveMode && !prevBSave) {
                gServo.setTargetDeg(gServo.centerDeg());
                logf(LogLevel::WARN, "PWR", "LOW-BATT SAVE AKTIF! Aki %.2fV (<11.80V 10 dtk) — parkir datar di %d deg & pause tracking sampai >=12.40V.",
                     gIna.busV, gServo.centerDeg());
                eepromAppendEvent("BATT_SAVE_PARK");
            } else if (!gIna.battSaveMode && prevBSave) {
                logf(LogLevel::INFO, "PWR", "LOW-BATT SAVE PULIH! Aki %.2fV (>=12.40V) — tracking otomatis aktif kembali.", gIna.busV);
            }
            if ((gIna.present || gPvIna.present) && (now - gIna.lastSaveMs) >= 300000UL) {
                gIna.lastSaveMs = now;
                saveCal();
            }
            updateNightPark(now);
            updateClockAndHybrid(now);
            bool valid = (!gNightParked || gServoFreeMode) &&
                         (!gIna.battSaveMode || gServoFreeMode) &&
                         (gLdr1.health != SensorHealth::CHECK_WIRING) &&
                         (gLdr2.health != SensorHealth::CHECK_WIRING) &&
                         (sd.sunDetected || gServoFreeMode);
            gServo.applyTracking(sd.decision, gLdr1.pct - gLdr2.pct, valid);
        }
    }

    if ((now - gLast1HzDiagMs) >= 1000UL) {
        gLast1HzDiagMs = now;
        gUps.update(now, WiFi.status() == WL_CONNECTED, gSetupMode, (gRtcPresent && gRtcPlausible));
        update1HzDiagnostics();
    }

    uint32_t repInterval = gServo.isMoving() ? Config::REPORT_MOVING_MS : Config::REPORT_MS;
    if ((now - gLastReportMs) >= repInterval) {
        gLastReportMs = now;
        updateRtc();
        if (gStreamOn) printPeriodicReport();
    }

    uint32_t loopDur = millis() - loopStart;
    if (loopDur > gLoopMaxMs) gLoopMaxMs = loopDur;
    if (loopDur > gLoopPeakMs) gLoopPeakMs = loopDur;
}
