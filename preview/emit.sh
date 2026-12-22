#!/bin/bash
# emit.sh name image maxwidth : jpeg under 30 KB as base64 in up to 10 notices
for q in 70 55 40 28 18 10; do
  if command -v sips >/dev/null; then sips -s format jpeg -s formatOptions $q -Z $3 "$2" --out /tmp/e.jpg >/dev/null
  else convert "$2" -resize $3x -quality $q /tmp/e.jpg; fi
  [ $(wc -c < /tmp/e.jpg) -lt 29500 ] && break
done
b=$(base64 < /tmp/e.jpg | tr -d '\n'); n=0
while [ -n "$b" ]; do echo "::notice title=$1.$n::${b:0:4000}"; b="${b:4000}"; n=$((n+1)); done
