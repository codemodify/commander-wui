# commander-wui
commander's web UI: the page that shows commanderd's workspace in a
browser, and the small Go server that serves it on the loopback interface
(`127.0.0.1:50001`), passes the page's connection on to commanderd and
serves files' bytes for the quick viewer. One port to reach, so a machine
far away (a Pi, a box behind RemoteIt) is used from any browser.

The daemon, its API and the source plugins are in
[commander](https://github.com/codemodify/commander); the desktop UI is
commander-gui, the terminal UI commander-tui.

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
Until goframework v0.0.5 is published, against the workspace at
`~/go/src/goframework.io`, with commander beside this repository:

```sh
python3 ~/go/src/goframework.io/tools/app-workspace.py .   # writes go.work (ignored by git)
go work use ../commander
(cd ../commander/commanderapi && GOPROXY=off go run goframework.io/app-plugin/stub \
	-typescript ../../commander-wui/web/src/commanderapi.ts -events Jobs=JobsEvents \
	Workspace Files Jobs Terminals Connections Desktop Daemon)  # after changing the API
(cd web && ./build.sh)                                      # after changing the page (writes contract/contract.json too)
(cd web && node --test src/)                                # the page's tests, the contract's freshness among them
./contract/run --ui web                                     # the scenarios, in a headless chromium
GOPROXY=off go build -o bin/ .
```

Security (tokens, host names, TLS) is pinned for later: whoever reaches the
server reaches the daemon.
