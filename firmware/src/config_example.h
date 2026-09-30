#pragma once

// ==========================================
// User Configuration Template
// 
// INSTRUCTIONS:
// 1. Copy this file to "src/config.h".
// 2. Replace the placeholder values with your real credentials.
// 3. IMPORTANT: "config.h" is gitignored. NEVER commit real credentials to Git!
// ==========================================

// Welcome / Splash Screen duration in milliseconds (set to 0 to omit completely)
#define SPLASH_DURATION_MS 2000

// Your mobile hotspot credentials
#define HOTSPOT_SSID "<YOUR_HOTSPOT_SSID>"
#define HOTSPOT_PASSWORD "<YOUR_HOTSPOT_PASSWORD>"

// Telegram Bot credentials
// Talk to @BotFather on Telegram to create a bot and get a token
#define TELEGRAM_BOT_TOKEN "<YOUR_TELEGRAM_BOT_TOKEN>"

// Talk to @userinfobot on Telegram to get your Chat ID
#define TELEGRAM_CHAT_ID "<YOUR_TELEGRAM_CHAT_ID>"

// Telegram Notification Settings
#define TELEGRAM_SEND_MESSAGE   true  // Turn on/off Telegram notifications
#define TELEGRAM_SEND_IF_EMPTY false  // Send message if there was no new files to sync

// Physical Button Pin Mappings
#define BUTTON_1_PIN 14 // Button 1
#define BUTTON_2_PIN 27 // Button 2
#define BUTTON_3_PIN 33 // Button 3
#define BUTTON_4_PIN 32 // Button 4

// Default Button Function Assignments (1, 2, 3, 4 or -1 to disable)
#define DEFAULT_BTN_START_STOP 4 // Button 4 (GPIO 32)
#define DEFAULT_BTN_RATE       3 // Button 3 (GPIO 33)
#define DEFAULT_BTN_SYNC       1 // Button 1 (GPIO 14)
#define DEFAULT_BTN_WIFI       2 // Button 2 (GPIO 27) -> Toggles Wi-Fi AP On/Off
