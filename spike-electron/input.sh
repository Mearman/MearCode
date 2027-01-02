#!/bin/bash
# click x y | move x y | drag x1 y1 x2 y2 | key name | type text | shot file
set -e
case "$1" in
  click) xdotool mousemove "$2" "$3"; sleep 0.15; xdotool mousedown 1; sleep 0.08; xdotool mouseup 1;;
  move) xdotool mousemove "$2" "$3";;
  drag) xdotool mousemove "$2" "$3"; sleep 0.2; xdotool mousedown 1; sleep 0.2
    for i in $(seq 1 20); do xdotool mousemove $(( $2 + ($4 - $2) * i / 20 )) $(( $3 + ($5 - $3) * i / 20 )); sleep 0.03; done
    sleep 0.2; xdotool mouseup 1;;
  key) xdotool key "$2";;
  type) xdotool type "$2";;
  shot) import -window root "$2";;
esac
