package server

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"goframework.io/app-spec/protocol/transport"
	plugin "goframework.io/app-spec/protocol/transport/websocket"
	ws "goframework.io/networking-websocket"
)

// The page's WebSocket goes on to the daemon with the page's Origin, and the
// daemon's own check decides (R25): the page of this server's origin
// connects, a page of another site is refused (403), and a program, which
// sends no Origin, goes on as one. The daemon here is app-spec's WebSocket
// handler, the check commanderd's clients' listener makes, given the origins
// commanderd lists by default: this server's address, and localhost at its
// port.
func TestOnlyThePagesOriginReachesTheDaemon(t *testing.T) {
	origins := make(chan string, 4)
	page := httptest.NewUnstartedServer(nil) // its address first: the daemon lists it
	_, port, _ := net.SplitHostPort(page.Listener.Addr().String())
	own := "http://" + page.Listener.Addr().String()
	daemon := httptest.NewServer(plugin.Handler([]string{own, "http://localhost:" + port}, nil, func(connection net.Conn, _ *http.Request) {
		origins <- transport.OriginOf(connection)
		connection.Close()
	}))
	defer daemon.Close()
	web, err := New(Config{
		SignIn: true,
		Daemon: "ws://" + daemon.Listener.Addr().String() + "/clients",
		Page:   fstest.MapFS{"index.html": {Data: []byte("<!doctype html>")}},
		Log:    func(string, ...any) {},
		Listen: page.Listener.Addr().String(),
	})
	if err != nil {
		t.Fatal(err)
	}
	page.Config.Handler = web
	page.Start()
	defer page.Close()
	session := signIn(t, web, page.Listener.Addr().String())

	for _, c := range []struct {
		name, origin string
		want         int // 101 connected, or the refusal
	}{
		{"its own page", own, http.StatusSwitchingProtocols},
		{"its own page by localhost", "http://localhost:" + port, http.StatusSwitchingProtocols},
		{"another site's page", "http://evil.example", http.StatusForbidden},
		{"another site at this port (DNS rebinding)", "http://evil.example:" + port, http.StatusForbidden},
		{"another port's page", "http://127.0.0.1:1", http.StatusForbidden},
		{"a sandboxed page", "null", http.StatusForbidden},
		{"a program, no Origin", "", http.StatusSwitchingProtocols},
	} {
		header := http.Header{"Cookie": {session.Name + "=" + session.Value}}
		if c.origin != "" {
			header.Set("Origin", c.origin)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		conn, err := ws.Dial(ctx, "ws://"+page.Listener.Addr().String()+"/clients", ws.Header(header), ws.Subprotocols(plugin.Subprotocol))
		cancel()
		var refusal *ws.HandshakeError
		switch {
		case err == nil:
			conn.CloseNow()
			if c.want != http.StatusSwitchingProtocols {
				t.Errorf("%s: connected, want %d", c.name, c.want)
				continue
			}
			if got := <-origins; !strings.EqualFold(got, c.origin) {
				t.Errorf("%s: the daemon saw the origin %q, want %q", c.name, got, c.origin)
			}
		case errors.As(err, &refusal):
			if refusal.Status != c.want {
				t.Errorf("%s: %d, want %d", c.name, refusal.Status, c.want)
			}
		default:
			t.Errorf("%s: %v", c.name, err)
		}
	}
}
