#!/bin/sh
# Installs the UQ Flat theme into the UltraStar Deluxe app bundle.
set -e
DEST="/Applications/UltraStar Deluxe.app/Contents/themes"
cd "$(dirname "$0")"
cp UQFlat.ini "$DEST/"
rm -rf "$DEST/UQFlat"
cp -r UQFlat "$DEST/"
echo "UQ Flat installed — select it in USDX under Options → Themes"
