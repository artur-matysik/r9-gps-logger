#include <Arduino.h>
#include <WiFi.h>
#include <SPI.h>
#include <U8g2lib.h>
#include <Adafruit_NeoPixel.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <esp_idf_version.h>
#include <string.h>

#include "pilot_packet.h"

// XIAO ESP32-S3 Pin Assignments
#define RGB_LED_PIN        4   // D3  = GPIO4  (WS2812 8-LED strip DIN)
#define NUM_LEDS           8   // 8-LED WS2812 stick
#define BTN_SYNC_PIN       1   // D0  = GPIO1  (SYNC button -> wired to GND)
#define BTN_START_STOP_PIN 2   // D1  = GPIO2  (START/STOP button -> wired to GND)
#define OLED_SCK_PIN       7   // D8  = GPIO7  (Hardware SPI SCK  -> 2.42" SSD1309 SCL)
#define OLED_MOSI_PIN      9   // D10 = GPIO9  (Hardware SPI MOSI -> 2.42" SSD1309 SDA)
#define OLED_RES_PIN       5   // D4  = GPIO5  (Reset             -> 2.42" SSD1309 RES)
#define OLED_DC_PIN        6   // D5  = GPIO6  (Data/Command      -> 2.42" SSD1309 DC)
#define OLED_CS_PIN        8   // D9  = GPIO8  (Chip Select       -> 2.42" SSD1309 CS)

// 2.42" 128x64 SSD1309 OLED on Hardware 4-wire SPI (D8=SCK, D10=MOSI, D9=CS, D5=DC, D4=RES)
U8G2_SSD1309_128X64_NONAME0_F_4W_HW_SPI u8g2(U8G2_R0, /* cs=*/ OLED_CS_PIN, /* dc=*/ OLED_DC_PIN, /* reset=*/ OLED_RES_PIN);

// 8-LED WS2812 NeoPixel strip on D3 (GPIO4)
Adafruit_NeoPixel strip(NUM_LEDS, RGB_LED_PIN, NEO_GRB + NEO_KHZ800);

#define BTN_DEBOUNCE_MS    50
#define CMD_RETRIES        3   // Total transmissions per button press (deduped by Main Unit)
#define CMD_RETRY_GAP_MS   25

// Set to 0 to match the brightness sent by the main unit (default 50/255),
// or 1..255 to override brightness locally on the pilot.
#define PILOT_BRIGHTNESS_OVERRIDE 0

// Shared state between ESP-NOW RX callback and loop()
static portMUX_TYPE rxMux = portMUX_INITIALIZER_UNLOCKED;

static bool paired = false;
static bool peerRegistered = false;
static bool justPairedEvent = false;
static uint8_t pairedMainMac[6] = {0};

static bool ledDirty = false;
static uint8_t targetR = 0;
static uint8_t targetG = 0;
static uint8_t targetB = 0;
static uint8_t targetBrightness = 50;
static uint8_t latestFlags = 0;
static uint16_t latestSeq = 0;
static uint16_t latestSpeedKmhX10 = 0;
static unsigned long lastPacketTime = 0;
static uint32_t totalPacketsReceived = 0;
static bool syncInProgress = false;
static unsigned long syncStartTime = 0;

// OLED render cache (avoids unnecessary I2C redraws)
enum PilotOledMode : uint8_t {
  OLED_MODE_NONE = 0,
  OLED_MODE_SEARCHING,
  OLED_MODE_SYNCING,
  OLED_MODE_NO_FIX,
  OLED_MODE_SPEED
};
static PilotOledMode lastOledMode = OLED_MODE_NONE;
static int lastOledSpeedKmh = -1;
static bool lastOledLogging = false;

static void renderOled(PilotOledMode mode, int speedKmh, bool isLogging) {
  if (mode == lastOledMode && speedKmh == lastOledSpeedKmh && isLogging == lastOledLogging) {
    return;
  }
  lastOledMode = mode;
  lastOledSpeedKmh = speedKmh;
  lastOledLogging = isLogging;

  u8g2.clearBuffer();

  if (mode == OLED_MODE_SEARCHING) {
    u8g2.setFont(u8g2_font_helvB14_tr);
    u8g2.drawStr(18, 30, "NO LINK");
    u8g2.setFont(u8g2_font_helvR08_tr);
    u8g2.drawStr(24, 50, "Searching...");
  } else if (mode == OLED_MODE_SYNCING) {
    u8g2.setFont(u8g2_font_helvB14_tr);
    u8g2.drawStr(16, 38, "SYNCING");
  } else {
    // Top-left tiny status badge
    u8g2.setFont(u8g2_font_helvB08_tr);
    if (isLogging) {
      u8g2.drawStr(0, 9, "REC");
    } else if (mode == OLED_MODE_NO_FIX) {
      u8g2.drawStr(0, 9, "NO FIX");
    }

    // Giant speed number (or "---" when waiting for GPS fix)
    char speedBuf[8];
    if (mode == OLED_MODE_NO_FIX) {
      snprintf(speedBuf, sizeof(speedBuf), "---");
    } else {
      snprintf(speedBuf, sizeof(speedBuf), "%d", speedKmh);
    }

    u8g2.setFont(u8g2_font_logisoso42_tr);
    int16_t textWidth = u8g2.getStrWidth(speedBuf);
    // Reserve right margin for "km/h" label
    int16_t x = (94 - textWidth) / 2;
    if (x < 0) x = 0;
    u8g2.drawStr(x, 56, speedBuf);

    // "km/h" unit at bottom-right
    u8g2.setFont(u8g2_font_helvB08_tr);
    u8g2.drawStr(98, 56, "km/h");
  }

  u8g2.sendBuffer();
}

// Non-blocking button debounce state
struct PilotButton {
  uint8_t pin;
  PilotButtonId id;
  const char *label;
  int lastReading;
  int stableState;
  unsigned long lastDebounceTime;
};

static PilotButton btnSync      = { BTN_SYNC_PIN,       PILOT_BTN_SYNC,       "SYNC",       HIGH, HIGH, 0 };
static PilotButton btnStartStop = { BTN_START_STOP_PIN, PILOT_BTN_START_STOP, "START/STOP", HIGH, HIGH, 0 };

// Non-blocking command retransmit state (sends CMD_RETRIES copies spaced by CMD_RETRY_GAP_MS)
static uint16_t pilotCmdSeq = 1;
static PilotCommandPacket activeCmdPkt = {};
static uint8_t cmdRetriesLeft = 0;
static unsigned long lastCmdTxTime = 0;

static uint8_t scaleChannel(uint8_t value, uint8_t brightness) {
  return (uint8_t)(((uint16_t)value * (uint16_t)brightness) / 255U);
}

static void setStripColor(uint8_t r, uint8_t g, uint8_t b) {
  uint32_t c = strip.Color(r, g, b);
  for (int i = 0; i < NUM_LEDS; i++) {
    strip.setPixelColor(i, c);
  }
  strip.show();
}

static void applyRgb(uint8_t r, uint8_t g, uint8_t b, uint8_t brightness) {
  uint8_t effectiveBrightness = (PILOT_BRIGHTNESS_OVERRIDE > 0) ? PILOT_BRIGHTNESS_OVERRIDE : brightness;
  uint8_t sr = scaleChannel(r, effectiveBrightness);
  uint8_t sg = scaleChannel(g, effectiveBrightness);
  uint8_t sb = scaleChannel(b, effectiveBrightness);
  setStripColor(sr, sg, sb);
}

static void registerMainUnitPeer(const uint8_t *mac) {
  if (esp_now_is_peer_exist(mac)) {
    peerRegistered = true;
    return;
  }
  esp_now_peer_info_t peerInfo = {};
  memcpy(peerInfo.peer_addr, mac, 6);
  peerInfo.channel = PILOT_ESPNOW_CHANNEL;
  peerInfo.ifidx = WIFI_IF_STA;
  peerInfo.encrypt = false;
  if (esp_now_add_peer(&peerInfo) == ESP_OK) {
    peerRegistered = true;
    Serial.println("[PILOT] Main unit registered as ESP-NOW peer (bidirectional control active).");
  }
}

static bool pollButtonPressed(PilotButton &btn, unsigned long now) {
  int reading = digitalRead(btn.pin);
  if (reading != btn.lastReading) {
    btn.lastDebounceTime = now;
    btn.lastReading = reading;
  }
  if ((now - btn.lastDebounceTime) > BTN_DEBOUNCE_MS) {
    if (reading != btn.stableState) {
      btn.stableState = reading;
      if (btn.stableState == LOW) {
        return true; // Falling edge: button pressed
      }
    }
  }
  return false;
}

static void triggerRemoteButton(const PilotButton &btn, bool connected, const uint8_t *mainMac, unsigned long now) {
  if (!connected || !peerRegistered) {
    Serial.printf("[PILOT] %s pressed while disconnected (ignored).\n", btn.label);
    // Quick 2x dim red flash to indicate command could not be sent
    for (int i = 0; i < 2; i++) {
      setStripColor(40, 0, 0);
      delay(60);
      setStripColor(0, 0, 0);
      delay(60);
    }
    return;
  }

  activeCmdPkt.magic = PILOT_PACKET_MAGIC;
  activeCmdPkt.version = PILOT_PROTO_VERSION;
  activeCmdPkt.type = PILOT_PKT_BUTTON_CMD;
  activeCmdPkt.seq = pilotCmdSeq++;
  activeCmdPkt.button = (uint8_t)btn.id;
  activeCmdPkt.reserved = 0;

  esp_err_t res = esp_now_send(mainMac, (uint8_t *)&activeCmdPkt, sizeof(activeCmdPkt));
  cmdRetriesLeft = (CMD_RETRIES > 1) ? (CMD_RETRIES - 1) : 0;
  lastCmdTxTime = now;

  Serial.printf("[PILOT] Sent %s command (seq=%u, esp_now_send=%d)\n",
                btn.label, activeCmdPkt.seq, (int)res);
}

static void handleIncomingPacket(const uint8_t *srcMac, const uint8_t *data, int len) {
  if (len != (int)sizeof(PilotLedPacket)) {
    return; // Ignore other ESP-NOW traffic (e.g. CockpitTelemetryPacket)
  }

  const PilotLedPacket *pkt = (const PilotLedPacket *)data;
  if (pkt->magic != PILOT_PACKET_MAGIC ||
      pkt->version != PILOT_PROTO_VERSION ||
      pkt->type != PILOT_PKT_LED_SYNC) {
    return;
  }

  portENTER_CRITICAL_ISR(&rxMux);
  if (!paired) {
    memcpy(pairedMainMac, srcMac, 6);
    paired = true;
    peerRegistered = false;
    justPairedEvent = true;
  } else if (memcmp(pairedMainMac, srcMac, 6) != 0) {
    // Ignore packets from other devices while actively paired
    portEXIT_CRITICAL_ISR(&rxMux);
    return;
  }

  if (pkt->r != targetR || pkt->g != targetG || pkt->b != targetB || pkt->brightness != targetBrightness) {
    ledDirty = true;
  }
  targetR = pkt->r;
  targetG = pkt->g;
  targetB = pkt->b;
  targetBrightness = pkt->brightness;
  latestFlags = pkt->flags;
  latestSeq = pkt->seq;
  latestSpeedKmhX10 = pkt->speed_kmh_x10;
  unsigned long rxNow = millis();
  lastPacketTime = rxNow;
  if (pkt->flags & PILOT_FLAG_SYNCING) {
    syncInProgress = true;
    syncStartTime = rxNow;
  } else {
    syncInProgress = false;
  }
  totalPacketsReceived++;
  portEXIT_CRITICAL_ISR(&rxMux);
}

#if ESP_IDF_VERSION >= ESP_IDF_VERSION_VAL(5, 0, 0)
static void OnDataRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
  if (!info || !info->src_addr) return;
  handleIncomingPacket(info->src_addr, data, len);
}
#else
static void OnDataRecv(const uint8_t *mac_addr, const uint8_t *data, int len) {
  if (!mac_addr) return;
  handleIncomingPacket(mac_addr, data, len);
}
#endif

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, HIGH); // XIAO ESP32-S3 onboard LED is active-LOW (HIGH = OFF)

  // Initialize physical buttons immediately so pins never float
  pinMode(BTN_SYNC_PIN, INPUT_PULLUP);
  pinMode(BTN_START_STOP_PIN, INPUT_PULLUP);

  // Clear 8-LED WS2812 strip immediately on boot
  strip.begin();
  strip.clear();
  strip.show();

  // Initialize 2.42" SSD1309 OLED on Hardware SPI (D8=SCK, D10=MOSI, D9=CS, D5=DC, D4=RES)
  SPI.begin(OLED_SCK_PIN, -1, OLED_MOSI_PIN, OLED_CS_PIN);
  u8g2.begin();
  renderOled(OLED_MODE_SEARCHING, -1, false);

  // Non-blocking USB CDC Serial so battery operation without USB never stalls
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);

  // Initialize Wi-Fi STA + ESP-NOW on the shared Pilot channel
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false); // Disable modem sleep for zero-latency LED mirroring
  WiFi.setTxPower(WIFI_POWER_8_5dBm);
  WiFi.disconnect();
  delay(20);

  esp_wifi_set_promiscuous(true);
  esp_wifi_set_channel(PILOT_ESPNOW_CHANNEL, WIFI_SECOND_CHAN_NONE);
  esp_wifi_set_promiscuous(false);

  if (esp_now_init() == ESP_OK) {
    esp_now_register_recv_cb(OnDataRecv);
    Serial.println("\n==========================================");
    Serial.println("  R9 PILOT - 8-LED Strip + Buttons + 2.42\" SPI OLED");
    Serial.printf("  Pilot MAC : %s\n", WiFi.macAddress().c_str());
    Serial.printf("  Channel   : %d | RGB Strip (%d LEDs): GPIO%d (D3)\n", PILOT_ESPNOW_CHANNEL, NUM_LEDS, RGB_LED_PIN);
    Serial.printf("  Buttons   : SYNC=GPIO%d (D0), START/STOP=GPIO%d (D1)\n", BTN_SYNC_PIN, BTN_START_STOP_PIN);
    Serial.printf("  OLED SPI  : SCK=GPIO%d (D8), MOSI=GPIO%d (D10), CS=GPIO%d (D9), DC=GPIO%d (D5), RES=GPIO%d (D4)\n",
                  OLED_SCK_PIN, OLED_MOSI_PIN, OLED_CS_PIN, OLED_DC_PIN, OLED_RES_PIN);
    Serial.println("  Waiting for Main Unit...");
    Serial.println("==========================================");
  } else {
    Serial.println("[PILOT] ERROR: ESP-NOW initialization failed!");
  }
}

void loop() {
  unsigned long now = millis();

  // Snapshot shared RX state atomically
  bool isPairedSnap = false;
  bool justPairedSnap = false;
  bool dirtySnap = false;
  bool peerRegSnap = false;
  uint8_t macSnap[6] = {0};
  uint8_t rSnap = 0, gSnap = 0, bSnap = 0, brSnap = 50, flagsSnap = 0;
  uint16_t seqSnap = 0;
  uint16_t speedX10Snap = 0;
  unsigned long lastRxSnap = 0;
  bool syncSnap = false;
  unsigned long syncStartSnap = 0;

  portENTER_CRITICAL(&rxMux);
  isPairedSnap = paired;
  justPairedSnap = justPairedEvent;
  justPairedEvent = false;
  dirtySnap = ledDirty;
  ledDirty = false;
  peerRegSnap = peerRegistered;
  memcpy(macSnap, pairedMainMac, 6);
  rSnap = targetR;
  gSnap = targetG;
  bSnap = targetB;
  brSnap = targetBrightness;
  flagsSnap = latestFlags;
  seqSnap = latestSeq;
  speedX10Snap = latestSpeedKmhX10;
  lastRxSnap = lastPacketTime;
  syncSnap = syncInProgress;
  syncStartSnap = syncStartTime;
  portEXIT_CRITICAL(&rxMux);

  static bool wasConnected = false;

  // Check if we have an active link to the Main Unit
  bool connected = isPairedSnap && (lastRxSnap > 0) && ((now - lastRxSnap) <= PILOT_LINK_TIMEOUT_MS);

  // Handle newly paired / reconnected transition BEFORE polling buttons so peerRegistered is ready
  if (connected && (justPairedSnap || !wasConnected)) {
    wasConnected = true;
    dirtySnap = true; // Force immediate hardware LED sync
    digitalWrite(LED_BUILTIN, LOW); // Onboard LED ON = linked
    Serial.printf("[PILOT] Paired with Main Unit %02X:%02X:%02X:%02X:%02X:%02X\n",
                  macSnap[0], macSnap[1], macSnap[2], macSnap[3], macSnap[4], macSnap[5]);
    if (!peerRegSnap) {
      registerMainUnitPeer(macSnap);
    }
  }

  // Poll physical buttons (START/STOP on D1, SYNC on D0)
  if (pollButtonPressed(btnStartStop, now)) {
    triggerRemoteButton(btnStartStop, connected, macSnap, now);
  }
  if (pollButtonPressed(btnSync, now)) {
    triggerRemoteButton(btnSync, connected, macSnap, now);
  }

  // Process non-blocking redundant command retransmissions
  if (cmdRetriesLeft > 0) {
    if (!connected || !peerRegistered) {
      cmdRetriesLeft = 0;
    } else if ((now - lastCmdTxTime) >= CMD_RETRY_GAP_MS) {
      esp_now_send(macSnap, (uint8_t *)&activeCmdPkt, sizeof(activeCmdPkt));
      cmdRetriesLeft--;
      lastCmdTxTime = now;
    }
  }

  if (!connected) {
    bool waitingOnSync = syncSnap && ((now - syncStartSnap) <= PILOT_SYNC_TIMEOUT_MS);

    if (waitingOnSync) {
      // Main Unit is temporarily off-channel on the phone Hotspot for SYNC.
      // Keep pairing intact and show a purple pulsing "Syncing..." animation until it returns.
      renderOled(OLED_MODE_SYNCING, -1, false);
      static bool syncPulseOn = false;
      bool wantOn = (now % 600) < 300;
      if (wantOn != syncPulseOn) {
        syncPulseOn = wantOn;
        applyRgb(syncPulseOn ? 255 : 0, 0, syncPulseOn ? 255 : 0, brSnap);
      }
      delay(10);
      return;
    }

    if (wasConnected || syncSnap) {
      wasConnected = false;
      cmdRetriesLeft = 0;
      portENTER_CRITICAL(&rxMux);
      paired = false;
      peerRegistered = false;
      syncInProgress = false;
      portEXIT_CRITICAL(&rxMux);
      digitalWrite(LED_BUILTIN, HIGH); // Onboard LED OFF
      Serial.println("[PILOT] Link lost (timeout). Searching for Main Unit...");
    }

    renderOled(OLED_MODE_SEARCHING, -1, false);

    // Searching indicator: gentle soft blue pulse (200ms ON / 1300ms OFF)
    static bool searchLedOn = false;
    bool wantOn = (now % 1500) < 200;
    if (wantOn != searchLedOn) {
      searchLedOn = wantOn;
      setStripColor(0, 0, searchLedOn ? 24 : 0);
    }

    delay(10);
    return;
  }

  // Update RGB LED immediately whenever the mirrored color changes
  if (dirtySnap) {
    applyRgb(rSnap, gSnap, bSnap, brSnap);
    Serial.printf("[PILOT] LED Sync #%u -> RGB(%3u, %3u, %3u) br=%u flags=0x%02X spd=%u.%u km/h\n",
                  seqSnap, rSnap, gSnap, bSnap, brSnap, flagsSnap,
                  speedX10Snap / 10, speedX10Snap % 10);
  }

  // Update 1.3" OLED with current speed in big letters (only redraws on change)
  bool gpsValid = (flagsSnap & PILOT_FLAG_GPS_VALID) != 0;
  bool isLoggingNow = (flagsSnap & PILOT_FLAG_LOGGING) != 0;
  if (flagsSnap & PILOT_FLAG_SYNCING) {
    renderOled(OLED_MODE_SYNCING, -1, false);
  } else if (gpsValid) {
    int roundedKmh = (int)((speedX10Snap + 5) / 10);
    renderOled(OLED_MODE_SPEED, roundedKmh, isLoggingNow);
  } else {
    renderOled(OLED_MODE_NO_FIX, -1, isLoggingNow);
  }

  delay(2);
}
