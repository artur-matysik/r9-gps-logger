#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <Adafruit_NeoPixel.h>

#include "config.h"
#include "telemetry_packet.h"

// Instantiate NeoPixel strip/module on D10
Adafruit_NeoPixel strip(NUM_LEDS, LED_PIN, NEO_GRB + NEO_KHZ800);

// Global Telemetry State (Updated via ESP-NOW callback)
volatile bool packetReceived = false;
volatile unsigned long lastPacketTime = 0;
volatile float latestDeltaSpeed = 0.0f;
volatile float latestCurrentSpeed = 0.0f;
volatile float latestRefSpeed = 0.0f;
volatile uint16_t latestSeq = 0;
volatile uint8_t latestFlags = 0;
volatile uint32_t totalPacketsReceived = 0;

bool isLedActive = false;

/**
 * Calculates continuous RGB color gradient based on delta speed:
 * - Delta <= DELTA_TOO_SLOW_KMH (-10.0 km/h) -> Solid RED (255, 0, 0)
 * - Delta ~= DELTA_ON_PACE_KMH  (  0.0 km/h) -> Warm ORANGE (255, 120, 0)
 * - Delta >= DELTA_FASTER_KMH   ( +5.0 km/h) -> Solid GREEN (0, 255, 0)
 */
uint32_t calculateDeltaColor(float delta) {
  if (delta <= DELTA_TOO_SLOW_KMH) {
    return strip.Color(255, 0, 0); // Too slow: solid RED
  }
  
  if (delta >= DELTA_FASTER_KMH) {
    return strip.Color(0, 255, 0); // Faster than reference: solid GREEN
  }
  
  if (delta <= DELTA_ON_PACE_KMH) {
    // Range: [-10.0, 0.0] -> Smooth transition from Red (255, 0, 0) to Orange (255, 120, 0)
    float t = (delta - DELTA_TOO_SLOW_KMH) / (DELTA_ON_PACE_KMH - DELTA_TOO_SLOW_KMH); // 0.0 to 1.0
    uint8_t r = 255;
    uint8_t g = (uint8_t)(120.0f * t);
    uint8_t b = 0;
    return strip.Color(r, g, b);
  } else {
    // Range: [0.0, +5.0] -> Smooth transition from Orange (255, 120, 0) to Green (0, 255, 0)
    float t = (delta - DELTA_ON_PACE_KMH) / (DELTA_FASTER_KMH - DELTA_ON_PACE_KMH); // 0.0 to 1.0
    uint8_t r = (uint8_t)(255.0f * (1.0f - t));
    uint8_t g = (uint8_t)(120.0f + (255.0f - 120.0f) * t);
    uint8_t b = 0;
    return strip.Color(r, g, b);
  }
}

/**
 * Calculates the dynamic flashing state based on delta speed:
 * - Delta <= DELTA_TOO_SLOW_KMH (-10 km/h): Slow 2.0 Hz flash
 * - Delta between -10 and +5 km/h: Frequency scales linearly from 2.0 Hz up to 8.0 Hz
 * - Delta >= DELTA_FASTER_KMH (+5 km/h): Solid continuous ON (if FLASH_SOLID_AT_FASTER is true)
 */
bool isFlashOn(float delta, unsigned long nowMs) {
#if !FLASHING_ENABLED
  return true; // Flashing disabled: solid color always
#else
  // If faster than reference and configured for solid light, eliminate flicker
  if (FLASH_SOLID_AT_FASTER && delta >= DELTA_FASTER_KMH) {
    return true;
  }

  // Calculate dynamic flash frequency (Hz)
  float freqHz;
  if (delta <= DELTA_TOO_SLOW_KMH) {
    freqHz = FLASH_FREQ_MIN_HZ;
  } else if (delta >= DELTA_FASTER_KMH) {
    freqHz = FLASH_FREQ_MAX_HZ;
  } else {
    // Linear interpolation from MIN_HZ to MAX_HZ across the delta span
    float t = (delta - DELTA_TOO_SLOW_KMH) / (DELTA_FASTER_KMH - DELTA_TOO_SLOW_KMH);
    freqHz = FLASH_FREQ_MIN_HZ + t * (FLASH_FREQ_MAX_HZ - FLASH_FREQ_MIN_HZ);
  }

  // Prevent divide-by-zero or invalid frequency
  if (freqHz <= 0.1f) return true;

  // Period in milliseconds: T = 1000 / f
  unsigned long periodMs = (unsigned long)(1000.0f / freqHz);
  if (periodMs == 0) periodMs = 1;

  // 50% duty cycle square wave
  return ((nowMs % periodMs) < (periodMs / 2));
#endif
}

/**
 * ESP-NOW Packet Receive Callback
 */
void OnDataRecv(const uint8_t *mac_addr, const uint8_t *data, int len) {
  if (len != sizeof(CockpitTelemetryPacket)) {
    Serial.printf("[WARN] Invalid packet size: %d bytes (expected %d)\n", len, (int)sizeof(CockpitTelemetryPacket));
    return;
  }

  const CockpitTelemetryPacket *pkt = (const CockpitTelemetryPacket *)data;
  if (pkt->magic != TELEMETRY_PACKET_MAGIC) {
    Serial.printf("[WARN] Invalid packet magic: 0x%04X\n", pkt->magic);
    return;
  }

  latestDeltaSpeed = pkt->delta_speed_kmh;
  latestCurrentSpeed = pkt->current_speed_kmh;
  latestRefSpeed = pkt->ref_speed_kmh;
  latestSeq = pkt->seq;
  latestFlags = pkt->flags;
  lastPacketTime = millis();
  totalPacketsReceived++;
  packetReceived = true;
}

void setup() {
  // 1. Initialize NeoPixel strip immediately on D10
  strip.setPin(LED_PIN);
  strip.begin();
  strip.setBrightness(LED_BRIGHTNESS);
  strip.show(); // Clear strip

  // Visual boot test on D10: Solid RED (400ms) -> GREEN (400ms) -> BLUE (400ms)
  strip.setPixelColor(0, strip.Color(255, 0, 0)); strip.show(); delay(400);
  strip.setPixelColor(0, strip.Color(0, 255, 0)); strip.show(); delay(400);
  strip.setPixelColor(0, strip.Color(0, 0, 255)); strip.show(); delay(400);
  strip.clear(); strip.show();

  // 2. Initialize WiFi & ESP-NOW immediately
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false); // Disable 802.11 modem sleep so packets are never dropped
  WiFi.disconnect();
  delay(20);
  esp_wifi_set_promiscuous(true);
  esp_wifi_set_channel(ESPNOW_WIFI_CHANNEL, WIFI_SECOND_CHAN_NONE);
  esp_wifi_set_promiscuous(false);
  
  if (esp_now_init() == ESP_OK) {
    esp_now_register_recv_cb(OnDataRecv);
  }

  // 3. Initialize USB Serial with ZERO timeout so it NEVER blocks or hangs when running on battery (USB unplugged)
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0); // Drops bytes immediately if USB CDC host is not connected
}

void loop() {
  unsigned long now = millis();
  static uint32_t lastHardwareColor = 0xFFFFFFFF;

  // Check for signal timeout (bike parked, main unit off, or outside radio range)
  if (lastPacketTime == 0 || (now - lastPacketTime > PACKET_TIMEOUT_MS)) {
    isLedActive = false;
    lastHardwareColor = 0xFFFFFFFF;

    // Continuous soft BLUE pulse (600ms ON / 600ms OFF) on D10 while in standby
    static unsigned long lastStandbyBlink = 0;
    static bool standbyPulse = false;
    if (now - lastStandbyBlink >= 600) {
      lastStandbyBlink = now;
      standbyPulse = !standbyPulse;
      strip.setPixelColor(0, standbyPulse ? strip.Color(0, 40, 255) : strip.Color(0, 0, 0));
      strip.show();
    }

    delay(20);
    return;
  }
  
  isLedActive = true;

  // Calculate target color and dynamic flashing state
  uint32_t targetColor = calculateDeltaColor(latestDeltaSpeed);
  bool flashIlluminated = isFlashOn(latestDeltaSpeed, now);
  uint32_t displayedColor = flashIlluminated ? targetColor : strip.Color(0, 0, 0);

  // Update hardware WS2812 only when pixel color changes
  if (displayedColor != lastHardwareColor) {
    lastHardwareColor = displayedColor;
    for (int i = 0; i < NUM_LEDS; i++) {
      strip.setPixelColor(i, displayedColor);
    }
    strip.show();
  }
  
  delay(10);
}
