#!/usr/bin/env bash
# Builds OpenVisio.app and a .dmg. Usage: package-mac.sh <rust target> <name for the dmg>
# With APPLE_SIGN_IDENTITY set it signs with that identity, otherwise ad hoc.
set -euo pipefail
cd "$(dirname "$0")/.."
target=$1
name=$2
out=target/bundle-$target
icons=target/openvisio.iconset
mkdir -p "$icons"
for size in 16 32 128 256; do
  sips -z $size $size icon.png --out "$icons/icon_${size}x$size.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) icon.png --out "$icons/icon_${size}x$size@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o target/openvisio.icns

rune bundle --target "$target" --format app --icon target/openvisio.icns --out-dir "$out"
app=$out/OpenVisio.app

# Team servers on an intranet are usually plain http, which macOS refuses in apps by default.
# This allows it for web pages only. Changing the file means signing again.
plist=$app/Contents/Info.plist
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity dict" \
  -c "Add :NSAppTransportSecurity:NSAllowsArbitraryLoadsInWebContent bool true" "$plist"
if [ -n "${APPLE_SIGN_IDENTITY:-}" ]; then
  codesign --force --options runtime --timestamp --sign "$APPLE_SIGN_IDENTITY" "$app"
else
  codesign --force --sign - "$app"
fi
codesign --verify --strict "$app"

stage=$(mktemp -d)
cp -R "$app" "$stage/"
ln -s /Applications "$stage/Applications"
hdiutil create -quiet -volname OpenVisio -srcfolder "$stage" -ov -format UDZO "$name"
rm -rf "$stage"
