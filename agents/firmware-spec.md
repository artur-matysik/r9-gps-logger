# Firmware: Functional & Behavioral Specification

This document serves as the absolute source of truth for the **functional and expected behavior** of the R9 GPS Logger firmware (Milestone 5+). Any agent modifying or refactoring the firmware must adhere strictly to these specifications.

---

## 1. Hardware Initialization & Configuration
### Core Files
* `config.h`: (Gitignored) Contains compile-time constants: `HOTSPOT_SSID`, `HOTSPOT_PASSWORD`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `SPLASH_DURATION_MS`, physical button pin assignments (`BUTTON_1_PIN`..`BUTTON_4_PIN`), and default button function mappings (`DEFAULT_BTN_START_STOP`, `DEFAULT_BTN_RATE`, `DEFAULT_BTN_SYNC`, `DEFAULT_BTN_WIFI`).
  * **Template:** `config_example.h` is provided in the repository with mock placeholders (`<YOUR_TELEGRAM_BOT_TOKEN>`, `<YOUR_HOTSPOT_PASSWORD>`, etc.).
  * **Dual Update Rule:** Whenever `config.h` structure changes, `config_example.h` MUST be updated in tandem, but actual secrets must NEVER be written to non-gitignored files.
* `config.json`: Stored on the SD card, containing dynamic user settings. If missing, it is generated with defaults.
  * `{"bt_stream": true, "log_frequency_hz": 10, "telegram_send_log": true, "buttons": {"start_stop": 4, "rate": 3, "sync": 1, "wifi": 2}}`
  * **Template:** `config_example.json` in the root repository. Dual update rule applies.

### Boot Sequence
1. Serial initializes at 115200.
2. WS2812 NeoPixel (Pin 16) turns **Solid Blue**.
3. The 1.3" OLED (SH1106) is initialized via **Software I2C** (SDA=21, SCL=22) immediately at startup.
4. If `SPLASH_DURATION_MS > 0`, the **Welcome Screen** (128x64 XBM graphic) is rendered to the OLED and a non-blocking `SPLASH_DURATION_MS` timer starts. If `0`, splash rendering is omitted completely.
5. Concurrently, SD Card (SPI) is mounted at 20MHz SPI and `config.json` is parsed.
6. The NEO-8M GPS module is initialized via `SparkFun u-blox GNSS`. The UART RX buffer is set to `8192` bytes to prevent data loss. The GPS is switched to 115200 baud and configured for `log_frequency_hz` (1Hz, 5Hz, or 10Hz), immediately starting satellite acquisition and NMEA streaming in the background.
7. Classic Bluetooth (`BluetoothSerial`) starts broadcasting `R9-GPS-Logger`. Wi-Fi starts **OFF by default** to eliminate RF coexistence contention and maximize Bluetooth stability.
8. When `setup()` completes, `loop()` continuously parses incoming GPS sentences (`gps.encode()`) in the background while the welcome screen finishes its duration. Any physical button press immediately dismisses the welcome screen. Once `SPLASH_DURATION_MS` elapses, the display transitions to the telemetry dashboard.

---

## 2. Display (OLED) Layout & Logic
### Welcome / Splash Screen
* A 128x64 custom monochrome graphic is converted automatically during board flash via PlatformIO's pre-build script (`generate_splash.py`) from `splash.png`.
* Stored in Flash memory (`PROGMEM`) as an XBM byte array (`splash_bitmap`), consuming zero heap RAM.
* Display duration is configured via `SPLASH_DURATION_MS` in `config.h` (defaults to `2000`). If set to `0`, splash rendering is omitted completely from compilation and execution without blocking CPU execution or delaying GPS satellite acquisition.

### Telemetry Dashboard
The OLED runs at 1Hz background refresh via a non-blocking `millis()` timer. However, if a button is pressed, a `forceOledUpdate` flag instantly bypasses the timer for immediate tactile feedback.

### Layout Structure
* **Top Right Corner (120, 6):** A solid dot (`drawDisc`) appears instantly and remains visible as long as ANY physical button pin is actively held `LOW`.
* **Line 1 (Y=10):** `Sats: [X]   [Y]Hz` (Number of locked satellites, and the current GPS rate).
* **Line 2 (Y=25):** If lock is invalid: `Waiting for fix...`. If lock is valid: `HDOP: [X.X]`.
* **Line 3 (Y=40):** Network State. Defaults to `WiFi: OFF`. When AP is toggled on: `WiFi: AP Mode`. During sync: `SYNC: Scanning...` or `SYNC: Connected!`.
* **Line 4 (Y=55):** Contextual Action Line.
  * If logging: `Logging... [MM:SS]` (calculates active duration).
  * If a sync just finished: Displays the persistent status (e.g. `Sync OK (2/2)`, `Sync Failed (WiFi)`, `Sync Failed (API)`).
  * Otherwise: `Ready`.
  * *Important:* Any physical button press instantly clears the persistent sync status back to `Ready`.

---

## 3. Physical Buttons & Mappings
Buttons map dynamic software functions to physical pins using `INPUT_PULLUP`. They trigger when pulled `LOW`. 
* **Pin 0 (BOOT):** Hardcoded to always toggle `START_STOP` logging.
* **Button Configuration:** Default assignments are defined in `config.h` and can be overridden via `config.json` linking functions (`start_stop`, `rate`, `sync`, `wifi`) to abstract button IDs (`1`, `2`, `3`, `4`), which internally map to physical pins (`14`, `27`, `33`, `32` respectively).

### Button Functions
* **START_STOP:** 
  * Toggles SD card logging. 
  * If GPS lacks a valid date/time (`year >= 2024`, valid month/day), it generates `/log_1.txt` (incrementing counter).
  * If valid, it converts GPS UTC to local time (via `timezone_offset`) and generates `/log_YYYYMMDD_HHMMSS.txt`.
  * **Continuous Flush & Crash Resilience:** While actively logging, `logFile.flush()` is called every 1 second whenever new NMEA bytes have been written, committing the FAT table and directory file size to the SD card so sudden power loss or battery depletion loses at most 1 second of data instead of producing a 0-byte file.
  * Tracks `sessionHadValidFix` during the entire session. When stopping, it flushes, checks final file size, and renames the file to append `_D<seconds>.txt` (e.g., `/log_YYYYMMDD_HHMMSS_D60.txt`), `_D<seconds>_EMPTY.txt` if 0 bytes were written, or `_D<seconds>_NOFIX.txt` if no valid GPS fix was ever acquired during the session. `_NOFIX` and `_EMPTY` files remain on the SD card for inspection but are skipped by automatic sync.
* **WIFI / RADIO:**
  * Cycles Radio Modes sequentially: `RADIO_OFF` $\rightarrow$ `RADIO_AP` $\rightarrow$ `RADIO_MOCK_ESP_NOW` $\rightarrow$ `RADIO_BT` $\rightarrow$ `RADIO_OFF`.
  * Defaults to Button 2 (GPIO 27).
  * Web AP and Bluetooth Classic are OFF by default on boot, while the lightweight **Pilot ESP-NOW link** stays active on `ESPNOW_WIFI_CHANNEL` across all normal radio modes (AP runs in `WIFI_AP_STA` on `ESPNOW_WIFI_CHANNEL`, and BT mode enables Wi-Fi modem sleep for coexistence).
  * In `RADIO_MOCK_ESP_NOW` mode, telemetry packets (`CockpitTelemetryPacket`) are transmitted over ESP-NOW via a dedicated FreeRTOS background task pinned to Core 0 at a deterministic 10Hz (100ms interval) with Wi-Fi modem sleep disabled and channel locked via promiscuous mode.
* **RATE:** 
  * Instantly cycles the GPS module between 1Hz, 5Hz, and 10Hz via UBX commands. 
  * Updates `config.json` to persist the new default.
* **SYNC:** 
  * Initiates the Hotspot upload sequence. Refuses to start if actively logging.
  * **Smart Sync Execution:** If Bluetooth was never initialized during the session (`btEverStarted == false`), it executes **100% in-place sync** without rebooting. If Bluetooth was ever activated, it executes a clean warm reboot into sync mode (`bootIntoSync` in RTC memory) to completely free the 2.4 GHz radio from Bluedroid time-slice starvation.

---

## 4. Visual Feedback (WS2812 NeoPixel — Blind Operation Guide)
### Continuous Background States
* **Solid Blue:** Booting / Setup.
* **Double-Red Pulse (every ~1s):** SD Card missing or failed to mount (`ERR: No SD Card!`).
* **Blinking Yellow (500ms):** Standby — GPS active, waiting for satellite lock.
* **Solid Green:** Standby — GPS has a valid lock, SD card mounted, ready to record.
* **Red Heartbeat (700ms ON / 300ms OFF):** Actively **RECORDING** with a valid GPS fix.
* **Alternating Red ↔ Yellow (300ms):** Actively **RECORDING** without a GPS fix.

### Recording Confirmations
* **3x Fast Red:** Recording **STARTED** confirmation.
* **2x Long Green:** Recording **STOPPED** and saved cleanly with valid GPS fix.
* **3x Orange/Yellow:** Recording **STOPPED**, saved as `_NOFIX.txt` (no GPS fix acquired).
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
* **2x White Blinks:** Switched to ESP-NOW Cockpit Telemetry (`Radio: MOCK SEND`).
* **2x Blue Blinks:** Switched to Bluetooth Classic (`Radio: BT (Chrono)`).
* **2x Orange Blinks:** Radios turned OFF (`Radio: OFF`).

---

## 5. Sync Sequence & Android Relay Architecture
Uploading large 2MB+ text logs directly from the ESP32 to remote servers over cellular high-latency connections suffers from the TCP Bandwidth-Delay Product (BDP) bottleneck on the ESP32's 5KB TCP window. The ESP32 dumps logs locally to the Android Relay app over Wi-Fi (~310 KB/s), and the Android app forwards them over Cellular.

### Execution Flow:
1. **Trigger Sync (Button 1):**
   - **Branch A (BT never initialized):** `syncAllLogs(false)` runs directly **in-place** with zero reboot. Without Bluetooth in memory, heap is >250KB and Wi-Fi STA operates with 0% RF contention at full 310 KB/s.
   - **Branch B (BT was active):** Sets `bootIntoSync = true` in RTC memory and performs a warm reboot (`ESP.restart()`). On reboot, `setup()` runs `syncAllLogs(true)` before Bluetooth silicon is initialized, ensuring 100% unimpeded radio access, and reboots back to normal mode once done.
2. **Wi-Fi Radio Transition:**
   - Swaps to `WIFI_STA` and connects to Hotspot (`HOTSPOT_SSID`) at standard Wi-Fi TX power.
3. **Scan & Stream Upload to Android Relay (Newest-First):**
   - Searches SD card root for `/log_*.txt` ignoring `_SYNCED`, `_NOFIX`, and `_EMPTY`. Any leftover 0-byte log files (e.g. from unexpected power loss) are skipped without failing sync and tagged `_EMPTY.txt`.
   - Sorts matching files **newest-first** (timestamped `/log_YYYYMMDD_...` descending first, followed by fallback `/log_N...` descending) so the most recent session always uploads first.
   - Connects to Android Relay at `http://<gatewayIP>:8000/api/sessions/upload-raw?filename=...` using raw `WiFiClient` with `setNoDelay(true)` and modem sleep disabled (`WiFi.setSleep(false)`).
   - Reads SD card with 40MHz SPI bus and 32KB buffer (`f.setBufferSize(32768)`).
   - Streams file in **8192-byte chunks** matching Android Relay NanoHTTPD's exact read buffer, eliminating TCP packet fragmentation.
   - Pushes GPS characters continuously (`pumpGps()`) during socket writes to maintain satellite lock.
   - Updates OLED progress bar dynamically every 10% during transmission.
   - Measures and logs pure Wi-Fi transfer speed separately from the Android Relay acknowledgment wait time.
   - Android Relay saves the file to persistent phone storage and immediately returns `200 OK` (<50ms), forwarding to Homelab asynchronously in the background.
   - If `200 OK`, ESP32 increments `syncedCount` and renames the file to `_SYNCED.txt`. If failed, file is preserved.
4. **Telegram Notifications (`sendTelegramMessage`):**
   - Controlled by `telegram_send_message` (master switch in `config.h` / `config.json`).
   - If no new sessions were found: sends notification only if `telegram_send_if_empty == true`.
   - If sessions were synced: sends completion summary (`"Successfully synced X session(s)."`).
   - Connects to `api.telegram.org:443` via `WiFiClientSecure` (`setInsecure()`, 10s timeout, GPS pump active).
5. **Restore Normal Operation:**
   - In Branch A: Wi-Fi STA disconnects, previous radio mode is restored in-place, and normal `loop()` resumes seamlessly.
   - In Branch B: Wi-Fi STA disconnects and ESP32 reboots cleanly back to normal mode.

---

## 6. Web Server & Local API (Access Point Mode)
* **GZIP Compression:** `INDEX_HTML_GZ` in `src/web_ui.h` is served natively with `Content-Encoding: gzip`.
* **Download Endpoint (`/api/download`):** Streams file chunks natively over LwIP. Bluetooth is kept active to preserve SPP connections without re-initialization panics.
* **Connection: Close:** All API endpoints inject `Connection: close` header to kill Keep-Alive sockets and prevent browser polling congestion.

---

## 7. Cockpit Receiver & ESP-NOW Telemetry Protocol
To provide zero-latency live pace feedback in the motorcycle cockpit without physical cables running from the tail unit, the logger implements connectionless **ESP-NOW** broadcast frames.

### Packet Specification (`telemetry_packet.h`)
```cpp
#define TELEMETRY_PACKET_MAGIC 0x5239 // "R9"

struct __attribute__((packed)) CockpitTelemetryPacket {
  uint16_t magic;           // 0x5239
  uint16_t seq;             // Incrementing sequence counter
  float delta_speed_kmh;    // Delta speed: <0 = slower than ref, >0 = faster
  float current_speed_kmh;  // Current speed (km/h)
  float ref_speed_kmh;      // Reference speed (km/h)
  uint8_t flags;            // Bit 0: 1 = mock simulation, 0 = real GNSS
  uint8_t reserved;         // Padding
};
```

### Transmission Mechanics (Main Unit)
* **Wi-Fi Mode:** `WIFI_STA` operating on channel `ESPNOW_WIFI_CHANNEL` (default: 1).
* **Broadcast Address:** `FF:FF:FF:FF:FF:FF` (0ms association time, zero handshake).
* **Transmission Interval:** 10Hz (100ms interval).
* **MOCK Signal Generator:** When `RADIO_MOCK_ESP_NOW` is active, the logger continuously generates a triangle-wave pace delta oscillating between `MOCK_SPEED_DELTA_MIN` (-10.0 km/h) and `MOCK_SPEED_DELTA_MAX` (+5.0 km/h) over `MOCK_SPEED_PERIOD_MS` (6000ms).

### Reception & Visual Display (Receiver Unit - Seeed XIAO ESP32-S3)
* **Hardware:** Seeed Studio XIAO ESP32-S3 powered by 3.7V LiPo + WS2812 NeoPixel.
* **Color Mapping Logic:**
  * $\le -10\text{ km/h}$: Solid RED `(255, 0, 0)` (Too slow).
  * $-10\text{ km/h} \to 0\text{ km/h}$: Smooth gradient from Red to Warm Orange `(255, 120, 0)`.
  * $0\text{ km/h}$: Solid Warm Orange (On pace).
  * $0\text{ km/h} \to +5\text{ km/h}$: Smooth gradient from Orange to Green `(0, 255, 0)`.
  * $\ge +5\text{ km/h}$: Solid GREEN (Faster than reference).
* **Power Conservation:** If no frame is received for >3000ms (`PACKET_TIMEOUT_MS`), LEDs shut OFF completely to preserve LiPo battery charge when parked in the pit lane.

---

## 8. Pilot Remote (`firmware_pilot`) — LED Sync & Remote Control
To allow keeping the main ESP32 logger hidden under the motorcycle seat while retaining full visual status feedback and remote control at the handlebars, the main unit pairs with a Seeed XIAO ESP32-S3 **Pilot** unit over bidirectional ESP-NOW.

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
* **Coexistence with Cockpit Telemetry:** `PilotLedPacket` (14 bytes) and `PilotCommandPacket` (8 bytes) use magic `0x5250`, distinct from the 18-byte `CockpitTelemetryPacket` (`0x5239`), so both protocols coexist on `ESPNOW_WIFI_CHANNEL` (channel 1) without interference.

### Main Unit Behavior (`firmware`)
* **Immediate LED Mirroring & 5Hz Speed Telemetry:** Every call to `setNeoPixel(r, g, b)` caches the RGB state and immediately broadcasts a `PilotLedPacket` (including live GPS speed in `speed_kmh_x10`) over ESP-NOW. A 200ms periodic heartbeat (`PILOT_HEARTBEAT_MS`, 5Hz) streams live speed and keeps solid LED states synced.
* **Remote Command Reception:** Registers an ESP-NOW RX callback (`onPilotDataRecv`) that validates `PilotCommandPacket`, deduplicates repeated frames with the same `(srcMac, seq)` within `PILOT_CMD_DEDUP_MS` (1000ms), and queues the button event for execution in `loop()` (`START/STOP` toggles logging identically to Button 4; `SYNC` triggers in-place or warm-reboot sync identically to Button 1).
* **Hotspot Sync Handoff & Result Mirroring:** Right before leaving Channel 1 to connect to the phone Hotspot in `syncAllLogs()`, the main unit sends 3 redundant `PilotLedPacket` frames with `PILOT_FLAG_SYNCING` set. Once the upload finishes and Hotspot STA disconnects, ESP-NOW is restored on Channel 1 **before** playing the final outcome blinks (3× Green, 2× Cyan, 4× Yellow, or 3× Red↔Purple) so the Pilot mirrors the exact sync result, then the previous radio mode is restored silently.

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

---

## 9. Compact Headless Main Unit (`firmware_esp32s3` — Seeed XIAO ESP32S3 Plus)
A compact, headless variant of the main logger targeting the **Seeed Studio XIAO ESP32S3 Plus** (dropping the OLED, 4 external buttons, external LiPo charger, and Bluetooth Classic).

### Hardware Pinout
* **MicroSD Card (Hardware SPI, 40 MHz $\rightarrow$ 20 MHz $\rightarrow$ 4 MHz fallback):** `CS` = `D7` (`GPIO44`), `SCK` = `D8` (`GPIO7`), `MISO` = `D9` (`GPIO8`), `MOSI` = `D10` (`GPIO9`), `VCC` = `3V3`.
* **u-blox NEO-8M GPS (`Serial1`, 8192-byte RX buffer, 115200 baud):** `GPS TX` $\rightarrow$ `D4` (`GPIO5` RX), `GPS RX` $\leftarrow$ `D5` (`GPIO6` TX), `VCC` = `3V3`.
* **WS2812 RGB Status LED:** `DIN` = `D0` (`GPIO1`), `VCC` = `3V3` (mirrors full blind-operation LED state to `firmware_pilot` over ESP-NOW).
* **Physical Buttons (`INPUT_PULLUP` to `GND`):** `START/STOP` = `D1` (`GPIO2`), `SYNC` = `D2` (`GPIO3`).
* **Onboard `BOOT` Button (`GPIO0`):** Short press (< 1.5s) toggles `START/STOP` logging; long press ($\ge$ 1.5s) cycles Radio Mode.
* **Power:** USB-C (motorcycle 5V) + 3.7V LiPo on `BAT+` (via mini slide switch) / `BAT-` for automatic UPS failover and ~100 mA onboard trickle charging.

### Architectural Differences vs Classic ESP32 (`firmware`)
* **No Classic Bluetooth:** ESP32-S3 has no Bluetooth Classic (`BluetoothSerial` removed). Radio modes cycle `RADIO_OFF` $\rightarrow$ `RADIO_AP` $\rightarrow$ `RADIO_MOCK_ESP_NOW` $\rightarrow$ `RADIO_OFF`.
* **Always 100% In-Place Sync:** Without Bluedroid in memory, `syncAllLogs()` always runs in-place without warm reboots, keeping full SRAM and GPS lock while preserving identical Android Relay 8KB chunk streaming, newest-first ordering, Telegram summary notifications, and Pilot ESP-NOW sync handoff/outcome mirroring.
