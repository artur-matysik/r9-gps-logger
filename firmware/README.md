# R9 GPS Logger — Main Unit Firmware (`firmware`)

Compact, headless main-unit firmware for the **Seeed Studio XIAO ESP32S3 Plus** and **u-blox NEO-8M GNSS** module. Designed to tuck under the motorcycle seat, pairing wirelessly over ESP-NOW with the handlebar **Pilot (`firmware_pilot`)** while keeping a local WS2812 RGB status LED and physical `START/STOP`, `SYNC`, and `BOOT` button controls.

---

## Hardware & Wiring (Seeed XIAO ESP32S3 Plus)

### Pinout Table

| Component | Pin | XIAO Pin | ESP32-S3 GPIO | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **MicroSD Card** | `CS` | **D7** | `GPIO44` | Hardware SPI Chip Select |
| **MicroSD Card** | `SCK` | **D8** | `GPIO7` | Hardware SPI Clock (40 MHz $\rightarrow$ 20 MHz $\rightarrow$ 4 MHz fallback) |
| **MicroSD Card** | `MISO` | **D9** | `GPIO8` | Hardware SPI MISO |
| **MicroSD Card** | `MOSI` | **D10** | `GPIO9` | Hardware SPI MOSI |
| **MicroSD Card** | `VCC / GND` | **3V3 / GND** | — | Use a **3.3V-native** microSD breakout |
| **NEO-8M GPS** | `TX` | **D4** | `GPIO5` | GPS TX $\rightarrow$ XIAO RX (`Serial1` RX) |
| **NEO-8M GPS** | `RX` | **D5** | `GPIO6` | GPS RX $\leftarrow$ XIAO TX (`Serial1` TX) |
| **NEO-8M GPS** | `VCC / GND` | **3V3 / GND** | — | 115200 baud, 10 Hz default |
| **WS2812 RGB LED** | `DIN` | **D0** | `GPIO1` | Local status LED (mirrored to Pilot over ESP-NOW) |
| **WS2812 RGB LED** | `VCC / GND` | **3V3 / GND** | — | Brightness `50/255` |
| **START/STOP Button** | `NO / COM` | **D1 / GND** | `GPIO2` | Momentary switch to `GND` (`INPUT_PULLUP`) |
| **SYNC Button** | `NO / COM` | **D2 / GND** | `GPIO3` | Momentary switch to `GND` (`INPUT_PULLUP`) |
| **3.7V LiPo Battery** | `BAT+ / BAT-` | **Back Pads** | — | Wire a mini slide switch in series with `BAT+` |
| **Onboard BOOT** | — | **BOOT** | `GPIO0` | Short press: Start/Stop · Long press (1.5s): Cycle Radio |

> **Note:** Snap the included external u.FL Wi-Fi/BLE antenna onto the XIAO ESP32S3 Plus for reliable Pilot ESP-NOW and Hotspot Sync range.

---

## Architecture Highlights
* **Headless Tail Unit:** Controlled wirelessly from the handlebar **Pilot (`firmware_pilot`)** over ESP-NOW, with local physical `START/STOP` (`D1`), `SYNC` (`D2`), and `BOOT` button fallbacks.
* **100% In-Place Hotspot Sync:** Runs Wi-Fi STA uploads directly in-place with zero reboots and full free SRAM, preserving GPS lock and mirroring syncing/outcome states back to the Pilot.
* **Radio Modes:** `RADIO_OFF` (Pilot ESP-NOW active) $\rightarrow$ `RADIO_AP` (Web UI at `http://192.168.4.1/`) $\rightarrow$ `RADIO_MOCK_ESP_NOW` (10 Hz telemetry mock) $\rightarrow$ `RADIO_OFF`.
* **Built-in USB + LiPo UPS:** Powered by motorcycle USB-C when plugged in (while trickle-charging the LiPo at ~100 mA) and seamlessly fails over to the LiPo battery when unplugged.

---

## Controls

### Pilot Remote (`firmware_pilot`, ESP-NOW Channel 1)
* **START/STOP Button:** Starts or stops 10 Hz NMEA logging to SD (flushed every 1 second for crash/power-loss resilience).
* **SYNC Button:** Triggers 100% in-place Wi-Fi Hotspot upload to the Android Relay (`http://<gatewayIP>:8000/api/sessions/upload-raw`), mirroring purple syncing state and final outcome blinks back to the Pilot.

### Physical Buttons (`D1`, `D2`, and Onboard `BOOT`)
* **START/STOP (`D1` / `GPIO2` to `GND`):** Toggle Start/Stop logging.
* **SYNC (`D2` / `GPIO3` to `GND`):** Trigger 100% in-place Wi-Fi Hotspot sync (refused if actively logging).
* **Onboard `BOOT` (`GPIO0`):** Short press (< 1.5s) toggles Start/Stop logging; long press ($\ge$ 1.5s) cycles Radio Mode (`OFF` $\rightarrow$ `AP` $\rightarrow$ `MOCK` $\rightarrow$ `OFF`).

### USB-C Serial Commands (115200 baud)
* `l` or `4`: Toggle Start/Stop logging
* `s` or `1`: Trigger Wi-Fi Sync
* `r` or `2`: Cycle Radio Mode (`OFF` / `AP` / `MOCK`)
* `3`: Cycle GPS Rate (`1 Hz` / `5 Hz` / `10 Hz`)
* `?` or `c`: Print system status & free heap

---

## Configuration & Building

1. Copy `src/config_example.h` to `src/config.h` and fill in your Hotspot SSID/password and Telegram credentials (`src/config.h` is gitignored).
2. Build & flash with PlatformIO:
   ```powershell
   cd firmware
   & "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" run
   & "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" run -t upload
   & "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" device monitor
   ```
