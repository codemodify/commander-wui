package server

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/codemodify/commander/pkg/columns"
	"github.com/codemodify/commander/pkg/icons"
)

// The contract's file list (contract/contract.json's list, generated from
// web/src/panes/shared.ts's DefaultColumns) is what /columns.json serves,
// pkg/columns' Default: the same columns in the same order, the same
// titles, alignment and sorting; its icons are the sprite's.
func TestTheContractsColumnsAreServed(t *testing.T) {
	data, err := os.ReadFile("../../contract/contract.json")
	if err != nil {
		t.Fatal(err)
	}
	var contract struct {
		List struct {
			Columns []struct {
				ID, Title, Align string
				Sortable         bool
			}
			RowIcons []struct{ Kind, Icon string }
			Link     struct{ Icon string }
		}
	}
	if err := json.Unmarshal(data, &contract); err != nil {
		t.Fatal(err)
	}
	if len(contract.List.Columns) != len(columns.Default) {
		t.Fatalf("the contract has %d columns, /columns.json %d", len(contract.List.Columns), len(columns.Default))
	}
	for index, served := range columns.Default {
		got := contract.List.Columns[index]
		if got.ID != served.ID || got.Title != served.Title || got.Align != served.Align || got.Sortable != served.Sortable {
			t.Errorf("column %d: the contract's %+v, /columns.json's %+v", index, got, served)
		}
	}
	sprite := icons.Sprite()
	names := []string{contract.List.Link.Icon}
	for _, one := range contract.List.RowIcons {
		names = append(names, one.Icon)
	}
	for _, name := range names {
		if name == "" || !strings.Contains(sprite, `id="`+name+`"`) {
			t.Errorf("the contract's list icon %q is not the sprite's", name)
		}
	}
}
