#!/bin/sh
set -e

# Executed automatically by the official nginx image entrypoint through /docker-entrypoint.d/*.sh before nginx starts.
# Generate runtime config.js from environment variables. Each analytics provider has an independent variable;
# unset providers remain disabled, load no scripts, and send no external requests. Multiple providers may be enabled together.

# GA4 and Baidu IDs contain only letters, numbers, and hyphens. Remove other characters
# so quotes and similar values cannot break the JavaScript strings in config.js as a defense-in-depth measure.
sanitize_id() {
    printf '%s' "$1" | tr -cd 'A-Za-z0-9-'
}

GA4_ID=$(sanitize_id "${ANALYTICS_GA4_ID:-}")
BAIDU_ID=$(sanitize_id "${ANALYTICS_BAIDU_ID:-}")

# 渠道名称与服务地址是自由文本，去掉换行并转义反斜杠和双引号，保证 config.js 仍是合法脚本。
json_escape() {
    printf '%s' "$1" | tr -d '\r\n' | sed 's/\\/\\\\/g; s/"/\\"/g'
}

CHANNEL_NAME=$(json_escape "${DEFAULT_CHANNEL_NAME:-}")
CHANNEL_BASE_URL=$(json_escape "${DEFAULT_CHANNEL_BASE_URL:-}")

cat > /usr/share/nginx/html/config.js <<EOF
window.__RUNTIME_CONFIG__ = {
  ANALYTICS_GA4_ID: "${GA4_ID}",
  ANALYTICS_BAIDU_ID: "${BAIDU_ID}",
  DEFAULT_CHANNEL_NAME: "${CHANNEL_NAME}",
  DEFAULT_CHANNEL_BASE_URL: "${CHANNEL_BASE_URL}"
};
EOF
