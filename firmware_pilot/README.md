# R9 Pilot Firmware (`firmware_pilot`)

Handlebar remote controller ("Pilot") firmware for the **Seeed Studio XIAO ESP32-S3**, paired wirelessly via bidirectional **ESP-NOW** with the main R9 GPS Logger unit mounted under the seat.

## Hardware Wiring
* **Board:** Seeed Studio XIAO ESP32-S3
* **WS2812 8-LED Strip:** `DIN` $\rightarrow$ **`D3` (`GPIO4`)**, `VCC` $\rightarrow$ `5V` (USB-C) or `3V3` (LiPo), `GND` $\rightarrow$ `GND`
* **SYNC Button:** Connected between **`D0` (`GPIO1`)** and **`GND`** (internal `INPUT_PULLUP`)
* **START / STOP Button:** Connected between **`D1` (`GPIO2`)** and **`GND`** (internal `INPUT_PULLUP`)
* **2.42" 128×64 OLED (SSD1309 Hardware 4-Wire SPI):**
  * `VCC` $\rightarrow$ **`3V3`**
  * `GND` $\rightarrow$ **`GND`**
  * `SCL` / `SCK` $\rightarrow$ **`D8` (`GPIO7`)**
  * `SDA` / `MOSI` $\rightarrow$ **`D10` (`GPIO9`)**
  * `CS` $\rightarrow$ **`D9` (`GPIO8`)**
  * `DC` $\rightarrow$ **`D5` (`GPIO6`)**
  * `RES` $\rightarrow$ **`D4` (`GPIO5`)**
* **Onboard LED (`LED_BUILTIN`):** Solid ON when linked to the main unit, OFF when searching.

## Features
### Milestone 1: LED Synchronization
* Listens on ESP-NOW channel `1` (`PILOT_ESPNOW_CHANNEL`, matching `ESPNOW_WIFI_CHANNEL` on the main unit).
* Automatically pairs with the main unit's MAC address on the first valid `PilotLedPacket` (`0x5250`) and registers the main unit as a unicast ESP-NOW peer.
* Mirrors the main unit's WS2812 NeoPixel color and brightness in real time (all standby states, recording heartbeats, error pulses, and confirmation blinks).
* **Hotspot Sync Handoff:** When `SYNC` begins and the main unit switches to your phone's Hotspot channel, the Pilot displays a **purple pulsing animation** (`300ms ON / 300ms OFF`) instead of timing out, then mirrors the main unit's final result blinks (3× Green = Sync OK, 2× Cyan = No new files, 4× Yellow = Wi-Fi failed, 3× Red↔Purple = Error) as soon as ESP-NOW resumes on Channel 1.
* **Searching / Link Lost (>3s without packets outside of sync):** Displays a gentle slow blue pulse (`200ms ON / 1300ms OFF`) on the LED strip and automatically re-pairs when the main unit returns in range.

### Milestone 2: Remote Control (`START/STOP` & `SYNC`)
* **`D1` (`GPIO2`) — START / STOP:** Toggles SD card logging on the main unit.
* **`D0` (`GPIO1`) — SYNC:** Triggers Hotspot log sync on the main unit (refused with 3x Red↔Yellow blinks if currently logging).
* **RF Resilience:** Each button press sends 3 unicast `PilotCommandPacket` frames spaced 25ms apart with the same sequence number; the main unit executes immediately on the first received copy and deduplicates retries.
* Pressing a button while disconnected flashes dim red twice on the LED strip so you know the command was not sent.

### Milestone 3: Live Speed Display (2.42" SPI OLED)
* Receives live GPS speed at 5 Hz inside `PilotLedPacket` (`speed_kmh_x10`).
* Displays current speed in large 42 px digits (`km/h`) with a `REC` badge while logging, `---` / `NO FIX` while waiting for GPS lock, `SYNCING` during Hotspot upload, and `NO LINK` when searching.

## Build & Flash (PlatformIO)
From `firmware_pilot/`:
```powershell
& "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" run
& "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" run --target upload
& "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" device monitor -b 115200
```
