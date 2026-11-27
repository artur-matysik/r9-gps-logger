#pragma once

// ==========================================
// R9 Cockpit Receiver Configuration Template
// ==========================================

// 2.4GHz Wi-Fi channel for ESP-NOW (must match the main logger firmware ESPNOW_WIFI_CHANNEL)
#define ESPNOW_WIFI_CHANNEL 1

// WS2812 NeoPixel Hardware Settings
// On Seeed Studio XIAO ESP32-S3:
// D10 corresponds to GPIO 9 (located right next to GND on the right pin header)
#define LED_PIN D10

// Number of NeoPixel LEDs (1 for single module, 8 for stick, or custom length)
#define NUM_LEDS 1

// Global Brightness (0-255). 80-120 is comfortable indoors; 255 for direct track sunlight.
#define LED_BRIGHTNESS 100

// Delta Speed Color Thresholds (km/h)
// Delta = Current Speed - Reference Speed
#define DELTA_TOO_SLOW_KMH   -10.0f  // <= -10 km/h: Solid RED
#define DELTA_ON_PACE_KMH      0.0f  // ~ 0 km/h: Warm ORANGE / AMBER
#define DELTA_FASTER_KMH       5.0f  // >= +5 km/h: Solid GREEN

// Signal Timeout (milliseconds)
// If no packet is received for this long (e.g. bike parked in paddock),
// the LED turns OFF to conserve battery life.
#define PACKET_TIMEOUT_MS 3000

// Variable Flashing Feedback Settings
// Variable flashing cadence catches the rider's peripheral vision on track:
// - Slower pace (<= -10 km/h): Slow 2Hz Red pulse
// - Approaching pace (-10 to 0 km/h): Orange pulse accelerating from 2Hz to 6Hz
// - On pace / faster (0 to +5 km/h): Rapid 6Hz to 8Hz strobe transitioning to solid
// - Faster than reference (>= +5 km/h): Solid continuous Green (reassuring, zero flicker)
#define FLASHING_ENABLED        true    // Enable variable flashing cadence alongside color gradient
#define FLASH_FREQ_MIN_HZ       2.0f    // Flash rate at DELTA_TOO_SLOW_KMH (-10 km/h) in Hz
#define FLASH_FREQ_MAX_HZ       8.0f    // Flash rate approaching DELTA_FASTER_KMH in Hz
#define FLASH_SOLID_AT_FASTER   true    // Lock into continuous solid ON when Delta >= DELTA_FASTER_KMH

