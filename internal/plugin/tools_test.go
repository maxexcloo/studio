package plugin

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/items"
)

func TestArgumentsSuggestsTheClosestField(t *testing.T) {
	var args struct {
		Models []string `json:"models,omitempty"`
		Count  int      `json:"count,omitempty"`
	}
	err := Arguments(json.RawMessage(`{"model":"flux"}`), &args)
	if !errors.Is(err, ErrToolArguments) {
		t.Fatalf("error = %v", err)
	}
	for _, want := range []string{`unknown field "model"`, "models (array of string)", "count (integer)", `Did you mean "models"?`} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q lacks %q", err, want)
		}
	}
}

func TestMediaLinksAppPaths(t *testing.T) {
	for kind, want := range map[string]string{
		"image": "/images/7",
		"video": "/videos/7",
		"audio": "/videos/7",
	} {
		if got := MediaLinks(items.Media{ID: 7, Kind: kind})["app"]; got != want {
			t.Errorf("MediaLinks(%s).app = %v, want %q", kind, got, want)
		}
	}
}

func TestEnumListsAnOptionsValues(t *testing.T) {
	type size string
	if got := "{" + Enum[size]("", "large") + "}"; got != `{"enum":["","large"]}` {
		t.Errorf("enum %s", got)
	}
}
