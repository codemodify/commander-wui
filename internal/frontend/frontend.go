// Package frontend is the web renderer's page, built from ../../web by
// web/build.sh: index.html, the bundled app.js, xterm.js and the fonts.
package frontend

import "embed"

// Files are the page's files.
//
//go:embed index.html app.js app.js.map vendor fonts
var Files embed.FS
