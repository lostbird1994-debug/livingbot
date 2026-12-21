#!/bin/sh
# Sign a LivingBot app bundle with a stable local identity.
#
# macOS TCC (screen recording, microphone) remembers an app by its designated
# requirement. An ad-hoc signature ("-") derives that requirement from the
# binary's CDHash, which changes on every rebuild, so each rebuild looks like a
# brand-new app and permissions are requested again. Signing with a fixed local
# certificate makes the requirement stable across rebuilds.
#
# Usage: scripts/sign-app.sh ["/Applications/LivingBot 2.app"]
# Override the identity with LIVINGBOT_SIGN_ID.
set -e

APP="${1:-/Applications/LivingBot 2.app}"
if [ ! -d "$APP" ]; then
  echo "error: app bundle not found: $APP" >&2
  exit 1
fi

if [ -n "$LIVINGBOT_SIGN_ID" ]; then
  ID="$LIVINGBOT_SIGN_ID"
elif security find-identity -v -p codesigning 2>/dev/null | grep -q '"Skydive-Agent Dev"'; then
  ID="Skydive-Agent Dev"
elif security find-identity -v -p codesigning 2>/dev/null | grep -q '"ProjectConsole Local Signing"'; then
  ID="ProjectConsole Local Signing"
fi

if [ -n "$ID" ]; then
  # Self-signed local certificates cannot use Apple's online timestamp service.
  codesign --force --deep --sign "$ID" --identifier app.livingbot.v2 --timestamp "$APP" 2>/dev/null \
    || codesign --force --deep --sign "$ID" --identifier app.livingbot.v2 "$APP"
else
  echo "warning: no stable signing identity found; falling back to ad-hoc (TCC grants will reset on rebuild)" >&2
  codesign --force --deep --sign - --identifier app.livingbot.v2 "$APP"
fi
codesign --verify --verbose=1 "$APP"
echo "designated requirement:"
codesign -d -r- "$APP" 2>&1 | tail -n 2
