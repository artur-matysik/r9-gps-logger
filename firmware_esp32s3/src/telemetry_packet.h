#pragma once
#include <stdint.h>

// Unique packet identifier to distinguish R9 telemetry frames from stray ESP-NOW traffic
#define TELEMETRY_PACKET_MAGIC 0x5239 // ASCII "R9"

/**
 * Packed telemetry frame transmitted from Main GPS Logger to Cockpit Receiver over ESP-NOW.
 */
struct __attribute__((packed)) CockpitTelemetryPacket {
  uint16_t magic;           // Must be TELEMETRY_PACKET_MAGIC (0x5239)
  uint16_t seq;             // Incrementing sequence number
  float delta_speed_kmh;    // Delta speed vs reference line (negative = too slow, positive = faster)
  float current_speed_kmh;  // Current absolute vehicle speed (km/h)
  float ref_speed_kmh;      // Reference speed at current track location (km/h)
  uint8_t flags;            // Bit 0: 1 = Mock data, 0 = Real GPS live comparison
  uint8_t reserved;         // Alignment padding / future expansion
};
