# R9 Pilot Firmware (`firmware_pilot`)

Handlebar remote controller ("Pilot") firmware for the **Seeed Studio XIAO ESP32-S3**, paired wirelessly via bidirectional **ESP-NOW** with the main R9 GPS Logger unit mounted under the seat.

## Hardware Wiring
* **Board:** Seeed Studio XIAO ESP32-S3
* **RGB LED Panel (WS2812):** Data pin connected to **`D10` (`GPIO9`)**
* **SYNC Button:** Connected between **`D0` (`GPIO1`)** and **`GND`** (internal `INPUT_PULLUP`)
* **START / STOP Button:** Connected between **`D1` (`GPIO2`)** and **`GND`** (internal `INPUT_PULLUP`)
* **1.3" 128×64 OLED (SH1106 I2C):**
  * `VCC` $\rightarrow$ **`3V3`**
  * `GND` $\rightarrow$ **`GND`**
  * `SDA` $\rightarrow$ **`D4` (`GPIO5`)**
  * `SCL` $\rightarrow$ **`D5` (`GPIO6`)**
* **Onboard LED (`LED_BUILTIN`):** Solid ON when linked to the main unit, OFF when searching.

## Features
### Milestone 1: LED Synchronization
* Listens on ESP-NOW channel `1` (`PILOT_ESPNOW_CHANNEL`, matching `ESPNOW_WIFI_CHANNEL` on the main unit).
* Automatically pairs with the main unit's MAC address on the first valid `PilotLedPacket` (`0x5250`) and registers the main unit as a unicast ESP-NOW peer.
* Mirrors the main unit's WS2812 NeoPixel color and brightness in real time (all standby states, recording heartbeats, error pulses, and confirmation blinks).
* **Hotspot Sync Handoff:** When `SYNC` begins and the main unit switches to your phone's Hotspot channel, the Pilot displays a **purple pulsing animation** (`300ms ON / 300ms OFF`) instead of timing out, then mirrors the main unit's final result blinks (3× Green = Sync OK, 2× Cyan = No new files, 4× Yellow = Wi-Fi failed, 3× Red↔Purple = Error) as soon as ESP-NOW resumes on Channel 1.
* **Searching / Link Lost (>3s without packets outside of sync):** Displays a gentle slow blue pulse (`200ms ON / 1300ms OFF`) on `D10` and automatically re-pairs when the main unit returns in range.

### Milestone 2: Remote Control (`START/STOP` & `SYNC`)
* **`D1` (`GPIO2`) — START / STOP:** Toggles SD card logging on the main unit (equivalent to Button 4 / BOOT on the main logger).
* **`D0` (`GPIO1`) — SYNC:** Triggers Hotspot log sync on the main unit (equivalent to Button 1 on the main logger; refused with 3x Red↔Yellow blinks if currently logging).
* **RF Resilience:** Each button press sends 3 unicast `PilotCommandPacket` frames spaced 25ms apart with the same sequence number; the main unit executes immediately on the first received copy and deduplicates retries.
* Pressing a button while disconnected flashes dim red twice on `D10` so you know the command was not sent.

### Milestone 3: Live Speed Display (1.3" OLED)
* Receives live GPS speed at 5 Hz inside `PilotLedPacket` (`speed_kmh_x10`).
* Displays current speed in large 42 px digits (`km/h`) with a `REC` badge while logging, `---` / `NO FIX` while waiting for GPS lock, `SYNCING` during Hotspot upload, and `NO LINK` when searching.

## Build & Flash (PlatformIO)
From `firmware_pilot/`:
```powershell
& "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" run
& "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" run --target upload
& "$env:USERPROFILE\.platformio\penv\Scripts\pio.exe" device monitor -b 115200
```
