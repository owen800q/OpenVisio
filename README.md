# OpenVisio

An open-source editor and viewer for Microsoft Visio diagrams. It runs in the browser, and one small server program puts it on your intranet.

![OpenVisio editor with a small flowchart](docs/screenshot-editor.png)

## Status

Early, and usable for simple diagrams.

**Draw**

- Start a new drawing, drag shapes onto the page, and join them with connectors that stay attached when shapes move
- Flowchart and basic shapes, plus a set of 78 network, cloud, server-room and CCTV icons
- **My Shapes**: upload your own PNG, JPEG, GIF, WebP or SVG pictures and use them as shapes. They are kept in your browser.
- Move, resize, rotate, duplicate, copy and paste, bring to front or send to back, undo and redo
- Fill, line and text settings; several pages per drawing
- **Save** downloads a `.vsdx` file. The drawing in progress is also kept in the browser, so a reload does not lose it.

**View**

- Opens `.vsdx`, `.vsdm`, `.vssx` and `.vstx` files, by file picker or drag and drop
- Files made in Visio are shown as they are: shapes, groups, connectors, text, colours, line styles and embedded PNG/JPEG images, with master shapes and style sheets resolved
- **Edit a copy** turns such a file into an editable drawing. This is a simplification: groups are taken apart and connectors are routed again.

Everything happens in the browser; nothing is uploaded.

Saved files are checked by reading them back with OpenVisio's own reader. They have not yet been opened in Microsoft Visio itself, so please report anything Visio complains about.

Not there yet: the AI assistant and comments, export to PNG/SVG/PDF, `.vssx` stencils, grouping and alignment, theme colours, gradients, per-run text formatting, EMF/WMF images, and legacy binary `.vsd` files. See [Roadmap](#roadmap).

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
| `packages/core` | TypeScript library: reads the `.vsdx` package, models pages, shapes, masters and style sheets, and renders pages to SVG. `src/editor` holds the editor's diagram model, connector routing, and the `.vsdx` writer and importer. No browser dependencies. |
| `apps/web` | The web app (React + Vite). |
| `server` | Rust program that embeds the built web app and serves it. |
| `fixtures/vsdx` | Real Visio files used by the tests. |

### How a file becomes a picture

1. `opc.ts` unzips the package and follows its relationship parts.
2. `parse.ts` reads pages, masters and style sheets into the model. Each shape keeps only the cells stored on it.
3. `resolve.ts` answers "what is this cell's value?" by walking shape, then master shape, then style sheets.
4. `geometry.ts` turns Geometry rows (lines, arcs, ellipses, Béziers, NURBS, polylines) into path segments.
5. `render.ts` places every shape with its transform and writes SVG.

### How a drawing becomes a file

The editor does not edit ShapeSheets. It has its own small model (`editor/model.ts`): boxes with a geometry type, and connectors between them. `editor/write.ts` writes that model as a `.vsdx` package with plain cell values, and stores the editor's own details in `User.OpenVisio*` cells so that `editor/import.ts` can read a saved file back without loss. Pictures are saved as PNG, because Visio only shows bitmaps.

## Roadmap

1. ~~Viewer~~
2. ~~Authoring basics, connectors and save as `.vsdx`~~ (this version)
3. **AI assistant** that works with any OpenAI-compatible endpoint, and **comments** on the diagram
4. **Export** to PNG, SVG and PDF; grouping and alignment; `.vssx` stencils
5. **Desktop app** with Tauri, from the same code
6. **Legacy `.vsd` import**

## License

[MIT](LICENSE). The network icons in `apps/web/src/networkIcons.ts` are original to this project and under the same license. Test fixtures carry their own license; see `fixtures/vsdx/README.md`. The bundled IBM Plex fonts are under the SIL Open Font License.

Visio is a trademark of Microsoft Corporation. OpenVisio is not affiliated with or endorsed by Microsoft.
