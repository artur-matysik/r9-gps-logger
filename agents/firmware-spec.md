# Firmware: Functional & Behavioral Specification

This document serves as the absolute source of truth for the **functional and expected behavior** of the R9 GPS Logger firmware (Milestone 5+). Any agent modifying or refactoring the firmware must adhere strictly to these specifications.

---

## 1. Hardware Initialization & Configuration
### Core Files
* `config.h`: (Gitignored) Contains static secrets and compile-time constants: `HOTSPOT_SSID`, `HOTSPOT_PASSWORD`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, and `SPLASH_DURATION_MS` (duration in milliseconds; if set to `0`, splash rendering is omitted completely).
  * **Template:** `config_example.h` is provided in the repository with mock placeholders (`<YOUR_TELEGRAM_BOT_TOKEN>`, `<YOUR_HOTSPOT_PASSWORD>`, etc.).
  * **Dual Update Rule:** Whenever `config.h` structure changes, `config_example.h` MUST be updated in tandem, but actual secrets must NEVER be written to non-gitignored files.
* `config.json`: Stored on the SD card, containing dynamic user settings. If missing, it is generated with defaults.
  * `{"bt_stream": true, "log_frequency_hz": 1, "telegram_send_log": true, "buttons": {"start_stop": 4, "rate": 3, "sync": 1}}`
  * **Template:** `config_example.json` in the root repository. Dual update rule applies.

### Boot Sequence
1. Serial initializes at 115200.
2. WS2812 NeoPixel (Pin 16) turns **Solid Blue**.
3. The 1.3" OLED (SH1106) is initialized via **Software I2C** (SDA=21, SCL=22) immediately at startup.
4. If `SPLASH_DURATION_MS > 0` and not booting directly into `bootIntoSync` mode, the **Welcome Screen** (128x64 XBM graphic) is rendered to the OLED and a non-blocking `SPLASH_DURATION_MS` timer starts. If `0`, splash rendering is omitted completely.
5. Concurrently, SD Card (SPI) is mounted at 20MHz SPI and `config.json` is parsed.
6. The NEO-8M GPS module is initialized via `SparkFun u-blox GNSS`. The UART RX buffer is set to `4096` bytes to prevent data loss. The GPS is switched to 115200 baud and configured for `log_frequency_hz` (1Hz, 5Hz, or 10Hz), immediately starting satellite acquisition and NMEA streaming in the background.
7. WiFi starts in **AP Mode** (`R9-GPS-Logger`, 192.168.4.1) and Classic Bluetooth (`BluetoothSerial`) starts broadcasting `R9-GPS-Logger`.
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
* **Line 3 (Y=40):** Network State. Defaults to `WiFi: AP Mode`. During sync, it updates to `SYNC: Scanning...` or `SYNC: Connected!`.
* **Line 4 (Y=55):** Contextual Action Line.
  * If logging: `Logging... [MM:SS]` (calculates active duration).
  * If a sync just finished: Displays the persistent status (e.g. `Sync OK (2/2)`, `Sync Failed (WiFi)`, `Sync Failed (API)`).
  * Otherwise: `Ready`.
  * *Important:* Any physical button press instantly clears the persistent sync status back to `Ready`.

---

## 3. Physical Buttons & Mappings
Buttons map dynamic software functions to physical pins using `INPUT_PULLUP`. They trigger when pulled `LOW`. 
* **Pin 0 (BOOT):** Hardcoded to always toggle `START_STOP` logging.
* **Button Configuration:** The `config.json` links functions (`start_stop`, `rate`, `sync`) to abstract button IDs (`1`, `2`, `3`, `4`), which internally map to physical pins (`14`, `27`, `33`, `32` respectively).

### Button Functions
* **START_STOP:** 
  * Toggles SD card logging. 
  * If GPS lacks a valid date/time, it generates `/log_1.txt` (incrementing counter).
  * If valid, it converts GPS UTC to local time (via `timezone_offset`) and generates `/log_YYYYMMDD_HHMMSS.txt`.
  * When stopping, it calculates total duration and renames the file to append it (e.g., `/log_YYYYMMDD_HHMMSS_D60.txt`).
* **RATE:** 
  * Instantly cycles the GPS module between 1Hz, 5Hz, and 10Hz via UBX commands. 
  * Updates `config.json` to persist the new default.
* **SYNC:** 
  * Initiates the Hotspot upload sequence. Refuses to start if actively logging.
  * Reboots with `bootIntoSync = true` to guarantee a completely clean heap.

---

## 4. Visual Feedback (WS2812 NeoPixel)
* **Solid Blue:** Booting / Setup.
* **Blinking Yellow:** GPS is active but has NO satellite lock.
* **Solid Green:** GPS has a valid lock.
* **Blinking Red:** Actively writing a log session to the SD card.
* **Solid Purple/Pink:** Sync process is active (connected to WiFi Hotspot).
* **3x Green Blinks:** File upload succeeded.
* **3x Red Blinks:** File upload failed.
* **3x Yellow Blinks:** Sync aborted (Failed to connect to Hotspot).

---

## 5. Sync Sequence & Android Relay Architecture
Uploading large 2MB+ text logs directly from the ESP32 to remote servers over cellular high-latency connections suffers from the TCP Bandwidth-Delay Product (BDP) bottleneck on the ESP32's 5KB TCP window. The ESP32 dumps logs locally to the Android Relay app over Wi-Fi (~310 KB/s), and the Android app forwards them over Cellular.

### Safe Execution Flow:
1. **Kill WiFi:** `WiFi.disconnect(true, true)` and `WiFi.mode(WIFI_OFF)`.
2. **Kill Bluetooth:** `SerialBT.end()` and `btStop()` to disable Bluetooth silicon and free heap.
3. **Start Pure STA:** `WiFi.mode(WIFI_STA)` and `WiFi.begin(HOTSPOT, PASS)`. Lower TX power via `WiFi.setTxPower(WIFI_POWER_8_5dBm)` to prevent power brownouts on weak cables.
4. **Scan & Upload:**
   * Search SD card root for `/log_*.txt` ignoring `_SYNCED`.
   * Resolve the phone's IP dynamically using `WiFi.gatewayIP()`.
   * Stream raw binary HTTP POST to `http://<gatewayIP>:8000/api/sessions/upload-raw?filename=...`.
   * Wait for response: `200 OK` renames file to `_SYNCED.txt`. If `503 Unavailable`, file is preserved for next sync attempt.
5. **Teardown & Reboot:** ESP32 restarts cleanly back into normal AP + Bluetooth mode.

---

## 6. Web Server & Local API (Access Point Mode)
* **GZIP Compression:** `INDEX_HTML_GZ` in `src/web_ui.h` is served natively with `Content-Encoding: gzip`.
* **Download Endpoint (`/api/download`):** Temporarily disables Bluetooth during the transfer to eliminate single-antenna time-slicing bottleneck.
* **Connection: Close:** All API endpoints inject `Connection: close` header to kill Keep-Alive sockets and prevent browser polling congestion.
