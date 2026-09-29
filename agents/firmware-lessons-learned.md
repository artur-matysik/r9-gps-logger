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

## 9. Warm Reboot into Clean Heap Architecture (`bootIntoSync`)
* **Problem:** Attempting to perform high-throughput Wi-Fi file uploads in-place while Bluetooth Classic (`BluetoothSerial`), 10Hz GPS UART buffers, and WebServer are actively running causes severe single-antenna RF coexistence contention, LwIP socket buffer starvation (`write(): fail on fd 48, errno: 11`), and SRAM fragmentation (`malloc(1460)` failing with `too less ram / code -8`).
* **Solution:** Use the warm reboot pattern (`bootIntoSync = true; ESP.restart()`). On reboot, `setup()` detects `bootIntoSync` and executes `syncAllLogs()` before Bluetooth Classic, GPS UART, or WebServer are initialized. This provides 250KB+ of completely clean, contiguous heap and gives Wi-Fi 100% unimpeded ownership of the 2.4 GHz radio. Once sync completes, the chip executes `ESP.restart()`, returning seamlessly to normal operation with full peripherals active.
