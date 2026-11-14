package server

import (
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"

	"github.com/codemodify/commander-wui/internal/frontend"
	plugin "goframework.io/app-spec/protocol/transport/websocket"
	httpserver "goframework.io/networking-http-server"
)

// upgrade asks web for its WebSocket at /clients as a browser would, by
// host, with origin ("" none) and the session cookie (nil none), and
// returns the status: 101 when it reached the daemon and the daemon took
// it.
func upgrade(t *testing.T, address, host, origin string, session *http.Cookie) int {
	t.Helper()
	request, err := http.NewRequest(http.MethodGet, "http://"+address+"/clients", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Host = host
	request.Header.Set("Connection", "Upgrade")
	request.Header.Set("Upgrade", "websocket")
	request.Header.Set("Sec-WebSocket-Version", "13")
	request.Header.Set("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
	request.Header.Set("Sec-WebSocket-Protocol", plugin.Subprotocol)
	if origin != "" {
		request.Header.Set("Origin", origin)
	}
	if session != nil {
		request.AddCookie(session)
	}
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	return response.StatusCode
}

// The server passes on only its own page's WebSocket (R38, httpserver.Origins
// given httpserver.OriginsOf of its names): its page by every loopback name
// at its port and by the names in Hosts (http and https) connects, and so
// does a program, which sends no Origin; a page of any other origin is
// refused 403 by the server itself, before the daemon hears of it (the
// daemon here takes every one of those origins, so a refusal is the
// server's).
func TestCrossOriginWebSocketsAreRefused(t *testing.T) {
	page := httptest.NewUnstartedServer(nil)
	address := page.Listener.Addr().String()
	_, port, _ := net.SplitHostPort(address)
	host := "files.example.lan:" + port
	var reached atomic.Int32
	evil := []string{"http://evil.example", "http://evil.example:" + port, "http://127.0.0.1:1", "http://files.example.lan", "https://localhost:1"}
	daemonOrigins := append(httpserver.OriginsOf(address, host), evil...)
	accept := plugin.Handler(daemonOrigins, nil, func(connection net.Conn, _ *http.Request) { connection.Close() })
	daemon := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached.Add(1)
		accept.ServeHTTP(w, r)
	}))
	defer daemon.Close()
	web, err := New(Config{
		SignIn: true,
		Daemon: "ws://" + daemon.Listener.Addr().String() + "/clients",
		Page:   fstest.MapFS{"index.html": {Data: []byte("<!doctype html>")}},
		Log:    func(string, ...any) {},
		Listen: address,
		Hosts:  []string{host},
	})
	if err != nil {
		t.Fatal(err)
	}
	page.Config.Handler = web
	page.Start()
	defer page.Close()
	session := signIn(t, web, address)

	for _, c := range []struct {
		name, host, origin string
		want               int
	}{
		{"its page by 127.0.0.1", address, "http://" + address, http.StatusSwitchingProtocols},
		{"its page by localhost", "localhost:" + port, "http://localhost:" + port, http.StatusSwitchingProtocols},
		{"its page by [::1]", "[::1]:" + port, "http://[::1]:" + port, http.StatusSwitchingProtocols},
		{"its page by a name in hosts", host, "http://" + host, http.StatusSwitchingProtocols},
		{"its page by a name in hosts, https", host, "https://" + host, http.StatusSwitchingProtocols},
		{"a program, no Origin", address, "", http.StatusSwitchingProtocols},
		{"another site's page", address, "http://evil.example", http.StatusForbidden},
		{"another site at this port", address, "http://evil.example:" + port, http.StatusForbidden},
		{"another port's page", address, "http://127.0.0.1:1", http.StatusForbidden},
		{"a name in hosts without its port", host, "http://files.example.lan", http.StatusForbidden},
		{"https at another port", address, "https://localhost:1", http.StatusForbidden},
		{"a sandboxed page", address, "null", http.StatusForbidden},
	} {
		before := reached.Load()
		got := upgrade(t, address, c.host, c.origin, session)
		if got != c.want {
			t.Errorf("%s: %d, want %d", c.name, got, c.want)
		}
		if c.want == http.StatusForbidden && reached.Load() != before {
			t.Errorf("%s: the daemon heard of it", c.name)
		}
	}
}

// Every answer carries httpserver.SecurityHeaders with the page's Policy,
// the page is httpserver.Page's (an ETag, revalidated: 304), and /files keeps
// its own "sandbox" policy over the page's.
func TestThePagesHeaders(t *testing.T) {
	page := httptest.NewUnstartedServer(nil)
	address := page.Listener.Addr().String()
	web, err := New(Config{SignIn: true, Daemon: "ws://127.0.0.1:1/clients", Page: frontend.Files, Log: func(string, ...any) {}, Listen: address})
	if err != nil {
		t.Fatal(err)
	}
	page.Config.Handler = web
	page.Start()
	defer page.Close()
	session := signIn(t, web, address)

	if !strings.Contains(Policy, "object-src 'self'") || strings.Contains(Policy, "object-src 'none'") ||
		Policy != strings.Replace(httpserver.PagePolicy, "object-src 'none'", "object-src 'self'", 1) {
		t.Fatalf("Policy %q is not PagePolicy with object-src 'self'", Policy)
	}
	get := func(path string, header http.Header) *http.Response {
		t.Helper()
		request, _ := http.NewRequest(http.MethodGet, "http://"+address+path, nil)
		for name, values := range header {
			request.Header[name] = values
		}
		request.AddCookie(session)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		io.Copy(io.Discard, response.Body)
		response.Body.Close()
		return response
	}
	for _, path := range []string{"/", "/app.js", "/terminal.js", "/fonts/GoFrameworkUI-Regular.woff2", "/fonts/fonts.css", "/icons.sprite.svg", "/logo.png", "/columns.json"} {
		response := get(path, nil)
		if response.StatusCode != http.StatusOK {
			t.Errorf("%s: %d", path, response.StatusCode)
			continue
		}
		for name, want := range map[string]string{
			"Content-Security-Policy":      Policy,
			"X-Content-Type-Options":       "nosniff",
			"Referrer-Policy":              "same-origin",
			"Cross-Origin-Resource-Policy": "same-origin",
		} {
			if got := response.Header.Get(name); got != want {
				t.Errorf("%s: %s %q, want %q", path, name, got, want)
			}
		}
	}
	index := get("/", nil)
	if tag := index.Header.Get("ETag"); tag == "" || !strings.HasPrefix(index.Header.Get("Content-Type"), "text/html") {
		t.Errorf("the page: ETag %q, Content-Type %q", tag, index.Header.Get("Content-Type"))
	} else if again := get("/", http.Header{"If-None-Match": {tag}}); again.StatusCode != http.StatusNotModified {
		t.Errorf("the page revalidated: %d, want 304", again.StatusCode)
	}
	if files := get(`/files?place={"path":"/x"}`, nil); files.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("/files with no daemon: %d", files.StatusCode)
	}
	// the page's typefaces (goframework's webfonts): each face a WOFF2 under
	// /fonts/, their @font-face rules in /fonts/fonts.css, which the page
	// links, and the page set in GoFramework Code
	for _, name := range []string{"GoFrameworkUI-Regular.woff2", "GoFrameworkCode-Regular.woff2", "GoFrameworkCode-Bold.woff2"} {
		if font := get("/fonts/"+name, nil); font.Header.Get("Content-Type") != "font/woff2" {
			t.Errorf("/fonts/%s: Content-Type %q", name, font.Header.Get("Content-Type"))
		}
	}
	request, _ := http.NewRequest(http.MethodGet, "http://"+address+"/fonts/fonts.css", nil)
	request.AddCookie(session)
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	css, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if !strings.HasPrefix(response.Header.Get("Content-Type"), "text/css") ||
		!strings.Contains(string(css), `font-family:"GoFramework UI"`) || !strings.Contains(string(css), `font-family:"GoFramework Code"`) {
		t.Errorf("/fonts/fonts.css: %q\n%s", response.Header.Get("Content-Type"), css)
	}
	html, _ := fs.ReadFile(frontend.Files, "index.html")
	if !strings.Contains(string(html), `<link rel="stylesheet" href="/fonts/fonts.css">`) ||
		!strings.Contains(string(html), `font-family: "GoFramework Code"`) || strings.Contains(string(html), "Mononoki") {
		t.Errorf("the page does not link /fonts/fonts.css or is not set in GoFramework Code")
	}
}

// The page works under Policy: its scripts are its own files (no inline
// script, no handler in an attribute, no javascript: URL, no eval or new
// Function in what it runs), everything it loads is its own origin's
// (styles inline are allowed), its WebSocket is its own origin's, and the
// PDF it embeds is allowed by object-src 'self'.
func TestThePageWorksUnderItsPolicy(t *testing.T) {
	index, err := fs.ReadFile(frontend.Files, "index.html")
	if err != nil {
		t.Fatal(err)
	}
	html := string(index)
	scripts := regexp.MustCompile(`(?is)<script\b([^>]*)>(.*?)</script>`).FindAllStringSubmatch(html, -1)
	if len(scripts) == 0 {
		t.Fatal("no script in the page")
	}
	for _, script := range scripts {
		if !strings.Contains(script[1], "src=") || strings.TrimSpace(script[2]) != "" {
			t.Errorf("an inline script, which default-src 'self' blocks: <script%s>%.40s", script[1], script[2])
		}
	}
	if handler := regexp.MustCompile(`(?i)<[a-z][^>]*\son[a-z]+\s*=`).FindString(html); handler != "" {
		t.Errorf("a handler in an attribute, which the policy blocks: %s", handler)
	}
	if strings.Contains(strings.ToLower(html), "javascript:") {
		t.Error("a javascript: URL, which the policy blocks")
	}
	for _, found := range regexp.MustCompile(`(?i)<(?:script|img|link|iframe|embed|object|source|video|audio)\b[^>]*\s(?:src|href)\s*=\s*"([^"]*)"`).FindAllStringSubmatch(html, -1) {
		if url := found[1]; strings.Contains(url, "//") && !strings.HasPrefix(url, "#") {
			t.Errorf("the page loads %q, not its own origin's", url)
		}
	}
	for _, found := range regexp.MustCompile(`url\(\s*['"]?([^'")]*)`).FindAllStringSubmatch(html, -1) {
		if url := found[1]; strings.Contains(url, "//") || strings.HasPrefix(url, "data:") && !strings.HasPrefix(url, "data:image/") {
			t.Errorf("a style loads %q, which the policy blocks", url)
		}
	}
	err = fs.WalkDir(frontend.Files, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(name, ".js") {
			return err
		}
		code, err := fs.ReadFile(frontend.Files, name)
		if err != nil {
			return err
		}
		for _, banned := range []string{"eval(", "new Function(", "new Worker(", ".setAttribute(\"on"} {
			if strings.Contains(string(code), banned) {
				t.Errorf("%s: %s, which the policy blocks", name, banned)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	app, err := fs.ReadFile(frontend.Files, "app.js")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(app), "${location.host}/clients") && !strings.Contains(string(app), "location.host}/clients") {
		t.Error("the page's WebSocket is not its own origin's /clients")
	}
	if strings.Contains(string(app), `"embed"`) && !strings.Contains(Policy, "object-src 'self'") {
		t.Error("the page embeds a PDF and the policy blocks <embed>")
	}
}

// The daemon is local when its address is this machine's loopback: the
// page then offers the SSH hosts' "ext" (with its own address a loopback
// one too).
func TestTheDaemonIsLocalOnTheLoopback(t *testing.T) {
	for host, want := range map[string]bool{"127.0.0.1": true, "127.1.2.3": true, "::1": true, "localhost": true, "LocalHost": true,
		"::ffff:127.0.0.1": true, "192.0.2.1": false, "example.com": false, "": false, "0.0.0.0": false} {
		if got := loopback(host); got != want {
			t.Errorf("loopback(%q) = %v, want %v", host, got, want)
		}
	}
}
