# R9 Cockpit Receiver — Firmware (Seeed Studio XIAO ESP32-S3)

Dedicated cockpit telemetry receiver and visual delta-speed pace indicator for the R9 GPS Logger ecosystem. Powered by a 3.7V LiPo battery, the unit receives low-latency (~2ms) telemetry broadcast frames directly from the tail GPS logger via **ESP-NOW** and displays real-time delta speed on an ultra-bright WS2812 NeoPixel module.

---

## Hardware Components

1. **Microcontroller:** [Seeed Studio XIAO ESP32-S3](https://www.seeedstudio.com/XIAO-ESP32S3-p-5627.html) (240MHz dual-core, onboard LiPo charging IC and battery pads).
2. **Indicator:** [Kuriosity NeoPixel WS2812 LED Module](https://kuriosity.sg/products/neopixel-led-module-ws2812?variant=49595113013561) (Variant: 1 LED Pin Header).
3. **Power:** 3.7V Lithium Polymer (LiPo) battery (snip/solder directly to bottom battery pads).

---

## Wiring & Hardware Connection Scheme

```
      WS2812 Module (6-pin)              SEEED STUDIO XIAO ESP32-S3
     +---------------------+             +-----------------------+
     |                     |             |      [ USB-C ]        |
     | [INPUT SIDE]        |             |                       |
     |   V (VCC) ----------+-------------+-> 3V3 (or 5V)         |
     |   G (GND) ----------+-------------+-> GND                 |
     |   I (Data In) ------+-------------+-> D10 (GPIO 9 Data)   |
     |                     |             |   (or D1 / GPIO 2)    |
     | [OUTPUT SIDE]       |             |                       |
     |   G (GND)           |             | D0 (GPIO 1)      5V   |
     |   V (VCC)           |             | D1 (GPIO 2)     GND   |
     |   O (Data Out)      |             | D2 (GPIO 3)     D10   |
     |   (Leave Disconnected)            | D3 (GPIO 4)      D9   |
     +---------------------+             +-----------------------+
                                           UNDERSIDE PADS (LiPo):
                                           [ BAT+ ] <--- 3.7V LiPo (+) Red
                                           [ BAT- ] <--- 3.7V LiPo (-) Black
```

### Pin Connection Table

Your module has **Input** and **Output** sides:
* **`G V I` = Input side (Connect this to your XIAO ESP32-S3)**
* **`G V O` = Output side (Daisy-chain to next LED; leave completely disconnected)**

| Pin Label on Module | Function | Connect to XIAO ESP32-S3 | Notes |
| :---: | :---: | :---: | :--- |
| **`V`** (Input side) | Voltage / VCC | **`3V3`** (or **`5V`**) | 3.3V or 5V power rail. |
| **`G`** (Input side) | Ground | **`GND`** | Common ground reference. |
| **`I`** (Input side) | Data **In** | **`D10` (GPIO 9)** | High-speed single-wire NeoPixel signal (default). |
| **`G`** (Output side) | Ground Pass-through | *None* | Leave unconnected. |
| **`V`** (Output side) | VCC Pass-through | *None* | Leave unconnected. |
| **`O`** (Output side) | Data **Out** | *None* | Only used when chaining another LED. Leave unconnected. |

> [!TIP]
> **Why D10 is great for wiring:** On the right-hand pin header of the XIAO ESP32-S3, **`5V`**, **`GND`**, and **`D10`** are all directly adjacent to each other. This allows plugging a 3-pin connector or header ribbon directly without routing jumper wires across opposite sides of the board.

### Battery Connection:
* Solder the **Red (+) lead** of your 3.7V LiPo battery to the **`BAT+` pad** located on the underside of the XIAO ESP32-S3 board.
* Solder the **Black (-) lead** of the LiPo battery to the **`BAT-` pad**.
* Plug any standard USB-C cable into the XIAO board to automatically recharge the battery at up to 500mA.

---

## Pace & Delta Speed Visual Indicator Logic

The receiver maps the real-time speed difference ($\Delta = \text{Current Speed} - \text{Reference Speed}$) into **both a continuous color gradient and variable flashing cadence** to maximize peripheral visibility while riding on track:

```
  TOO SLOW                     ON PACE                      FASTER
 (<= -10 km/h)                (0 km/h)                   (>= +5 km/h)
   [ RED ] -------------> [ ORANGE / AMBER ] -------------> [ GREEN ]
 (255, 0, 0)                (255, 120, 0)                 (0, 255, 0)

  FLASHING:                    FLASHING:                    FLASHING:
  Slow (2.0 Hz)               Rapid (6.0 Hz)               Solid ON (Continuous)
  50% Duty Cycle              73% Duty Cycle               100% Steady Light
```

### Visual Feedback Breakdown:
* **Slow Red Pulse (2.0 Hz, 50% duty):** $\le -10\text{ km/h}$. Highly noticeable, slow blinking red light alerting you that you are off pace.
* **Accelerating Orange Pulse (2.0 Hz $\to$ 6.0 Hz):** $-10\text{ km/h} \to 0\text{ km/h}$. The flashing cadence quickens as you gain speed and close in on reference pace.
* **Rapid Amber Strobe (6.0 Hz $\to$ 8.0 Hz):** $0\text{ km/h} \to +5\text{ km/h}$. High-frequency shimmer with expanding duty cycle signaling you are on pace.
* **Continuous Solid GREEN (100% Steady ON, Zero Flicker):** $\ge +4.5\text{ km/h} \to +5.0\text{ km/h}$. Flashing locks into a calm, steady green light rewarding the rider for beating reference speed.

### Power-Saving Timeout:
If no telemetry packet is received for more than **3 seconds** (`PACKET_TIMEOUT_MS`), the receiver turns OFF the NeoPixel completely to save battery while parked in the pit lane or paddock. The LED instantly wakes up as soon as packets resume.

---

## Configuration (`src/config.h`)

Settings can be customized in `src/config.h`:
* `ESPNOW_WIFI_CHANNEL`: 2.4GHz Wi-Fi channel (must match the main logger, default: `1`).
* `LED_PIN`: GPIO pin connected to NeoPixel data line (default: `2` / `D1`).
* `NUM_LEDS`: Number of LEDs (default: `1`; set to `8` if upgrading to an 8-LED stick).
* `LED_BRIGHTNESS`: Global brightness (0–255, default: `100`).
* `DELTA_TOO_SLOW_KMH` / `DELTA_FASTER_KMH`: Delta bounds for the color gradient (default: `-10.0f` / `+5.0f`).
* `FLASHING_ENABLED`: Turn variable flashing on/off (default: `true`).
* `FLASH_FREQ_MIN_HZ` / `FLASH_FREQ_MAX_HZ`: Flashing range in Hz (default: `2.0f` to `8.0f`).
* `FLASH_SOLID_AT_FASTER`: Lock to continuous steady light when beating reference (default: `true`).

---

## Building & Flashing

```bash
cd firmware_receiver

# Build firmware
pio run

# Flash to XIAO ESP32-S3 over USB-C
pio run -t upload

# Open Serial Monitor (115200 baud)
pio device monitor
```
