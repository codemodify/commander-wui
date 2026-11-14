package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"testing/fstest"
	"time"
)

// R115: with Config.Ensure, the server makes sure commanderd runs before
// its first connection, the page told meanwhile at GET /daemon.json (behind
// the session, as every path): "Starting commanderd…", why it could not be
// started, nothing once it runs; it tries again after a failure. No daemon
// is started here: Ensure is the test's.
func TestTheDaemonIsEnsured(t *testing.T) {
	page := httptest.NewUnstartedServer(nil)
	address := page.Listener.Addr().String()
	steps := make(chan func(starting func()) error)
	var calls sync.WaitGroup
	web, err := New(Config{
		SignIn: true,
		Daemon: "ws://127.0.0.1:1/clients", // nothing answers: the server only dials it after
		Page:   fstest.MapFS{"index.html": {Data: []byte("<!doctype html>")}},
		Log:    func(string, ...any) {},
		Listen: address,
		Key:    []byte("0123456789abcdef0123456789abcdef"),
		Ensure: func(ctx context.Context, starting func()) error {
			calls.Add(1)
			defer calls.Done()
			select {
			case step := <-steps:
				return step(starting)
			case <-ctx.Done():
				return ctx.Err()
			}
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	page.Config.Handler = web
	page.Start()
	defer page.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer func() { cancel(); calls.Wait() }()

	if response, err := http.Get("http://" + address + "/daemon.json"); err != nil || response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("without a session: %v %v", response, err)
	}
	cookie := signIn(t, web, address)
	note := func() DaemonNote {
		t.Helper()
		request, _ := http.NewRequest("GET", "http://"+address+"/daemon.json", nil)
		request.AddCookie(cookie)
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var got DaemonNote
		if err := json.NewDecoder(response.Body).Decode(&got); err != nil || response.StatusCode != http.StatusOK {
			t.Fatalf("%d %v", response.StatusCode, err)
		}
		if !got.Local {
			t.Error("a daemon on 127.0.0.1 is not told local")
		}
		got.Local = false
		return got
	}
	until := func(want DaemonNote) {
		t.Helper()
		for deadline := time.Now().Add(10 * time.Second); note() != want; time.Sleep(5 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("%+v, want %+v", note(), want)
			}
		}
	}

	web.Connect(ctx)
	if got := note(); got != (DaemonNote{}) {
		t.Fatalf("before: %+v", got)
	}
	steps <- func(starting func()) error {
		starting()
		until(DaemonNote{Note: "Starting commanderd…"})
		return errors.New("commanderd not found next to this program or on PATH")
	}
	until(DaemonNote{Note: "commanderd not found next to this program or on PATH", Problem: true})
	steps <- func(func()) error { return nil } // tried again, 5 s later: it runs
	until(DaemonNote{})
}
