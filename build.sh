#!/bin/sh
# Builds the whole site into dist/ and the MCP server into dist-mcp/. Needs Blood (see workspace.blood) and wasm-ld.
# BLOOD_SOURCE is a checkout of Blood at the same version, for its browser host.
set -eu
cd "$(dirname "$0")"
: "${BLOOD_SOURCE:?set BLOOD_SOURCE to a checkout of Blood}"
rm -rf dist dist-mcp build
mkdir -p dist dist-mcp build
blood build app.root -o dist/surface.wasm --emit cdylib --target wasm32-unknown-unknown
blood build site.main -o build/site
build/site . dist
cp web/boot.js web/painter.js web/tiles.js public/favicon.svg public/privacy.txt public/robots.txt dist/
for file in abi trap host window render editor; do cp "$BLOOD_SOURCE/pkg/ui/web/js/$file.js" dist/; done
cp "$BLOOD_SOURCE/pkg/ui/linux/shaders.wgsl.inc" dist/ui.wgsl
# The host looks for the module beside the page; every page here shares the one at the root.
sed -i "s#load('surface\.wasm')#load('/surface.wasm')#" dist/host.js
grep -q "load('/surface.wasm')" dist/host.js
blood build agent.root -o dist-mcp/mcp.wasm --emit cdylib --target wasm32-unknown-unknown
cp web/worker.js web/wrangler.toml dist-mcp/
chmod -R a+rX dist dist-mcp
