// Command commander-wui is commander's web renderer: it serves the page,
// which shows commanderd's workspace in a browser, on the loopback
// interface by default, and passes the page's connection on to commanderd.
//
// commander-wui.json in the user's config folder for "commander"
// (goframework.io/vfs-source-disk's UserPlaces) configures it (Config), the
// environment's COMMANDER_WUI_* override that.
package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/codemodify/commander-wui/internal/frontend"
	"github.com/codemodify/commander-wui/internal/server"
	app "goframework.io/app-as-service"
	config "goframework.io/config-json"
	source "goframework.io/config-source-file"
	logconfig "goframework.io/logging-config"
	disk "goframework.io/vfs-source-disk"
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
}

func main() {
	if len(os.Args) == 2 && (os.Args[1] == "--version" || os.Args[1] == "-version") {
		fmt.Println("commander-wui", Version)
		return
	}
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
	if settings.Listen == "" {
		settings.Listen = "127.0.0.1:50001"
	}
	if settings.Daemon == "" {
		settings.Daemon = "ws://127.0.0.1:50000/clients"
	}

	var listener net.Listener
	var httpServer *http.Server
	stopConnecting := func() {}
	app.Run(app.App[Config]{
		Name:    "commander-wui",
		Version: Version,
		Config:  settings,
		Logging: logconfig.Config{Level: logconfig.Info},
		Start: func(ctx context.Context, a *app.Context[Config]) error {
			settings := a.Config()
			web, err := server.New(server.Config{
				Daemon:  settings.Daemon,
				Page:    frontend.Files,
				Log:     a.Log.Warningf,
				Listen:  settings.Listen,
				Hosts:   settings.Hosts,
				Version: Version,
			})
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
			return nil
		},
		Stop: func(ctx context.Context, a *app.Context[Config]) error {
			stopConnecting()
			return httpServer.Shutdown(ctx)
		},
	})
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "commander-wui:", err)
	os.Exit(1)
}
