package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	api "github.com/codemodify/commander/commanderapi"
	websocket "goframework.io/networking-websocket"
	termweb "goframework.io/terminal-web"
)

// fakeTerminals is the daemon's Terminals for one terminal: each Output a
// pipe the test writes to, the writes and sizes recorded.
type fakeTerminals struct {
	api.Terminals
	lock    sync.Mutex
	outputs chan *io.PipeWriter
	writes  chan string
	sizes   chan [2]int
}

func newFakeTerminals() *fakeTerminals {
	return &fakeTerminals{outputs: make(chan *io.PipeWriter, 4), writes: make(chan string, 64), sizes: make(chan [2]int, 64)}
}

func (thisRef *fakeTerminals) Output(_ context.Context, id string) (io.ReadCloser, error) {
	if id != "t1" {
		return nil, errors.New("no such terminal")
	}
	reader, writer := io.Pipe()
	thisRef.outputs <- writer
	return reader, nil
}

func (thisRef *fakeTerminals) Write(_ context.Context, input api.TerminalInput) error {
	thisRef.writes <- string(input.Data)
	return nil
}

func (thisRef *fakeTerminals) Resize(_ context.Context, size api.TerminalSize) error {
	thisRef.sizes <- [2]int{size.Columns, size.Rows}
	return nil
}

// attached writes what a stream of Output begins with: the backlog's
// length (api.OutputHeader), then the backlog.
func attached(output io.Writer, backlog string) {
	output.Write(api.OutputHeader(len(backlog)))
	io.WriteString(output, backlog)
}

// terminalPage is a page's terminal tab in Go: its hello, then what comes.
type terminalPage struct {
	t        *testing.T
	conn     *websocket.Conn
	lock     sync.Mutex
	received strings.Builder
	end      *struct {
		Status int    `json:"status"`
		Text   string `json:"x"`
	}
	changed chan struct{}
}

func openTerminal(t *testing.T, url string) *terminalPage {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(url, "http")+"/terminal?id=t1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	page := &terminalPage{t: t, conn: conn, changed: make(chan struct{}, 1)}
	page.send(`{"t":"hello","w":40,"h":8,"cw":8,"ch":16,"dark":true}`)
	go func() {
		for {
			_, data, err := conn.Read(context.Background())
			if err != nil {
				return
			}
			page.lock.Lock()
			page.received.Write(data)
			for _, line := range strings.Split(string(data), "\n") {
				if strings.HasPrefix(line, `{"t":"end"`) {
					json.Unmarshal([]byte(line), &page.end)
				}
			}
			page.lock.Unlock()
			select {
			case page.changed <- struct{}{}:
			default:
			}
		}
	}()
	return page
}

func (thisRef *terminalPage) send(message string) {
	if err := thisRef.conn.Write(context.Background(), websocket.Text, []byte(message)); err != nil {
		thisRef.t.Fatal(err)
	}
}

func (thisRef *terminalPage) waitFor(what string, condition func() bool) {
	thisRef.t.Helper()
	deadline := time.After(10 * time.Second)
	for {
		thisRef.lock.Lock()
		done := condition()
		thisRef.lock.Unlock()
		if done {
			return
		}
		select {
		case <-thisRef.changed:
		case <-deadline:
			thisRef.t.Fatalf("waiting for %s; received %q", what, thisRef.received.String())
		}
	}
}

func (thisRef *terminalPage) shows(text string) {
	thisRef.t.Helper()
	thisRef.waitFor(text, func() bool { return strings.Contains(thisRef.received.String(), text) })
}

func receive[T any](t *testing.T, from chan T, what string) T {
	t.Helper()
	select {
	case value := <-from:
		return value
	case <-time.After(10 * time.Second):
		t.Fatalf("waiting for %s", what)
		panic("unreachable")
	}
}

// TestATerminalTab: a terminal tab's screen in the server, fed by the
// daemon's output; the page's keys and size sent on; a stream that broke
// attached again (the screen blank, the backlog drawn); the terminal's
// exit ends the session with nothing to say (status 0); the daemon's
// connection lost ends it with errLost.
func TestATerminalTab(t *testing.T) {
	fake := newFakeTerminals()
	gone := make(chan struct{})
	server := &Server{config: Config{Log: t.Logf}}
	handler := termweb.Handler(func(ctx context.Context, session *termweb.Session) error {
		return server.relay(ctx, session, session.Request().URL.Query().Get("id"), fake, gone)
	})
	web := httptest.NewServer(handler)
	t.Cleanup(func() {
		handler.Close()
		web.Close()
	})

	page := openTerminal(t, web.URL)
	output := receive(t, fake.outputs, "the output attached")
	if size := receive(t, fake.sizes, "the size"); size != [2]int{40, 8} {
		t.Errorf("the size told %v, want the page's 40x8", size)
	}
	attached(output, "")
	io.WriteString(output, "\x1b[1mhello\x1b[m from the shell\r\n$ ")
	page.shows("from the shell")
	page.send(`{"t":"key","c":108,"x":"l","m":0,"a":0}`)
	page.send(`{"t":"text","x":"s -la"}`)
	page.send(`{"t":"key","c":13,"x":"","m":0,"a":0}`)
	var typed string
	for !strings.HasSuffix(typed, "\r") {
		typed += receive(t, fake.writes, "what was typed")
	}
	if typed != "ls -la\r" {
		t.Errorf("typed %q, want %q in order", typed, "ls -la\r")
	}
	io.WriteString(output, "\x1b[?2004h")
	page.send(`{"t":"paste","x":"a b"}`)
	if pasted := receive(t, fake.writes, "the paste"); pasted != "\x1b[200~a b\x1b[201~" {
		t.Errorf("pasted %q, want it bracketed as the shell asked", pasted)
	}
	page.send(`{"t":"resize","w":50,"h":10,"cw":8,"ch":16}`)
	if size := receive(t, fake.sizes, "the new size"); size != [2]int{50, 10} {
		t.Errorf("resized to %v", size)
	}

	// The stream breaks (the page fell behind): attached again.
	output.CloseWithError(errors.New("too slow"))
	output = receive(t, fake.outputs, "the output attached again")
	attached(output, "backlog again")
	page.shows("backlog again")

	// The terminal exits: the session ends, status 0, nothing said.
	output.Close()
	page.waitFor("the end", func() bool { return page.end != nil })
	if page.end.Status != 0 || page.end.Text != "" {
		t.Errorf("the exit told %+v", page.end)
	}

	// The daemon's connection is lost: the page is told, to connect again.
	page = openTerminal(t, web.URL)
	receive(t, fake.outputs, "the output attached")
	close(gone)
	page.waitFor("the end", func() bool { return page.end != nil })
	if page.end.Status != 1 || page.end.Text != errLost.Error() {
		t.Errorf("the connection lost told %+v", page.end)
	}
}

// TestAnAttachedTerminalAnswersOnlyNewRequests is R194: the backlog a
// stream begins with holds the requests vim, top or less made long ago
// (device attributes, the cursor's position, the colours, a mode); drawn
// again on a reload or after a dropped stream, they were answered again,
// and the shell got `2RR1;10;0c10;rgb:...` typed at its prompt. The stream
// tells the backlog's length, so exactly the backlog is replayed: a request
// written right after it, even in the same read, is answered (the old
// guess, 100 ms of quiet, left it unanswered).
func TestAnAttachedTerminalAnswersOnlyNewRequests(t *testing.T) {
	fake := newFakeTerminals()
	server := &Server{config: Config{Log: t.Logf}}
	handler := termweb.Handler(func(ctx context.Context, session *termweb.Session) error {
		return server.relay(ctx, session, session.Request().URL.Query().Get("id"), fake, make(chan struct{}))
	})
	web := httptest.NewServer(handler)
	t.Cleanup(func() {
		handler.Close()
		web.Close()
	})
	const backlog = "$ vim\r\n\x1b[c\x1b[6n\x1b]10;?\x07\x1b]11;?\x1b\\\x1b[?2004$p~\r\n$ "
	answered := func(what string) {
		t.Helper()
		answer := receive(t, fake.writes, what)
		if !strings.HasSuffix(answer, "R") || strings.Contains(answer, "c") || strings.Contains(answer, "rgb") {
			t.Errorf("%s: the shell got %q, want only the new request's answer", what, answer)
		}
	}
	nothingMore := func() {
		t.Helper()
		select {
		case more := <-fake.writes:
			t.Errorf("the shell got %q besides", more)
		case <-time.After(300 * time.Millisecond):
		}
	}

	page := openTerminal(t, web.URL) // a page loaded (again): the stream starts with the backlog
	output := receive(t, fake.outputs, "the output attached")
	// the header, the backlog and a request asked now, in one write
	output.Write(append(append(api.OutputHeader(len(backlog)), backlog...), "\x1b[6n"...))
	page.shows("$ vim")
	answered("after the page loaded")
	nothingMore()

	output.CloseWithError(errors.New("too slow")) // attached again, the backlog again
	output = receive(t, fake.outputs, "the output attached again")
	attached(output, backlog)
	nothingMore()
	io.WriteString(output, "\x1b[6n")
	answered("after attaching again")
	nothingMore()
}

// TestAnOlderDaemonIsSaid: a commanderd whose Output does not tell its
// backlog's length (older than R194's header) ends the tab's session,
// saying so, and is not attached again and again.
func TestAnOlderDaemonIsSaid(t *testing.T) {
	fake := newFakeTerminals()
	server := &Server{config: Config{Log: t.Logf}}
	handler := termweb.Handler(func(ctx context.Context, session *termweb.Session) error {
		return server.relay(ctx, session, session.Request().URL.Query().Get("id"), fake, make(chan struct{}))
	})
	web := httptest.NewServer(handler)
	t.Cleanup(func() {
		handler.Close()
		web.Close()
	})
	page := openTerminal(t, web.URL)
	output := receive(t, fake.outputs, "the output attached")
	io.WriteString(output, "$ ls\r\nfile\r\n$ ")
	page.waitFor("the end", func() bool { return page.end != nil })
	if page.end.Status != 1 || !strings.Contains(page.end.Text, "older") {
		t.Errorf("an older daemon told %+v", page.end)
	}
	select {
	case <-fake.outputs:
		t.Error("attached again to a daemon that cannot tell its backlog")
	default:
	}
}

// TestTheTerminalNeedsAName: /terminal without an id ends at once, told why.
func TestTheTerminalNeedsAName(t *testing.T) {
	server := &Server{config: Config{Log: t.Logf}}
	handler := termweb.Handler(server.Terminal)
	web := httptest.NewServer(handler)
	t.Cleanup(func() {
		handler.Close()
		web.Close()
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(web.URL, "http")+"/terminal")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	conn.Write(ctx, websocket.Text, []byte(`{"t":"hello","w":40,"h":8}`))
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(data), `"t":"end"`) {
			if !strings.Contains(string(data), "no terminal named") {
				t.Errorf("%s", data)
			}
			return
		}
	}
}
