#!/bin/sh
# UltraQueue phone-as-mic bridge (labs feature).
#
# Pipes the PCM stream the server replays on /api/mic/stream into the Mac's
# default output device, which you route into USDX as a virtual microphone:
#
#   1. brew install --cask blackhole-2ch && brew install sox
#   2. Audio MIDI Setup → create a Multi-Output Device (speakers + BlackHole)
#      so the game audio is still audible, and set it as system output —
#      or set BlackHole 2ch alone while the bridge runs.
#   3. USDX → Options → Record → pick "BlackHole 2ch" as the input.
#   4. UQ=http://<server>:8484 ./usdx-mic-bridge.sh
#
# The server stream is s16le mono 48 kHz. Phone side: open <UQ-url>#mic
# (requires HTTPS or localhost — browsers block getUserMedia on plain HTTP).
set -e
UQ="${UQ:-http://192.168.50.251:8484}"
echo "Bridging $UQ/api/mic/stream → default audio output (Ctrl-C to stop)"
exec curl -sfN "$UQ/api/mic/stream" | play -q -t raw -r 48000 -e signed -b 16 -c 1 -
