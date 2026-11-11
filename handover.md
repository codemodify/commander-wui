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
