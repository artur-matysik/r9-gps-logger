import gzip
import os

script_dir = os.path.dirname(os.path.abspath(__file__))
raw_html_path = os.path.join(script_dir, "src", "web_ui_raw.html")
header_path = os.path.join(script_dir, "src", "web_ui.h")

if not os.path.isfile(raw_html_path):
    print(f"Error: {raw_html_path} does not exist.")
    exit(1)

with open(raw_html_path, "r", encoding="utf-8") as f:
    html_content = f.read().encode("utf-8")

compressed = gzip.compress(html_content)
hex_array = ", ".join([f"0x{b:02x}" for b in compressed])

new_header = f"""#ifndef WEB_UI_H
#define WEB_UI_H

#include <Arduino.h>

const uint8_t INDEX_HTML_GZ[] PROGMEM = {{
    {hex_array}
}};

#endif
"""

with open(header_path, "w", encoding="utf-8") as f:
    f.write(new_header)

print(f"Original size: {len(html_content)} bytes, Gzipped size: {len(compressed)} bytes -> {header_path}")
