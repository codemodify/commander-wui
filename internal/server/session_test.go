package server

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"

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
}
