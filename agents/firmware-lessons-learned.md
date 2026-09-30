# Firmware Lessons Learned & Hardware Quirks

This document archives technical lessons, hardware quirks, and embedded debugging insights discovered during development. Keep these in mind before refactoring firmware networking, SPI, or display code.

---

## 1. OLED I2C Conflicts (Software vs Hardware I2C)
* **Problem:** 1.3" OLED (SH1106) remained blank on boot despite correct pin wiring (SDA=21, SCL=22).
* **Cause:** Hardware I2C (`Wire`) on ESP32 is sensitive to interrupts. When running alongside `HardwareSerial` servicing a 10Hz GPS module, I2C interrupts were starved.
* **Solution:** Use Software I2C via `U8G2_SH1106_128X64_NONAME_F_SW_I2C`. Software I2C is rock-solid and does not conflict with UART interrupts. Do not initialize `Wire.begin()` when Software I2C is active.

## 2. Floating GPIO Pins & Boot Loops
* **Problem:** If the SD card failed to mount, the ESP32 entered an infinite sync reboot loop.
* **Cause:** `pinMode(..., INPUT_PULLUP)` calls were inside the `if (SD.begin())` block. When SD failed, pins were left floating and noise triggered button presses.
* **Solution:** Always set `pinMode` for all physical buttons at the absolute start of `setup()`.

## 3. TCP Buffer Overflows (`errno: 11 / EAGAIN`)
* **Problem:** Web UI truncated or hung with `[E][WiFiClient.cpp:429] write(): fail on fd 49, errno: 11`.
* **Cause:** ESP32's LwIP buffer is small (~4-5KB). Pushing large payloads faster than the client can acknowledge fills the buffer and triggers `EAGAIN`.
* **Solution:**
  * For Web UI: Compress HTML with gzip so the entire page (~2.2KB) fits inside a single TCP window (`server.send_P` with `Content-Encoding: gzip`).
  * For APIs: Inject `Connection: close` header to prevent socket congestion.

## 4. SD Card File Handle Locks
* **Problem:** `SD.rename()` failed when appending duration (`_D60.txt`) after logging stopped.
* **Cause:** Open `File` handle on the log file prevented filesystem rename operations.
* **Solution:** Explicitly close all `File` handles before calling `SD.rename()` or `SD.remove()`.

## 5. Local Timezone Conversion on ESP32
* **Problem:** GPS emits UTC time, but log filenames must reflect local rider time.
* **Solution:** Use standard C `time.h`: populate `struct tm`, convert to epoch with `mktime()`, add `timezone_offset * 3600`, and format with `gmtime()`.

## 6. Wi-Fi & Bluetooth Single-Antenna Coexistence
* **Problem:** Calling `SerialBT.end()` / `btStop()` and subsequently attempting to re-initialize Classic Bluetooth via `SerialBT.begin()` causes ESP-IDF to panic with `abort() was called in coex_core_disable` or a Guru Meditation exception. The ESP32 Bluetooth controller and Bluedroid stack cannot be safely re-initialized in-memory while Wi-Fi is active.
* **Solution:** Keep Bluetooth initialized continuously. Do not call `SerialBT.end()` or `btStop()` during Wi-Fi STA sync or browser downloads. Wi-Fi AP $\leftrightarrow$ STA mode switching works completely reliably while Bluetooth is active, without any coexistence aborts or chip restarts.

## 7. Wi-Fi Power Brownout Mitigation
* **Problem:** ESP32 silently dropped packets or hung during high-throughput Wi-Fi transmissions on USB power.
* **Cause:** Peak Wi-Fi TX current (~500mA) caused brief voltage brownouts on long or high-resistance USB cables.
* **Solution:** Lower Wi-Fi TX power to `WiFi.setTxPower(WIFI_POWER_8_5dBm)`. This completely stabilizes power rails on all USB sources.

## 8. GPS Serial RX Buffer Overflows
* **Problem:** Malformed or spliced NMEA sentences appeared in log files during heavy logging or blocking network operations.
* **Cause:** SD card block erases occasionally stall execution for 50-100ms, and blocking HTTP file transfers can take several seconds. At 115200 baud (10Hz GPS), the default 256/1024-byte hardware UART RX buffer overflowed.
* **Solution:** Expand UART RX buffer to 8192 bytes via `gpsSerial.setRxBufferSize(8192)` and actively drain incoming sentences with `pumpGps()` during network operations.

## 9. Bluetooth-Off-by-Default Architecture & In-Place Sync
* **Problem:** In-place sync previously faced severe memory and RF coexistence issues when attempting to run Wi-Fi STA while Bluetooth Classic was active:
  1. `HTTP Request failed: too less ram (code -8)`: Arduino `HTTPClient::sendRequest("POST", &f, f.size())` executes `malloc(1460)` internally. When Bluetooth Classic is loaded, internal SRAM consumption and fragmentation prevented contiguous 1460-byte allocations.
  2. Coexistence starvation: Bluetooth Classic inquiry and page scanning consumed up to 80-90% of the single 2.4 GHz antenna time, causing Wi-Fi packet drops and timeouts.
* **Solution:**
  1. **Radios Default to OFF:** On startup, Bluetooth and Wi-Fi are OFF by default. Button 2 cycles through radio modes (`OFF` $\rightarrow$ `AP` $\rightarrow$ `BT` $\rightarrow$ `AP+BT` $\rightarrow$ `OFF`).
  2. **Zero-Reboot In-Place Sync (Branch A):** When Bluetooth was never started (`btEverStarted == false`), heap is completely unfragmented (>250KB free) and the single 2.4 GHz antenna has 0% RF contention. `HTTPClient::sendRequest("POST", &f, f.size())` streams at full hardware speed (300+ KB/s) directly into the Android Relay with zero reboots and zero loss of GPS satellite lock.
  3. **Warm Reboot Sync (Branch B):** If Bluetooth was ever turned on, SYNC triggers a warm reboot (`bootIntoSync` in RTC memory) into clean SYNC mode before Bluetooth is initialized, ensuring 100% clean RAM and dedicated antenna access.
  4. **GPS Continuity:** `gpsSerial.setRxBufferSize(8192)` buffers up to ~13s of 10Hz NMEA sentences during network transfers, preserving satellite ephemeris and navigation fixes.

## 10. High-Speed Wi-Fi Bulk Transfer & Microsecond Bottleneck Profiling
* **The Problem:** Session log transfers over Wi-Fi were observed dropping to 60–120 KB/s, appearing inconsistent and far below hardware capability.
* **Root Cause 1 — `HTTPClient::sendRequest` 1460-Byte Chunk Bottleneck:**
  - In ESP32 Arduino core, `HTTPClient::sendRequest(type, Stream* stream, size)` is hardcoded to `HTTP_TCP_BUFFER_SIZE` (1460 bytes).
  - Every 1460 bytes, it calls `stream->available()` which performs FATFS file position calculations (`fseek`/`ftell`), followed by an unaligned SPI read.
  - For a 2.5 MB file, this caused **1,712 separate unaligned SPI FATFS read operations**, capping transfer rate at ~119 KB/s due to CPU and bus thrashing.
* **Root Cause 2 — Synchronous Cellular Relay Roundtrip vs Local Link:**
  - When Android Relay held the HTTP connection open while forwarding synchronously to Homelab over cellular Tailscale, the ESP32's timer was clocking the **cellular Tailscale roundtrip** (often 50–70 seconds for a large file) rather than local Wi-Fi throughput.
* **Root Cause 3 — Unbuffered SD Reads & SPI Clock:**
  - By default, FATFS reads from SD card in 512-byte sectors at 20MHz SPI. Microsecond instrumentation showed SD reading was taking ~1.5s (15% of transfer time) when unbuffered.
* **Solutions & Key Optimizations:**
  1. **Direct `WiFiClient` with Exact 8192-Byte Chunks:**
     - Android Relay's NanoHTTPD reads from the network in 8192-byte chunks (`val buffer = ByteArray(8192)`).
     - Streaming directly with `WiFiClient` using an 8KB buffer aligns socket writes perfectly with socket reads, preventing LwIP socket fragmentation and buffer churn.
  2. **SD Card 40MHz SPI & 32KB Buffer:**
     - Initialize SD bus at 40MHz (`SD.begin(5, SPI, 40000000)`).
     - Set 32KB file read buffer (`f.setBufferSize(32768)`).
  3. **TCP_NODELAY:**
     - Call `client.setNoDelay(true)` to disable Nagle's algorithm, preventing delayed ACKs on the Android Wi-Fi link.
  4. **Modem Sleep Disabled:**
     - Keep `WiFi.setSleep(false)` active to prevent 100–300ms beacon sleep pauses.
  5. **Separate Metric Reporting:**
     - Log pure Wi-Fi transmission time/speed separately from phone acknowledgment latency so local Wi-Fi performance is never conflated with cloud or cellular delays.
