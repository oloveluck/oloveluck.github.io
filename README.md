https://oloveluck.github.io

Written in [Blood](https://blood-lang.org), version 0.0.28.

- `blood/` is the maths behind every animation, compiled to one WebAssembly module.
- `site/` is the program that writes the pages, `llms.txt` and the sitemap.
- `web/` holds the JavaScript that puts the maths on a canvas, the styles, and the text of the home page and `llms.txt`.
- `opinions/` holds the posts. Add a markdown file with a `title` and a `date` to publish one.

`blood test` runs the tests and `./build.sh` writes the site to `dist/`. Pushing to `main` deploys it.
