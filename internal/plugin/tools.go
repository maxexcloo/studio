package plugin

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/maxexcloo/studio/internal/store"
)

var ErrToolArguments = errors.New("Invalid Studio tool arguments")

// Schema is an object schema that allows only the named properties.
func Schema(properties, required string) json.RawMessage {
	return json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{` + properties + `},"required":[` + required + `]}`)
}

// Arguments reads a tool's arguments strictly, naming what is wrong for the caller.
func Arguments(raw json.RawMessage, target any) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		raw = json.RawMessage("{}")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return fmt.Errorf("%w: %s", ErrToolArguments, err.Error())
	}
	return nil
}

// MediaLinks gives an item with its file and thumbnail links, which MCP signs, and where Studio shows it.
func MediaLinks(m store.Media) map[string]any {
	base := fmt.Sprintf("/api/media/%d", m.ID)
	return map[string]any{"media": m, "file": base + "/file", "thumbnail": base + "/thumb", "app": fmt.Sprintf("/%ss/%d", m.Kind, m.ID)}
}
