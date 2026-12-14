package plugin

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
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
