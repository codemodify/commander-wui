# handover

commander-wui is one of commander's three UIs (a TypeScript page on
app-client-typescript, served by a Go server that passes its WebSocket on
to commanderd). The four repositories are handed over together: read
`../commander/handover.md`, which covers commander, commander-gui,
commander-tui and commander-wui, and its rows in goframework's ledger,
`/home/user/go/src/goframework.io/app-requests.md`.

## 2026-11-27: webui

- The owner, 2026-11-27: the WUI's open and link are goframework's app-plugin/client/ensure/webui (R408), its own serve.go and open-page code gone; checked on desk offline: with nothing running, link printed the address, open started the server and the page answered.

## 2026-11-26: Run

- The owner, 2026-11-26: `open` starts the server when nothing answers (serve.go, the suite's one shape: app-plugin/client/ensure at the page's address, this program, under a lock in commander's runtime folder, 10 s), then opens the signed link; App Katalog's Run starts `commander-wui open` (test: TestOpenStartsTheServerFirst).

## where it stands

- 2026-11-09, R25 (uncommitted): the proxy (internal/server/server.go's
  `proxy`) no longer deletes the page's Origin. commanderd checks it
  against its `origins` (ClientsConfig.Origins, by default
  http://127.0.0.1:50001 and http://localhost:50001, the page's address)
  and refuses any other with a 403, which the browser gets. A handshake
  without Origin is a program, not a page, and goes through as one. Moving
  `listen` means adding the new origin to commanderd.json's `origins`.
  Test: internal/server's TestOnlyThePagesOriginReachesTheDaemon. Still
  open: there is no Host check (R12), so a DNS-rebound page can still read
  `/files`.

## the owner, 2026-11-11
- The pin is lifted for the Host check only: adopt R12 Hosts (R38).
  **Done 2026-11-11:** internal/server's mux runs
  `httpserver.Hosts(append(LoopbackNames(listen), hosts...)...)`, as
  office-calculator's wui does: a foreign Host gets 421 for every path
  (`/files`, the page, `/clients`). New config `hosts` (commander-wui.json,
  `COMMANDER_WUI_HOSTS`) for names beyond the loopback ones; a `listen` off
  the loopback interface with no `hosts`, or a name that is not a Host
  value, is an error at start. Nothing else changed: no Page, Origins or
  SecurityHeaders (still pinned). Tests: `TestOnlyTheServersNamesAreAnswered`
  (loopback names and a given host pass, evil.example, another port and a
  name without its port get 421; fails with the middleware removed),
  `TestNamesAreChecked`; `TestOnlyThePagesOriginReachesTheDaemon` still
  passes. Checked: `go test -race ./...`, vet on linux, windows, darwin,
  freebsd.

## the owner, 2026-11-12: R38's rest, R24, R27
- R38 (e995b34): the security pin is lifted for the rest of R38. `GET /clients`
  is behind `httpserver.Origins(OriginsOf(listen, hosts...))`: a page of another
  origin gets 403 from this server before commanderd hears of it (commanderd still
  checks its own origins too). The page is `httpserver.Page` (ETags, 304), and every
  answer carries `SecurityHeaders(server.Policy)`: PagePolicy with `object-src 'self'`
  (the quick viewer's PDF `<embed>` of /files; /files keeps its own `sandbox`). The
  route is `GET /clients` because `/clients` beside `GET /` panics. Tests:
  internal/server/security_test.go. The page itself was checked against the policy
  statically (no inline scripts or handlers, own-origin loads, no eval); not opened in a
  browser here.
- R24 (e0769a6): Enter on an archive inside an archive opens it; unpack takes one; the
  archives scenario goes into nested.zip and back. Bundle rebuilt (web/build.sh).
- R27 (28eb591): the contract runner is a Go test, contract/runner_test.go's
  TestContract on goframework's apptest; `./run` runs it, `./run -hold` holds a session
  for a driver run by hand; run.ts and fixture.ts are gone (session.ts keeps the shapes
  web.ts imports). On the host run only `-ui desktop,terminal` (the web's driver starts
  chromium). Last run 2026-11-12: desktop and terminal, all 24 scenarios pass.
- Checked: `go test -race ./...`, vet on linux, windows, darwin, freebsd, `node --test src/`.

## 2026-11-13: launch link and session (R112, F2)
- See ../commander/handover.md, "R112 (F2) adopted". Every request needs a session (httpserver.Launch); `commander-wui link` / `open`; the daemon's token from commanderd.token in the proxy's Authorization. Tests: internal/server/session_test.go, main_test.go; the older server tests sign in first. Web contract driver updated, not run (chromium).

## the first browser round, 2026-11-12 (desk VM)
- The web contract matrix ran for the first time in a browser: headless Chromium
  156 in the desk VM (Debian 13), Node 24, `contract/run -ui web` (TestContract
  on apptest) in a copy of commander and commander-wui at HEAD with the
  goframework modules they need (the round's scripts: the coordinating session's
  scratchpad, wuib/). 23 scenarios pass, quit-f12 skipped (desktop and terminal
  only). The page's console: only Chromium's "ResizeObserver loop completed with
  undelivered notifications" (info, while scenarios resize), no error, no CSP
  violation.
- Then the session alone (the same build): no session 401, the launch link good
  once and gone from the address bar, the cookie HttpOnly and SameSite=Strict,
  a reload keeps the session, POST /logout, the page refused. The page has no
  logout control: whether it should is the owner's.
- Before goframework app-spec 5ed414d (R132) the page's WebSocket opened and its
  plugin.connect (no token: the proxy presents it at the handshake) was refused.
- Needed in the VM: node 22.6+ (web.ts is TypeScript, run by Node's type
  stripping; Debian 13's node 20 cannot), and golang.org/x/crypto for
  networking-ssh from a local file proxy (nothing fetched).

## Sign out and the session-ended notice, 2026-11-13 (apps round, queue item 4)
- The header's **Sign out** (rightmost, after Settings): `<button id="sign-out" data-ui="header.signOut" data-uis="web">Sign out</button>`, its words its name, no key. A web-only contract item (contract.json `uis: ["web"]`), so the desktop's and terminal's coverage leave it out by rule (444/444, 319/319 still). Click: `POST /logout` (same origin, credentials same-origin, redirect manual) and the notice at once, whatever the answer.
- The notice: `<div id="session-ended" role="alert" hidden>` in index.html, "Session ended" and "This page's session has ended. To open a new one, run `commander-wui open` in a terminal." (main.go's subcommand is `open`). Shown, `body[data-session="ended"]` hides every other child of body (the panes, the header's status dot, the terminals' "reconnecting…" banners, the daemon bar).
- Detection (web/src/features/session.ts, `initSession`): when the page's WebSocket closes (onDisconnected) or a dial fails (onStatus "waiting"), it probes `GET /daemon.json` (behind the session, cheap; cache no-store, redirect manual): 401, 403 or an opaque redirect = ended; anything else, or the server away (fetch fails) = the old reconnecting goes on. daemon.js's own poll of /daemon.json, refused, tells the page (event `commander:session-ended`, or html's `data-session-refused` for a page not listening yet) and stops. Ended: the client's dialling stopped (connect's `signal` aborted, `connection.close()`), daemon.js's poll and the terminals' wait-for-connection poll stop, open dialogs closed, the dot's title "Session ended".
- Bundle: before the change, the committed app.js was rebuilt byte for byte from the source at HEAD with app-client-typescript at fed14c0 (the client when it was built, 2026-11-11). The new app.js is built by web/build.sh (tsc 6.0.3, esbuild 0.28.2, Node 26.13) against the workspace's app-client-typescript, 9f36d67 now: the page also picks up R129 (connect waits for plugin.ready when offered).
- Tests: internal/server TestThePageSignsOut (the served page's Sign out and notice with `commander-wui open`, the CSS, app.js's and daemon.js's parts, the probe 200 with a session), TestTheSession (the probe 401 after logout); web/src/features/session.test.ts (endedBy; the probe refused ends the page once, the server away or answering does not; Sign out posts /logout and ends at once with no answer; daemon.js's event and flag). `node --test src/` 71 pass.
- The browser round's script: wuib/drive/commander.mjs (new; cmdsession.sh calls it in place of the shared logout.mjs): the panes, a reload, the session ended from outside the page (common.mjs endedElsewhere), a second link, then `signout(b, "commander-wui")`. Not run here (no browser on the host).
- Checks: vet linux, windows, darwin, freebsd; `go test -race` of internal/server and the main package; the contract matrix `-ui desktop,terminal` passes (24 scenarios, coverage 444/444 and 319/319). The web driver was not run (chromium): no web scenario signs out (it would end the session for the scenarios after it).

## browser round, 2026-11-13 (apps round: Sign out)
- The web contract matrix in headless Chromium in the desk VM (`contract/run -ui web`, a copy at HEAD 9d7d972 with commander at edc2c3f): 23 pass, quit-f12 skipped; console only Chromium's ResizeObserver info, no CSP violation. The session round (commander.mjs): 16/16: a session ended from another tab noticed by the page (Session ended, `commander-wui open`, no daemon bar), a second link, the header's Sign out, refused after. See commander's handover.

## the owner's follow-ups, 2026-11-13
- 95274bb: contract/readme says what a UI's own parts (Extras) are and what each UI shows when commanderd could not be started (the GUI's and the TUI's Retry, the page's bar without one). The page's icon (/logo.png, /favicon.ico) is commander's new logo (commander 07facea) and the sprite's sftp/ssh are the folder with a key (53f83d2): both served from commander's pkg/icons at run time, so app.js was not rebuilt. internal/server passes under -race. Details: ../commander/handover.md.
- 2026-11-13, second round: 5624a63, unpack's icon is `icon-unpack` (commander f87a011) in uitable.ts and keytable.ts. contract.json and app.js were rebuilt by web/build.sh: before the change the committed source rebuilt both byte for byte (app-client-typescript 9f36d67), and only the two icon names changed. The page's icon is the owner's original logo again (commander 32e0b98). node --test 71 pass; internal/server and contract pass under -race.
- 2026-11-13, third round: clone and stash are the owner's own original icons again (commander 15c7bae), served in the sprite at run time. web/build.sh reproduces the committed app.js and contract.json byte for byte, so nothing was rebuilt. node --test 71 pass; internal/server and contract pass under -race.

## 2026-11-13: Pack, SSH hosts, the computing gauge, Settings' groups and folders (the owner)
- **Pack** (commander cae00d7): the row menu's `pack` (icon-pack, dimmed `readOnly`/`noPacker`, submenu `pack`) after unpack; the `pack` menu's entries are the kinds the archive sources write (Connections.Sources' `writes`, rules.ts `packFormats`: archive sources, in order, a kind once), "<label> (<extension>)"; Ctrl+Shift+F then P "pack…" opens it at the pane; a kind asks `input.pack` ("Pack into {label}", the entry's name or the folder's for several, and the extension, added when typed without it) and starts `{kind: "pack", sources, target: the folder's child}`. Jobs: "Packing…", icon-pack. Help: "Ctrl+Shift+F then P". Scenario `contract/scenarios/pack.json` (P, Enter on Zip, Enter on the name, hello.txt.zip made).
- **SSH hosts** (connections.ts hostItems): a click opens a terminal tab running ssh there (the old page's behaviour, lost in 101e7b8); the `int` button is kept (it does the same, now redundant); no files action: the hosts' files are the SFTP menu's (the hosts are its found connections). The old page's `ext` (an external terminal) is not back: the owner's call. `noSftp` gone from the conditions.
- **Computing a folder's size**: uitable.ts `fileList.computing` (icon-gauge, "Computing size…"): pane.ts paints the gauge (commander aba379c) in the size cell, its words its tooltip and aria-label; it pulses (opacity, 1.2 s) unless `prefers-reduced-motion: reduce`.
- **Settings**: the plugins grouped by the kind each source declares (lists["settings.plugins"].groups: Disk, Archives and images, Network and cloud; another kind under its own heading; by title within; rules.ts `pluginGroups`); the footer shows "daemon's config ~/…" and "daemon's data ~/…" from Daemon.Info's new config/data (the daemon machine's folders, written from its home's ~, rules.ts `tildePath`), buttons `settings.configFolder`/`settings.dataFolder` that open the folder in a new tab of the active pane and close Settings.
- Bundle: before the change web/build.sh rebuilt the committed app.js and contract.json byte for byte (app-client-typescript 9f36d67); commanderapi.ts regenerated (the stub also now types jobsEvents' handlers with a kept event's Cursor).
- Checks: `node --test src/` 74 pass (packFormats, pluginGroups, tildePath new; the settings bar's layout); vet linux, windows, darwin, freebsd; internal/server -race. The web driver not run (chromium).

## 2026-11-13: conflicts' Rename auto, folders' Merge and New folder (the owner)
- The conflict dialog (#overwrite-dialog): "Rename…" is "Rename" (it still asks a name); **Rename auto** (`overwrite.renameAuto`, answer `rename-auto`): this and every later conflict of the job get the next free numbered name, decided in commanderd (commander f64f808, places.AutoName: report-01.txt, a-01.tar.gz, .bashrc-01, a folder's whole name). A **folder** landing on a folder of its name (copy, move, unpack, a drop) asks first, the dialog titled "Folder exists": **Merge** / **Merge all** (into it; files that conflict inside are asked as files) and **New folder** / **New folder all** (photos-01), with Skip, Skip all and Cancel. Conditions `fileConflict` and `folderConflict` (data-shows) say which buttons show; questions.ts `folderConflict` tells them apart (both sides folders).
- F2 onto a name taken: `confirm.renameTaken` ("\"{name}\" is taken" / "Rename to the next free numbered name instead ({example})?"), OK renames with `RenameRequest.auto`.
- An upload to an SSH terminal lands as name-01 when the name is taken (the daemon; nothing here).
- Scenario `contract/scenarios/conflicts.json` (an empty docs/hello.txt made first, so the copy differs: an identical target is not a conflict to vfs-operations; Rename auto makes docs/hello-01.txt; a folder twice: New folder makes docs/photos-01).
- Bundle: web/build.sh rebuilt the committed app.js and contract.json byte for byte before the change; commanderapi.ts regenerated (RenameRequest.auto).
- Checks: `node --test src/` 76 pass (conflict answers, folderConflict, autoName's rule as the daemon's).

## 2026-11-13: GoFramework UI and Code (goframework fonts.md 2.3, step A)
- mononoki is gone: internal/frontend/fonts/ (four WOFF2 and OFL.txt) deleted, its
  @font-face rules out of web/index.html (and its copy), the embed no longer lists
  `fonts`, the readme's credit replaced.
- The server serves goframework's graphics-fonts/webfonts under /fonts/
  (internal/server/server.go): each face of `webfonts.Default()` (GoFrameworkUI-* and
  GoFrameworkCode-*, Regular, Italic, Bold, Bold Italic, font/woff2, cached a year), and
  `/fonts/fonts.css`, the `webfonts.CSS("/fonts/", faces)` @font-face rules (no-cache),
  which the page links before its own <style>. Policy unchanged (default-src 'self'
  covers fonts).
- Every "Mononoki" in the page is "GoFramework Code" (the page is mono throughout, as
  before), and in src/features/terminals.ts (xterm's fontFamily) and
  src/panes/shared.ts (the width probe). Bundle rebuilt offline (tsc, esbuild as
  web/build.sh; the old source rebuilt the committed app.js byte for byte first;
  contract.json unchanged).
- Test: internal/server TestThePagesHeaders also GETs /fonts/GoFrameworkUI-Regular.woff2
  and two Code faces (font/woff2) and /fonts/fonts.css (text/css, names both families),
  and checks the page links it and names GoFramework Code, no Mononoki.
- Checked: vet on linux, windows, darwin, freebsd; `go test -race` per package (all
  pass); `node --test src/` 76 pass. No font-only failures. screen.png not re-recorded
  (the owner's rule of 2026-11-13).

## 2026-11-13: the text sizes (the owner)
- Settings has Text size and Terminal text size (`web.textSize`, `web.terminalTextSize`; selects from 70% to 200%, each with a Reset button). The keys are Ctrl+= / Ctrl+- / Ctrl+0, and Ctrl+Shift+= / - / 0 (from a terminal too). index.html's sizes are `calc(Npx * var(--text-scale))`, which main.ts sets; xterm's `fontSize` is set live. The contract gains `keys.bindings[].uis`, the fields' `uis` and `setting` ("{renderer}" keys, uitable.ts `fieldSettings`), the condition `ownText` and the scenario text-size.json. The cdp driver presses "=".
- Bundle: before the change, web/build.sh rebuilt the committed app.js and index.html byte for byte (app-client-typescript 9f36d67), and contract.json was current. All three were then rebuilt.
- Checks: `node --test src/` 82 pass; internal/server and contract pass under -race; vet on four systems; the matrix: desktop 27 pass (464/464), terminal 26 pass and text-size skipped (330/330). The web driver was not run (chromium). Details: ../commander/handover.md, "the text sizes".

## 2026-11-13: the SSH hosts' ext, clone names (the owner)
- ext (`connections.externalTerminal`, shown under the condition `localSession`) sits beside int on a host's row when the page's address is a loopback one and GET /daemon.json says `local`. It calls Desktop.Launch {kind ssh, host}. Clone names: scenario clone.json. commanderapi.ts was regenerated. The bundle was rebuilt by web/build.sh (byte for byte before each change). node --test: 83 pass. Details: ../commander/handover.md.

## 2026-11-13: xterm.js replaced by goframework's web terminal (R193, the owner)
- The terminal tabs are goframework's **terminal-web** (a new framework module): the screen (terminal/vt) runs in this server, one per tab, at `GET /terminal?id=<terminal>` (a WebSocket, behind the session and `Origins` as `/clients`), fed by the daemon's `Terminals.Output` through the server's own connection (internal/server/terminal.go `Terminal`, `relay`). The page's keys, pastes (bracketed when the shell asks) and typed text go to `Terminals.Write` one call at a time, in order, and its size goes to `Terminals.Resize`. If the stream breaks (ErrTooSlow), it is attached again on a blank screen, and the backlog repaints it. EOF is the terminal's exit and ends the session with status 0, and the tab's `exited` tells the page. If the daemon connection is lost, the session ends with "the connection to commanderd was lost", and the page shows its banner and connects again once `app.connection.connected`. `GET /terminal.js` is the component (termweb.ScriptHandler). main.go's Stop calls `CloseTerminals` (WebSockets are not http.Server's).
- web/src/features/terminals.ts mounts `GoFrameworkTerminal` (index.html loads `/terminal.js`). Its options: GoFramework Code at 13 × the Terminal text size (`setFont` live), black theme, a blinking cursor, `links: "click"` (as the web-links addon), the `keys` hook for an exited terminal (any key closes it), Ctrl+Shift+C/V and the `inTerminal` chords. Tabs, the reconnect banner, the session-ended stop (waitConnected), the context menu (copy, paste, clear scrollback, close), the drop menu (paste names or paths, typed as is; upload to an SSH host) and titles (OSC 0/2 → setTab) are all kept.
- Deleted: internal/frontend/vendor/xterm/ (xterm.js, four addons, xterm.css, LICENSE), the embed's `vendor`, the readme's notice (the page ships no third-party code now). contract/drivers/web.ts reads a terminal's text through `GoFrameworkTerminal.of(element).text()` (it read `.xterm-rows`).
- Bundle: web/build.sh (app.js 225.6 KB). contract.json came out unchanged, so the data-ui items are the same.
- Checks: `node --test src/` 83 pass; `go test -race` internal/server (new TestATerminalTab with a fake Terminals: output drawn, keys in order, a bracketed paste, a resize, a broken stream attached again, the exit status 0, the connection lost; TestTheTerminalNeedsAName; security_test now GETs /terminal.js), the main package and contract; vet linux, windows, darwin, freebsd; the matrix `-ui desktop,terminal`: desktop 28 pass (465/465), terminal 27 pass and text-size skipped (331/331). **Not run:** the web driver (chromium; no browser on the host), so the tabs have not been seen in a browser yet: the first browser round (desk VM) should run `contract/run -ui web` (terminal-tab) and try a shell by hand: vim, htop, less with the wheel, a selection copied, a URL clicked, CJK and emoji, Ctrl+Shift+= / -.

## 2026-11-13 (evening): terminal links open on Ctrl+click (the owner)
- The owner's answer to R193: a link in a terminal tab opens on **Ctrl+click** (Cmd+click on macOS), not a plain click. web/src/features/terminals.ts mounts the terminal with `links: "modifier"` (was `"click"`); a hovered link's tooltip says "(Ctrl+click opens it)", and a plain click selects as in any other text. Bundle rebuilt (web/build.sh); contract.json came out unchanged (no contract item or test assumed a plain click).
- Checks: `node --test src/` 83 pass; `go test -race` internal/server and the main package; vet linux, windows, darwin, freebsd; the matrix `-ui desktop,terminal`: desktop 28 pass (465/465), terminal 27 pass and text-size skipped (331/331). **Not run:** the web driver (chromium), so Ctrl+click has not been tried in a browser: the desk VM round should click a URL in a terminal tab both ways (plain: selects; Ctrl: opens).

## 2026-11-13 (night): the web menus have a cursor (VM round's pack failure)
- The desk VM round's `-ui web` failed pack: the page's menus took only letters, so Enter in the pack menu (its kinds of archive have no letter) did nothing. Now every menu in #ctx-menu / #ctx-submenu (the panes' and the features' builders) has a cursor, as the desktop's (desktop-ui chrome PopupMenu) and the terminal's: on the first item that can take it as a menu or submenu opens; Up/Down step over separators, dimmed, inert and header rows and wrap; Home/End; Enter picks (runs, or opens the submenu); Right opens the cursor's submenu, Left closes it; Escape closes the menu as before; the pointer moves the cursor (one lit row, `.item.cursor` styled as `:hover`). Letters still pick. From a terminal tab the menu's keys are the menu's while it shows. Code: web/src/panes/menu.ts (`stepCursor`, `cursorAtFirst`, `menuKey`, `menuChord`), panes/keys.ts (the dispatcher routes them before the panes' bindings), features/menu.ts (calls cursorAtFirst), index.html (the cursor's CSS).
- Test: web/src/panes/menu.test.ts (fails before: menu.ts had no cursor). Bundle rebuilt by web/build.sh (app.js 226.9 KB); contract.json unchanged.
- Checks: `node --test src/` 87 pass; `go test -race ./...`; vet linux, windows, darwin, freebsd; the matrix `-ui desktop,terminal`: desktop 28 pass (465/465), terminal 27 pass and text-size skipped (331/331). **Not run:** `-ui web` (chromium; no browser on the host): the next desk VM round should run `contract/run -ui web` (pack) and walk a menu with the arrows by hand.

## 2026-11-13 (night): a reattached terminal answers no stale requests (R194)
- The VM round's bug: a page reloaded, or a stream that broke, attached again and drew the backlog Terminals.Output starts with; terminal-web answered the requests in it (DA, DSR, OSC 10/11, DECRQM from vim, top or less) again, and the shell got `2RR1;10;0c10;rgb:...` typed at its prompt. Framework fix: terminal-web 93d6d88, `Session.Replay` (drawn, no answers).
- internal/server/terminal.go `copyOutput` replaces io.Copy: on every attach (the first one of a reloaded page too) the stream is replayed until it is quiet for 100 ms, or 256 KiB (the daemon's backlog) or 2 s went by; then Write as before. That is a guess: **commander's Terminals.Output does not say where its backlog ends.** Next step (in commander, once its history work is done): Output tells the backlog's length (or a mark between it and live output), and copyOutput replays exactly that. Until then, a request a program makes in the first 100 ms after a page attaches goes unanswered (it times out; vim and less then carry on).
- Test: internal/server TestAnAttachedTerminalAnswersOnlyNewRequests (fails with io.Copy: the shell got `\x1b[?62;22c`...). Checks: `go test -race ./...`; vet linux, windows, darwin, freebsd. **Not run:** a browser (the next desk VM round: reload a page with vim open in a terminal tab, then type at the shell).
- The commander IDs cited above were translated to its rewritten history (commander/handover.md's table; 9 citations).

## 2026-11-13: R194 exactly, the backlog's length from commanderd
- commander 8022e90: a stream of Terminals.Output begins with an 8-byte header, the backlog's length (commanderapi.OutputHeader / ReadOutputHeader). 879db92 here: internal/server/terminal.go `copyOutput` reads it, replays exactly that many bytes with terminal-web's `Session.Replay`, and writes the rest with `Write`. The guess of the night before (replay until 100 ms of quiet, at most 256 KiB or 2 s) is gone, so a request a program makes right after a page attaches is answered too.
- A stream without the header (a commanderd older than this server) ends the tab's session with ErrOutputHeader's text and is not attached again. No compatibility is kept either way: commanderd and the three UIs are built and released together.
- Tests: internal/server TestAnAttachedTerminalAnswersOnlyNewRequests (the backlog and a new request in one read: only the new one answered; fails with the guess), TestAnOlderDaemonIsSaid; TestATerminalTab's streams send the header.
- Checks: `go test -race ./...`; vet on linux, windows, darwin, freebsd; the matrix `-ui desktop,terminal` (the matrix -ui desktop,terminal: desktop 28 pass, 465/465; terminal 27 pass and text-size skipped, 331/331). **Not run:** a browser. R194's check to close is still the desk VM round: reload a page with vim open in a terminal tab, then type at the shell.

## Sign-in off by default, 2026-11-14 (the owner; goframework R216)
- **The launch-link sign-in is off by default.** `commander-wui open` opens `http://127.0.0.1:50001/`, `link` prints it, the start line on a terminal prints it; no key file is made. Any user account on the machine reaches the page (and the files, terminals); Hosts (421) and Origins (403) stay on, on or off.
- **Turning it on:** `"signIn": true` in `~/.config/commander/commander-wui.json`, `COMMANDER_WUI_SIGNIN=true`, or `--sign-in` anywhere on the command line (`link`/`open` take it too, needed when the setting is not in the file). On, behaviour is exactly as before (R112).
- **How:** main.go (`Config.SignIn`, `signInFlag`, `giveLink` plain address with off, `openAddress` through system-open's URI); internal/server/server.go (`Config.SignIn` → `LaunchSettings.Off: !SignIn`, networking-http-server 0ab4307; `GET /sign-in` answers `{"on": bool}`, no-store, behind Require). The page: `#sign-out` is `hidden` in index.html (with a `[hidden]` rule beating `header .header-btn`'s display); features/session.ts `askSignIn` (called from main.ts) fetches /sign-in and shows Sign out only when on (a 401 is a session already over); `end` and `check` do nothing unless sign-in is on, so daemon.js's refusal flag/event and the probe end nothing with it off. The contract's web driver works either way (`commander-wui link` prints the plain address when off). Page and contract.json rebuilt with web/build.sh (no sourcemap).
- **Tests:** internal/server TestSignInOff (every path 200 without a cookie, /sign-in off, the link plain, the WebSocket reaches the daemon with its token and no cookie, logout harmless, another name 421, another site's WebSocket 403), TestSignInOnTellsThePage; the older server tests set `SignIn: true`; TestThePageSignsOut checks the button `hidden`, its CSS and app.js's `/sign-in`; main_test TestSignInFlag, TestTheLinkCommandsBothWays; web session.test.ts: the old tests with sign-in on, plus sign-in off (nothing ends the page, no probe) and askSignIn (off, on, 401). `node --test src/` 89 pass.
- **Not run:** a browser (the contract matrix in the desk VM).

## No Sign out, 2026-11-14 (the owner)
- **No Sign out in the page, with sign-in on or off.** The header's `#sign-out` (`data-ui="header.signOut"`, web-only) and its CSS are gone from web/index.html; contract/contract.json regenerated by web/build.sh (the `header.signOut` item gone; no scenario or driver named it). features/session.ts: no click handler, `setSignIn` only records; the Session ended notice and the guarded `end`/`check` stay for sign-in on (a session ends by idle, 12 h, and lifetime, 7 days, or a server restart). The server keeps `POST /logout` (harmless, unlinked; TestTheSession still uses it to end a session) and `GET /sign-in`.
- Tests: internal/server TestThePageSaysTheSessionEnded (was TestThePageSignsOut: no `id="sign-out"`, `header.signOut` or "Sign out" in the page, app.js without `"/logout"` or `"sign-out"`, the notice and `/sign-in` kept); web session.test.ts (the Sign out test replaced by one checking nothing looks up `#sign-out` or posts /logout; askSignIn without the button). `node --test src/` 89 pass; `go test -race ./...`; vet linux, windows, darwin, freebsd.
- The coordinator's browser scripts (wuib/drive/commander.mjs, outside this repo) clicked Sign out: they need to end the session another way (a restart of commander-wui, or POST /logout from the script).

## The owner's feedback, 2026-11-14: Light by default; a terminal tab's folder bar
- **Light is the default theme** (web/src/features/themes.ts `defaultTheme`): index.html's `:root` palette is now Light's (marked "light (default)") and Dark is `body[data-theme="dark"]`, so the first paint before the workspace arrives is light too; Settings lists Light first, "Light (default)". contract.json's `themes.web.default` is "light". The themes scenario picks Dark first (picking Light, already shown, would change nothing). The desktop's and the terminal's defaults are unchanged.
- **A terminal tab keeps the path row** (pane.ts showTerminal; the list, columns and toolbar stay hidden): the shell's folder as commanderd follows it (`TerminalState.folder`, "—" while not known), Back, Forward, Up, Refresh (web/src/panes/termnav.ts: `terminalButtons`, `terminalHistory`, `terminalTarget`; chrome.ts `renderTerminalPath`, `go`, `terminalGo`). Back, Forward, Up are dimmed unless the shell is `ready` (at its prompt, nothing typed on it) and there is somewhere to go; Refresh until it exits. Each calls `Terminals.Navigate` (back, forward, up, refresh; a history entry picked from Back's or Forward's right-click or hold: `history` with its index; the path's menu: copy the folder, CD into… `folder`, a relative path from the shell's folder). Nothing is typed by the page: commanderd types the cd (commander's handover, "terminals follow their shell").
- **The tab's name is commanderd's** (`Display`: a local terminal's folder name; an SSH one's host): terminals.ts no longer takes the shell's OSC title (`onTitle` and the setTab retitle gone).
- New condition `shellBusy` (uitable.ts) on pathRow.back, forward, up (index.html `data-dimmed`); scenario contract/scenarios/terminal-folder.json; the runner gives the daemon bash as SHELL when there is one (commander hooks bash, not sh).
- No new keys: Alt+Left and the others still go to the shell inside a terminal.
- Tests: web/src/panes/termnav.test.ts (the enabling rules, the history lists, CD into's target, the path row kept, no onTitle); themes.test.ts and workspace.test.ts for Light. Checks: `node --test src/` 94 pass; `go test -race` of the main package and internal/server; vet on linux, windows, darwin, freebsd; the contract matrix `-ui desktop,terminal`: desktop 29 pass (465/465), terminal 28 pass and text-size skipped (331/331), terminal-folder included. Page rebuilt by web/build.sh (no sourcemap).
- **Not run:** the web driver (`-ui web`): the desk VM, the one with Chromium, was held by another session's round. The next desk VM round should run `contract/run -ui web` (terminal-folder, themes) and try a terminal tab by hand: cd around, Back/Forward/Up, vim open (buttons dimmed).

## The quick viewer's syntax colours and format for reading, 2026-11-14 (the owner; goframework R217)
- **On demand, no keys.** Two toggles in the quick viewer's header before the ☰ (index.html `qv-colours-*` `quickViewer.colours`, icon-palette; `qv-format-*` `quickViewer.format`, icon-indent), shown with a text or hex view; colours dimmed with no language or in hex, format without a layout (JSON, XML) or in hex; `active` (and aria-pressed) while on. The ☰ has `language` (submenu `viewerLanguage`: plain then commanderd's languages, the one in use checked; picking one colours by it, plain none, a layout goes). New conditions viewerNoLanguage, viewerColoured, viewerNoLayout, viewerFormatted (uitable.ts); contract.json regenerated.
- **How:** a text shown is held as commanderd's view (`Files.View`, commanderapi 1.1.0, aborted with the load): its first update names the language, told in the status line's mode ("42% wrap · json, coloured · formatted", viewercolours.ts statusMode). Colours: `Colouring` (viewercolours.ts) asks `Files.Colours` by 32 KiB blocks as rows draw, one fetch a block, 256 kept, a block from a guessed state asked again after 400 ms up to 30 times; the rows' parts cut by kind (`pieces`, the match on top) into `syn-<kind>` spans, coloured by `--syn-*` variables per theme (light, dark, both high-contrast). Nothing is lexed in the browser: porting the lexers to TypeScript would duplicate 13 lexers and their tests, and the daemon's checkpoints make a window anywhere cost a few hundred lines. Format: a second `Files.View` with `format`; its progress in the status line ("formatting 34%") with Stop; ready, a second TextView reads the layout (`Files.Read` with `view`) over the file's own (hidden, kept); off, back to it. Hex shows the file's own bytes (a layout goes first). The colours choice is kept for the pane's next file with a language (as wrap and numbers); off at first.
- **Scenario** contract/scenarios/quick-view-format.json (fixture docs/notes/data.json, one-line JSON): both toggles dimmed on todo.txt; on data.json Format lays it out ("  \"name\": \"commander\","), colours lit, the file unchanged, language plain dims both and the layout goes, json back, hex dims both.
- **Tests:** web/src/features/viewercolours.test.ts (absolute, kindName, pieces, statusMode, Colouring's blocks and re-asks); `node --test src/` 100 pass; internal/server under -race; vet on linux, windows, darwin, freebsd. Page rebuilt by web/build.sh (no sourcemap); commanderapi.ts regenerated (`stub -typescript ... -events Jobs=JobsEvents -values SyntaxKinds,ColoursLimit,ColoursLine,FormatLimit,FormatGrowth`).
- **Not run:** the web driver (`-ui web`, Chromium in the desk VM): quick-view-format there waits for the next desk VM round. Not seen in a browser.

## 2026-11-20: R202/R194 checked in real use
- The pre-try gate (commander/e2e/smoke/vm.py, commander 76b3d11) now checks it on every run: vim open in a terminal tab, the connection dropped and back, vim quit, dropped and back again, then nothing typed at the shell. For the GUI and TUI the connection goes through a relay that drops it; for the web the page is reloaded and the server restarted. It PASSES (the codemodify scratchpad cmdgate/pt-r202c/). No code changed here. Details: ../commander/handover.md.

## 2026-11-20: R211, destructive questions default to Cancel
- Delete (the menu's and F8's), Remove sync pairing and remove connection open with Cancel as the default and the focus. OK and Delete keep their look and place. The contract prompts' `default` holds the three UIs together. The gate PASSES at scale 1.75. Details: ../commander/handover.md.

## 2026-11-21: delete follows the setting, the trash view
- Settings' "Delete (F8)": Move to the trash (default) or Delete for good. The question, action and progress words follow it (always for good in archives and on connections). A Trash dialog (Ctrl+Shift+F then B) lists the daemon's trash with Restore and Remove for good per item and Empty the trash. Details: ../commander/handover.md.
