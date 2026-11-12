# handover

commander-wui is one of commander's three UIs (a TypeScript page on
app-client-typescript, served by a Go server that passes its WebSocket on
to commanderd). The four repositories are handed over together: read
`../commander/handover.md`, which covers commander, commander-gui,
commander-tui and commander-wui, and its rows in goframework's ledger,
`/home/user/go/src/goframework.io/app-requests.md`.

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
