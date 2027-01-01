# Firmware: Functional & Behavioral Specification

This document serves as the absolute source of truth for the **functional and expected behavior** of the R9 GPS Logger firmware ecosystem, consisting of two ESP32-S3 units:
1. **Main Unit (`firmware`):** Headless tail-mounted GPS logger on **Seeed Studio XIAO ESP32S3 Plus**.
2. **Pilot Unit (`firmware_pilot`):** Handlebar-mounted display, 8-LED strip, and remote controller on **Seeed Studio XIAO ESP32-S3**.

---

## 1. Main Unit (`firmware`) — Hardware & Configuration

### Core Files
* `src/config.h`: (Gitignored) Contains compile-time constants: `HOTSPOT_SSID`, `HOTSPOT_PASSWORD`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_SEND_MESSAGE`, `TELEGRAM_SEND_IF_EMPTY`, `ESPNOW_WIFI_CHANNEL`, and mock telemetry settings.
  * **Template:** `src/config_example.h` is provided in the repository with mock placeholders (`<YOUR_TELEGRAM_BOT_TOKEN>`, `<YOUR_HOTSPOT_PASSWORD>`, etc.).
  * **Dual Update Rule:** Whenever `config.h` structure changes, `config_example.h` MUST be updated in tandem, and actual secrets must NEVER be written to non-gitignored files.
* `config.json`: Stored on the SD card, containing dynamic user settings (e.g., `log_frequency_hz`, `timezone_offset`, `telegram_send_message`, `telegram_send_if_empty`). Generated with defaults if missing.

### Hardware Pinout (Seeed XIAO ESP32S3 Plus)
* **MicroSD Card (Hardware SPI, 40 MHz $\rightarrow$ 20 MHz $\rightarrow$ 4 MHz fallback):** `CS` = `D7` (`GPIO44`), `SCK` = `D8` (`GPIO7`), `MISO` = `D9` (`GPIO8`), `MOSI` = `D10` (`GPIO9`), `VCC` = `3V3`.
* **u-blox NEO-8M GPS (`Serial1`, 8192-byte RX buffer, 115200 baud):** `GPS TX` $\rightarrow$ `D4` (`GPIO5` RX), `GPS RX` $\leftarrow$ `D5` (`GPIO6` TX), `VCC` = `3V3`.
* **WS2812 RGB Status LED:** `DIN` = `D0` (`GPIO1`), `VCC` = `3V3` (mirrors full blind-operation LED state to `firmware_pilot` over ESP-NOW).
* **Physical Buttons (`INPUT_PULLUP` to `GND`):** `START/STOP` = `D1` (`GPIO2`), `SYNC` = `D2` (`GPIO3`).
* **Onboard `BOOT` Button (`GPIO0`):** Short press (< 1.5s) toggles `START/STOP` logging; long press ($\ge$ 1.5s) cycles Radio Mode.
* **Power:** USB-C (motorcycle 5V) + 3.7V LiPo on `BAT+` (via mini slide switch) / `BAT-` for automatic UPS failover and ~100 mA onboard trickle charging.

### Boot Sequence
1. Serial initializes at 115200.
2. Physical button pins (`D1`, `D2`, `GPIO0`) are configured as `INPUT_PULLUP` immediately to prevent floating-pin triggers.
3. WS2812 NeoPixel (`D0` / `GPIO1`) turns **Solid Blue**.
4. MicroSD Card (SPI) mounts (40 MHz with automatic fallback to 20 MHz / 4 MHz) and `config.json` is parsed.
5. NEO-8M GPS initializes via `SparkFun u-blox GNSS` with an `8192`-byte UART RX buffer at 115200 baud and `log_frequency_hz` (1Hz, 5Hz, or 10Hz).
6. Wi-Fi initializes in `WIFI_STA` on `ESPNOW_WIFI_CHANNEL` (channel 1) for the lightweight **Pilot ESP-NOW link** (SoftAP Web UI is OFF by default).

---

## 2. Main Unit Controls & Radio Modes

### Physical & Remote Functions
* **START/STOP (`D1`, `BOOT` short press, or Pilot `START/STOP`):**
  * Toggles SD card logging.
  * If GPS lacks a valid date/time (`year >= 2024`, valid month/day), generates `/log_1.txt` (incrementing counter).
  * If valid, converts GPS UTC to local time (via `timezone_offset`) and generates `/log_YYYYMMDD_HHMMSS.txt`.
  * **Continuous Flush & Crash Resilience:** While actively logging, `logFile.flush()` is called every 1 second whenever new NMEA bytes have been written, committing the FAT table and file size to the SD card so sudden power loss loses at most 1 second of data.
  * Tracks `sessionHadValidFix` during the session. On stop, closes the file and renames it to append `_D<seconds>.txt`, `_D<seconds>_EMPTY.txt` if 0 bytes, or `_D<seconds>_NOFIX.txt` if no valid fix was acquired. `_NOFIX` and `_EMPTY` files remain on SD for inspection but are skipped by automatic sync.
* **SYNC (`D2` or Pilot `SYNC`):**
  * Refuses to start if actively logging (3× Red↔Yellow blinks).
  * Executes **100% in-place Wi-Fi Hotspot sync** with zero reboots, preserving full SRAM and GPS lock.
* **RADIO MODE (`BOOT` long press $\ge$ 1.5s or Serial `r`/`2`):**
  * Cycles sequentially: `RADIO_OFF` $\rightarrow$ `RADIO_AP` $\rightarrow$ `RADIO_MOCK_ESP_NOW` $\rightarrow$ `RADIO_OFF`.
  * Pilot ESP-NOW link stays active on `ESPNOW_WIFI_CHANNEL` across all normal radio modes (`RADIO_AP` runs `WIFI_AP_STA` on `ESPNOW_WIFI_CHANNEL`).

---

## 3. Visual Feedback (WS2812 NeoPixel — Blind Operation Guide)

### Continuous Background States
* **Solid Blue:** Booting / Setup.
* **Double-Red Pulse (every ~1s):** SD Card missing or failed to mount.
* **Blinking Yellow (500ms):** Standby — GPS active, waiting for satellite lock.
* **Solid Green:** Standby — GPS has a valid lock, SD card mounted, ready to record.
* **Red Heartbeat (700ms ON / 300ms OFF):** Actively **RECORDING** with a valid GPS fix.
* **Alternating Red ↔ Yellow (300ms):** Actively **RECORDING** without a GPS fix.

### Recording Confirmations
* **3x Fast Red:** Recording **STARTED** confirmation.
* **2x Long Green:** Recording **STOPPED** and saved cleanly with valid GPS fix.
* **3x Orange/Yellow:** Recording **STOPPED**, saved as `_NOFIX.txt`.
* **4x Fast Red:** Start failed (SD card missing or file open error).

### Sync Sequence Confirmations
* **Fast Blinking Purple (150ms):** Connecting to Wi-Fi Hotspot.
* **Solid Purple:** Connected to Hotspot, scanning SD card.
* **Alternating Purple ↔ Cyan (per 10%):** Actively transferring file over Wi-Fi.
* **2x Fast Green:** Single file upload succeeded.
* **3x Fast Red:** Single file upload failed.
* **3x Long Bright Green:** Entire sync completed — all files uploaded OK.
* **2x Slow Cyan/Teal:** Connected OK — no new files to sync.
* **3x Alternating Red ↔ Purple:** Sync finished with one or more file errors.
* **4x Fast Yellow:** Sync aborted (failed to connect to Wi-Fi Hotspot).
* **3x Fast Red ↔ Yellow:** Sync refused (stop logging first).

### Rate & Radio Confirmations
* **1x / 2x / 3x White Blinks:** GPS rate changed to **1 Hz** / **5 Hz** / **10 Hz**.
* **2x Cyan Blinks:** Switched to Wi-Fi AP Mode (`Radio: AP (Web)`).
* **2x White Blinks:** Switched to ESP-NOW Telemetry Mock (`Radio: MOCK SEND`).
* **2x Orange Blinks:** Radios turned OFF (`Radio: OFF`).

---

## 4. Sync Sequence & Android Relay Architecture
Uploading large 2MB+ text logs directly from ESP32 over cellular suffers from the TCP Bandwidth-Delay Product (BDP) bottleneck on the ~5KB TCP window. The logger dumps logs locally to the Android Relay app over Wi-Fi (~310 KB/s), and the phone forwards them over Cellular.

### Execution Flow
1. **Pilot Handoff:** Right before leaving `ESPNOW_WIFI_CHANNEL` to join the phone Hotspot, the main unit transmits 3 redundant `PilotLedPacket` frames with `PILOT_FLAG_SYNCING` set.
2. **Wi-Fi STA Connection:** Connects to `HOTSPOT_SSID` at standard Wi-Fi TX power with modem sleep disabled (`WiFi.setSleep(false)`).
3. **Scan & Stream Upload (Newest-First):**
   * Scans SD root for `/log_*.txt` ignoring `_SYNCED`, `_NOFIX`, and `_EMPTY`. Leftover 0-byte files are tagged `_EMPTY.txt` and skipped.
   * Sorts matching files **newest-first** (timestamped `/log_YYYYMMDD_...` descending first, then `/log_N...` descending).
   * Streams directly to Android Relay at `http://<gatewayIP>:8000/api/sessions/upload-raw?filename=...` using raw `WiFiClient` with `setNoDelay(true)`, 40MHz SD SPI, 32KB file read buffer (`f.setBufferSize(32768)`), and exact **8192-byte** chunks matching Android Relay NanoHTTPD.
   * Continuously drains GPS UART (`pumpGps()`) during socket writes to preserve satellite lock.
   * On `200 OK`, renames file to `_SYNCED.txt`.
4. **Telegram Notifications:** If `telegram_send_message` is enabled, sends completion summary via `WiFiClientSecure` (`api.telegram.org:443`, `setInsecure()`, 10s timeout).
5. **Restore & Outcome Mirroring:** Disconnects Wi-Fi STA, restores ESP-NOW on `ESPNOW_WIFI_CHANNEL` **before** playing final outcome blinks so the Pilot mirrors the exact sync result, then restores the previous radio mode silently.

---

## 5. Web Server & Local API (Access Point Mode)
* **GZIP Compression:** `INDEX_HTML_GZ` in `src/web_ui.h` is served natively with `Content-Encoding: gzip`.
* **Connection: Close:** All API endpoints inject `Connection: close` to kill Keep-Alive sockets and prevent browser polling congestion.

---

## 6. Pilot Unit (`firmware_pilot`) — LED Sync, OLED & Remote Control
To keep the main logger hidden under the motorcycle seat while retaining full visual telemetry and remote control on the cockpit, the main unit pairs with a Seeed XIAO ESP32-S3 **Pilot** unit over bidirectional ESP-NOW.

### Packet Specification (`pilot_packet.h`)
```cpp
#define PILOT_PACKET_MAGIC   0x5250 // "RP"
#define PILOT_PROTO_VERSION  1

struct __attribute__((packed)) PilotLedPacket { // 14 bytes (Main -> Pilot)
  uint16_t magic;         // 0x5250
  uint8_t  version;       // 1
  uint8_t  type;          // PILOT_PKT_LED_SYNC (1)
  uint16_t seq;           // Incrementing sequence counter
  uint8_t  r;             // Full-scale Red (0..255)
  uint8_t  g;             // Full-scale Green (0..255)
  uint8_t  b;             // Full-scale Blue (0..255)
  uint8_t  brightness;    // Main unit brightness scale (default 50)
  uint8_t  flags;         // Bit 0: logging, Bit 1: GPS valid, Bit 2: SD mounted, Bit 3: syncing
  uint8_t  reserved;      // Padding
  uint16_t speed_kmh_x10; // Current GPS speed in 0.1 km/h units
};

struct __attribute__((packed)) PilotCommandPacket { // 8 bytes (Pilot -> Main)
  uint16_t magic;       // 0x5250
  uint8_t  version;     // 1
  uint8_t  type;        // PILOT_PKT_BUTTON_CMD (2)
  uint16_t seq;         // Incrementing command ID (deduplicated by Main Unit)
  uint8_t  button;      // 1 = START/STOP, 2 = SYNC
  uint8_t  reserved;    // Padding
};
```

### Main Unit Behavior (`firmware`)
* **Immediate LED Mirroring & 5Hz Speed Telemetry:** Every call to `setNeoPixel(r, g, b)` caches the RGB state and immediately broadcasts a `PilotLedPacket` (including live GPS speed in `speed_kmh_x10`) over ESP-NOW. A 200ms periodic heartbeat (`PILOT_HEARTBEAT_MS`, 5Hz) streams live speed and keeps solid LED states synced.
* **Remote Command Reception:** Registers an ESP-NOW RX callback (`onPilotDataRecv`) that validates `PilotCommandPacket`, deduplicates repeated frames with the same `(srcMac, seq)` within `PILOT_CMD_DEDUP_MS` (1000ms), and queues the button event for execution in `loop()`.

### Pilot Unit Behavior (`firmware_pilot` — Seeed XIAO ESP32-S3)
* **Hardware Wiring:**
  * **WS2812 8-LED Strip:** `DIN` $\rightarrow$ `D3` (`GPIO4`), `VCC` $\rightarrow$ `5V` (USB-C) or `3V3` (LiPo), `GND` $\rightarrow$ `GND`, driven via `Adafruit_NeoPixel` (8 LEDs) scaled by the packet's `brightness` value.
  * **SYNC Button:** `D0` (`GPIO1`) wired to `GND` (`INPUT_PULLUP`, 50ms debounce).
  * **START/STOP Button:** `D1` (`GPIO2`) wired to `GND` (`INPUT_PULLUP`, 50ms debounce).
  * **2.42" SSD1309 SPI OLED (128x64):** `SCL`/`SCK` $\rightarrow$ `D8` (`GPIO7`), `SDA`/`MOSI` $\rightarrow$ `D10` (`GPIO9`), `CS` $\rightarrow$ `D9` (`GPIO8`), `DC` $\rightarrow$ `D5` (`GPIO6`), `RES` $\rightarrow$ `D4` (`GPIO5`), `VCC` $\rightarrow$ `3V3`, `GND` $\rightarrow$ `GND` (Hardware 4-wire SPI via `U8g2`).
* **OLED Speed Display:** Displays current GPS speed in large 42px numerals (`u8g2_font_logisoso42_tr`) with `km/h` label, `REC` badge when logging, `---` + `NO FIX` when waiting for GPS lock, `SYNCING` during Hotspot upload, and `NO LINK` when disconnected.
* **Auto-Pairing:** Listens on `PILOT_ESPNOW_CHANNEL` (channel 1). On receiving the first valid `PilotLedPacket`, locks onto the main unit's MAC address and registers it as a unicast ESP-NOW peer.
* **Reliable Command TX:** Each button press sends a unicast `PilotCommandPacket` to the paired main unit 3 times (25ms apart, non-blocking) with the same `seq` for RF resilience. Pressing a button while disconnected flashes dim red twice on the LED strip.
* **Syncing Indicator:** When `PILOT_FLAG_SYNCING` is received and the main unit goes off-channel for Hotspot upload, the Pilot keeps pairing intact and displays a purple pulsing animation (`300ms ON / 300ms OFF`, up to `PILOT_SYNC_TIMEOUT_MS` = 120s) until the main unit returns on Channel 1 to mirror the final sync outcome blinks.
* **Searching Indicator:** If no packet is received for >3000ms (`PILOT_LINK_TIMEOUT_MS`) outside of sync, clears pairing and shows a slow soft-blue pulse (200ms ON / 1300ms OFF) on the LED strip until the main unit comes back in range.
