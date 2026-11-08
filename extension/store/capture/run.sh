cd "$(dirname "$0")"; node server.mjs & SP=$!; sleep 1
DISPLAY=:0 node capture.mjs "$1" "$2"; kill $SP
