#!/bin/bash
# emit.sh name file.jpg : image as base64 in notices
b=$(base64 < "$2" | tr -d '\n'); n=0
while [ -n "$b" ]; do echo "::notice title=$1.$n::${b:0:60000}"; b="${b:60000}"; n=$((n+1)); done
