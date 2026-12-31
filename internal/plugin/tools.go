package plugin

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"reflect"
	"strings"

	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
)

var ErrToolArguments = errors.New("Invalid Studio tool arguments")

// Ruled marks a refusal with the rule that made it, such as "taste", which a log names without the
// refusal's text.
type Ruled struct {
	Rule string
	Err  error
}

func (r Ruled) Error() string { return r.Err.Error() }
func (r Ruled) Unwrap() error { return r.Err }

// Rule names what refused a tool call for a log: a Ruled's rule, else "arguments", "queue" or, for
// a failure rather than a refusal, "".
func Rule(err error) string {
	if ruled, ok := errors.AsType[Ruled](err); ok {
		return ruled.Rule
	}
	switch {
	case errors.Is(err, ErrToolArguments):
		return "arguments"
	case failures.Refusal(err):
		return "queue"
	}
	return ""
}

// Schema is an object schema that allows only the named properties.
func Schema(properties, required string) json.RawMessage {
	return json.RawMessage(`{"type":"object","additionalProperties":false,"properties":{` + properties + `},"required":[` + required + `]}`)
}

// Enum is a schema's list of the values an argument may take, so the list the code checks is the one shown.
func Enum[T ~string](values ...T) string {
	raw, _ := json.Marshal(values)
	return `"enum":` + string(raw)
}

// Arguments reads a tool's arguments strictly, naming what is wrong for the caller.
func Arguments(raw json.RawMessage, target any) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		raw = json.RawMessage("{}")
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		if name, ok := strings.CutPrefix(err.Error(), `json: unknown field "`); ok {
			name = strings.TrimSuffix(name, `"`)
			path, in, found := misplaced(raw, reflect.TypeOf(target), name)
			if !found {
				in = reflect.TypeOf(target)
			}
			return unknownArgument{name, unknownField(name, strings.Join(path, "."), fieldsOf(in))}
		}
		// The decoder's own text is not for a Chat card: name the argument and what it takes, else say only that they don't parse.
		if typed, ok := errors.AsType[*json.UnmarshalTypeError](err); ok && typed.Field != "" {
			kind, article := argumentType(typed.Type), "a"
			if strings.ContainsRune("aeio", rune(kind[0])) {
				article = "an"
			}
			return fmt.Errorf("%w: %s takes %s %s", ErrToolArguments, typed.Field, article, kind)
		}
		return fmt.Errorf("%w: the arguments are not valid JSON", ErrToolArguments)
	}
	if _, err := decoder.Token(); err != io.EOF {
		return fmt.Errorf("%w: the arguments are more than one JSON value", ErrToolArguments)
	}
	return nil
}

// Choose tells a caller which actions a tool takes: "Choose list, download or cancel".
func Choose(actions []string) ToolError {
	list := strings.Join(actions, ", ")
	if last := strings.LastIndex(list, ", "); last >= 0 {
		list = list[:last] + " or " + list[last+2:]
	}
	return ToolError{Message: "Choose " + list}
}

// MediaLinks gives an item with its file and thumbnail links, which MCP signs, and where Studio shows it.
func MediaLinks(m items.Media) map[string]any {
	base := fmt.Sprintf("/api/media/%d", m.ID)
	gallery := "/" + m.Kind + "s"
	if m.Kind == "audio" {
		gallery = "/audio"
	}
	return map[string]any{"media": m, "file": base + "/file", "thumbnail": base + "/thumb", "app": fmt.Sprintf("%s/%d", gallery, m.ID)}
}

// Refusal is ToolRefusal for a call of this tool with args, whose schema says what it takes: tools often
// share one set of arguments, and ignore those that are another's.
func (t Tool) Refusal(admin bool, args json.RawMessage, err error) string {
	if wrong, ok := errors.AsType[unknownArgument](err); ok {
		var offers schema
		if json.Unmarshal(t.Schema(admin), &offers) == nil {
			if path, takes, found := offers.misplaced(args, wrong.name); found {
				err = unknownArgument{wrong.name, unknownField(wrong.name, strings.Join(path, "."), takes)}
			}
		}
	}
	return ToolRefusal(err)
}

// ToolRefusal gives the caller Studio's reason when it is the caller's to fix.
func ToolRefusal(err error) string {
	if refused, ok := errors.AsType[ToolError](err); ok {
		return refused.Message
	}
	if field, ok := errors.AsType[failures.FieldError](err); ok {
		return field.Field + ": " + err.Error()
	}
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return "Studio could not find that item"
	case errors.Is(err, failures.ErrInvalidJob), errors.Is(err, failures.ErrReference),
		errors.Is(err, failures.ErrUnknownKind), hasType[accounts.FeatureError](err), errors.Is(err, failures.ErrJobState),
		errors.Is(err, failures.ErrLinkedJob), errors.Is(err, accounts.ErrModelAccess), errors.Is(err, accounts.ErrForbidden):
		return err.Error()
	case errors.Is(err, ErrToolArguments):
		// The reason alone, as a sentence: a Chat card shows it to the person as it stands.
		reason := strings.TrimPrefix(err.Error(), ErrToolArguments.Error()+": ")
		return strings.ToUpper(reason[:1]) + reason[1:]
	}
	if status, message := answer(err); status >= 400 && status < 500 {
		return message
	}
	slog.Error("Studio tool", "error", err)
	return "Studio could not complete this tool"
}
