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
  * If GPS lacks a valid date/time, it generates `/log_1.txt` (incrementing counter).
  * If valid, it converts GPS UTC to local time (via `timezone_offset`) and generates `/log_YYYYMMDD_HHMMSS.txt`.
  * When stopping, it calculates total duration and renames the file to append it (e.g., `/log_YYYYMMDD_HHMMSS_D60.txt`).
* **WIFI / RADIO:**
  * Cycles Radio Modes sequentially: `RADIO_OFF` $\rightarrow$ `RADIO_AP` $\rightarrow$ `RADIO_MOCK_ESP_NOW` $\rightarrow$ `RADIO_BT` $\rightarrow$ `RADIO_OFF`.
  * Defaults to Button 2 (GPIO 27).
  * Bluetooth and Wi-Fi are OFF by default on boot, ensuring 0% RF interference and 100% clean heap during standalone logging.
  * In `RADIO_MOCK_ESP_NOW` mode, telemetry packets (`CockpitTelemetryPacket`) are transmitted over ESP-NOW via a dedicated FreeRTOS background task pinned to Core 0 at a deterministic 10Hz (100ms interval) with Wi-Fi modem sleep disabled and channel locked via promiscuous mode.
* **RATE:** 
  * Instantly cycles the GPS module between 1Hz, 5Hz, and 10Hz via UBX commands. 
  * Updates `config.json` to persist the new default.
* **SYNC:** 
  * Initiates the Hotspot upload sequence. Refuses to start if actively logging.
  * **Smart Sync Execution:** If Bluetooth was never initialized during the session (`btEverStarted == false`), it executes **100% in-place sync** without rebooting. If Bluetooth was ever activated, it executes a clean warm reboot into sync mode (`bootIntoSync` in RTC memory) to completely free the 2.4 GHz radio from Bluedroid time-slice starvation.

---

## 4. Visual Feedback (WS2812 NeoPixel)
* **Solid Blue:** Booting / Setup.
* **Blinking Yellow:** GPS is active but has NO satellite lock.
* **Solid Green:** GPS has a valid lock.
* **Blinking Red:** Actively writing a log session to the SD card.
* **Solid Purple/Pink:** Sync process is active (connected to WiFi Hotspot).
* **2x Cyan Blinks:** Switched to Wi-Fi AP Mode (`Radio: AP (Web)`).
* **2x White Blinks:** Switched to ESP-NOW Cockpit Telemetry (`Radio: MOCK SEND`).
* **2x Blue Blinks:** Switched to Bluetooth Classic (`Radio: BT (Chrono)`).
* **2x Yellow/Orange Blinks:** Radios turned OFF (`Radio: OFF`).
* **3x Green Blinks:** File upload succeeded.
* **3x Red Blinks:** File upload failed.
* **3x Yellow Blinks:** Sync aborted (Failed to connect to Hotspot).

---

## 5. Sync Sequence & Android Relay Architecture
Uploading large 2MB+ text logs directly from the ESP32 to remote servers over cellular high-latency connections suffers from the TCP Bandwidth-Delay Product (BDP) bottleneck on the ESP32's 5KB TCP window. The ESP32 dumps logs locally to the Android Relay app over Wi-Fi (~310 KB/s), and the Android app forwards them over Cellular.

### Execution Flow:
1. **Trigger Sync (Button 1):**
   - **Branch A (BT never initialized):** `syncAllLogs(false)` runs directly **in-place** with zero reboot. Without Bluetooth in memory, heap is >250KB and Wi-Fi STA operates with 0% RF contention at full 310 KB/s.
   - **Branch B (BT was active):** Sets `bootIntoSync = true` in RTC memory and performs a warm reboot (`ESP.restart()`). On reboot, `setup()` runs `syncAllLogs(true)` before Bluetooth silicon is initialized, ensuring 100% unimpeded radio access, and reboots back to normal mode once done.
2. **Wi-Fi Radio Transition:**
   - Swaps to `WIFI_STA` and connects to Hotspot (`HOTSPOT_SSID`) at standard Wi-Fi TX power.
3. **Scan & Stream Upload to Android Relay:**
   - Searches SD card root for `/log_*.txt` ignoring `_SYNCED`.
   - Connects to Android Relay at `http://<gatewayIP>:8000/api/sessions/upload-raw?filename=...` using raw `WiFiClient` with `setNoDelay(true)` and modem sleep disabled (`WiFi.setSleep(false)`).
   - Reads SD card with 40MHz SPI bus and 32KB buffer (`f.setBufferSize(32768)`).
   - Streams file in **8192-byte chunks** matching Android Relay NanoHTTPD's exact read buffer, eliminating TCP packet fragmentation.
   - Pushes GPS characters continuously (`pumpGps()`) during socket writes to maintain satellite lock.
   - Updates OLED progress bar dynamically every 10% during transmission.
   - Measures and logs pure Wi-Fi transfer speed separately from the Android Relay / Homelab acknowledgment wait time.
   - Android Relay receives the file locally (returning `200 OK` in <40ms when local ingestion succeeds).
   - If `200 OK`, ESP32 renames the file to `_SYNCED.txt`. If failed, file is preserved.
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
