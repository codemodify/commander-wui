// Package frontend is the web renderer's page, built from ../../web by
// web/build.sh: index.html, the bundled app.js, and xterm.js.
package frontend

import "embed"

// Files are the page's files.
//
//go:embed index.html app.js daemon.js vendor
var Files embed.FS
