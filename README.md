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
- **Export** (File menu): the current page as PNG or SVG, or every page as one PDF. Works for files open in the viewer too. PDF text uses the PDF's built-in Helvetica; a page with text outside Western European letters (Chinese, Cyrillic, …) is placed in the PDF as a 288 dpi picture so its text still shows.

**AI agent and comments**

- An AI agent that reviews the diagram and proposes changes you apply with one click. It works with any OpenAI-compatible endpoint: a cloud service, or a model on your own network such as Ollama or LM Studio. See [AI agent](#ai-agent).
- Comment mode: pin comments on the diagram. Mark each one **For AI** and send them to the agent in one batch, or **Internal note** to keep a remark that is never sent anywhere.

**Edit together**

- **Share** a drawing and send the link to colleagues on your network. Everyone with the link edits it with you, live, and sees who else is in it. See [Shared drawings](#shared-drawings).

**View**

- Opens `.vsdx`, `.vsdm`, `.vssx` and `.vstx` files, by file picker or drag and drop
- Files made in Visio are shown as they are: shapes, groups, connectors, text, colours, line styles and embedded PNG/JPEG images, with master shapes and style sheets resolved
- Theme colours (Visio 2013 and later, including theme variants), gradient fills, rounded corners and text that mixes bold, italic, colours and sizes are drawn as Visio draws them, in the viewer and in the editor
- **Edit a copy** turns such a file into an editable drawing. This is a simplification: groups are taken apart and connectors are routed again.

Drawings stay in the browser unless you share them, use an AI endpoint, pair a drawing with Claude Code or enable workspace backups.

Saved files are checked by reading them back with OpenVisio's own reader. They have not yet been opened in Microsoft Visio itself, so please report anything Visio complains about.

Not there yet: `.vssx` stencils, grouping and alignment, theme effects (shadows, glow, bevels), line gradients, bullets and paragraph spacing, EMF/WMF images, and legacy binary `.vsd` files. See [Roadmap](#roadmap).

## Desktop app

OpenVisio also runs as an app on Windows and macOS, without a server or a browser. It is the same editor in a window built with [Rune](https://github.com/anomalyco/rune).

- **Windows** (10 or 11, 64-bit): unzip `OpenVisio-windows-x64.zip` and start `OpenVisio.exe`. It uses Microsoft's WebView2, which is part of Windows 11 and of an up-to-date Windows 10.
- **macOS** (13 or later): open the `.dmg` for your Mac, `apple-silicon` or `intel`, and drag OpenVisio to Applications.
- **Linux**: not yet, because Rune cannot hold a web view there. Use the server and your browser.

The apps are attached to each GitHub release. For a development build, open **Actions → Desktop app** and choose a successful run. They are not signed with a paid certificate, so the system warns the first time: on Windows choose **More info → Run anyway**, on macOS open **System Settings → Privacy & Security** and choose **Open Anyway**.

Your drawing in progress, shapes and settings stay on your computer. They are separate from the ones in your browser, so to move a drawing over, save it as `.vsdx` and open the file in the app. **Save** and **Export** ask where to put the file.

A share link must point at a computer others can reach, so sharing is off until you choose **Connect to a team server…** in the strip at the top and enter the address of your team's OpenVisio server, or paste a share link. **Use this computer** goes back. The app remembers the choice.

The AI agent in the app works with any OpenAI-compatible endpoint your computer can reach, including one on your intranet: the app sends the requests itself, so the endpoint does not have to accept calls from a browser. While the window shows a team server, that server's AI settings apply instead.

The app serves its page on `127.0.0.1:28417`, for this computer only. The `OPENVISIO_AI_*` and `OPENVISIO_ENABLE_MCP` options below also work for the app when set as environment variables.

## Run it on your network

### Red Hat Enterprise Linux 8.10 (x86_64)

Download `openvisio-rhel-8.10-x86_64.tar.gz` and its `.sha256` file from the GitHub release. For a development build, open **Actions → CI**, choose a successful run and unzip the `openvisio-rhel-8.10-x86_64` artifact. You can also start a build with **Run workflow**.

From the directory containing both files, run

```sh
sha256sum -c openvisio-rhel-8.10-x86_64.tar.gz.sha256
tar -xzf openvisio-rhel-8.10-x86_64.tar.gz
./openvisio --host 127.0.0.1
```

Open `http://127.0.0.1:8080` locally. To serve other computers, set `--host` to the server's intranet address. The build uses Red Hat UBI 8.10 and includes the web app. Docker, Node.js and Rust are only needed for building.

### Build from source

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

Copy `target/release/openvisio` (`openvisio.exe` on Windows) to any machine; it needs no other files. On Windows, double-click `openvisio.exe`: it opens the app in your browser and keeps serving until you close its window.

| Option | Environment variable | Default | Meaning |
| --- | --- | --- | --- |
| `--host` | `OPENVISIO_HOST` | `0.0.0.0` | Address to listen on. Use `127.0.0.1` to serve this computer only. |
| `--port`, `-p` | `OPENVISIO_PORT` | `8080` | Port to listen on. |
| `--no-open` | `OPENVISIO_NO_OPEN` | off | Windows only: do not open the app in the browser when the server starts. |
| `--data-dir` | `OPENVISIO_DATA_DIR` | `openvisio-data` next to the program | Folder where shared drawings are stored. |
| `--no-sharing` | `OPENVISIO_NO_SHARING` | off | Hide the Share button and disable collaboration. MCP is configured separately. |
| `--enable-mcp` | `OPENVISIO_ENABLE_MCP` | off | Enable [Claude Code live editing](#claude-code-live-editing). |
| `--mcp-workspace` | `OPENVISIO_MCP_WORKSPACE` | off | Optional directory for versioned VSDX copies. Requires `OPENVISIO_MCP_WORKSPACE_KEY`. |
| `--ai-url` | `OPENVISIO_AI_URL` | off | Base URL of an OpenAI-compatible API. Turns on the AI relay (see below). |
| | `OPENVISIO_AI_KEY` | none | API key the relay adds to every request. |
| `--ai-model` | `OPENVISIO_AI_MODEL` | none | Model the app suggests when it uses the relay. |
| `--ai-client` | `OPENVISIO_AI_CLIENT` | everyone | Only this client IP may use AI features. Repeat it or separate addresses with commas to allow several (see below). |

The editor has no login. Anyone who can reach the port can use the app. Restrict access to trusted users. MCP access requires a separate pairing.

## Shared drawings

Press **Share**, enter your name, and press **Start sharing**. OpenVisio stores the drawing on the server and gives you a link such as `http://visio-server:8080/d/k7f3q9xm2bta`. Anyone who opens the link types their name once and then edits the same drawing with you:

- Every change shows up for everyone within a moment. Two people can change the same shape at once: different settings (one moves it, one recolours it) both stay, and for the same setting the later change wins.
- **Undo** takes back only your own changes, never a colleague's.
- Avatars in the menu bar show who is in the drawing, and dots on the page tabs show who is on which page.
- Everyone's pointer moves on the page with their name. What they select gets an outline in their colour, marked "moving" while they drag it and "typing" while they edit its text, with the words appearing as they type.
- Click someone's avatar to **follow** them: your view goes to their page and stays where they look until you click, scroll or press **Stop**.
- If the network drops, you keep editing. The status bar counts the changes waiting to be sent, and they are sent when the connection comes back.
- **Save** still downloads a `.vsdx` of the drawing, for anyone in it.

The person who pressed Start sharing is its owner. In the Share dialog the owner can:

- switch **People with the link can** between **Edit** and **View only**. With View only, others can look, pan, zoom and download a copy, but only the owner can change the drawing.
- press **New link**: the drawing gets a new address and the old link stops working. People still on the old link are told to ask for the new one.
- press **Stop sharing**: the drawing is removed from the server and stays in the owner's browser. Everyone else is told that sharing ended, and can still download a copy.

The owner is recognised by a key kept in the browser that shared the drawing, so these controls work only from that browser. The link cannot be guessed, but anyone who has it can open the drawing, so share it only with the people you mean to. Shared drawings are kept in the data folder (`--data-dir`) until sharing is stopped. **New** or **Open** leaves a shared drawing; the link brings you back.

## Claude Code live editing

The optional MCP server connects Claude Code to one editable drawing in an open tab. The built-in AI endpoint and its API key are independent of this connection.

1. Start the new server binary. For local use, run `./openvisio --host 127.0.0.1 --enable-mcp`. For a remote deployment, use HTTPS or a localhost tunnel. A reverse proxy must preserve the external Host and Authorization headers and allow WebSocket upgrades on `/api/mcp/live`.
2. Open the drawing at the server address. For files in the read-only viewer, choose **Edit a copy** first. Keep the original file because conversion simplifies some Visio features.
3. Choose **AI → Connect to Claude Code…** and choose read-only access, review every edit (default), or automatic application of routine edits. Click **Connect this drawing** and then **Copy command**.
4. Run the command in your project terminal. It adds a uniquely named HTTP MCP server at `/mcp` to Claude Code. Start Claude Code there and check `/mcp`. The command contains a private bearer token and can be stored in your shell history and Claude configuration. Never commit or share it.
5. Try “Read the current OpenVisio diagram. Insert a firewall on the Backup link between Internet and Router, leaving the other branch unchanged.” In review mode, approve the result in the browser within 60 seconds. Uncheck individual edits to approve a subset. Changes appear in the editor and propagate to other participants in an existing shared drawing.

Browser edits are visible on the next MCP read. The active page follows the tab. The agent can inspect the selection, search labels, trace links, render the page, validate operations, apply edits, lay out shapes, undo its own edits and request a VSDX save. The selection, page description and screenshot exclude review comments. Any drawing content returned to Claude may reach its model provider.

**Scope and conflicts.** Each pairing has its own token. Open and pair another tab for a separate connection. The browser reconnects after network loss. Use the Claude Code indicator to disconnect. Closing or reloading the tab, opening a new drawing, or changing sharing sessions ends the pairing. Remove obsolete entries with the `claude mcp remove` command shown in the dialog. An edit requires the latest `get_diagram` revision. If the page changes while reviewing, read it again. The agent's undo history covers up to 25 recent edits in the pairing and refuses conflicting reversals. Even in automatic mode, risky edits, undo and browser downloads require confirmation.

### Optional VSDX workspace

By default, **Save** and the MCP tool `save_vsdx` download a copy through the browser. To also save versioned server copies, configure a private directory and supply a random workspace key of at least 32 characters through the server environment.

```sh
# Set OPENVISIO_MCP_WORKSPACE_KEY through your environment or secret manager first.
./openvisio --host 127.0.0.1 --enable-mcp --mcp-workspace /srv/openvisio/backups
```

Enter the same key in the pairing dialog to opt in. It stays in tab memory and is separate from the Claude token. The browser uploads a full VSDX, including notes, on pairing and after about 1.4 seconds without changes. `save_vsdx` also requests an immediate snapshot. The Claude Code indicator opens the status dialog. Wait for a saved filename before closing the tab. The server keeps the latest ten copies per pairing, each up to 32 MiB, using generated filenames. Store the directory outside any web root and manage old pairings according to your retention policy. Server backups are one-way. The original disk file is never overwritten or watched.

## AI agent

![The AI agent proposing changes](docs/screenshot-ai.png)

Open **✦ AI agent**, then the settings, and enter a base URL, a model and, if the service needs one, an API key. Each person's settings and key are kept in their own browser and are not part of saved drawings.

With every request the agent receives the current page: shapes, their text and positions, and connectors. It answers with a list of changes, which OpenVisio checks and shows as a proposal. By default, changes wait for **Apply all**. Undo takes them back in one step. Comments marked as internal notes are never included.

Try “Insert a firewall on the Backup link” or “Move the branch starting at Pack 120 pixels to the right.” Inserting a step requires an existing connector. When several connect the same shapes, select the connector or name its label. Moving a branch follows outgoing connectors and stops at joins with inputs from outside that branch.

Before applying, the editor simulates the changes and checks for new layout problems such as overlaps, crossing connectors and overflowing plain text. These checks are approximate. With automatic correction enabled, the editor can ask for up to two corrections. Repairs, partial answers, deletions and warnings always wait for review, even with automatic application enabled. If the page changes while you wait, ask again for a fresh preview. For review comments, only pins explicitly confirmed by the agent in a complete answer are resolved.

### Reviewing and refining edits

Open **Preview** on a proposal to compare the original and proposed page. Green marks additions, red removals, orange movement and blue other edits. Switch between **Before**, **Both** and **After** or focus on the changed area. Uncheck an edit to recalculate the result. If a connector depends on a shape you excluded, include the shape again or exclude the connector too. **Apply selected** commits the displayed result as one undo step. Partial approval leaves review comments open and skips the automatic follow-up check.

For a follow-up such as “make the middle one blue”, the agent gets the last six applied groups on this page, including current IDs, spatial order and recent fill changes. Each group lists up to 32 additions and 32 changed items. This context is kept in the current conversation. Clearing the conversation or opening a different drawing resets it.

### Diagram tools

With diagram tools enabled, the model may spend up to three extra rounds inspecting a selection, finding labels, tracing a branch, looking for free space or simulating a draft. These read-only tools use the same chat endpoint and JSON format. Tool requests never apply changes. If your model struggles with tool calls or you want fewer requests, turn them off in AI settings.

Pictures of the original page and a simulated draft are optional and disabled by default. Enabling this setting lets a vision model request one comparison per turn. These images can contain visible text and embedded pictures. Internal notes are excluded. The picture setting for checks after Apply is separate.

**When the endpoint refuses browsers.** Many cloud APIs do not accept calls made straight from a web page (CORS). The desktop app reaches them without any set-up. For the browser, the server can relay the requests:

```sh
OPENVISIO_AI_KEY=sk-... ./openvisio --ai-url https://api.example.com/v1 --ai-model some-model
```

The relay only ever talks to the one address given at start-up. With `OPENVISIO_AI_KEY` set, nobody needs a key of their own, and everyone who can reach the server can use that key through it, so only do this on a network you trust. Without it, each person's own key is passed along.

**Limiting AI to one computer.** Give the server the address of the computer that may use AI:

```sh
./openvisio --ai-client 192.168.1.20
```

That browser gets the AI agent, the AI relay and **Connect to Claude Code** as usual. Every other visitor sees no AI at all: no AI agent button, tab, quick actions or settings, and comments are plain notes. The server also refuses the AI relay and the Claude Code endpoints to them, so the server's key cannot be used from elsewhere. The address is the one the server sees, so behind a reverse proxy it is the proxy's address. Without `--ai-client`, AI is available to everyone as before.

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
| `desktop` | The desktop app: a Rune window with the editor in the system's web view, and the server inside it. Its own Cargo workspace; run it with `cargo run` in that folder after `npm run build`. |
| `fixtures/vsdx` | Real Visio files used by the tests. |

### How a file becomes a picture

1. `opc.ts` unzips the package and follows its relationship parts.
2. `parse.ts` reads pages, masters and style sheets into the model. Each shape keeps only the cells stored on it.
3. `resolve.ts` answers "what is this cell's value?" by walking shape, then master shape, then style sheets.
4. `geometry.ts` turns Geometry rows (lines, arcs, ellipses, Béziers, NURBS, polylines) into path segments.
5. `render.ts` places every shape with its transform and writes SVG.

### How a drawing becomes a file

The editor does not edit ShapeSheets. It has its own small model (`editor/model.ts`): boxes with a geometry type, and connectors between them. `editor/write.ts` writes that model as a `.vsdx` package with plain cell values, and stores the editor's own details in `User.OpenVisio*` cells so that `editor/import.ts` can read a saved file back without loss. `editor/ai.ts` holds the agent's side: what the model is told, how its answer is read and checked, and how changes are applied. Pictures are saved as PNG, because Visio only shows bitmaps.

## Roadmap

1. ~~Viewer~~
2. ~~Authoring basics, connectors and save as `.vsdx`~~ (this version)
4. ~~Export to PNG, SVG and PDF~~ (this version); **grouping and alignment**; `.vssx` stencils
4. **Export** to PNG, SVG and PDF; grouping and alignment; `.vssx` stencils
5. ~~Desktop app for Windows and macOS~~ (this version); Linux, installer and opening `.vsdx` files by double-click
6. **Legacy `.vsd` import**

## License

[MIT](LICENSE). The network icons in `apps/web/src/networkIcons.ts` are original to this project and under the same license. Test fixtures carry their own license; see `fixtures/vsdx/README.md`. The bundled IBM Plex fonts are under the SIL Open Font License.

Visio is a trademark of Microsoft Corporation. OpenVisio is not affiliated with or endorsed by Microsoft.
