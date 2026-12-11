package plugin

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"

	"github.com/maxexcloo/studio/internal/queue"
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

// ToolRefusal gives the caller Studio's reason when it is the caller's to fix.
func ToolRefusal(err error) string {
	var refused ToolError
	var field queue.FieldError
	switch {
	case errors.As(err, &refused):
		return refused.Message
	case errors.Is(err, sql.ErrNoRows):
		return "Studio could not find that item"
	case errors.As(err, &field):
		return field.Field + ": " + err.Error()
	case errors.Is(err, queue.ErrDailyLimit), errors.Is(err, queue.ErrInvalidJob), errors.Is(err, queue.ErrReference),
		errors.Is(err, queue.ErrUnknownKind), errors.As(err, new(store.FeatureError)), errors.Is(err, queue.ErrJobState),
		errors.Is(err, queue.ErrLinkedJob), errors.Is(err, store.ErrModelAccess), errors.Is(err, store.ErrForbidden),
		errors.Is(err, ErrToolArguments):
		return err.Error()
	}
	slog.Error("Studio tool", "error", err)
	return "Studio could not complete this tool"
}
