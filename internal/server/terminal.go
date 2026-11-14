package server

import (
	"context"
	"errors"
	"io"
	"time"

	api "github.com/codemodify/commander/commanderapi"
	client "goframework.io/app-plugin/client"
	termweb "goframework.io/terminal-web"
)

// daemonWait is how long a terminal's page waits for the server's
// connection to the daemon before it is told the daemon cannot be reached.
const daemonWait = 10 * time.Second

// errLost ends a terminal's session whose daemon connection ended: the page
// connects again once the daemon is back.
var errLost = errors.New("the connection to commanderd was lost")

// Terminal runs a terminal tab's session (GET /terminal?id=<terminal>): the
// terminal's output, from Terminals.Output (what it wrote lately first, so
// the screen is drawn again, its requests not answered again: copyOutput),
// carried out on the session's screen; the
// page's input sent to Terminals.Write in order, one call at a time; its
// size to Terminals.Resize. A stream that ends with an error (the page's
// screen fell behind, ErrTooSlow) is attached again, the screen blank
// first; one that ends at io.EOF is the terminal's exit, and ends the
// session (status 0: the tab tells the exit). The session ends with
// errLost when the daemon's connection does.
func (thisRef *Server) Terminal(ctx context.Context, session *termweb.Session) error {
	id := session.Request().URL.Query().Get("id")
	if id == "" {
		return errors.New("no terminal named: /terminal?id=<terminal>")
	}
	connection := thisRef.waitDaemon(ctx)
	if connection == nil {
		if ctx.Err() != nil {
			return nil
		}
		return errors.New("commanderd cannot be reached")
	}
	return thisRef.relay(ctx, session, id, api.NewTerminals(connection), connection.Done())
}

// relay runs a terminal's session on terminals until the page goes, the
// terminal exits, or gone (the daemon's connection) closes.
func (thisRef *Server) relay(ctx context.Context, session *termweb.Session, id string, terminals api.Terminals, gone <-chan struct{}) error {
	work, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		select {
		case <-gone:
			cancel()
		case <-work.Done():
		}
	}()

	go thisRef.terminalInput(work, terminals, id, session)
	go func() {
		for {
			select {
			case <-work.Done():
				return
			case <-session.Resized():
				columns, rows := session.Size()
				if err := terminals.Resize(work, api.TerminalSize{Terminal: id, Columns: columns, Rows: rows}); err != nil && work.Err() == nil {
					thisRef.config.Log("resizing terminal %s: %v", id, err)
				}
			}
		}
	}()

	for attached := false; ; attached = true {
		stream, err := terminals.Output(work, id)
		if err != nil {
			return terminalEnd(ctx, gone, err)
		}
		stop := context.AfterFunc(work, func() { stream.Close() })
		if attached {
			session.Reset() // the stream starts with the backlog: a fresh screen takes it
		}
		columns, rows := session.Size()
		terminals.Resize(work, api.TerminalSize{Terminal: id, Columns: columns, Rows: rows})
		err = copyOutput(session, stream)
		stop()
		stream.Close()
		switch {
		case ctx.Err() != nil || errors.Is(err, termweb.ErrEnded):
			return nil // the page went
		case err == nil:
			return nil // the terminal exited
		case work.Err() != nil:
			return errLost
		case errors.Is(err, api.ErrOutputHeader):
			return err // a commanderd older than this server: attaching again cannot help
		}
		thisRef.config.Log("terminal %s's output: %v; attached again", id, err)
		select {
		case <-work.Done():
			return terminalEnd(ctx, gone, work.Err())
		case <-time.After(200 * time.Millisecond):
		}
	}
}

// copyOutput carries out a terminal's stream on the session: the backlog
// it begins with (its length told first, api.ReadOutputHeader) with
// session.Replay, so the requests vim, top or less made long ago (device
// attributes, the cursor's position, colours) are drawn and not answered,
// or the answers would reach the shell as typed text (R194); what follows
// with session.Write, its requests answered. nil at io.EOF.
func copyOutput(session *termweb.Session, stream io.Reader) error {
	backlog, err := api.ReadOutputHeader(stream)
	if err == nil {
		_, err = io.CopyN(writer(session.Replay), stream, backlog)
	}
	if err == nil {
		_, err = io.Copy(writer(session.Write), stream)
	}
	if err == io.EOF {
		return nil
	}
	return err
}

// writer is a Write method as an io.Writer.
type writer func([]byte) (int, error)

func (thisRef writer) Write(data []byte) (int, error) { return thisRef(data) }

// terminalEnd is how a terminal's session ends when Output fails.
func terminalEnd(ctx context.Context, gone <-chan struct{}, err error) error {
	select {
	case <-ctx.Done():
		return nil
	case <-gone:
		return errLost
	default:
		return err
	}
}

// terminalInput sends what the page types to the terminal, a call at a
// time, so it reaches the shell in order.
func (thisRef *Server) terminalInput(ctx context.Context, terminals api.Terminals, id string, session *termweb.Session) {
	buffer := make([]byte, 32<<10)
	for {
		count, err := session.Read(buffer)
		if err != nil || ctx.Err() != nil {
			return
		}
		data := append([]byte(nil), buffer[:count]...)
		if err := terminals.Write(ctx, api.TerminalInput{Terminal: id, Data: data}); err != nil && ctx.Err() == nil {
			thisRef.config.Log("writing to terminal %s: %v", id, err)
		}
	}
}

// waitDaemon returns the server's connection to the daemon, waiting up to
// daemonWait for one; nil when there is none by then, or ctx ended.
func (thisRef *Server) waitDaemon(ctx context.Context) *client.Connection {
	deadline := time.Now().Add(daemonWait)
	for {
		if connection := thisRef.daemon.Load(); connection != nil {
			return connection
		}
		if time.Now().After(deadline) {
			return nil
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(100 * time.Millisecond):
		}
	}
}

// CloseTerminals ends the terminal tabs' sessions, their pages told, waiting
// for them until ctx ends: call it when the server stops, as http.Server's
// Shutdown does not end WebSockets.
func (thisRef *Server) CloseTerminals(ctx context.Context) error {
	return thisRef.terminals.Shutdown(ctx)
}
