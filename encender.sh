#!/usr/bin/env bash
# Enciende la radio y la vuelve a levantar si falla. Para apagarla: Ctrl+C.
cd "$(dirname "$(readlink -f "$0")")" || exit 1
if ! command -v node >/dev/null && [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh"; fi
command -v node >/dev/null || { echo "Falta Node.js. Instálalo desde https://nodejs.org"; exit 1; }
while true; do
  node servidor.js "$@"; codigo=$?
  case $codigo in 0|3|130) exit $codigo;; esac
  echo "La radio se detuvo. Se enciende otra vez en 5 segundos..."; sleep 5
done
