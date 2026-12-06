package main

import (
	"fmt"
	"go/ast"
	"go/constant"
	"go/types"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/tools/go/packages"
)

func (g *generator) expression(pkg *packages.Package, e ast.Expr, request bool) string {
	if !request {
		if lit, ok := e.(*ast.CompositeLit); ok {
			if _, ok := pkg.TypesInfo.TypeOf(lit).Underlying().(*types.Map); ok && len(lit.Elts) > 0 {
				props := map[string]string{}
				for _, elt := range lit.Elts {
					kv, ok := elt.(*ast.KeyValueExpr)
					if !ok {
						break
					}
					key := literal(pkg, kv.Key)
					if key == "" {
						break
					}
					props[key] = g.expression(pkg, kv.Value, false)
				}
				if len(props) == len(lit.Elts) {
					return object(props, false)
				}
			}
		}
	}
	return g.goType(pkg.TypesInfo.TypeOf(e), request, true)
}

func (g *generator) goType(t types.Type, request, alias bool) string {
	if t == nil {
		return "JSONValue"
	}
	if a, ok := t.(*types.Alias); ok && a.Obj().Pkg() != nil &&
		a.Obj().Pkg().Path() == "encoding/json" && a.Obj().Name() == "RawMessage" {
		return "JSONValue"
	}
	t = types.Unalias(t)
	switch t := t.(type) {
	case *types.Basic:
		switch {
		case t.Kind() == types.UntypedNil:
			return "null"
		case t.Info()&types.IsBoolean != 0:
			return "boolean"
		case t.Info()&types.IsNumeric != 0:
			return "number"
		case t.Info()&types.IsString != 0:
			return "string"
		}
	case *types.Named:
		obj := t.Obj()
		if obj.Pkg() != nil {
			path := obj.Pkg().Path()
			if (path == "encoding/json" && obj.Name() == "RawMessage") || (path == "encoding/json/jsontext" && obj.Name() == "Value") {
				return "JSONValue"
			}
			if path == "time" && obj.Name() == "Time" {
				return "string"
			}
			if alias && strings.HasPrefix(path, module+"/internal/") {
				// A string type with constants of its own is a union of their values.
				if values := enumValues(t); len(values) > 0 {
					typeName := upperFirst(obj.Pkg().Name()) + upperFirst(obj.Name())
					g.named[typeName] = strings.Join(values, " | ")
					return typeName
				}
				if _, ok := t.Underlying().(*types.Struct); ok {
					prefix := upperFirst(obj.Pkg().Name())
					typeName := prefix + upperFirst(obj.Name())
					if request {
						typeName += "Input"
					}
					// Go local type declarations can reuse names in separate handlers.
					if obj.Parent() != obj.Pkg().Scope() {
						return g.goType(t.Underlying(), request, false)
					}
					if _, ok := g.named[typeName]; !ok {
						g.named[typeName] = ""
						g.named[typeName] = g.goType(t.Underlying(), request, false)
					}
					return typeName
				}
			}
		}
		return g.goType(t.Underlying(), request, alias)
	case *types.Pointer:
		return g.goType(t.Elem(), request, true) + " | null"
	case *types.Struct:
		props := map[string]string{}
		g.fields(t, request, props)
		return object(props, false)
	case *types.Slice:
		if b, ok := t.Elem().(*types.Basic); ok && b.Kind() == types.Byte {
			return "string | null"
		}
		return "Array<" + g.goType(t.Elem(), request, true) + "> | null"
	case *types.Array:
		return "Array<" + g.goType(t.Elem(), request, true) + ">"
	case *types.Map:
		return "Record<string, " + g.goType(t.Elem(), request, true) + "> | null"
	case *types.Interface:
		return "JSONValue"
	}
	return "JSONValue"
}

func (g *generator) fields(t *types.Struct, request bool, props map[string]string) {
	var embedded []*types.Struct
	for i := 0; i < t.NumFields(); i++ {
		f := t.Field(i)
		tag := reflect.StructTag(t.Tag(i)).Get("json")
		key, options, _ := strings.Cut(tag, ",")
		if key == "-" {
			continue
		}
		if f.Embedded() && key == "" {
			inner := types.Unalias(f.Type())
			if p, ok := inner.(*types.Pointer); ok {
				inner = p.Elem()
			}
			if s, ok := inner.Underlying().(*types.Struct); ok {
				embedded = append(embedded, s)
				continue
			}
		}
		if !f.Exported() {
			continue
		}
		if key == "" {
			key = f.Name()
			if request {
				key = lowerField(key)
			}
		}
		fieldType := g.goType(f.Type(), request, true)
		_, pointer := f.Type().(*types.Pointer)
		if strings.Contains(options, "omitempty") || strings.Contains(options, "omitzero") || request && pointer {
			key += "?"
			if !request {
				fieldType = strings.TrimSuffix(fieldType, " | null")
			}
		}
		if strings.Contains(options, "string") {
			fieldType = "string"
		}
		props[key] = fieldType
	}
	// As in encoding/json, a field hides an embedded struct's field of the same name.
	for _, s := range embedded {
		inner := map[string]string{}
		g.fields(s, request, inner)
		for key, fieldType := range inner {
			name := strings.TrimSuffix(key, "?")
			if _, ok := props[name]; !ok {
				if _, ok := props[name+"?"]; !ok {
					props[key] = fieldType
				}
			}
		}
	}
}

func enumValues(t *types.Named) []string {
	var values []string
	if basic, ok := t.Underlying().(*types.Basic); !ok || basic.Info()&types.IsString == 0 {
		return nil
	}
	scope := t.Obj().Pkg().Scope()
	for _, name := range scope.Names() {
		if c, ok := scope.Lookup(name).(*types.Const); ok && types.Identical(c.Type(), t) {
			values = append(values, strconv.Quote(constant.StringVal(c.Val())))
		}
	}
	slices.Sort(values)
	return values
}

func upperFirst(name string) string {
	for i, r := range name {
		return string(unicode.ToUpper(r)) + name[i+len(string(r)):]
	}
	return name
}

func lowerField(name string) string {
	for _, suffix := range []string{"ID", "URL", "IDs", "URLs"} {
		if strings.HasSuffix(name, suffix) {
			name = strings.TrimSuffix(name, suffix) + upperFirst(strings.ToLower(suffix))
			break
		}
	}
	if strings.ToUpper(name) == name {
		return strings.ToLower(name)
	}
	runes := []rune(name)
	for i := 0; i < len(runes); i++ {
		if i > 0 && (unicode.IsLower(runes[i]) || i+1 < len(runes) && unicode.IsLower(runes[i+1])) {
			break
		}
		runes[i] = unicode.ToLower(runes[i])
	}
	return string(runes)
}

func object(fields map[string]string, optional bool) string {
	if len(fields) == 0 {
		return "Record<string, never>"
	}
	var out strings.Builder
	out.WriteString("{ ")
	for _, key := range sortedKeys(fields) {
		name, opt := strings.CutSuffix(key, "?")
		if opt || optional {
			fmt.Fprintf(&out, "%s?: %s; ", strconv.Quote(name), fields[key])
		} else {
			fmt.Fprintf(&out, "%s: %s; ", strconv.Quote(name), fields[key])
		}
	}
	out.WriteString("}")
	return out.String()
}
