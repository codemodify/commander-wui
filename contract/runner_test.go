// The contract's runner, TestContract: it builds commanderd and
// commander-plugins from ../commander, starts the daemon on the sample home
// (makeHome) in folders of its own, runs each UI's scenario driver that
// exists, and prints the matrix of scenarios by UI (pass, fail, skip, or no
// driver) and each UI's coverage of the contract when its driver reports
// it. It fails on any failure, and on an ID a UI's coverage misses that its
// repository does not list as waiting on a goframework gap. Every scenario
// starts clean: before each, the driver runs the session's reset, which
// stops the daemon, puts back a fresh copy of the sample home and an empty
// state, and starts the daemon again on the same address (readme: why).
//
// It is built on goframework's apptest (R27): the folders are NewPlaces's
// (HOME, XDG_*, a short runtime folder, no bus, no display, no SSH agent),
// the programs Build's, and Start returns once commanderd said READY=1.
// The reset a driver runs is this test's own program (TestMain), which asks
// the running test over a Unix socket and waits for its answer: the test
// stops and starts the daemon itself, so apptest holds it throughout.
//
// usage (./run is the first line; it runs go test in this folder):
//
//	./run [-ui web,desktop,terminal] [-only name,name] [-port 50341] [-work dir]
//	./run -hold [-port 50341] [-work dir]   (build, start the daemon, print the session file, hold until Ctrl+C)
//
// -port 0 (the default) takes free loopback ports; -work keeps the run's
// folder (the session file, the results, the logs) where it says. A UI's
// driver is called with its repository as the working folder:
//
//	web       node contract/drivers/web.ts                       (commander-wui)
//	desktop   go test -count=1 -run TestScenarios ./contract/... (commander-gui, when it has contract/)
//	terminal  go test -count=1 -run TestScenarios ./contract/... (commander-tui, when it has contract/)
//
// and the environment CONTRACT_SESSION (the session file), CONTRACT_RESULTS
// (the results file it writes), CONTRACT_SCENARIOS (the scenarios' folder),
// CONTRACT_FILE (contract.json), CONTRACT_UI, CONTRACT_ONLY (names, comma
// separated, or empty for all), CONTRACT_DAEMON (the daemon's WebSocket URL),
// CONTRACT_HOME (the sample home). readme and session.ts name the files'
// shapes.
package contract

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"goframework.io/app-plugin/apptest"
)

var (
	uisFlag  = flag.String("ui", "", "the UIs whose drivers run, comma separated: web, desktop, terminal; none: the run is skipped")
	onlyFlag = flag.String("only", "", "the scenarios to play, comma separated; none: all")
	portFlag = flag.Int("port", 0, "the daemon's loopback port, the UIs' the eight after it; 0: free ports")
	workFlag = flag.String("work", "", "the run's folder, kept (the session file, the results, the logs); none: one removed after")
	holdFlag = flag.Bool("hold", false, "start a session and hold it until interrupted, for a driver run by hand")
)

// resetCommand is the first argument that makes this test's program a
// driver's reset: it asks the test at the socket the next argument names.
const resetCommand = "contract-reset"

func TestMain(m *testing.M) {
	if len(os.Args) == 3 && os.Args[1] == resetCommand {
		os.Exit(askReset(os.Args[2]))
	}
	os.Exit(m.Run())
}

// askReset asks the running test for a reset and waits for it: 0 once the
// daemon is up again.
func askReset(socket string) int {
	connection, err := net.Dial("unix", socket)
	if err != nil {
		fmt.Fprintf(os.Stderr, "contract reset: %v\n", err)
		return 1
	}
	defer connection.Close()
	if _, err := io.WriteString(connection, "reset\n"); err != nil {
		fmt.Fprintf(os.Stderr, "contract reset: %v\n", err)
		return 1
	}
	answer, err := bufio.NewReader(connection).ReadString('\n')
	if strings.TrimSpace(answer) != "ok" {
		fmt.Fprintf(os.Stderr, "contract reset: %s%v\n", answer, err)
		return 1
	}
	return 0
}

// session is what a driver is handed (CONTRACT_SESSION's file), as
// session.ts says.
type session struct {
	Daemon string            `json:"daemon"`
	Socket string            `json:"socket"`
	Token  string            `json:"token"` // commanderd.token: what a ws:// client presents
	Home   string            `json:"home"`
	Env    map[string]string `json:"env"`
	Ports  []int             `json:"ports"`
	Work   string            `json:"work"`
	Bin    map[string]string `json:"bin"`
	Reset  []string          `json:"reset"`
}

// result and results are a driver's results file (CONTRACT_RESULTS).
type result struct {
	Scenario string `json:"scenario"`
	Status   string `json:"status"`
	Step     *int   `json:"step,omitempty"`
	Note     string `json:"note,omitempty"`
}

type results struct {
	UI       string   `json:"ui"`
	Results  []result `json:"results"`
	Coverage *struct {
		Has     []string       `json:"has"`
		Missing []string       `json:"missing"`
		Waiting map[string]int `json:"waiting"`
	} `json:"coverage"`
}

// outcome is a driver's results, or why there are none ("no driver", an
// error).
type outcome struct {
	results *results
	text    string
}

var uis = []string{"web", "desktop", "terminal"}

func TestContract(t *testing.T) {
	if *uisFlag == "" && !*holdFlag {
		t.Skip("the contract's run starts commanderd and the UIs: ./run -ui web,desktop,terminal")
	}
	if runtime.GOOS == "windows" {
		t.Skip("the contract runs where its drivers do: Linux, the BSDs, macOS")
	}
	run := newRun(t)
	if *holdFlag {
		run.hold()
		return
	}
	chosen := splitList(*uisFlag)
	for _, ui := range chosen {
		if !slices.Contains(uis, ui) {
			t.Fatalf("no UI %q (web, desktop, terminal)", ui)
		}
	}
	only := splitList(*onlyFlag)
	fmt.Printf("daemon %s; home %s; work %s\n", run.session.Daemon, run.session.Home, run.session.Work)
	outcomes := map[string]outcome{}
	for _, ui := range chosen {
		outcomes[ui] = run.drive(ui, only)
	}
	names := []string{}
	for _, name := range scenarioNames(t) {
		if len(only) == 0 || slices.Contains(only, name) {
			names = append(names, name)
		}
	}
	if !matrix(names, outcomes, chosen) {
		t.Fail()
	}
}

// run is a contract run: its folders, its programs, the daemon running, and
// the resets the drivers ask for.
type run struct {
	t       *testing.T
	places  *apptest.Places
	session session
	daemon  string // commanderd's program
	fixture string // the sample home, copied into Home at each reset
	log     *os.File
	process *apptest.Process
	resets  chan net.Conn
}

func newRun(t *testing.T) *run {
	t.Helper()
	places := apptest.NewPlaces(t)
	work := filepath.Join(places.Root, "work")
	if *workFlag != "" {
		var err error
		if work, err = filepath.Abs(*workFlag); err != nil {
			t.Fatal(err)
		}
	}
	for _, folder := range []string{work, filepath.Join(work, "bin"), filepath.Join(work, "plugins")} {
		if err := os.MkdirAll(folder, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	fmt.Println("building commanderd and commander-plugins from ../commander")
	bin := map[string]string{
		"commanderd":        filepath.Join(work, "bin", "commanderd"),
		"commander-plugins": filepath.Join(work, "bin", "commander-plugins"),
	}
	copyFile(t, apptest.Build(t, "github.com/codemodify/commander/daemon"), bin["commanderd"])
	copyFile(t, apptest.Build(t, "github.com/codemodify/commander/plugins/commander-plugins"), bin["commander-plugins"])
	// commander's sources are one program, linked once a source in the
	// plugins folder (goframework R29): a hard link, or a symbolic one
	for _, source := range []string{"zip"} {
		link := filepath.Join(work, "plugins", "commander-plugin-fs-"+source)
		os.Remove(link)
		if os.Link(bin["commander-plugins"], link) != nil {
			if err := os.Symlink(bin["commander-plugins"], link); err != nil {
				t.Fatal(err)
			}
		}
	}
	fixture := filepath.Join(work, "fixture")
	if err := os.RemoveAll(fixture); err != nil {
		t.Fatal(err)
	}
	makeHome(t, fixture)

	daemonPort, ports := ports(t)
	// bash, which commander hooks (terminal-folder follows its folder and
	// prompt); /bin/sh where there is none
	shell := "/bin/sh"
	if bash, err := exec.LookPath("bash"); err == nil {
		shell = bash
	}
	places.Set("SHELL", shell)
	places.Set("LANG", "C.UTF-8")
	places.Set("TERM", "xterm-256color")
	socket := filepath.Join(places.Runtime, "commander", "commanderd.sock")
	origins := []string{}
	for _, port := range ports {
		origins = append(origins, "http://127.0.0.1:"+strconv.Itoa(port))
	}
	settings, _ := json.MarshalIndent(map[string]any{
		"listen":      []string{"unix://" + socket, fmt.Sprintf("ws://127.0.0.1:%d/clients", daemonPort)},
		"origins":     origins,
		"plugins":     []string{filepath.Join(work, "plugins")},
		"pluginsPoll": 0,
	}, "", "\t")
	if err := os.MkdirAll(filepath.Join(places.Config, "commander"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(places.Config, "commander", "commanderd.json"), settings, 0o600); err != nil {
		t.Fatal(err)
	}

	resetSocket := filepath.Join(places.Root, "reset.sock")
	listener, err := net.Listen("unix", resetSocket)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	resets := make(chan net.Conn, 4)
	go func() {
		for {
			connection, err := listener.Accept()
			if err != nil {
				return
			}
			resets <- connection
		}
	}()
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	log, err := os.OpenFile(filepath.Join(work, "daemon.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	this := &run{t: t, places: places, daemon: bin["commanderd"], fixture: fixture, log: log, resets: resets,
		session: session{
			Daemon: fmt.Sprintf("ws://127.0.0.1:%d/clients", daemonPort), Socket: socket, Home: places.Home,
			Token: filepath.Join(filepath.Dir(socket), "commanderd.token"),
			Env: environment(places), Ports: ports, Work: work, Bin: bin,
			Reset: []string{program, resetCommand, resetSocket},
		}}
	t.Cleanup(func() {
		if this.process != nil {
			this.process.Stop()
		}
		log.Close()
	})
	data, _ := json.MarshalIndent(this.session, "", "\t")
	if err := os.WriteFile(filepath.Join(work, "session.json"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := this.reset(); err != nil {
		t.Fatal(err)
	}
	return this
}

// ports are the daemon's loopback port and eight for the UIs: from -port
// on, or free ones.
func ports(t *testing.T) (int, []int) {
	if *portFlag != 0 {
		ports := make([]int, 8)
		for index := range ports {
			ports[index] = *portFlag + 1 + index
		}
		return *portFlag, ports
	}
	taken := []int{}
	for len(taken) < 9 {
		_, port, _ := net.SplitHostPort(apptest.Address(t))
		number, _ := strconv.Atoi(port)
		if !slices.Contains(taken, number) {
			taken = append(taken, number)
		}
	}
	return taken[0], taken[1:]
}

// environment is the daemon's environment as a session gives it to a UI
// that finds the daemon by its socket: the places' variables (HOME, with
// its .config and .data where UserPlaces finds commander's folders, the
// XDG variables for other programs, no bus, no display, no SSH agent), PATH, SHELL, LANG, TERM.
func environment(places *apptest.Places) map[string]string {
	names := []string{"HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMP", "TEMP", "TMPDIR",
		"XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR",
		"DBUS_SESSION_BUS_ADDRESS", "DBUS_SYSTEM_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY", "SSH_AUTH_SOCK",
		"PATH", "SHELL", "LANG", "TERM"}
	env := map[string]string{}
	for _, variable := range places.Environ() {
		name, value, _ := strings.Cut(variable, "=")
		if slices.Contains(names, name) {
			env[name] = value
		}
	}
	if env["PATH"] == "" {
		env["PATH"] = "/usr/bin:/bin"
	}
	return env
}

// reset stops the daemon, puts back a fresh home and an empty state, and
// starts the daemon again: Start returns once it said READY=1. The
// settings folder (Home/.config, where UserPlaces finds commanderd.json)
// is kept across it.
func (thisRef *run) reset() error {
	if thisRef.process != nil {
		thisRef.process.Stop() // interrupted: its exit status is no news
		thisRef.process = nil
	}
	places := thisRef.places
	kept := filepath.Join(places.Root, "config-kept")
	if err := os.RemoveAll(kept); err != nil {
		return err
	}
	if err := os.Rename(places.Config, kept); err != nil {
		return err
	}
	for _, folder := range []string{places.Home, places.State, places.Data, places.Cache} {
		if err := os.RemoveAll(folder); err != nil {
			return err
		}
	}
	if err := copyTree(thisRef.fixture, places.Home); err != nil {
		return err
	}
	if err := os.Rename(kept, places.Config); err != nil {
		return err
	}
	for _, folder := range []string{places.State, places.Data, places.Cache, places.Runtime} {
		if err := os.MkdirAll(folder, 0o700); err != nil {
			return err
		}
	}
	// a delete's trash, and the trash view's, kept to the sample home's own (goframework R372): never a trash of the machine's
	env := append(places.Environ(), "GOFRAMEWORK_VFS_TRASH_FOLDERS="+filepath.Join(places.Home, ".local", "share", "Trash"))
	thisRef.process = apptest.Start(thisRef.t, thisRef.daemon, apptest.Options{Env: env, Dir: places.Home, Output: thisRef.log})
	return nil
}

// answer serves a driver's reset asked on connection.
func (thisRef *run) answer(connection net.Conn) {
	defer connection.Close()
	connection.SetReadDeadline(time.Now().Add(10 * time.Second))
	if _, err := bufio.NewReader(connection).ReadString('\n'); err != nil {
		return
	}
	connection.SetReadDeadline(time.Time{})
	if err := thisRef.reset(); err != nil {
		fmt.Fprintf(connection, "error: %v\n", err)
		return
	}
	io.WriteString(connection, "ok\n")
}

// hold prints the session file and serves resets until interrupted.
func (thisRef *run) hold() {
	fmt.Println(filepath.Join(thisRef.session.Work, "session.json"))
	interrupted := make(chan os.Signal, 1)
	signal.Notify(interrupted, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(interrupted)
	for {
		select {
		case connection := <-thisRef.resets:
			thisRef.answer(connection)
		case <-interrupted:
			return
		}
	}
}

// driverOf is how a UI's driver is called: its folder and argv, or false
// when its repository has none yet.
func driverOf(ui string) (string, []string, bool) {
	wui, _ := filepath.Abs("..")
	if ui == "web" {
		return wui, []string{"node", filepath.Join(wui, "contract", "drivers", "web.ts")}, true
	}
	repo := filepath.Join(filepath.Dir(wui), map[string]string{"desktop": "commander-gui", "terminal": "commander-tui"}[ui])
	if _, err := os.Stat(filepath.Join(repo, "contract")); err != nil {
		return "", nil, false
	}
	return repo, []string{"go", "test", "-count=1", "-run", "TestScenarios", "./contract/..."}, true
}

// drive runs a UI's driver, serving its resets meanwhile, and reads its
// results.
func (thisRef *run) drive(ui string, only []string) outcome {
	folder, argv, ok := driverOf(ui)
	if !ok {
		return outcome{text: "no driver"}
	}
	here, _ := filepath.Abs(".")
	resultsFile := filepath.Join(thisRef.session.Work, "results-"+ui+".json")
	os.Remove(resultsFile)
	command := exec.Command(argv[0], argv[1:]...)
	command.Dir = folder
	command.Stdout, command.Stderr = os.Stdout, os.Stderr
	command.Env = append(os.Environ(),
		"CONTRACT_SESSION="+filepath.Join(thisRef.session.Work, "session.json"),
		"CONTRACT_RESULTS="+resultsFile,
		"CONTRACT_SCENARIOS="+filepath.Join(here, "scenarios"),
		"CONTRACT_FILE="+filepath.Join(here, "contract.json"),
		"CONTRACT_UI="+ui,
		"CONTRACT_ONLY="+strings.Join(only, ","),
		"CONTRACT_DAEMON="+thisRef.session.Daemon,
		"CONTRACT_HOME="+thisRef.session.Home,
	)
	if ui != "web" {
		command.Env = append(command.Env, "GOPROXY=off")
	}
	fmt.Printf("\n== %s: %s  (in %s)\n", ui, strings.Join(argv, " "), folder)
	if err := command.Start(); err != nil {
		return outcome{text: err.Error()}
	}
	done := make(chan error, 1)
	go func() { done <- command.Wait() }()
	thisRef.t.Cleanup(func() {
		select {
		case <-done:
		default:
			command.Process.Kill()
		}
	})
	var ended error
	for waiting := true; waiting; {
		select {
		case connection := <-thisRef.resets:
			thisRef.answer(connection)
		case ended = <-done:
			waiting = false
		}
	}
	data, err := os.ReadFile(resultsFile)
	if err != nil {
		return outcome{text: fmt.Sprintf("driver exited (%v) without results", ended)}
	}
	var read results
	if err := json.Unmarshal(data, &read); err != nil {
		return outcome{text: fmt.Sprintf("unreadable results: %v", err)}
	}
	return outcome{results: &read}
}

// scenarioNames are the scenarios' names, in file order.
func scenarioNames(t *testing.T) []string {
	entries, err := os.ReadDir("scenarios")
	if err != nil {
		t.Fatal(err)
	}
	names := []string{}
	for _, entry := range entries {
		if name := entry.Name(); strings.HasSuffix(name, ".json") && !strings.HasPrefix(name, "_") {
			names = append(names, strings.TrimSuffix(name, ".json"))
		}
	}
	sort.Strings(names)
	return names
}

// matrix prints the scenarios by UI and each UI's coverage, and tells
// whether the run passed.
func matrix(names []string, outcomes map[string]outcome, chosen []string) bool {
	width := 10
	for _, name := range names {
		width = max(width, len(name))
	}
	const cell = 13
	line := fmt.Sprintf("%-*s  ", width, "scenario")
	for _, ui := range chosen {
		line += fmt.Sprintf("%-*s", cell, ui)
	}
	fmt.Println("\n" + line)
	for _, name := range names {
		line := fmt.Sprintf("%-*s  ", width, name)
		for _, ui := range chosen {
			found := outcomes[ui]
			shown := "error"
			switch {
			case found.results == nil && found.text == "no driver":
				shown = "no driver"
			case found.results != nil:
				shown = "missing"
				for _, one := range found.results.Results {
					if one.Scenario == name {
						shown = one.Status
						if one.Status == "fail" && one.Step != nil {
							shown += fmt.Sprintf(" @%d", *one.Step)
						}
						break
					}
				}
			}
			line += fmt.Sprintf("%-*s", cell, shown)
		}
		fmt.Println(line)
	}
	failed := false
	for _, ui := range chosen {
		found := outcomes[ui]
		if found.results == nil {
			if found.text != "no driver" {
				failed = true
			}
			fmt.Printf("%s: %s\n", ui, found.text)
			continue
		}
		for _, name := range names {
			index := slices.IndexFunc(found.results.Results, func(one result) bool { return one.Scenario == name })
			if index < 0 || found.results.Results[index].Status == "fail" {
				failed = true
			}
		}
		for _, one := range found.results.Results {
			if one.Status != "pass" && one.Note != "" {
				at := ""
				if one.Step != nil {
					at = fmt.Sprintf(" at step %d", *one.Step)
				}
				fmt.Printf("%s %s %s%s: %s\n", ui, one.Scenario, one.Status, at, one.Note)
			}
		}
		if coverage := found.results.Coverage; coverage != nil {
			lacking := []string{}
			gaps := map[int][]string{}
			for _, id := range coverage.Missing {
				if gap, waiting := coverage.Waiting[id]; waiting {
					gaps[gap] = append(gaps[gap], id)
				} else {
					lacking = append(lacking, id)
				}
			}
			numbers := []int{}
			for gap := range gaps {
				numbers = append(numbers, gap)
			}
			sort.Ints(numbers)
			text := fmt.Sprintf("%s coverage: %d of %d contract IDs", ui, len(coverage.Has), len(coverage.Has)+len(coverage.Missing))
			for _, gap := range numbers {
				text += fmt.Sprintf("; waiting on goframework #%d: %d (%s)", gap, len(gaps[gap]), strings.Join(gaps[gap], ", "))
			}
			if len(lacking) > 0 {
				text += "; missing: " + strings.Join(lacking, ", ")
				failed = true
			}
			fmt.Println(text)
		}
	}
	return !failed
}

// splitList is a comma-separated list's items, none empty.
func splitList(value string) []string {
	items := []string{}
	for item := range strings.SplitSeq(value, ",") {
		if item = strings.TrimSpace(item); item != "" {
			items = append(items, item)
		}
	}
	return items
}

// copyFile copies a program to to, executable.
func copyFile(t *testing.T, from, to string) {
	t.Helper()
	data, err := os.ReadFile(from)
	if err != nil {
		t.Fatal(err)
	}
	os.Remove(to)
	if err := os.WriteFile(to, data, 0o755); err != nil {
		t.Fatal(err)
	}
}

// copyTree copies the folder from into to (which must not exist), its
// links as links, files' modes and times kept.
func copyTree(from, to string) error {
	return filepath.WalkDir(from, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		relative, _ := filepath.Rel(from, path)
		target := filepath.Join(to, relative)
		info, err := entry.Info()
		if err != nil {
			return err
		}
		switch {
		case entry.Type()&fs.ModeSymlink != 0:
			link, err := os.Readlink(path)
			if err != nil {
				return err
			}
			return os.Symlink(link, target)
		case entry.IsDir():
			return os.Mkdir(target, info.Mode().Perm()|0o700)
		case entry.Type().IsRegular():
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			if err := os.WriteFile(target, data, info.Mode().Perm()); err != nil {
				return err
			}
			return os.Chtimes(target, info.ModTime(), info.ModTime())
		}
		return errors.Join(fs.ErrInvalid, fmt.Errorf("%s: neither a file, a folder nor a link", path))
	})
}
