package main

import (
	"encoding/json"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const module = "github.com/maxexcloo/studio/"

// wire writes Go types as the TypeScript of their JSON.
type wire struct {
	// named are the exported TypeScript types by name, and from is the Go type each is of.
	named map[string]string
	from  map[string]reflect.Type
}

// typed is a Go type that names its TypeScript itself, as plugin.File is a Blob.
type typed interface{ TypeScript() string }

// typeScript is a type's TypeScript. In a request, a pointer may be left out and an untagged field is
// named as the browser writes it, since Go reads any case.
func (w *wire) typeScript(t reflect.Type, request bool) string {
	switch {
	case t == reflect.TypeFor[json.RawMessage]():
		return "JSONValue"
	case t == reflect.TypeFor[time.Time]():
		return "string"
	case t.Kind() != reflect.Interface && t.Kind() != reflect.Pointer && t.Implements(reflect.TypeFor[typed]()):
		return reflect.Zero(t).Interface().(typed).TypeScript()
	}
	switch t.Kind() {
	case reflect.Bool:
		return "boolean"
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64, reflect.Uint, reflect.Uint8, reflect.Uint16,
		reflect.Uint32, reflect.Uint64, reflect.Float32, reflect.Float64:
		return "number"
	case reflect.String:
		if choices, ok := t.MethodByName("Choices"); ok {
			return w.name(t, "", func() string { return union(choices.Func.Call([]reflect.Value{reflect.Zero(t)})[0]) })
		}
		return "string"
	case reflect.Pointer:
		return nullable(w.typeScript(t.Elem(), request))
	case reflect.Slice:
		if t.Elem().Kind() == reflect.Uint8 {
			return "string | null"
		}
		return "Array<" + w.typeScript(t.Elem(), request) + "> | null"
	case reflect.Array:
		return "Array<" + w.typeScript(t.Elem(), request) + ">"
	case reflect.Map:
		return "Record<string, " + w.typeScript(t.Elem(), request) + "> | null"
	case reflect.Struct:
		inline := func() string { return object(w.fields(t, request)) }
		// A generic type has no name of its own to export.
		if t.Name() == "" || strings.Contains(t.Name(), "[") || !strings.HasPrefix(t.PkgPath(), module) {
			return inline()
		}
		suffix := ""
		if request {
			suffix = "Input"
		}
		return w.name(t, suffix, inline)
	}
	return "JSONValue"
}

// divided are the packages whose parts all go by the whole's name, as each plugin's do.
var divided = []string{"httpapi", "library", "llm", "store"}

// typeName is a type's package's name and its own. The parts of a plugin, or of a package in divided, all go
// by its name: how it is divided is no concern of the browser's, so a type keeps its name in whichever part it
// is.
func typeName(t reflect.Type) string {
	pkg := t.PkgPath()[strings.LastIndex(t.PkgPath(), "/")+1:]
	path, plugin := strings.CutPrefix(strings.TrimPrefix(t.PkgPath(), module+"internal/"), "plugins/")
	if whole, _, _ := strings.Cut(path, "/"); plugin || slices.Contains(divided, whole) {
		pkg = whole
	}
	return upperFirst(pkg) + upperFirst(t.Name())
}

// name exports a type once, as its package's name and its own, and returns that.
func (w *wire) name(t reflect.Type, suffix string, write func() string) string {
	name := typeName(t) + suffix
	if from, ok := w.from[name]; ok {
		if from != t {
			panic(fmt.Sprintf("%s and %s would both be %s: rename one", from, t, name))
		}
		return name
	}
	w.from[name] = t
	w.named[name] = write()
	return name
}

// property is a struct's field as its JSON holds it.
type property struct {
	reflect.Type
	// omitted says encoding leaves an empty value out, and quoted that it writes the value as a string.
	omitted, quoted bool
}

// properties are a struct's JSON properties by name.
func properties(t reflect.Type, request bool) map[string]property {
	props := map[string]property{}
	var embedded []reflect.Type
	for f := range t.Fields() {
		name, options, _ := strings.Cut(f.Tag.Get("json"), ",")
		if f.Tag.Get("json") == "-" {
			continue
		}
		if f.Anonymous && name == "" {
			inner := f.Type
			if inner.Kind() == reflect.Pointer {
				inner = inner.Elem()
			}
			if inner.Kind() == reflect.Struct {
				embedded = append(embedded, inner)
				continue
			}
		}
		if !f.IsExported() {
			continue
		}
		if name == "" {
			name = f.Name
			if request {
				name = lowerField(name)
			}
		}
		props[name] = property{f.Type, strings.Contains(options, "omitempty") || strings.Contains(options, "omitzero"), strings.Contains(options, "string")}
	}
	// As in encoding/json, a field hides an embedded struct's field of the same name.
	for _, inner := range embedded {
		for name, p := range properties(inner, request) {
			if _, hidden := props[name]; !hidden {
				props[name] = p
			}
		}
	}
	return props
}

// fields are a struct's JSON properties, an optional one's name ending in a question mark.
func (w *wire) fields(t reflect.Type, request bool) map[string]string {
	fields := map[string]string{}
	for name, p := range properties(t, request) {
		value := w.typeScript(p.Type, request)
		switch {
		case !p.omitted || request:
		case p.Kind() == reflect.Pointer:
			value = w.typeScript(p.Elem(), request)
		default:
			value = strings.TrimSuffix(value, " | null")
		}
		if p.quoted {
			value = "string"
		}
		if p.omitted || request && p.Kind() == reflect.Pointer {
			name += "?"
		}
		fields[name] = value
	}
	return fields
}

func nullable(t string) string {
	if strings.HasSuffix(t, " | null") {
		return t
	}
	return t + " | null"
}

func union(choices reflect.Value) string {
	var values []string
	for i := range choices.Len() {
		values = append(values, strconv.Quote(choices.Index(i).String()))
	}
	slices.Sort(values)
	return strings.Join(values, " | ")
}

func object(fields map[string]string) string {
	if len(fields) == 0 {
		return "Record<string, never>"
	}
	var out strings.Builder
	out.WriteString("{ ")
	for _, name := range slices.Sorted(maps.Keys(fields)) {
		bare, optional := strings.CutSuffix(name, "?")
		out.WriteString(strconv.Quote(bare))
		if optional {
			out.WriteString("?")
		}
		out.WriteString(": " + fields[name] + "; ")
	}
	return out.String() + "}"
}

func upperFirst(name string) string {
	return string(unicode.ToUpper(rune(name[0]))) + name[1:]
}

// lowerField is a Go field as the browser names it: SetID as setId, URL as url.
func lowerField(name string) string {
	for _, initials := range []string{"ID", "URL", "IDs", "URLs"} {
		if before, ok := strings.CutSuffix(name, initials); ok {
			name = before + upperFirst(strings.ToLower(initials))
			break
		}
	}
	if strings.ToUpper(name) == name {
		return strings.ToLower(name)
	}
	runes := []rune(name)
	for i := range runes {
		if i > 0 && (unicode.IsLower(runes[i]) || i+1 < len(runes) && unicode.IsLower(runes[i+1])) {
			break
		}
		runes[i] = unicode.ToLower(runes[i])
	}
	return string(runes)
}
