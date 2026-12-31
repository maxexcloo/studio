package plugin

import (
	"encoding/json"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
)

// unknownArgument is ErrToolArguments for a field that a tool, or an object in its arguments, doesn't take.
type unknownArgument struct{ name, said string }

func (e unknownArgument) Error() string { return ErrToolArguments.Error() + ": " + e.said }
func (e unknownArgument) Unwrap() error { return ErrToolArguments }

// field is a name an object takes, and the kind of value it holds.
type field struct{ name, kind string }

// unknownField says a field isn't taken and lists what is, with the closest match, so a caller fixes it in one
// retry. where is the object it was in, empty for the tool's own arguments.
func unknownField(name, where string, takes []field) string {
	message, taker := fmt.Sprintf("unknown field %q", name), "the tool"
	if where != "" {
		message, taker = message+" in "+where, where
	}
	if len(takes) == 0 {
		if where == "" {
			return message + "; this tool takes no arguments"
		}
		return message + "; " + where + " takes no fields"
	}
	var fields []string
	best, distance := "", -1
	for _, f := range takes {
		fields = append(fields, f.name+" ("+f.kind+")")
		if d := levenshtein(strings.ToLower(name), strings.ToLower(f.name)); distance < 0 || d < distance {
			best, distance = f.name, d
		}
	}
	message += "; " + taker + " takes: " + strings.Join(fields, ", ")
	if distance < len(name) {
		message += fmt.Sprintf(". Did you mean %q?", best)
	}
	return message
}

// fieldsOf are the fields the decoder reads into a type.
func fieldsOf(t reflect.Type) []field {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct {
		return nil
	}
	var out []field
	for _, f := range argumentsOf(t) {
		out = append(out, field{f.name, argumentType(f.Type)})
	}
	return out
}

// readsItself reports whether a type decodes its own JSON, so its fields say nothing of what it takes.
func readsItself(t reflect.Type) bool {
	return t.Implements(reflect.TypeFor[json.Unmarshaler]()) || reflect.PointerTo(t).Implements(reflect.TypeFor[json.Unmarshaler]())
}

// misplaced finds the object holding a field the decoder doesn't know, as it names the field alone: the path
// to it through what is read into t, and the type it is read into.
func misplaced(raw json.RawMessage, t reflect.Type, name string) (path []string, in reflect.Type, found bool) {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	switch t.Kind() {
	case reflect.Struct:
		var given map[string]json.RawMessage
		if json.Unmarshal(raw, &given) != nil {
			return nil, nil, false
		}
		takes := argumentsOf(t)
		for _, key := range slices.Sorted(maps.Keys(given)) {
			at := slices.IndexFunc(takes, func(a argument) bool { return strings.EqualFold(a.name, key) })
			if at < 0 {
				if key == name {
					return nil, t, true
				}
				continue
			}
			if readsItself(takes[at].Type) {
				continue
			}
			if path, in, found := misplaced(given[key], takes[at].Type, name); found {
				return append([]string{takes[at].name}, path...), in, true
			}
		}
	case reflect.Slice, reflect.Array:
		var given []json.RawMessage
		if readsItself(t.Elem()) || json.Unmarshal(raw, &given) != nil {
			return nil, nil, false
		}
		for _, each := range given {
			if path, in, found := misplaced(each, t.Elem(), name); found {
				return path, in, true
			}
		}
	}
	return nil, nil, false
}

// schema is what a tool's input schema says of a value.
type schema struct {
	// Type is a name, or a list of them.
	Type       any
	Properties map[string]schema
	Items      *schema
}

// kind names what the value is, as argumentType does.
func (s schema) kind() string {
	name, ok := s.Type.(string)
	switch {
	case !ok: // A list of allowed values alone, all text.
		return "string"
	case name == "array" && s.Items != nil:
		return "array of " + s.Items.kind()
	}
	return name
}

// misplaced finds the object holding a field its schema doesn't offer, and what that offers, A–Z. One the
// schema leaves open is passed over.
func (s schema) misplaced(raw json.RawMessage, name string) (path []string, takes []field, found bool) {
	if s.Items != nil {
		var given []json.RawMessage
		_ = json.Unmarshal(raw, &given)
		for _, each := range given {
			if path, takes, found := s.Items.misplaced(each, name); found {
				return path, takes, true
			}
		}
		return nil, nil, false
	}
	if s.Properties == nil {
		return nil, nil, false
	}
	var given map[string]json.RawMessage
	_ = json.Unmarshal(raw, &given)
	for _, key := range slices.Sorted(maps.Keys(given)) {
		inner, ok := s.Properties[key]
		if !ok {
			if key != name {
				continue
			}
			for _, offered := range slices.Sorted(maps.Keys(s.Properties)) {
				takes = append(takes, field{offered, s.Properties[offered].kind()})
			}
			return nil, takes, true
		}
		if path, takes, found := inner.misplaced(given[key], name); found {
			return append([]string{key}, path...), takes, true
		}
	}
	return nil, nil, false
}

func argumentType(t reflect.Type) string {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	// JSON passed on as it stands is always an object here.
	if t == reflect.TypeFor[json.RawMessage]() {
		return "object"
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
