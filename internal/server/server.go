// Package server is commander-wui's HTTP side: it serves the page, passes
// the page's WebSocket on to commanderd (one port to reach, the daemon's
// own staying on the loopback interface), and serves files' bytes for the
// page's pictures, PDFs and downloads, reading them from the daemon as a
// client of its own.
//
// It answers only to its own names (Config.Listen's and Config.Hosts): a
// page of another site whose name was pointed at this machine (DNS
// rebinding) is refused, 421 (httpserver.Hosts), and cannot read /files. It
// passes on only its own page's WebSocket: one opened by a page of any
// other origin is refused, 403 (httpserver.Origins, given
// httpserver.OriginsOf of the same names); the page's Origin goes on to the
// daemon, which checks it again against the origins it lists (R25). The
// page is served by httpserver.Page (ETags, 304s), and every answer carries
// httpserver.SecurityHeaders: the page loads, runs and connects to its own
// origin only (Policy), no other site may frame it or take its answers in
// (R38, the owner lifted the pin, 2026-11-12). Sign-in (httpserver.Launch)
// is off by default (the owner, 2026-11-14; goframework R216): every
// request goes on, and any user account on the machine reaches the page;
// Hosts and Origins stay on either way. With Config.SignIn every request
// needs a session: the person opens a link carrying a launch token (Link),
// good once, which the browser exchanges for a session cookie (HttpOnly,
// SameSite=Strict); POST /logout ends it, and the page's WebSocket with
// it (unlinked: no page has Sign out, the owner 2026-11-14; a session
// ends by idle and lifetime). GET /sign-in tells the page which
// ({"on": bool}), so that it shows Session ended only with a session. The page's WebSocket goes on to the daemon with the
// token the daemon admits WebSocket clients by (Config.Token), never the
// session cookie.
//
// The page's terminal tabs are goframework's web terminal (terminal-web):
// GET /terminal.js is its component, and GET /terminal?id=<terminal> a
// WebSocket a tab, whose screen runs here, fed by the daemon's
// Terminals.Output through the server's own connection; the page's keys,
// pastes and size go back to Terminals.Write and Resize (Terminal).
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"path"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	api "github.com/codemodify/commander/commanderapi"
	"github.com/codemodify/commander/pkg/columns"
	"github.com/codemodify/commander/pkg/icons"
	client "goframework.io/app-plugin/client"
	_ "goframework.io/app-spec/protocol/transport/websocket" // Daemon is a ws:// address
	"goframework.io/graphics-fonts/webfonts"
	httpserver "goframework.io/networking-http-server"
	termweb "goframework.io/terminal-web"
)

// Policy is the page's Content-Security-Policy: httpserver.PagePolicy with
// object-src 'self' in place of 'none', since the quick viewer shows a PDF
// in an <embed> of /files (whose answer is itself sandboxed).
var Policy = strings.Replace(httpserver.PagePolicy, "object-src 'none'", "object-src 'self'", 1)

// Config is what the server needs.
type Config struct {
	// Daemon is commanderd's clients' WebSocket: "ws://127.0.0.1:50000/clients".
	Daemon string
	// Page is the page's files (frontend.Files).
	Page fs.FS
	// Log hears what goes wrong.
	Log func(format string, v ...any)
	// Listen is where the server is reached, "127.0.0.1:50001": on the
	// loopback interface, its names are localhost, 127.0.0.1 and [::1] at
	// that port (httpserver.LoopbackNames).
	Listen string
	// Hosts are more names it answers to ("files.example.lan:50001"), for
	// a server reached through a proxy or by another name.
	Hosts []string
	// Version is the server's own, given to the daemon at its handshake.
	Version string
	// Key signs the launch links (32 bytes or more), so that another
	// program holding it (commander-wui link) makes them too; empty: a key
	// of the server's own.
	Key []byte
	// Token is the token the daemon admits WebSocket clients by
	// (commanderd.token), read at each connection made: the server's own,
	// and each page's passed on.
	Token func() (string, error)
	// SignIn turns the launch link's sign-in on: off by default, every
	// request goes on without a session (Hosts and Origins still checked).
	SignIn bool
	// Ensure, when given, makes sure the daemon runs before the first
	// connection (goframework R115's ensure.Daemon: started when it is
	// not), calling starting when it starts it; its error is what the page
	// says (GET /daemon.json, daemon.js), and it is tried again, after 5 s,
	// then up to a minute apart. Once connected, the server only dials: a
	// daemon stopped on purpose is not started again.
	Ensure func(ctx context.Context, starting func()) error
}

// DaemonNote is what GET /daemon.json says of commanderd while it is not
// reached for a reason other than dialling: "Starting commanderd…", or why
// it could not be started (Problem); Note "" when there is nothing to say.
type DaemonNote struct {
	Note    string `json:"note"`
	Problem bool   `json:"problem"`
	// Local tells the daemon's address is this machine's loopback, so the
	// daemon runs where this server does: with the page's own address a
	// loopback one, the page is a local session, whose SSH hosts' "ext"
	// opens a terminal on the person's desktop.
	Local bool `json:"local"`
}

// Server is the handler, and its connection to the daemon for files.
type Server struct {
	config  Config
	handler http.Handler
	launch  *httpserver.Launch
	daemon  atomic.Pointer[client.Connection]
	note    atomic.Pointer[DaemonNote]
	// local: the daemon's address is on this machine's loopback
	local bool
	// terminals: the terminal tabs' WebSockets
	terminals *termweb.Server
}

// loopback tells whether a host name or address is this machine's
// loopback: localhost, 127.0.0.0/8, ::1.
func loopback(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	address, err := netip.ParseAddr(host)
	return err == nil && address.Unmap().IsLoopback()
}

// New returns the server; Connect makes its connection to the daemon. A
// name in Hosts that is not a Host value (host[:port]) is an error, and so
// is a server with no names: one listening off the loopback interface with
// no Hosts.
func New(config Config) (_ *Server, err error) {
	target, err := url.Parse(config.Daemon)
	if err != nil || (target.Scheme != "ws" && target.Scheme != "wss") {
		return nil, fmt.Errorf("the daemon's address %q is not a ws:// or wss:// URL", config.Daemon)
	}
	if _, err := fs.Stat(config.Page, "index.html"); err != nil {
		return nil, err
	}
	page, err := httpserver.Page(config.Page, httpserver.PageSettings{}) // app.js keeps its name: none is hashed
	if err != nil {
		return nil, err
	}
	if config.Token == nil {
		config.Token = func() (string, error) { return "", nil }
	}
	thisRef := &Server{config: config, local: loopback(target.Hostname())}

	defer func() { // Hosts and OriginsOf panic on a name that is not a Host value
		if problem := recover(); problem != nil {
			err = fmt.Errorf("the server's names (listen %q, hosts %q): %v", config.Listen, config.Hosts, problem)
		}
	}()
	names := append(httpserver.LoopbackNames(config.Listen), config.Hosts...)
	if len(names) == 0 { // Hosts would refuse every request
		return nil, fmt.Errorf("the server's address %q is not on the loopback interface: give the names it is reached by in hosts", config.Listen)
	}
	// the cookie named after the port: cookies are not kept to a port, so
	// two commander-wui (two users') on one machine keep apart
	_, port, _ := net.SplitHostPort(config.Listen)
	thisRef.launch, err = httpserver.NewLaunch(httpserver.LaunchSettings{Off: !config.SignIn, Cookie: "commander-wui-" + port, Key: config.Key})
	if err != nil {
		return nil, err
	}
	origins := httpserver.Origins(httpserver.OriginsOf(config.Listen, config.Hosts...)...)
	mux := httpserver.NewMux(httpserver.Hosts(names...), httpserver.SecurityHeaders(Policy), httpserver.Recover(nil), thisRef.launch.Require)
	mux.Handle("GET /", page) // index.html, app.js, daemon.js
	// the page's typefaces, GoFramework UI and Code (goframework's
	// graphics-fonts/webfonts): each face's WOFF2 under /fonts/, and
	// /fonts/fonts.css, their @font-face rules, which the page links
	faces := webfonts.Default()
	mux.Handle("GET /fonts/", http.StripPrefix("/fonts/", webfonts.Handler(faces)))
	mux.Handle("GET /fonts/fonts.css", webfonts.Stylesheet("/fonts/", faces))
	sprite := []byte(icons.Sprite())
	mux.HandleFunc("GET /icons.sprite.svg", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/svg+xml")
		w.Write(sprite)
	})
	logo := icons.ReadPNG("logo")
	for _, pattern := range []string{"GET /logo.png", "GET /favicon.ico"} {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "image/png")
			w.Write(logo)
		})
	}
	mux.HandleFunc("GET /columns.json", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(columns.Default)
	})
	// "GET /clients", not "/clients": beside "GET /" the latter panics (the
	// two patterns overlap without one being more specific)
	mux.Handle("GET /clients", origins(thisRef.proxy(target)))
	// the terminal tabs: goframework's web terminal, a WebSocket a tab
	mux.Handle("GET /terminal.js", termweb.ScriptHandler())
	thisRef.terminals = termweb.Handler(thisRef.Terminal, termweb.MaxSessions(256))
	mux.Handle("GET /terminal", origins(thisRef.terminals))
	mux.HandleFunc("GET /sign-in", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		fmt.Fprintf(w, "{\"on\":%t}\n", !thisRef.launch.Off())
	})
	mux.Handle("POST /logout", origins(thisRef.launch.Logout()))
	mux.HandleFunc("GET /files", thisRef.serveFile)
	mux.HandleFunc("GET /daemon.json", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		note := thisRef.Note()
		note.Local = thisRef.local
		json.NewEncoder(w).Encode(note)
	})
	thisRef.handler = mux
	return thisRef, nil
}

// Link returns the page's address base ("http://127.0.0.1:50001/") with a
// new launch token, good once, for ten minutes; base itself with sign-in
// off.
func (thisRef *Server) Link(base string) (string, error) { return thisRef.launch.Link(base) }

// ServeHTTP serves a request.
func (thisRef *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	thisRef.handler.ServeHTTP(w, r)
}

// Note is what the page is told of commanderd (GET /daemon.json).
func (thisRef *Server) Note() DaemonNote {
	if note := thisRef.note.Load(); note != nil {
		return *note
	}
	return DaemonNote{}
}

// ensure runs Config.Ensure until the daemon runs or ctx ends, telling the
// page meanwhile.
func (thisRef *Server) ensure(ctx context.Context) {
	wait := 5 * time.Second
	for ctx.Err() == nil {
		err := thisRef.config.Ensure(ctx, func() { thisRef.note.Store(&DaemonNote{Note: "Starting commanderd…"}) })
		if err == nil {
			thisRef.note.Store(nil)
			return
		}
		if ctx.Err() != nil {
			return
		}
		thisRef.note.Store(&DaemonNote{Note: err.Error(), Problem: true})
		thisRef.config.Log("starting commanderd: %v", err)
		select {
		case <-ctx.Done():
		case <-time.After(wait):
		}
		wait = min(2*wait, time.Minute)
	}
}

// Connect connects to the daemon as a client, again whenever the connection
// ends, until ctx ends; it does not wait for the first connection. With
// Config.Ensure, the daemon is started first when it does not run.
func (thisRef *Server) Connect(ctx context.Context) {
	go func() {
		if thisRef.config.Ensure != nil {
			thisRef.ensure(ctx)
		}
		for ctx.Err() == nil {
			token, err := thisRef.config.Token()
			var connection *client.Connection
			if err == nil {
				connection, err = client.Connect(ctx, client.Options{Address: thisRef.config.Daemon, Name: "web-server", Version: thisRef.config.Version, Token: token})
			}
			{
				if err == nil {
					thisRef.daemon.Store(connection)
					select {
					case <-connection.Done():
					case <-ctx.Done():
					}
					thisRef.daemon.Store(nil)
					connection.Close()
					continue
				}
			}
			thisRef.config.Log("connecting to commanderd: %v", err)
			select {
			case <-ctx.Done():
			case <-time.After(5 * time.Second):
			}
		}
	}()
}

// proxy passes the page's WebSocket on to the daemon with the page's Origin
// as the browser sent it, so the daemon's own check (its Origins,
// app.ClientsConfig.Origins: this server's address by default) refuses what
// Origins let through by mistake, 403, which comes back to the browser as it
// is. A
// handshake with no Origin is a program's, not a page's (a browser always
// sends one): it goes on as one, as it could reach the daemon directly (R25).
// It presents the daemon's token (Config.Token) in place of any the request
// carried, and the session cookie stays here.
func (thisRef *Server) proxy(target *url.URL) http.Handler {
	upstream := *target
	upstream.Scheme = map[string]string{"ws": "http", "wss": "https"}[target.Scheme]
	return &httputil.ReverseProxy{
		Rewrite: func(request *httputil.ProxyRequest) {
			request.Out.URL.Scheme, request.Out.URL.Host, request.Out.URL.Path = upstream.Scheme, upstream.Host, upstream.Path
			request.Out.URL.RawPath = ""
			request.Out.Host = upstream.Host
			request.Out.Header.Del("Cookie")
			request.Out.Header.Del("Authorization")
			if token, err := thisRef.config.Token(); err != nil {
				thisRef.config.Log("the daemon's token: %v", err)
			} else if token != "" {
				request.Out.Header.Set("Authorization", "Bearer "+token)
			}
		},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			thisRef.config.Log("passing a page's connection on to commanderd: %v", err)
			http.Error(w, "commanderd cannot be reached", http.StatusBadGateway)
		},
	}
}

// serveFile serves a file's bytes from the daemon: /files?place=<the Place as
// JSON>, a single byte range when asked; &download=1 as an attachment.
func (thisRef *Server) serveFile(w http.ResponseWriter, r *http.Request) {
	connection := thisRef.daemon.Load()
	if connection == nil {
		http.Error(w, "commanderd cannot be reached", http.StatusServiceUnavailable)
		return
	}
	var place api.Place
	if err := json.Unmarshal([]byte(r.URL.Query().Get("place")), &place); err != nil || place.Path == "" && place.Archive == "" {
		http.Error(w, "place: a commanderapi.Place as JSON", http.StatusBadRequest)
		return
	}
	files := api.NewFiles(connection)
	entry, err := files.Stat(r.Context(), place)
	if err != nil {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}
	if entry.Kind == api.FolderKind {
		http.Error(w, "a folder", http.StatusBadRequest)
		return
	}
	offset, length, ranged, ok := byteRange(r.Header.Get("Range"), entry.Size)
	if !ok {
		w.Header().Set("Content-Range", "bytes */"+strconv.FormatInt(entry.Size, 10))
		http.Error(w, "range not satisfiable", http.StatusRequestedRangeNotSatisfiable)
		return
	}
	reader, err := files.Read(r.Context(), api.ReadRequest{Place: place, Offset: offset, Limit: length})
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	defer reader.Close()
	header := w.Header()
	header.Set("Accept-Ranges", "bytes")
	header.Set("Content-Type", contentType(entry.Name))
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Content-Security-Policy", "sandbox") // a served HTML or SVG runs nothing
	if !entry.Modified.IsZero() {
		header.Set("Last-Modified", entry.Modified.UTC().Format(http.TimeFormat))
	}
	if r.URL.Query().Get("download") != "" {
		header.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": entry.Name}))
	}
	header.Set("Content-Length", strconv.FormatInt(length, 10))
	if ranged {
		header.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", offset, offset+length-1, entry.Size))
		w.WriteHeader(http.StatusPartialContent)
	}
	if _, err := io.Copy(w, reader); err != nil && !errors.Is(err, context.Canceled) {
		thisRef.config.Log("serving %s: %v", entry.Name, err)
	}
}

// byteRange reads a single "bytes=a-b" range of a file of size: the offset
// and length to read, whether a range was asked, and false when it cannot be
// served. Several ranges are served whole.
func byteRange(header string, size int64) (offset, length int64, ranged, ok bool) {
	spec, found := strings.CutPrefix(header, "bytes=")
	if !found || strings.Contains(spec, ",") {
		return 0, size, false, true
	}
	first, last, found := strings.Cut(spec, "-")
	if !found {
		return 0, size, false, true
	}
	switch {
	case first == "": // the last N bytes
		count, err := strconv.ParseInt(last, 10, 64)
		if err != nil || count <= 0 {
			return 0, 0, false, false
		}
		count = min(count, size)
		return size - count, count, true, true
	default:
		start, err := strconv.ParseInt(first, 10, 64)
		if err != nil || start < 0 || start >= size {
			return 0, 0, false, false
		}
		end := size - 1
		if last != "" {
			if end, err = strconv.ParseInt(last, 10, 64); err != nil || end < start {
				return 0, 0, false, false
			}
			end = min(end, size-1)
		}
		return start, end - start + 1, true, true
	}
}

// contentType is a file's media type by its extension.
func contentType(name string) string {
	if found := mime.TypeByExtension(strings.ToLower(path.Ext(name))); found != "" {
		return found
	}
	return "application/octet-stream"
}
