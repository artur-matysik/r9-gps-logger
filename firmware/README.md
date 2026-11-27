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
| **SD Card SCK** | **GPIO 18** | SPI Clock (Configured for 40MHz SPI) |
| **BOOT Button** | **GPIO 0** | Hardcoded to Toggle Logging (Start / Stop) |
| **Button 1 (SYNC)** | **GPIO 14** | Initiates Sync upload sequence (In-place if BT off; warm reboot if BT active) |
| **Button 2 (RADIO)** | **GPIO 27** | Cycles Radio Mode: OFF $\rightarrow$ AP $\rightarrow$ MOCK $\rightarrow$ BT $\rightarrow$ OFF |
| **Button 3 (RATE)** | **GPIO 33** | Cycles GPS rate (1Hz $\rightarrow$ 5Hz $\rightarrow$ 10Hz) |
| **Button 4 (LOG)** | **GPIO 32** | External Toggle Logging button |

---

## Status LED Feedback (WS2812)

* **Solid Blue:** Booting and initializing peripherals.
* **Blinking Yellow:** GPS active, waiting for satellite fix.
* **Solid Green:** GPS has a valid 2D/3D fix.
* **Blinking Red:** Actively writing a session to the SD card.
* **Solid Purple/Pink:** Connected to Wi-Fi Hotspot, uploading logs.
* **2x Cyan Blinks:** Switched to Wi-Fi AP Mode (`Radio: AP (Web)`).
* **2x White Blinks:** Switched to ESP-NOW Cockpit Telemetry (`Radio: MOCK SEND`).
* **2x Blue Blinks:** Switched to Bluetooth Classic (`Radio: BT (Chrono)`).
* **2x Yellow/Orange Blinks:** Radios turned OFF (`Radio: OFF`).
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
  "telegram": {
    "send_log": true,
    "send_message": true,
    "send_if_empty": false
  },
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

## Wireless Operation & Radio Modes
By default, all radios (Wi-Fi and Bluetooth) are **OFF on boot** to ensure 0% RF interference, peak battery life, and maximal GPS precision.

Press **Button 2 (GPIO 27)** to cycle through the available radio modes:
1. **`Radio: AP (Web)`** (2x Cyan Blinks): Starts the Wi-Fi Access Point (`R9-GPS-Logger`, open). Navigate to `http://192.168.4.1/` to browse logs, change settings, or live monitor telemetry.
2. **`Radio: BT (Chrono)`** (2x Blue Blinks): Starts Bluetooth Classic SPP (`R9-GPS-Logger`). Pair in Android and select external GPS in RaceChrono.
3. **`Radio: AP + BT`** (2x Magenta Blinks): Both Web UI Access Point and Bluetooth Classic active concurrently.
4. **`Radio: MOCK SEND`** (2x White Blinks): Transmits low-latency ESP-NOW telemetry packets to the cockpit receiver, modulating speed delta between -10 km/h and +5 km/h.
5. **`Radio: OFF`** (2x Yellow Blinks): Turns all radios OFF.

### Cloud Sync Behavior (Button 1)
* **If Bluetooth was NEVER turned on:** Pressing Button 1 performs **100% in-place Wi-Fi sync** without rebooting. It uploads all unsynced sessions to the Android Relay, updates the display, and keeps running seamlessly.
* **If Bluetooth was activated:** Pressing Button 1 automatically triggers a clean warm reboot into sync mode (`bootIntoSync` in RTC memory), ensuring 100% of the 2.4 GHz radio airtime is dedicated to the high-speed upload before rebooting back to normal mode.
