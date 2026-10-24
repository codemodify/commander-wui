// Package server hosts the commander web renderer's backend. It serves the
// embedded SPA and reverse-proxies Connect RPC calls to the daemon.
package server

import (
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync/atomic"

	"github.com/codemodify/commanderd/pkg/columns"
	"github.com/codemodify/commanderd/pkg/icons"
)

// Handler builds the web renderer's HTTP handler.
//
// spa is the embedded SPA filesystem (must contain index.html). daemonAddr
// is the initial commanderd address, e.g. "127.0.0.1:50000"; the SPA can
// retarget the proxy at runtime via POST /api/daemon.
func Handler(spa embed.FS, daemonAddr string) (http.Handler, error) {
	target, err := parseDaemon(daemonAddr)
	if err != nil {
		return nil, err
	}
	var current atomic.Pointer[url.URL]
	current.Store(target)

	proxy := &httputil.ReverseProxy{
		Director: func(req *http.Request) {
			u := current.Load()
			req.URL.Scheme = u.Scheme
			req.URL.Host = u.Host
			req.Host = u.Host
		},
	}

	staticFS, err := fs.Sub(spa, "frontend")
	if err != nil {
		return nil, err
	}

	mux := http.NewServeMux()
	mux.Handle("/commander.v1.Commander/", proxy)
	// Terminal WebSocket: httputil.ReverseProxy transparently upgrades
	// HTTP/1.1 Upgrade requests (Go >= 1.12), so the browser's native
	// WebSocket talks straight to the daemon through this proxy.
	mux.Handle("/ws/", proxy)
	// /files streams arbitrary VFS content (images, PDFs) through the
	// daemon — used by the quick-viewer's <img> / <embed>. Range, ETag,
	// 304, and 206 are forwarded transparently by the reverse proxy.
	mux.Handle("/files", proxy)
	mux.HandleFunc("/api/daemon", func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{"addr": current.Load().Host})
		case http.MethodPost:
			var body struct{ Addr string }
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			next, err := parseDaemon(body.Addr)
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			current.Store(next)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{"addr": next.Host})
		default:
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})
	mux.HandleFunc("/columns.json", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(columns.Default)
	})
	// Serve the shared icon sprite. Renderers pull the exact same glyphs the
	// Fyne side consumes through `icons.<Name>`.
	spriteBytes := []byte(icons.Sprite())
	mux.HandleFunc("/icons.sprite.svg", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/svg+xml")
		w.Header().Set("Cache-Control", "no-cache")
		_, _ = w.Write(spriteBytes)
	})
	// Serve the shared commander logo. Same file the tray sidecar
	// reads via icons.ReadPNG("logo") so every surface is visually
	// consistent. Only PNG is shipped — SVG was dropped after a
	// cleanup, browsers favicon PNG fine.
	logoPNG := icons.ReadPNG("logo")
	// Content-hash for the favicon URL — embedded in index.html on
	// the fly. Browsers cache favicons aggressively (often ignoring
	// Cache-Control), so changing the URL when the bytes change is
	// the only reliable way to make them refetch after a logo
	// update. Short hash (8 hex chars) keeps the rendered HTML
	// readable.
	logoSum := sha256.Sum256(logoPNG)
	logoVer := hex.EncodeToString(logoSum[:])[:8]
	serveLogo := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		// When the request carries our content-hash query string
		// it's safe to cache aggressively — the URL itself
		// invalidates whenever the bytes change. Otherwise be
		// conservative.
		if r.URL.Query().Get("v") == logoVer {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		_, _ = w.Write(logoPNG)
	}
	mux.HandleFunc("/logo.png", serveLogo)
	// /favicon.ico is the default path every browser hits BEFORE
	// parsing index.html. Without an explicit handler it falls
	// through to the SPA index.html, which the browser sees as
	// text/html and ignores. Serve the PNG bytes here under the .ico
	// path — every modern browser accepts a PNG payload regardless
	// of the URL extension.
	mux.HandleFunc("/favicon.ico", serveLogo)
	mux.Handle("/", spaHandler(staticFS, logoVer))
	return mux, nil
}

func parseDaemon(addr string) (*url.URL, error) {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		return nil, &url.Error{Op: "parse", URL: addr, Err: errEmptyAddr}
	}
	if !strings.Contains(addr, "://") {
		addr = "http://" + addr
	}
	u, err := url.Parse(addr)
	if err != nil {
		return nil, err
	}
	if u.Host == "" {
		return nil, &url.Error{Op: "parse", URL: addr, Err: errEmptyAddr}
	}
	if u.Scheme == "" {
		u.Scheme = "http"
	}
	return u, nil
}

var errEmptyAddr = &simpleErr{"empty daemon address"}

type simpleErr struct{ s string }

func (e *simpleErr) Error() string { return e.s }

// spaHandler serves static assets, falling back to index.html for unknown
// paths — the minimal SPA routing. index.html gets a tiny rewrite so
// the favicon URL carries the current logo content-hash; that's the
// only way to defeat the browser's persistent favicon cache after a
// logo update.
func spaHandler(f fs.FS, logoVer string) http.Handler {
	fileServer := http.FileServer(http.FS(f))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Disable caching for every static asset so reloading the page
		// after a renderer rebuild always picks up the latest CSS/JS
		// without a hard-refresh dance.
		w.Header().Set("Cache-Control", "no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		// If the requested path exists in the fs, serve it; otherwise fall back.
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p == "" {
			p = "index.html"
		}
		// Only index.html gets rewritten — every other static asset
		// (CSS, JS, fonts) streams through ServeFileFS unchanged.
		if p == "index.html" {
			serveRewrittenIndex(w, r, f, logoVer)
			return
		}
		if _, err := fs.Stat(f, p); err == nil {
			fileServer.ServeHTTP(w, r)
			return
		}
		// Fallback to index for unknown paths (SPA routing).
		serveRewrittenIndex(w, r, f, logoVer)
	})
}

// serveRewrittenIndex reads index.html out of the embedded fs, swaps
// the favicon href to include a cache-busting ?v=<hash>, and writes
// the result. Doing it on the response side (not at build time) keeps
// the source HTML simple — the hash only exists in the binary's
// runtime knowledge of pkg/icons.
func serveRewrittenIndex(w http.ResponseWriter, _ *http.Request, f fs.FS, logoVer string) {
	r, err := f.Open("index.html")
	if err != nil {
		http.Error(w, "index.html missing", http.StatusInternalServerError)
		return
	}
	defer r.Close()
	body, err := io.ReadAll(r)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	versioned := fmt.Sprintf("/logo.png?v=%s", logoVer)
	html := strings.ReplaceAll(string(body), `href="/logo.png"`, fmt.Sprintf(`href="%s"`, versioned))
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = io.WriteString(w, html)
}
