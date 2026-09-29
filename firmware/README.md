# R9 GPS Logger — ESP32 Firmware

Firmware for the R9 GPS Logger built on the ESP32-WROOM-32E and u-blox NEO-8M GNSS module. The logger writes high-frequency NMEA track data to an external Micro SD Card, streams telemetry over Classic Bluetooth to RaceChrono, hosts a local Wi-Fi Web Dashboard, and features an OLED status display.

---

## Hardware & Wiring

### Pinout Table

| Component | ESP32 Pin | Notes |
| :--- | :--- | :--- |
| **GPS Module TX** | **GPIO 25 (RX2)** | Serial GPS data from NEO-8M to ESP32 |
| **GPS Module RX** | **GPIO 26 (TX2)** | Configuration commands from ESP32 to NEO-8M |
| **GPS VCC / GND** | **3V3 or 5V / GND** | Ensure common ground |
| **WS2812 NeoPixel** | **GPIO 16** | Status RGB indicator LED |
| **OLED SDA** | **GPIO 21** | 1.3" SH1106 I2C Data line (Software I2C) |
| **OLED SCL** | **GPIO 22** | 1.3" SH1106 I2C Clock line (Software I2C) |
| **SD Card CS** | **GPIO 5** | SPI Chip Select |
| **SD Card MOSI** | **GPIO 23** | SPI Master Out Slave In |
| **SD Card MISO** | **GPIO 19** | SPI Master In Slave Out |
| **SD Card SCK** | **GPIO 18** | SPI Clock (Configured for 20MHz SPI) |
| **BOOT Button** | **GPIO 0** | Hardcoded to Toggle Logging (Start / Stop) |
| **Button 1 (SYNC)** | **GPIO 14** | Initiates Sync upload sequence |
| **Button 2 (WIFI)** | **GPIO 27** | Toggles Wi-Fi Access Point (Web UI) On / Off |
| **Button 3 (RATE)** | **GPIO 33** | Cycles GPS rate (1Hz $\rightarrow$ 5Hz $\rightarrow$ 10Hz) |
| **Button 4 (LOG)** | **GPIO 32** | External Toggle Logging button |

---

## Status LED Feedback (WS2812)

* **Solid Blue:** Booting and initializing peripherals.
* **Blinking Yellow:** GPS active, waiting for satellite fix.
* **Solid Green:** GPS has a valid 2D/3D fix.
* **Blinking Red:** Actively writing a session to the SD card.
* **Solid Purple/Pink:** Connected to Wi-Fi Hotspot, uploading logs.
* **2x Cyan Blinks:** Wi-Fi AP turned ON.
* **2x Yellow/Orange Blinks:** Wi-Fi AP turned OFF.
* **3x Green Blinks:** File upload succeeded.
* **3x Red Blinks:** File upload failed.
* **3x Yellow Blinks:** Could not connect to Wi-Fi Hotspot.

---

## Configuration

### 1. Compile-Time Configuration & Pin Mappings (`src/config.h`)
Private credentials, button pin mappings, and default button function assignments are defined in `src/config.h`:
1. Copy `src/config_example.h` to `src/config.h`:
   ```bash
   cp src/config_example.h src/config.h
   ```
2. Fill in your Hotspot SSID, password, Telegram credentials, and customize button pins / assignments if desired (`DEFAULT_BTN_WIFI 2`, `DEFAULT_BTN_SYNC 1`, etc.).
3. Note: `src/config.h` is gitignored. Never commit real credentials!

### 2. Runtime Settings (`config.json`)
The firmware also reads optional runtime preferences from `/config.json` on the root of the Micro SD card (which will override compile-time defaults if present):
```json
{
  "bluetooth": { "stream": true },
  "logging": { "frequency_hz": 10, "timezone_offset": 8.0 },
  "telegram": { "send_log": true },
  "buttons": { "start_stop": 4, "rate": 3, "sync": 1, "wifi": 2 }
}
```
*A master template is provided in the repository root: `config_example.json`.*

---

## Building & Flashing

The firmware is built using [PlatformIO](https://platformio.org/).

### Prerequisites
* PlatformIO Core (CLI) or PlatformIO IDE extension in VS Code.

### Commands
```bash
cd firmware

# Compile firmware
pio run

# Flash to ESP32 over USB
pio run -t upload

# Open Serial Monitor (115200 baud)
pio device monitor
```

---

## Connecting to the Logger

* **Access Point Web UI:**
  1. Press **Button 2 (GPIO 27)** to turn ON the Wi-Fi Access Point (the OLED status line will show `WiFi: AP Mode`).
  2. Connect your phone or laptop to the Wi-Fi network: **`R9-GPS-Logger`** (Open, No Password).
  3. Open your browser and navigate to: **`http://192.168.4.1/`**
  4. Start/stop logging, change GPS frequency, browse recorded files, or download logs directly.
  5. Press **Button 2** again when done to turn the AP OFF and conserve battery.
* **Bluetooth Telemetry (RaceChrono):**
  1. Pair your Android phone with Bluetooth device **`R9-GPS-Logger`**.
  2. In RaceChrono, add an external GPS receiver and select Bluetooth SPP `R9-GPS-Logger`.
