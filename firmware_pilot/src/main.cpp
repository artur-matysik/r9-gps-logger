#include <Arduino.h>

// XIAO ESP32-S3: D10 = GPIO9
#define RGB_LED_PIN 9

void setLed(const char* name, uint8_t r, uint8_t g, uint8_t b) {
    Serial.printf("LED -> %-6s (R=%3u, G=%3u, B=%3u)\n", name, r, g, b);
    rgbLedWrite(RGB_LED_PIN, r, g, b);
}

void setup() {
    pinMode(LED_BUILTIN, OUTPUT);
    digitalWrite(LED_BUILTIN, LOW); // Onboard LED ON

    Serial.begin(115200);
    unsigned long start = millis();
    while (!Serial && millis() - start < 3000) {
        delay(10);
    }

    Serial.println("\n==========================================");
    Serial.println("  WS2812 RGB LED TEST ON D10 (GPIO9)");
    Serial.println("==========================================");
    rgbLedWrite(RGB_LED_PIN, 0, 0, 0);
}

void loop() {
    setLed("RED",   64,  0,  0); delay(1200);
    setLed("GREEN",  0, 64,  0); delay(1200);
    setLed("BLUE",   0,  0, 64); delay(1200);
    setLed("WHITE", 48, 48, 48); delay(1200);
    setLed("OFF",    0,  0,  0); delay(800);
}
