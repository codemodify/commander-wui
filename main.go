// Command commander-wui is commander's web renderer: it serves the page,
// which shows commanderd's workspace in a browser, on the loopback
// interface by default, and passes the page's connection on to commanderd.
//
// commander-wui.json in the user's config folder for "commander"
// (goframework.io/vfs-source-disk's UserPlaces) configures it (Config), the
// environment's COMMANDER_WUI_* override that.
//
// Sign-in is off by default (the owner, 2026-11-14): the page is at
// http://127.0.0.1:50001/ for every user account on the machine, while
// the Hosts and Origins checks keep other sites' pages out.
//
//	commander-wui link   prints the page's address
//	commander-wui open   opens it in the default browser
//
// With "signIn": true in commander-wui.json (COMMANDER_WUI_SIGNIN=true),
// or --sign-in on the command line, the page is for the person given its
// link: a launch link, good once, for ten minutes, which the browser
// exchanges for a session (goframework.io/networking-http-server's
// Launch), which ends unused for 12 hours or after 7 days (no Sign out on
// the page). commander-wui prints one at start
// when its output is a terminal, and link and open give a new one (give
// them --sign-in too when the server was given it; the links are signed
// with the key in commander-wui.key, in the user's runtime folder, which
// only the user may read). It reaches commanderd over its WebSocket with
// the token in commanderd.token beside it.
package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/codemodify/commander-wui/internal/frontend"
	"github.com/codemodify/commander-wui/internal/server"
	app "goframework.io/app-as-service"
	"goframework.io/app-plugin/client/ensure"
	"goframework.io/app-plugin/client/ensure/userservice"
	"goframework.io/app-spec/protocol/transport"
	config "goframework.io/config-json"
	source "goframework.io/config-source-file"
	logconfig "goframework.io/logging-config"
	httpserver "goframework.io/networking-http-server"
	open "goframework.io/system-open"
	disk "goframework.io/vfs-source-disk"
)

const (
	// TokenFile is commanderd's token for WebSocket clients, in the
	// runtime folder (commanderd's TokenFile).
	TokenFile = "commanderd.token"
	// KeyFile holds the key the launch links are signed with, in the
	// runtime folder.
	KeyFile = "commander-wui.key"
)

// Version is commander-wui's version; a release may set it with
// -ldflags "-X main.Version=...".
var Version = "0.0.1"

// Config is commander-wui.json.
type Config struct {
	// Listen is where the page is served: "127.0.0.1:50001" by default.
	Listen string `json:"listen,omitempty"`
	// Daemon is commanderd's clients' WebSocket: "ws://127.0.0.1:50000/clients".
	Daemon string `json:"daemon,omitempty"`
	// Hosts are more names the page is reached by ("files.lan:50001"),
	// beyond Listen's and, on the loopback interface, localhost's: any
	// other is refused (421), as a site pointed at this machine would be.
	Hosts []string `json:"hosts,omitempty"`
	// Token is the token commanderd admits this server by, for a daemon
	// whose commanderd.token is not in this user's runtime folder (one on
	// another machine, a token of its Config.Tokens); by default that
	// file's.
	Token string `json:"token,omitempty"`
	// SignIn turns on the launch link's sign-in (--sign-in does too): off
	// by default, any user account on this machine reaches the page; on,
	// only the person given a link. Turn it on where
	// the machine's other accounts are not trusted.
	SignIn bool `json:"signIn,omitempty"`
}

// SignInFlag is the command line's switch turning sign-in on.
const SignInFlag = "--sign-in"

// signInFlag returns args without SignInFlag, and whether it was there.
func signInFlag(args []string) ([]string, bool) {
	rest, found := make([]string, 0, len(args)), false
	for _, arg := range args {
		if arg == SignInFlag {
			found = true
			continue
		}
		rest = append(rest, arg)
	}
	return rest, found
}

func main() {
	// --version answers before the configuration is read (goframework R105).
	app.AnswerVersion("commander-wui", Version)
	args, signIn := signInFlag(os.Args[1:])
	places, err := disk.UserPlaces("commander")
	if err != nil {
		fail(err)
	}
	var settings Config
	if _, err := config.Load(&settings,
		source.Open(filepath.Join(places.Config, "commander-wui.json")),
		source.Environment("COMMANDER_WUI"),
	); err != nil {
		fail(err)
	}
	settings.SignIn = settings.SignIn || signIn
	if settings.Listen == "" {
		settings.Listen = "127.0.0.1:50001"
	}
	// commanderd's own address (its default): started when it is not
	// running (goframework R115); an address configured is dialled as it is
	startsDaemon := settings.Daemon == ""
	if settings.Daemon == "" {
		settings.Daemon = "ws://127.0.0.1:50000/clients"
	}
	token := func() (string, error) { return transport.TokenFile(filepath.Join(places.Runtime, TokenFile)) }
	if settings.Token != "" {
		token = func() (string, error) { return settings.Token, nil }
	}
	if len(args) == 1 && (args[0] == "link" || args[0] == "open") {
		if err := giveLink(args[0], places, settings); err != nil {
			fail(err)
		}
		return
	}

	var listener net.Listener
	var httpServer *http.Server
	var web *server.Server
	stopConnecting := func() {}
	app.Run(app.App[Config]{
		Name:    "commander-wui",
		Version: Version,
		Config:  settings,
		Logging: logconfig.Config{Level: logconfig.Info},
		Start: func(ctx context.Context, a *app.Context[Config]) error {
			settings := a.Config()
			key, err := launchKey(places)
			if err != nil {
				return err
			}
			serving := server.Config{
				Daemon:  settings.Daemon,
				Page:    frontend.Files,
				Log:     a.Log.Warningf,
				Listen:  settings.Listen,
				Hosts:   settings.Hosts,
				Version: Version,
				Key:     key,
				Token:   token,
				SignIn:  settings.SignIn,
			}
			if startsDaemon {
				serving.Ensure = ensureDaemon(places, settings.Daemon)
			}
			web, err = server.New(serving)
			if err != nil {
				return err
			}
			connecting, cancel := context.WithCancel(context.Background())
			stopConnecting = cancel
			web.Connect(connecting)
			listener, err = net.Listen("tcp", settings.Listen)
			if err != nil {
				cancel()
				return err
			}
			httpServer = &http.Server{Handler: web, ReadHeaderTimeout: 10 * time.Second}
			go func() {
				if err := httpServer.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
					a.Log.Errorf("serving: %v", err)
				}
			}()
			a.Log.Infof("serving the page at http://%s/, commanderd at %s", listener.Addr(), settings.Daemon)
			// the link is printed where only the person sees it: a terminal,
			// not a log or a service's journal
			if info, err := os.Stdout.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {
				link, err := web.Link(pageAddress(listener.Addr().String()))
				if err != nil {
					return err
				}
				if settings.SignIn {
					fmt.Printf("commander-wui: open %s (good once, for ten minutes; commander-wui link gives another)\n", link)
				} else {
					fmt.Printf("commander-wui: open %s\n", link)
				}
			} else {
				a.Log.Infof("for the page's link, run commander-wui link (or commander-wui open)")
			}
			return nil
		},
		Stop: func(ctx context.Context, a *app.Context[Config]) error {
			stopConnecting()
			// the terminal tabs' WebSockets are not http.Server's once upgraded
			var closing error
			if web != nil {
				closing = web.CloseTerminals(ctx)
			}
			return errors.Join(closing, httpServer.Shutdown(ctx))
		},
	})
}

// ensureDaemon makes sure commanderd runs before the server's first
// connection (goframework R115): the user's service, else the commanderd
// next to this program or on PATH, its output in commander's log folder.
// The lock is the one commander-gui and commander-tui take (beside
// commanderd's socket), so that the three starting together start one.
func ensureDaemon(places disk.Places, address string) func(ctx context.Context, starting func()) error {
	return func(ctx context.Context, starting func()) error {
		_, err := ensure.Daemon(ctx, ensure.Options{
			Name: "commanderd", Address: address, Logs: places.Logs,
			Lock:     filepath.Join(places.Runtime, "commanderd.sock.start.lock"),
			Service:  userservice.Starter("commanderd"),
			Starting: func(ensure.How) { starting() },
		})
		return err
	}
}

// launchKey is the key the links are signed with: commander-wui.key's, made
// when missing, only the user may read it.
func launchKey(places disk.Places) ([]byte, error) {
	text, err := transport.TokenFile(filepath.Join(places.Runtime, KeyFile))
	if err != nil {
		return nil, err
	}
	return []byte(text), nil
}

// giveLink prints a new launch link ("link"), or opens it in the default
// browser ("open") through a page in the runtime folder that sends the
// browser on, so that the link is never on a command line other users of
// the machine may read (xdg-open's, the browser's). With sign-in off, the
// page's plain address, printed or opened as it is: it holds no secret.
// "open" first starts the server when none answers (serving), so that
// App Katalog's Run reaches the page whether it runs or not.
func giveLink(how string, places disk.Places, settings Config) error {
	if how == "open" {
		var args []string
		if settings.SignIn {
			args = append(args, SignInFlag)
		}
		if err := serving("commander-wui", settings.Listen, args, places); err != nil {
			return err
		}
	}
	if !settings.SignIn {
		address := pageAddress(settings.Listen)
		if how == "link" {
			fmt.Println(address)
			return nil
		}
		return openAddress(address)
	}
	key, err := launchKey(places)
	if err != nil {
		return err
	}
	link, err := httpserver.LaunchLink(key, pageAddress(settings.Listen))
	if err != nil {
		return err
	}
	if how == "link" {
		fmt.Println(link)
		return nil
	}
	page := filepath.Join(places.Runtime, "commander-wui-open.html")
	escaped := strings.NewReplacer("&", "&amp;", `"`, "&quot;", "<", "&lt;", ">", "&gt;").Replace(link)
	content := "<!doctype html><meta charset=utf-8><meta name=referrer content=no-referrer><meta http-equiv=refresh content=\"0;url=" + escaped + "\"><title>commander</title><a href=\"" + escaped + "\">commander</a>\n"
	os.Remove(page)
	file, err := os.OpenFile(page, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err := file.WriteString(content); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return open.File(page)
}

// openAddress opens the page's plain address in the default browser; a
// variable, for tests.
var openAddress = func(address string) error { return open.URI(address, "http") }

// pageAddress is the page's address for a link, from where the server
// listens: an address of every interface (0.0.0.0, ::, none) is reached at
// 127.0.0.1.
func pageAddress(listen string) string {
	host, port, err := net.SplitHostPort(listen)
	if err != nil {
		return "http://" + listen + "/"
	}
	if ip := net.ParseIP(host); host == "" || ip != nil && ip.IsUnspecified() {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port) + "/"
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "commander-wui:", err)
	os.Exit(1)
}
