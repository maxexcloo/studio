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
	"github.com/maxexcloo/studio/internal/store"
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
			return fmt.Errorf("%w: %s", ErrToolArguments, unknownField(strings.TrimSuffix(name, `"`), reflect.TypeOf(target)))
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

// unknownField lists the tool's arguments with the closest match, so a caller fixes a wrong field in one retry.
func unknownField(name string, t reflect.Type) string {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	message := fmt.Sprintf("unknown field %q", name)
	if t.Kind() != reflect.Struct || t.NumField() == 0 {
		return message + "; this tool takes no arguments"
	}
	var fields []string
	best, distance := "", -1
	for f := range t.Fields() {
		tag, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if !f.IsExported() || tag == "-" {
			continue
		}
		if tag == "" {
			tag = f.Name
		}
		fields = append(fields, tag+" ("+argumentType(f.Type)+")")
		if d := levenshtein(strings.ToLower(name), strings.ToLower(tag)); distance < 0 || d < distance {
			best, distance = tag, d
		}
	}
	message += "; the tool takes: " + strings.Join(fields, ", ")
	if distance >= 0 && distance < len(name) {
		message += fmt.Sprintf(". Did you mean %q?", best)
	}
	return message
}

// Choose tells a caller which actions a tool takes: "Choose list, download or cancel".
func Choose(actions []string) ToolError {
	list := strings.Join(actions, ", ")
	if last := strings.LastIndex(list, ", "); last >= 0 {
		list = list[:last] + " or " + list[last+2:]
	}
	return ToolError{Message: "Choose " + list}
}

func argumentType(t reflect.Type) string {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch t.Kind() {
	case reflect.Slice, reflect.Array:
		return "array of " + argumentType(t.Elem())
	case reflect.Map, reflect.Struct:
		return "object"
	case reflect.Bool:
		return "boolean"
	case reflect.Float32, reflect.Float64:
		return "number"
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64, reflect.Uint, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return "integer"
	}
	return t.Kind().String()
}

func levenshtein(a, b string) int {
	row := make([]int, len(b)+1)
	for j := range row {
		row[j] = j
	}
	for i := 1; i <= len(a); i++ {
		previous := row[0]
		row[0] = i
		for j := 1; j <= len(b); j++ {
			current := row[j]
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			row[j] = min(row[j]+1, row[j-1]+1, previous+cost)
			previous = current
		}
	}
	return row[len(b)]
}

// MediaLinks gives an item with its file and thumbnail links, which MCP signs, and where Studio shows it.
func MediaLinks(m store.Media) map[string]any {
	base := fmt.Sprintf("/api/media/%d", m.ID)
	gallery := "/" + m.Kind + "s"
	if m.Kind == "audio" {
		gallery = "/audio"
	}
	return map[string]any{"media": m, "file": base + "/file", "thumbnail": base + "/thumb", "app": fmt.Sprintf("%s/%d", gallery, m.ID)}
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
		errors.Is(err, failures.ErrUnknownKind), hasType[store.FeatureError](err), errors.Is(err, failures.ErrJobState),
		errors.Is(err, failures.ErrLinkedJob), errors.Is(err, store.ErrModelAccess), errors.Is(err, store.ErrForbidden):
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
