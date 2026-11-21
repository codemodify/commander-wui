# commander-wui
commander's web UI: the page that shows commanderd's workspace in a
browser, and the small Go server that serves it on the loopback interface
(`127.0.0.1:50001`), passes the page's connection on to commanderd and
serves files' bytes for the quick viewer. One port to reach, so a machine
far away (a Pi, a box behind RemoteIt) is used from any browser.

The daemon, its API and the source plugins are in
[commander](https://github.com/codemodify/commander); the desktop UI is
commander-gui, the terminal UI commander-tui.

The page is Light unless Settings picks another theme. A terminal tab
keeps the path row: its shell's folder, as commanderd follows it, with
Back, Forward, Up and Refresh, which type a cd at the shell's prompt
(`web/src/panes/termnav.ts`); the tab is named by its folder.

# layout
- `web/`: the page in TypeScript (`src/`: `panes/`, `features/`, the
  workspace mirror; `commanderapi.ts` generated from commander's Go API,
  its events' names and payloads included), bundled by `web/build.sh` (tsc
  and esbuild) into `internal/frontend`
- `internal/server`: the Go server, on goframework's networking-http-server
- `contract/`: commander's UI contract, which the desktop and terminal UIs
  are held to: `contract.json`, the web's keys, buttons, icons, menus,
  dialogs and settings by ID, generated from the page's code
  (`web/src/uitable.ts`, `panes/keytable.ts`, index.html's `data-ui`
  attributes) by `web/build.sh`; `scenarios/`, behaviour every UI plays on
  a sample home; `./contract/run`, which runs every UI's scenario driver
  against a fresh daemon and prints the matrix (`contract/readme`)
- `main.go`: `commander-wui.json` in the user's config folder for
  "commander" configures it (`listen`, `daemon`, `hosts`), `COMMANDER_WUI_*`
  in the environment override it. The server answers only requests whose
  Host is one of its names: localhost, 127.0.0.1 and [::1] at `listen`'s
  port, and the names in `hosts` (`"files.lan:50001"`); any other gets 421,
  so a site whose name is pointed at this machine (DNS rebinding) cannot
  read `/files`

# building
During development, against the local goframework workspace at
`~/go/src/goframework.io` (go.work), with commander beside this
repository; a release builds against the published goframework
(`GOWORK=off`):

```sh
python3 ~/go/src/goframework.io/tools/app-workspace.py .   # writes go.work (ignored by git)
go work use ../commander
(cd ../commander/commanderapi && GOPROXY=off go run goframework.io/app-plugin/stub \
	-typescript ../../commander-wui/web/src/commanderapi.ts -events Jobs=JobsEvents \
	-values SyntaxKinds,ColoursLimit,ColoursLine,FormatLimit,FormatGrowth,DeleteModeKey,DeleteToTrash,DeleteForGood \
	Workspace Files Jobs Terminals Connections Desktop Daemon)  # after changing the API
(cd web && ./build.sh)                                      # after changing the page (writes contract/contract.json too)
(cd web && node --test src/)                                # the page's tests, the contract's freshness among them
./contract/run --ui web                                     # the scenarios, in a headless chromium
GOPROXY=off go build -o bin/ .
```

The server answers only its own host names (421 otherwise), lets only its
own page's origin through to the daemon, and sends a Content-Security-Policy
with every answer; those checks stay on whatever the setting below.

**Sign-in is off by default**: `commander-wui open` opens
`http://127.0.0.1:50001/` (`commander-wui link` prints it), and every
user account on this machine can reach the page, and through it the
files commanderd shows and its terminals. Turn sign-in on where the
machine's other accounts are not trusted (a shared machine):
`"signIn": true` in `~/.config/commander/commander-wui.json` (or
`COMMANDER_WUI_SIGNIN=true`, or `commander-wui --sign-in`). Every page and
file then needs a session: commander-wui prints a launch link when started
on a terminal, and while it runs `commander-wui link` prints a new one and
`commander-wui open` opens one in the default browser (through a page in
the runtime folder, so the link is on no command line; give them
`--sign-in` too when the setting is not in the file). A link is good once,
for ten minutes; the browser exchanges it for a session cookie (HttpOnly,
SameSite=Strict, named `commander-wui-<port>`), which ends after 12 hours
unused or 7 days at most (goframework's networking-http-server Launch).
The page has no Sign out, on or off (the owner, 2026-11-14). Once the
session has ended (the server restarted, the session expired) the page
stops reconnecting and says so: "Session ended", run `commander-wui open`
for a new one.
The links are signed with `commander-wui.key` in the user's runtime
folder. The server reaches commanderd's WebSocket with the token in
`commanderd.token` beside it (or `token` in commander-wui.json), never
with the session cookie. TLS is not offered: put a proxy in front for
another machine.

# credits
The page ships no third-party code. Its terminal tabs are goframework's
web terminal (terminal-web: the screen runs in the server, its component
`terminal.js` draws it), served under `/terminal.js` and `/terminal`.


The page's typefaces, GoFramework UI and GoFramework Code, come from
goframework (graphics-fonts/webfonts), served under `/fonts/`.
