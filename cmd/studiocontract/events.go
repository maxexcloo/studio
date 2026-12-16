package main

import (
	"bytes"
	"fmt"
	"go/ast"

	"golang.org/x/tools/go/packages"
)

func (g *generator) writeEvents(out *bytes.Buffer, pkgs []*packages.Package) error {
	events := map[string]map[string]bool{"heartbeat": {"Record<string, never>": true}, "reset": {"Record<string, never>": true}}
	declared := map[string]bool{}
	for _, pkg := range pkgs {
		for _, file := range pkg.Syntax {
			var current source
			var declaration *ast.FuncDecl
			ast.Inspect(file, func(node ast.Node) bool {
				switch n := node.(type) {
				case *ast.FuncDecl:
					declaration = n
					current = source{pkg, n.Body}
				case *ast.CompositeLit:
					t := pkg.TypesInfo.TypeOf(n)
					if t == nil || t.String() != module+"/internal/plugin.Contribution" {
						break
					}
					if ev, ok := members(n)["Events"].(*ast.CompositeLit); ok {
						for _, e := range ev.Elts {
							declared[pkg.Name+"."+literal(pkg, e)] = true
						}
					}
				case *ast.CallExpr:
					if name(n.Fun) != "Publish" || len(n.Args) != 3 || declaration == nil {
						break
					}
					var names []string
					if event := literal(pkg, n.Args[1]); event != "" {
						names = append(names, event)
					} else {
						names = g.forwardedEvents(current, declaration, n.Args[1])
					}
					payload := n.Args[2]
					if id, ok := payload.(*ast.Ident); ok {
						if original, ok := g.initializers[pkg.TypesInfo.ObjectOf(id)].(*ast.CompositeLit); ok {
							payload = original
						}
					}
					wire := g.expression(pkg, payload, false)
					for _, event := range names {
						if pkg.Name != "httpapi" && pkg.Name != "queue" && pkg.Name != "media" && pkg.Name != "gallery" {
							event = pkg.Name + "." + event
						}
						if events[event] == nil {
							events[event] = map[string]bool{}
						}
						events[event][wire] = true
					}
				}
				return node != nil
			})
		}
	}
	for event := range declared {
		if len(events[event]) == 0 {
			return fmt.Errorf("could not find a payload for declared event %s", event)
		}
	}
	fmt.Fprintln(out, "\nexport interface StudioEventMap {")
	for _, event := range sortedKeys(events) {
		fmt.Fprintf(out, "  %q: %s;\n", event, union(events[event]))
	}
	fmt.Fprintln(out, "}")
	// EventSource hears only the event names it registers, so the client needs them as values.
	fmt.Fprintln(out, "\nexport const STUDIO_EVENT_NAMES = [")
	for _, event := range sortedKeys(events) {
		fmt.Fprintf(out, "  %q,\n", event)
	}
	fmt.Fprintln(out, "] as const satisfies readonly StudioEventName[];")
	return nil
}

func (g *generator) forwardedEvents(src source, fn *ast.FuncDecl, event ast.Expr) []string {
	id, ok := event.(*ast.Ident)
	if !ok {
		return nil
	}
	symbol := src.pkg.TypesInfo.ObjectOf(id)
	index := 0
	for _, field := range fn.Type.Params.List {
		for _, n := range field.Names {
			if src.pkg.TypesInfo.ObjectOf(n) == symbol {
				var values []string
				for obj, decl := range g.functions {
					if decl.body != src.body {
						continue
					}
					for _, call := range g.calls[obj] {
						if len(call.call.Args) > index {
							if v := literal(call.pkg, call.call.Args[index]); v != "" {
								values = append(values, v)
							}
						}
					}
				}
				return values
			}
			index++
		}
	}
	return nil
}
