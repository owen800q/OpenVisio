# OpenVisio

An open-source viewer, and soon editor, for Microsoft Visio diagrams. It runs in the browser, and one small server program puts it on your intranet.

![OpenVisio showing a Visio drawing](docs/screenshot-viewer.png)

## Status

Early. This first version **views** `.vsdx` files:

- Opens `.vsdx`, `.vsdm`, `.vssx` and `.vstx` files, by file picker or drag and drop
- Draws shapes, groups, connectors, text, colours, line styles and embedded PNG/JPEG images
- Resolves master shapes and style sheets, so shapes dropped from stencils look right
- Page tabs, zoom, fit to window and drag to pan
- Files are read in the browser; nothing is uploaded

Not there yet: creating and editing diagrams, saving, theme colours, gradients, rounded corners, per-run text formatting, EMF/WMF images, and legacy binary `.vsd` files. See [Roadmap](#roadmap).

## Run it on your network

Build one executable that contains the whole web app, then run it:

```sh
npm ci
npm run build
cargo build --release
./target/release/openvisio
```

```
OpenVisio 0.1.0 is running.
  On this computer:      http://localhost:8080
  From other computers:  http://<this computer's name or IP>:8080
```

Copy `target/release/openvisio` (`openvisio.exe` on Windows) to any machine; it needs no other files.

| Option | Environment variable | Default | Meaning |
| --- | --- | --- | --- |
| `--host` | `OPENVISIO_HOST` | `0.0.0.0` | Address to listen on. Use `127.0.0.1` to serve this computer only. |
| `--port`, `-p` | `OPENVISIO_PORT` | `8080` | Port to listen on. |

The server has no login. Anyone who can reach the port can use the app, but diagrams stay in each person's browser and never reach the server.

## Develop

Requires Node.js 22 or later, and Rust for the server.

```sh
npm ci
npm run dev        # web app with hot reload
npm test           # unit and fixture tests
npm run typecheck
npm run build      # production build into apps/web/dist
```

Open a file by link with `?file=`, for a file served from the same origin: `http://localhost:5173/?file=samples/drawing.vsdx`.

## Layout

| Path | What it is |
| --- | --- |
| `packages/core` | TypeScript library: reads the `.vsdx` package, models pages, shapes, masters and style sheets, and renders pages to SVG. No browser dependencies. |
| `apps/web` | The web app (React + Vite), styled with the Retro design system shared with [Retro.NET](https://github.com/owen800q/Retro.NET). |
| `server` | Rust program that embeds the built web app and serves it. |
| `fixtures/vsdx` | Real Visio files used by the tests. |

### How a file becomes a picture

1. `opc.ts` unzips the package and follows its relationship parts.
2. `parse.ts` reads pages, masters and style sheets into the model. Each shape keeps only the cells stored on it.
3. `resolve.ts` answers "what is this cell's value?" by walking shape, then master shape, then style sheets.
4. `geometry.ts` turns Geometry rows (lines, arcs, ellipses, Béziers, NURBS, polylines) into path segments.
5. `render.ts` places every shape with its transform and writes SVG.

The viewer draws from the values Visio cached in the file. Editing needs a ShapeSheet formula engine to recalculate them; that is the next large piece.

## Roadmap

1. **Viewer** (this version)
2. **Authoring basics**: new blank drawing, a basic shapes panel, select, move, resize, rotate, edit text, undo and redo
3. **Save as `.vsdx`**, keeping parts OpenVisio does not understand untouched so Visio opens the file cleanly
4. **Connectors and stencils**: glue, routing, opening `.vssx` stencils
5. **Desktop app** with Tauri, from the same code
6. **Legacy `.vsd` import**

## License

[Apache License 2.0](LICENSE). Test fixtures carry their own license; see `fixtures/vsdx/README.md`.

Visio is a trademark of Microsoft Corporation. OpenVisio is not affiliated with or endorsed by Microsoft.
