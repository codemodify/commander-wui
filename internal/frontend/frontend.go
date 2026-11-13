// Package frontend is the web renderer's page, built from ../../web by
// web/build.sh: index.html, the bundled app.js, and daemon.js. The terminal
// tabs' component, terminal.js, is goframework's (terminal-web), served by
// internal/server.
package frontend

import "embed"

// Files are the page's files.
//
//go:embed index.html app.js daemon.js
var Files embed.FS
