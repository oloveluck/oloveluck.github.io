https://oloveluck.github.io

Written in [Blood](https://blood-lang.org), version 0.0.28.

- `blood/` is the maths behind every animation, and the catalog that describes the pieces.
- `app/` is the interface, drawn with Blood's `ui` and compiled with the maths to one WebAssembly module.
- `site/` is the program that writes each page's HTML, the markdown behind it, `llms.txt` and the sitemap.
- `agent/` is the MCP server. It reads the published `llms.txt` and opinions, so it says what the site says.
- `web/` holds the text of the home page and `llms.txt`, `boot.js`, which starts the app, and `worker.js`, which gives the MCP server HTTP on Cloudflare Workers.
- `opinions/` holds the posts. Add a markdown file with a `title` and a `date` to publish one.

`blood test` runs the tests. `BLOOD_SOURCE=<checkout of Blood v0.0.28> ./build.sh` writes the site to `dist/`; the checkout supplies the browser host that Blood's `ui` runs on. Pushing to `main` deploys it.

The build also writes the MCP server to `dist-mcp/`. GitHub Pages cannot run it; `npx wrangler deploy` in that folder puts it on Cloudflare Workers, at `/mcp`.
