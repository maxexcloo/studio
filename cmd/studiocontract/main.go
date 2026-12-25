// Command studiocontract generates the browser's wire types from Studio's Go handlers.
package main

//go:generate go run . -root ../..

import (
	"bytes"
	"flag"
	"fmt"
	"go/ast"
	"go/constant"
	"go/types"
	"os"
	"path/filepath"
	"slices"
	"sort"

	"golang.org/x/tools/go/packages"
)

const module = "github.com/maxexcloo/studio"

type source struct {
	pkg  *packages.Package
	body *ast.BlockStmt
}

type generator struct {
	functions    map[*types.Func]source
	initializers map[types.Object]ast.Expr
	calls        map[*types.Func][]invocation
	named        map[string]string
}

type invocation struct {
	pkg  *packages.Package
	call *ast.CallExpr
}

func main() {
	root := flag.String("root", ".", "Studio source directory")
	check := flag.Bool("check", false, "verify the generated file")
	flag.Parse()
	if err := generate(*root, *check); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func generate(root string, check bool) error {
	pkgs, err := packages.Load(&packages.Config{Dir: root, Mode: packages.LoadSyntax},
		"./internal/httpapi", "./internal/auth", "./internal/gallery", "./internal/queue", "./internal/media", "./internal/library", "./internal/plugin", "./internal/plugins/...")
	if err != nil {
		return err
	}
	if packages.PrintErrors(pkgs) > 0 {
		return fmt.Errorf("could not type-check the Studio API")
	}
	g := newGenerator(pkgs)
	g.rpcTypes()
	for _, pkg := range pkgs {
		if pkg.PkgPath == module+"/internal/plugins/push" {
			g.goType(pkg.Types.Scope().Lookup("Notification").Type(), false, true)
		}
	}
	var routes []route
	for _, pkg := range pkgs {
		routes = append(routes, g.routes(pkg)...)
	}
	sort.Slice(routes, func(i, j int) bool { return routes[i].pattern < routes[j].pattern })
	var wire bytes.Buffer
	fmt.Fprint(&wire, preamble)
	fmt.Fprintln(&wire, "export interface StudioRoutes {")
	seen := map[string]bool{}
	for _, r := range routes {
		if seen[r.pattern] {
			return fmt.Errorf("duplicate Studio route %s", r.pattern)
		}
		seen[r.pattern] = true
		if err := g.writeRoute(&wire, r); err != nil {
			return err
		}
	}
	fmt.Fprintln(&wire, "}")
	if err := g.writeEvents(&wire, pkgs); err != nil {
		return err
	}
	fmt.Fprint(&wire, accessors)
	if err := writeLimits(&wire, pkgs); err != nil {
		return err
	}

	for _, name := range sortedKeys(g.named) {
		fmt.Fprintf(&wire, "\nexport type %s = %s;\n", name, g.named[name])
	}
	path := filepath.Join(root, "frontend", "src", "api", "types.gen.ts")
	if check {
		old, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(old, wire.Bytes()) {
			return fmt.Errorf("Studio client types are out of date. Run go generate ./cmd/studiocontract")
		}
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, wire.Bytes(), 0o644)
}

func newGenerator(pkgs []*packages.Package) *generator {
	g := &generator{
		functions: map[*types.Func]source{}, initializers: map[types.Object]ast.Expr{},
		calls: map[*types.Func][]invocation{}, named: map[string]string{},
	}
	for _, pkg := range pkgs {
		for _, file := range pkg.Syntax {
			ast.Inspect(file, func(node ast.Node) bool {
				switch n := node.(type) {
				case *ast.FuncDecl:
					if fn, ok := pkg.TypesInfo.Defs[n.Name].(*types.Func); ok {
						g.functions[fn] = source{pkg, n.Body}
					}
				case *ast.AssignStmt:
					if n.Tok.String() == ":=" && len(n.Lhs) == len(n.Rhs) {
						for i, l := range n.Lhs {
							if id, ok := l.(*ast.Ident); ok {
								g.initializers[pkg.TypesInfo.Defs[id]] = n.Rhs[i]
							}
						}
					}
				case *ast.ValueSpec:
					if len(n.Names) == len(n.Values) {
						for i, id := range n.Names {
							g.initializers[pkg.TypesInfo.Defs[id]] = n.Values[i]
						}
					}
				case *ast.CallExpr:
					if fn := function(pkg, n.Fun); fn != nil {
						g.calls[fn] = append(g.calls[fn], invocation{pkg, n})
					}
				}
				return nil != node
			})
		}
	}
	return g
}

func function(pkg *packages.Package, e ast.Expr) *types.Func {
	switch n := e.(type) {
	case *ast.SelectorExpr:
		fn, _ := pkg.TypesInfo.Uses[n.Sel].(*types.Func)
		return fn
	case *ast.Ident:
		fn, _ := pkg.TypesInfo.Uses[n].(*types.Func)
		return fn
	case *ast.IndexExpr:
		return function(pkg, n.X)
	}
	return nil
}

func name(e ast.Expr) string {
	switch n := e.(type) {
	case *ast.SelectorExpr:
		return n.Sel.Name
	case *ast.Ident:
		return n.Name
	}
	return ""
}

func literal(pkg *packages.Package, e ast.Expr) string {
	if tv := pkg.TypesInfo.Types[e]; tv.Value != nil && tv.Value.Kind() == constant.String {
		return constant.StringVal(tv.Value)
	}
	return ""
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	return keys
}

// limits are Go constants the browser shares, the most it offers and defaults, by their TypeScript names.
var limits = []struct{ pkg, name, ts string }{
	{module + "/internal/store", "MaxImageCount", "MAX_IMAGE_COUNT"},
	{module + "/internal/store", "MaxAccountName", "MAX_ACCOUNT_NAME"},
	{module + "/internal/store", "MaxSubject", "MAX_SUBJECT"},
	{module + "/internal/store", "MaxGroupName", "MAX_GROUP_NAME"},
	{module + "/internal/store", "MaxChatInstructions", "MAX_CHAT_INSTRUCTIONS"},
	{module + "/internal/store", "DefaultEnhance", "DEFAULT_ENHANCE"},
	{module + "/internal/store", "DefaultAddOns", "DEFAULT_ADD_ONS"},
	{module + "/internal/auth", "MaxUsername", "MAX_USERNAME"},
	{module + "/internal/library", "MaxEntryID", "MAX_ENTRY_ID"},
	{module + "/internal/library", "MaxEntryName", "MAX_ENTRY_NAME"},
	{module + "/internal/library", "MaxEntryDescription", "MAX_ENTRY_DESCRIPTION"},
	{module + "/internal/library", "MaxLink", "MAX_LINK"},
	{module + "/internal/plugins/mcp", "MaxServerName", "MAX_SERVER_NAME"},
	{module + "/internal/plugins/mcp", "MaxTokenName", "MAX_TOKEN_NAME"},
}

func writeLimits(wire *bytes.Buffer, pkgs []*packages.Package) error {
	for _, limit := range limits {
		var value types.Object
		packages.Visit(pkgs, nil, func(pkg *packages.Package) {
			for _, found := range append(pkg.Types.Imports(), pkg.Types) {
				if found.Path() == limit.pkg {
					value = found.Scope().Lookup(limit.name)
				}
			}
		})
		c, ok := value.(*types.Const)
		if !ok {
			return fmt.Errorf("could not find the constant %s.%s", limit.pkg, limit.name)
		}
		fmt.Fprintf(wire, "\nexport const %s = %s;\n", limit.ts, c.Val().ExactString())
	}
	return nil
}

func (g *generator) rpcTypes() {
	rpcErr := object(map[string]string{
		"code": "number", "message": "string", "data?": "JSONValue",
	}, false)
	g.named["StudioRPCRequest"] = object(map[string]string{
		"jsonrpc": `"2.0"`, "id?": "string | number | null", "method": "string", "params?": "JSONValue",
	}, false)
	success := object(map[string]string{"jsonrpc": `"2.0"`, "id?": "string | number | null", "result": "JSONValue"}, false)
	failure := object(map[string]string{"jsonrpc": `"2.0"`, "id?": "string | number | null", "error": rpcErr}, false)
	g.named["StudioRPCResponse"] = success + " | " + failure
}

const preamble = `// Code generated by go generate ./cmd/studiocontract. DO NOT EDIT.

export type JSONValue = null | boolean | number | string | JSONValue[] | { [key: string]: JSONValue };
export type StudioProblem = { error: string; field?: string };

`

const accessors = `
export type StudioRoute = keyof StudioRoutes;
export type StudioRequest<R extends StudioRoute> = StudioRoutes[R]["request"];
export type StudioResponse<R extends StudioRoute> = StudioRoutes[R]["response"];
export type StudioEventName = keyof StudioEventMap;
export type StudioEvent = { [K in StudioEventName]: { type: K; payload: StudioEventMap[K] } }[StudioEventName];
`
