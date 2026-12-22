#!/bin/sh
# Stamp a new version on the page's own files so phones and browsers fetch the new code at once instead of a cached
# copy (GitHub Pages lets them keep files for 10 minutes, and iPhones often longer). Run before each page change is
# merged: sh scripts/new-version.sh
set -e
cd "$(dirname "$0")/.."
V=$(date -u +%Y%m%d%H%M%S)
sed -i.bak -E "s#(css/app\.css|brand\.css|js/app\.js)(\?v=[0-9]+)?\"#\1?v=$V\"#g; s#name=\"app-version\" content=\"[0-9]*\"#name=\"app-version\" content=\"$V\"#" index.html
for f in js/*.js; do sed -i.bak -E "s#from \"\./(config|review|library|learning|teach|costs|drivejobs|icons|download|estimate|spacing|save|takeofflist)\.js(\?v=[0-9]+)?\"#from \"./\1.js?v=$V\"#g" "$f"; done
printf '{"v":"%s"}\n' "$V" > version.json
rm -f index.html.bak js/*.bak
echo "version $V"
