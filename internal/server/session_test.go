package server

import (
	"io"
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
)

// signIn follows a new launch link of web, served at address, and returns
// the session cookie.
func signIn(t *testing.T, web *Server, address string) *http.Cookie {
	t.Helper()
	link, err := web.Link("http://" + address + "/")
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.Get(link)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	for _, cookie := range response.Cookies() {
		if strings.HasPrefix(cookie.Name, "commander-wui-") {
			return cookie
		}
	}
	t.Fatalf("signing in: %d, no session cookie", response.StatusCode)
	return nil
}

// Every path needs a session: without one, 401, and the daemon hears
// nothing. A launch link is good once, for a cookie named after the port,
// HttpOnly and SameSite=Strict. The page's WebSocket goes on to the daemon
// with the daemon's token (Config.Token) in place of any the page sent,
// and without the session cookie. POST /logout ends the session; another
// site's page cannot.
func TestTheSession(t *testing.T) {
	page := httptest.NewUnstartedServer(nil)
	address := page.Listener.Addr().String()
	_, port, _ := net.SplitHostPort(address)
	var reached atomic.Int32
	seen := make(chan http.Header, 4)
	accept := plugin.Handler([]string{"http://" + address}, nil, func(connection net.Conn, _ *http.Request) { connection.Close() })
	daemon := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached.Add(1)
		seen <- r.Header.Clone()
		accept.ServeHTTP(w, r)
	}))
	defer daemon.Close()
	web, err := New(Config{
		SignIn: true,
		Daemon: "ws://" + daemon.Listener.Addr().String() + "/clients",
		Page:   fstest.MapFS{"index.html": {Data: []byte("<!doctype html>")}},
		Log:    func(string, ...any) {},
		Listen: address,
		Key:    []byte("0123456789abcdef0123456789abcdef"),
		Token:  func() (string, error) { return "the-daemons-token", nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	page.Config.Handler = web
	page.Start()
	defer page.Close()

	for _, path := range []string{"/", "/app.js", "/columns.json", "/icons.sprite.svg", `/files?place={"path":"/etc/hostname"}`} {
		response, err := http.Get("http://" + address + path)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(response.Body)
		response.Body.Close()
		if response.StatusCode != http.StatusUnauthorized || strings.Contains(string(body), "doctype") {
			t.Errorf("%s without a session: %d", path, response.StatusCode)
		}
	}
	if got := upgrade(t, address, address, "http://"+address, nil); got != http.StatusUnauthorized || reached.Load() != 0 {
		t.Errorf("the WebSocket without a session: %d, the daemon reached %d times", got, reached.Load())
	}

	link, err := web.Link("http://" + address + "/")
	if err != nil {
		t.Fatal(err)
	}
	response, err := http.Get(link)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	var session *http.Cookie
	for _, cookie := range response.Cookies() {
		session = cookie
	}
	if response.StatusCode != http.StatusOK || session == nil || session.Name != "commander-wui-"+port || !session.HttpOnly || session.SameSite != http.SameSiteStrictMode {
		t.Fatalf("the link: %d %+v", response.StatusCode, session)
	}
	if again, err := http.Get(link); err != nil || again.StatusCode != http.StatusUnauthorized {
		t.Errorf("the link again: %v %v", again.StatusCode, err)
	}
	request, _ := http.NewRequest(http.MethodGet, "http://"+address+"/", nil)
	request.AddCookie(session)
	if response, err := http.DefaultClient.Do(request); err != nil || response.StatusCode != http.StatusOK {
		t.Errorf("the page with the session: %v %v", response.StatusCode, err)
	}

	if got := upgrade(t, address, address, "http://"+address, session); got != http.StatusSwitchingProtocols {
		t.Fatalf("the WebSocket with the session: %d", got)
	}
	header := <-seen
	if header.Get("Authorization") != "Bearer the-daemons-token" || header.Get("Cookie") != "" {
		t.Errorf("the daemon saw Authorization %q, Cookie %q", header.Get("Authorization"), header.Get("Cookie"))
	}

	noFollow := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	logout := func(origin string) int {
		request, _ := http.NewRequest(http.MethodPost, "http://"+address+"/logout", nil)
		request.Header.Set("Origin", origin)
		request.AddCookie(session)
		response, err := noFollow.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		return response.StatusCode
	}
	if got := logout("http://evil.example"); got != http.StatusForbidden {
		t.Errorf("another site's logout: %d", got)
	}
	if got := logout("http://" + address); got != http.StatusSeeOther {
		t.Errorf("logout: %d", got)
	}
	if got := upgrade(t, address, address, "http://"+address, session); got != http.StatusUnauthorized {
		t.Errorf("the WebSocket after logout: %d", got)
	}
	// the page's probe once its WebSocket closed (features/session.ts):
	// 401 says the session ended, not that the server is away
	probe, _ := http.NewRequest(http.MethodGet, "http://"+address+"/daemon.json", nil)
	probe.AddCookie(session)
	if response, err := noFollow.Do(probe); err != nil || response.StatusCode != http.StatusUnauthorized {
		t.Errorf("the page's probe after logout: %v %v", response.StatusCode, err)
	}
}

// The page signs out and says when its session has ended: the header's
// Sign out (id sign-out, its words its name, no key), the notice
// (id session-ended, role alert, hidden until then) naming the command
// that opens a new session, "commander-wui open" (main.go's giveLink);
// app.js posts /logout and shows the notice, daemon.js tells it of a
// refused poll. The session's probe of /daemon.json answers 200 while the
// session lasts.
func TestThePageSignsOut(t *testing.T) {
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
	get := func(path string) (int, string) {
		t.Helper()
		request, _ := http.NewRequest(http.MethodGet, "http://"+address+path, nil)
		request.AddCookie(session)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		body, _ := io.ReadAll(response.Body)
		return response.StatusCode, string(body)
	}

	status, index := get("/")
	if status != http.StatusOK {
		t.Fatalf("the page: %d", status)
	}
	signOut := regexp.MustCompile(`<button type="button" id="sign-out"[^>]*>Sign out</button>`).FindString(index)
	// hidden until GET /sign-in says sign-in is on (off by default, the
	// owner 2026-11-14), and its CSS lets hidden win over the header's
	if signOut == "" || strings.Contains(signOut, "aria-label") || !strings.Contains(signOut, " hidden>") || !strings.Contains(signOut, `data-uis="web"`) {
		t.Errorf("the page's Sign out: %q", signOut)
	}
	notice := regexp.MustCompile(`(?s)<div id="session-ended"[^>]*>.*?</div>\s*</div>`).FindString(index)
	for _, want := range []string{
		`role="alert"`, ` hidden`, `<h2>Session ended</h2>`,
		`<p>This page's session has ended. To open a new one, run <code>commander-wui open</code> in a terminal.</p>`,
	} {
		if !strings.Contains(notice, want) {
			t.Errorf("the ended notice has no %s: %q", want, notice)
		}
	}
	if !strings.Contains(index, `header .header-btn.sign-out-btn[hidden] { display: none; }`) {
		t.Error("the page's CSS does not hide a hidden Sign out")
	}
	if !strings.Contains(index, `body[data-session="ended"] > :not(#session-ended)`) {
		t.Error("the page's CSS does not leave the notice alone once the session ended")
	}
	_, app := get("/app.js")
	for _, want := range []string{`"/logout"`, `"session-ended"`, `"sign-out"`, `"commander:session-ended"`, `"/daemon.json"`, `"/sign-in"`} {
		if !strings.Contains(app, want) {
			t.Errorf("app.js has no %s", want)
		}
	}
	_, daemon := get("/daemon.js")
	if !strings.Contains(daemon, `"commander:session-ended"`) || !strings.Contains(daemon, "401") {
		t.Error("daemon.js does not tell the page of a refused poll")
	}
	if status, _ := get("/daemon.json"); status != http.StatusOK {
		t.Errorf("the page's probe with a session: %d", status)
	}
}
