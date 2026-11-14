package server

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

// A request is answered only by the server's names (R38): a page whose
// site's name was pointed at this machine (DNS rebinding) sends its own
// name as Host, and gets 421 for /files, the page and the WebSocket alike;
// localhost, 127.0.0.1 and [::1] at the server's port pass, as do the names
// given in Hosts.
func TestOnlyTheServersNamesAreAnswered(t *testing.T) {
	page := httptest.NewUnstartedServer(nil)
	address := page.Listener.Addr().String()
	_, port, _ := net.SplitHostPort(address)
	web, err := New(Config{
		SignIn: true,
		Daemon: "ws://127.0.0.1:1/clients",
		Page:   fstest.MapFS{"index.html": {Data: []byte("<!doctype html>")}},
		Log:    func(string, ...any) {},
		Listen: address,
		Hosts:  []string{"files.example.lan:" + port},
	})
	if err != nil {
		t.Fatal(err)
	}
	page.Config.Handler = web
	page.Start()
	defer page.Close()
	session := signIn(t, web, address)

	for _, c := range []struct {
		host, path string
		want       int
	}{
		{address, "/", http.StatusOK},
		{"localhost:" + port, "/", http.StatusOK},
		{"[::1]:" + port, "/", http.StatusOK},
		{"LOCALHOST:" + port, "/", http.StatusOK},
		{"files.example.lan:" + port, "/", http.StatusOK},
		// No daemon here: /files passes the check and finds none.
		{address, `/files?place={"path":"/etc/hostname"}`, http.StatusServiceUnavailable},
		{"evil.example:" + port, `/files?place={"path":"/etc/hostname"}`, http.StatusMisdirectedRequest},
		{"evil.example:" + port, "/", http.StatusMisdirectedRequest},
		{"evil.example:" + port, "/clients", http.StatusMisdirectedRequest},
		{"evil.example", "/", http.StatusMisdirectedRequest},
		{"localhost:1", "/", http.StatusMisdirectedRequest}, // another port
		{"files.example.lan", "/", http.StatusMisdirectedRequest},
	} {
		request, err := http.NewRequest(http.MethodGet, "http://"+address+c.path, nil)
		if err != nil {
			t.Fatal(err)
		}
		request.Host = c.host
		request.AddCookie(session)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatalf("Host %q, %s: %v", c.host, c.path, err)
		}
		body, _ := io.ReadAll(response.Body)
		response.Body.Close()
		if response.StatusCode != c.want {
			t.Errorf("Host %q, %s: %d, want %d", c.host, c.path, response.StatusCode, c.want)
		}
		if c.want == http.StatusMisdirectedRequest && strings.Contains(string(body), "doctype") {
			t.Errorf("Host %q, %s: the refusal carries the page", c.host, c.path)
		}
	}
}

// A server off the loopback interface with no Hosts would refuse every
// request, and a name that is not a Host value is no name: both are errors.
func TestNamesAreChecked(t *testing.T) {
	page := fstest.MapFS{"index.html": {Data: []byte("<!doctype html>")}}
	for _, c := range []struct {
		listen string
		hosts  []string
	}{
		{"192.0.2.1:50001", nil},
		{"127.0.0.1:50001", []string{"http://files.example.lan"}},
	} {
		if _, err := New(Config{SignIn: true, Daemon: "ws://127.0.0.1:1/clients", Page: page, Listen: c.listen, Hosts: c.hosts}); err == nil {
			t.Errorf("listen %q, hosts %q: accepted", c.listen, c.hosts)
		}
	}
	if _, err := New(Config{SignIn: true, Daemon: "ws://127.0.0.1:1/clients", Page: page, Listen: "192.0.2.1:50001", Hosts: []string{"files.example.lan:50001"}}); err != nil {
		t.Errorf("off the loopback interface with hosts: %v", err)
	}
}
