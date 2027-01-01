#!/bin/bash
set -e
xdotool mousemove "$1" "$2"; sleep 0.2; xdotool mousedown 1; sleep 0.2
for i in $(seq 1 25); do xdotool mousemove $(( $1 + ($3 - $1) * i / 25 )) $(( $2 + ($4 - $2) * i / 25 )); sleep 0.04; done
for i in 1 2 3; do xdotool mousemove $(( $3 + i )) "$4"; sleep 0.15; done
xdotool mouseup 1
