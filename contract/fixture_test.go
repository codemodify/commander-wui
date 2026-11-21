package contract

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// makeHome writes the sample home every scenario starts from into folder,
// which must not exist: folders, files, a zip holding a zip, a hidden file,
// a link. Its names are the ones scenarios/*.json use; keep them in step.
func makeHome(t *testing.T, folder string) {
	t.Helper()
	if _, err := os.Lstat(folder); err == nil {
		t.Fatalf("fixture: %s exists", folder)
	}
	file := func(name string, content []byte) {
		path := filepath.Join(folder, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, content, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, dir := range []string{"docs/notes", "photos", "code/src", "empty", "with space"} {
		if err := os.MkdirAll(filepath.Join(folder, filepath.FromSlash(dir)), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	file("hello.txt", []byte("hello world\n"))
	file("docs/readme.md", []byte("# Readme\n\nSome *markdown* with `code` and a [link](https://example.com).\n\n- one\n- two\n"))
	file("docs/notes/todo.txt", []byte("plain text\nsecond line\n"))
	// a Markdown file with HTML of its own: shown as text, dimmed, never as HTML (R321)
	file("docs/notes/raw.md", []byte("Some <b>bold</b> words.\n\n<script>alert(1)</script>\n"))
	// a one-line JSON file, for the quick viewer's colours and format for reading
	file("docs/notes/data.json", []byte(`{"name":"commander","list":[1,2,3],"nested":{"ok":true,"none":null}}`))
	// a big text (50 000 lines, 4.5 MB: more than the 4 MiB the viewer once
	// read whole), for the quick viewer's paging, search and go to
	var big strings.Builder
	for line := 1; line <= 50000; line++ {
		fmt.Fprintf(&big, "line %d: the quick brown fox jumps over the lazy dog, then naps in the sun until evening\n", line)
	}
	file("docs/big.txt", []byte(big.String()))
	file("photos/pixel.png", pixel)
	for i := 1; i <= 40; i++ {
		file(fmt.Sprintf("code/src/file%03d.go", i), fmt.Appendf(nil, "package src\n\n// file %d\n", i))
	}
	file("with space/a file.txt", []byte("a file in a folder with a space\n"))
	file(".hidden-file", []byte(".hidden\n"))
	file("archive.zip", storedZip(t, []entry{
		{"inside/a.txt", []byte("inside a\n")},
		{"b.txt", []byte("inside b\n")},
		{"nested.zip", storedZip(t, []entry{{"deep.txt", []byte("deep inside\n")}})},
	}))
	if err := os.Symlink("docs", filepath.Join(folder, "link-to-docs")); err != nil {
		t.Fatal(err)
	}
	// one time for every file, so that sorting by time is the same each run
	when := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	for _, name := range []string{"hello.txt", "docs/readme.md", "docs/big.txt", "docs/notes/todo.txt", "docs/notes/raw.md", "photos/pixel.png", "with space/a file.txt", ".hidden-file", "archive.zip"} {
		if err := os.Chtimes(filepath.Join(folder, filepath.FromSlash(name)), when, when); err != nil {
			t.Fatal(err)
		}
	}
}

// entry is a zip's entry: its name and content.
type entry struct {
	name    string
	content []byte
}

// storedZip is a zip of entries in order, stored as they are (no
// compression), each at 2026-01-02 03:04:00.
func storedZip(t *testing.T, entries []entry) []byte {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for _, one := range entries {
		header := &zip.FileHeader{Name: one.name, Method: zip.Store, Modified: time.Date(2026, 1, 2, 3, 4, 0, 0, time.UTC)}
		w, err := writer.CreateHeader(header)
		if err != nil {
			t.Fatal(err)
		}
		w.Write(one.content)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

// pixel is a 1×1 PNG.
var pixel, _ = base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
