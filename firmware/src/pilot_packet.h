#pragma once
#include <stdint.h>

// Unique packet identifier for R9 Pilot <-> Main Unit ESP-NOW link
#define PILOT_PACKET_MAGIC   0x5250  // ASCII "RP" (R9 Pilot)
#define PILOT_PROTO_VERSION  1

// Default 2.4 GHz Wi-Fi channel for Pilot ESP-NOW link (must match main unit)
#ifndef PILOT_ESPNOW_CHANNEL
#define PILOT_ESPNOW_CHANNEL 1
#endif

// Periodic LED & speed telemetry interval (ms) (200ms = 5Hz live speed + LED heartbeat)
#define PILOT_HEARTBEAT_MS     200

// Pilot considers link lost if no packet is received within this window (ms)
#define PILOT_LINK_TIMEOUT_MS  3000

// Max time Pilot stays in purple "Syncing..." pulse while Main Unit is on Hotspot (ms)
#define PILOT_SYNC_TIMEOUT_MS  120000

// Deduplication window on Main Unit for repeated button command frames (ms)
#define PILOT_CMD_DEDUP_MS     1000

enum PilotPacketType : uint8_t {
  PILOT_PKT_LED_SYNC   = 1,  // Main -> Pilot: mirror main NeoPixel RGB state
  PILOT_PKT_BUTTON_CMD = 2,  // Pilot -> Main: remote button press event
};

enum PilotButtonId : uint8_t {
  PILOT_BTN_NONE       = 0,
  PILOT_BTN_START_STOP = 1,  // Equivalent of main unit START/STOP button (Button 4)
  PILOT_BTN_SYNC       = 2,  // Equivalent of main unit SYNC button (Button 1)
};

// Bitmask flags carried in PilotLedPacket::flags
#define PILOT_FLAG_LOGGING    (1 << 0)
#define PILOT_FLAG_GPS_VALID  (1 << 1)
#define PILOT_FLAG_SD_MOUNTED (1 << 2)
#define PILOT_FLAG_SYNCING    (1 << 3)

/**
 * Packed LED + speed telemetry frame transmitted from Main GPS Logger to Pilot over ESP-NOW.
 * Size: 14 bytes (distinct from 18-byte CockpitTelemetryPacket and 8-byte PilotCommandPacket).
 */
struct __attribute__((packed)) PilotLedPacket {
  uint16_t magic;         // Must be PILOT_PACKET_MAGIC (0x5250)
  uint8_t  version;       // PILOT_PROTO_VERSION (1)
  uint8_t  type;          // PILOT_PKT_LED_SYNC (1)
  uint16_t seq;           // Incrementing sequence counter
  uint8_t  r;             // Full-scale Red   (0..255)
  uint8_t  g;             // Full-scale Green (0..255)
  uint8_t  b;             // Full-scale Blue  (0..255)
  uint8_t  brightness;    // Main unit brightness scale (0..255, e.g. 50)
  uint8_t  flags;         // Status flags (PILOT_FLAG_*)
  uint8_t  reserved;      // Padding / future use
  uint16_t speed_kmh_x10; // Current GPS speed in 0.1 km/h units (e.g. 1234 = 123.4 km/h)
};

/**
 * Packed remote button command transmitted from Pilot to Main GPS Logger over ESP-NOW.
 * Size: 8 bytes. Pilot sends 3 redundant copies with the same seq; Main deduplicates.
 */
struct __attribute__((packed)) PilotCommandPacket {
  uint16_t magic;       // Must be PILOT_PACKET_MAGIC (0x5250)
  uint8_t  version;     // PILOT_PROTO_VERSION (1)
  uint8_t  type;        // PILOT_PKT_BUTTON_CMD (2)
  uint16_t seq;         // Incrementing command sequence ID (for deduplication)
  uint8_t  button;      // PilotButtonId (START_STOP, SYNC, ...)
  uint8_t  reserved;    // Padding / future use (e.g. long-press flags)
};
