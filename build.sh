#!/bin/sh
# Builds the whole site into dist/. Needs Blood (see workspace.blood) and wasm-ld.
set -eu
cd "$(dirname "$0")"
rm -rf dist build
mkdir -p dist build
blood build loveluck.root -o dist/loveluck.wasm --emit cdylib --target wasm32-unknown-unknown
blood build site.main -o build/site
build/site . dist
cp web/main.js web/style.css public/favicon.svg public/privacy.txt public/robots.txt dist/
chmod -R a+rX dist
