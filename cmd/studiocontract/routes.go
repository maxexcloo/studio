package main

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/constant"
	"go/types"
	"reflect"
	"regexp"
	"strings"

	"golang.org/x/tools/go/packages"
)

type route struct {
	pattern string
	source  *packages.Package
	handler ast.Expr
}

func (g *generator) routes(pkg *packages.Package) []route {
	var list []route
	for _, file := range pkg.Syntax {
		ast.Inspect(file, func(node ast.Node) bool {
			switch n := node.(type) {
			case *ast.CallExpr:
				if pkg.Name != "httpapi" || name(n.Fun) != "HandleFunc" || len(n.Args) != 2 {
					return true
				}
				if pattern := literal(pkg, n.Args[0]); strings.Contains(pattern, " ") {
					list = append(list, route{pattern, pkg, n.Args[1]})
				}
			case *ast.CompositeLit:
				t := pkg.TypesInfo.TypeOf(n)
				if t == nil {
					return true
				}
				fields := members(n)
				switch t.String() {
				case module + "/internal/plugin.Route":
					if fields["Handler"] == nil {
						return true
					}
					// A plugin serves below /api/plugins/<id>, a part of every Studio below /api/<id>.
					prefix := " /api/" + pkg.Name
					if strings.HasPrefix(pkg.PkgPath, module+"/internal/plugins/") {
						prefix = " /api/plugins/" + pkg.Name
					}
					pattern := literal(pkg, fields["Method"]) + prefix + literal(pkg, fields["Path"])
					list = append(list, route{pattern, pkg, fields["Handler"]})
				case module + "/internal/plugin.Mount":
					if fields["Handler"] == nil {
						return true
					}
					pattern := literal(pkg, fields["Pattern"])
					if !strings.Contains(pattern, " ") {
						if methods, ok := fields["Methods"].(*ast.CompositeLit); ok && len(methods.Elts) > 0 {
							for _, method := range methods.Elts {
								list = append(list, route{literal(pkg, method) + " " + pattern, pkg, fields["Handler"]})
							}
						} else {
							list = append(list, route{pattern, pkg, fields["Handler"]})
						}
					} else {
						list = append(list, route{pattern, pkg, fields["Handler"]})
					}
				}
			}
			return true
		})
	}
	return list
}

func members(n *ast.CompositeLit) map[string]ast.Expr {
	fields := map[string]ast.Expr{}
	for _, element := range n.Elts {
		if kv, ok := element.(*ast.KeyValueExpr); ok {
			fields[name(kv.Key)] = kv.Value
		}
	}
	return fields
}

type wireRoute struct {
	method, media  string
	query, headers map[string]string
	input, output  map[string]bool
	visited        map[*types.Func]bool
	queryKeys      map[types.Object][]string
	// requestQuery holds the url.Values that hold the request's query, not one Studio builds.
	requestQuery map[types.Object]bool
}

var routeParameters = regexp.MustCompile(`\{([^{}]+)\}`)

func (g *generator) writeRoute(out *bytes.Buffer, r route) error {
	method, path, _ := strings.Cut(r.pattern, " ")
	w := &wireRoute{method: method, media: "json", query: map[string]string{}, headers: map[string]string{},
		input: map[string]bool{}, output: map[string]bool{}, visited: map[*types.Func]bool{}, queryKeys: map[types.Object][]string{},
		requestQuery: map[types.Object]bool{}}
	g.handler(w, r.source, r.handler)
	switch {
	case path == "/api/events":
		w.media = "event-stream"
		w.output = map[string]bool{"StudioEvent": true}
	case path == "/mcp":
		w.media = "json-rpc"
		w.output = map[string]bool{"StudioRPCResponse | void": true}
		if method == "POST" {
			w.input["StudioRPCRequest"] = true
		}
		for _, header := range []string{"Authorization", "Accept", "MCP-Protocol-Version"} {
			w.headers[header] = "string"
		}
	case method == "POST" && path == "/share":
		w.media = "redirect"
		w.input = map[string]bool{"FormData": true}
		w.output = map[string]bool{"void": true}
	case path == "/mcp/upload" && method == "POST", path == "/api/library/files/{directory}/{name...}" && method == "PUT",
		path == "/api/plugins/chat/files" && method == "POST":
		w.input = map[string]bool{"Blob": true}
	case path == "/mcp/upload":
		w.media = "html"
		w.output = map[string]bool{"string": true}
	case path == "/api/gallery/export" || path == "/api/settings/export" || path == "/mcp/export" || path == "/mcp/library" || strings.HasSuffix(path, "/frame") || strings.HasSuffix(path, "/gif") ||
		strings.HasSuffix(path, "/mask") || strings.HasSuffix(path, "/speech") || path == "/api/plugins/chat/files/{fileId}":
		w.media = "binary"
		w.output = map[string]bool{"Blob": true}
	case path == "/api/media/import" || path == "/api/reference-assets/upload":
		w.input = map[string]bool{"FormData": true}
	case path == "/share/{token}":
		w.media = "html"
		w.output = map[string]bool{"string": true}
	case strings.HasPrefix(path, "/api/auth/") && method == "GET":
		w.media = "redirect"
		w.output = map[string]bool{"void": true}
	case strings.HasPrefix(path, "/mcp/media/") || strings.HasPrefix(path, "/api/shares/{token}/{part}") ||
		strings.Contains(path, "/previews/") || strings.HasSuffix(path, "/file") || strings.HasSuffix(path, "/file/{path...}") ||
		strings.HasSuffix(path, "/thumb"):
		w.media = "binary"
		w.output = map[string]bool{"Blob": true}
		w.headers["Range"] = "string"
	}
	if len(w.output) == 0 {
		return fmt.Errorf("could not find a response for %s", r.pattern)
	}
	params := map[string]string{}
	for _, match := range routeParameters.FindAllStringSubmatch(path, -1) {
		key := strings.TrimSuffix(match[1], "...")
		params[key] = "string"
		delete(w.query, key)
	}
	if method == r.pattern || path == "" || method == "" {
		return fmt.Errorf("mount %s must declare its supported methods", r.pattern)
	}
	fmt.Fprintf(out, "  %q: {\n    params: %s;\n    query: %s;\n    headers: %s;\n    request: %s;\n    response: %s;\n    transport: %q;\n  };\n",
		r.pattern, object(params, false), object(w.query, true), object(w.headers, true), union(w.input), union(w.output), w.media)
	return nil
}

func union(types map[string]bool) string {
	if len(types) == 0 {
		return "void"
	}
	return strings.Join(sortedKeys(types), " | ")
}

func (g *generator) handler(w *wireRoute, pkg *packages.Package, e ast.Expr) {
	switch expr := e.(type) {
	case *ast.CallExpr:
		if len(expr.Args) == 1 && (name(expr.Fun) == "authenticated" || name(expr.Fun) == "access" || name(expr.Fun) == "HandlerFunc") {
			g.handler(w, pkg, expr.Args[0])
			return
		}
		if fn := name(expr.Fun); fn == "Handle" || fn == "HandleStatus" {
			g.typed(w, pkg.TypesInfo.TypeOf(expr.Args[len(expr.Args)-1]).Underlying().(*types.Signature))
			return
		}
		g.method(w, function(pkg, expr.Fun))
	case *ast.FuncLit:
		g.inspect(w, pkg, expr.Body)
	default:
		g.method(w, function(pkg, e))
	}
}

// typed reads a plugin.Call's request and response from its signature.
func (g *generator) typed(w *wireRoute, call *types.Signature) {
	in, out := call.Params().At(2).Type(), call.Results().At(0).Type()
	if body := g.addressed(w, in); body {
		w.input[g.goType(in, true, true)] = true
	}
	if out.String() == module+"/internal/plugin.None" {
		w.output["void"] = true
		return
	}
	w.output[g.goType(out, false, true)] = true
}

// addressed notes the query fields of a call's input, reporting whether any other comes from the body.
func (g *generator) addressed(w *wireRoute, in types.Type) (body bool) {
	fields, ok := in.Underlying().(*types.Struct)
	if !ok {
		return true
	}
	for i := range fields.NumFields() {
		tag := reflect.StructTag(fields.Tag(i))
		if query := tag.Get("query"); query != "" {
			w.query[query] = "string"
			if _, many := fields.Field(i).Type().Underlying().(*types.Slice); many {
				w.query[query] = "string | string[]"
			}
		}
		if tag.Get("json") != "-" && (!fields.Field(i).Embedded() || g.addressed(w, fields.Field(i).Type())) {
			body = true
		}
	}
	return body
}

func (g *generator) method(w *wireRoute, fn *types.Func) {
	src, ok := g.functions[fn]
	if !ok || src.body == nil || w.visited[fn] {
		return
	}
	w.visited[fn] = true
	g.inspect(w, src.pkg, src.body)
}

func (g *generator) inspect(w *wireRoute, pkg *packages.Package, body *ast.BlockStmt) {
	conditions := map[types.Object]bool{}
	var scan func(ast.Node) bool
	scan = func(node ast.Node) bool {
		if n, ok := node.(*ast.CallExpr); ok {
			g.call(w, pkg, n)
		}
		switch n := node.(type) {
		case *ast.AssignStmt:
			if len(n.Lhs) == len(n.Rhs) {
				for i, rhs := range n.Rhs {
					if id, ok := n.Lhs[i].(*ast.Ident); ok && w.fromRequest(pkg, rhs) {
						w.requestQuery[pkg.TypesInfo.ObjectOf(id)] = true
					}
				}
			}
		case *ast.BlockStmt:
			for _, stmt := range n.List {
				if a, ok := stmt.(*ast.AssignStmt); ok && len(a.Lhs) == 1 && len(a.Rhs) == 1 {
					if id, ok := a.Lhs[0].(*ast.Ident); ok {
						if b, ok := methodTest(pkg, a.Rhs[0], w.method, conditions); ok {
							conditions[pkg.TypesInfo.ObjectOf(id)] = b
						}
					}
				}
				if i, ok := stmt.(*ast.IfStmt); ok {
					if b, ok := methodTest(pkg, i.Cond, w.method, conditions); ok {
						chosen := ast.Stmt(i.Body)
						if !b {
							chosen = i.Else
						}
						if chosen != nil {
							ast.Inspect(chosen, scan)
							if block, ok := chosen.(*ast.BlockStmt); ok && trailingReturn(block.List) {
								break
							}
						}
						continue
					}
				}
				ast.Inspect(stmt, scan)
			}
			return false
		case *ast.RangeStmt:
			// for _, name := range []string{"sort", "tag"} { q.Get(name) }
			if id, ok := n.Value.(*ast.Ident); ok {
				if lit, ok := n.X.(*ast.CompositeLit); ok {
					for _, elt := range lit.Elts {
						if key := literal(pkg, elt); key != "" {
							obj := pkg.TypesInfo.ObjectOf(id)
							w.queryKeys[obj] = append(w.queryKeys[obj], key)
						}
					}
				}
			}
			if id, ok := n.Key.(*ast.Ident); ok {
				if lit, ok := n.X.(*ast.CompositeLit); ok {
					for _, elt := range lit.Elts {
						if pair, ok := elt.(*ast.KeyValueExpr); ok {
							if key := literal(pkg, pair.Key); key != "" {
								obj := pkg.TypesInfo.ObjectOf(id)
								w.queryKeys[obj] = append(w.queryKeys[obj], key)
							}
						}
					}
				}
			}
		case *ast.IndexExpr:
			if w.fromRequest(pkg, n.X) {
				if key := literal(pkg, n.Index); key != "" {
					w.query[key] = "string | string[]"
				}
			}
		case *ast.SwitchStmt:
			if methodSelector(n.Tag) {
				var fallback *ast.CaseClause
				for _, stmt := range n.Body.List {
					c := stmt.(*ast.CaseClause)
					if len(c.List) == 0 {
						fallback = c
					}
					for _, e := range c.List {
						if literal(pkg, e) == w.method {
							ast.Inspect(c, scan)
							return false
						}
					}
				}
				if fallback != nil {
					ast.Inspect(fallback, scan)
				}
				return false
			}
		}
		return node != nil
	}
	ast.Inspect(body, scan)
}

func trailingReturn(stmts []ast.Stmt) bool {
	if len(stmts) == 0 {
		return false
	}
	_, ok := stmts[len(stmts)-1].(*ast.ReturnStmt)
	return ok
}

func methodSelector(e ast.Expr) bool {
	if s, ok := e.(*ast.SelectorExpr); ok {
		return name(s.X) == "r" && s.Sel.Name == "Method"
	}
	return false
}

func methodTest(pkg *packages.Package, e ast.Expr, method string, conditions map[types.Object]bool) (bool, bool) {
	switch n := e.(type) {
	case *ast.Ident:
		v, ok := conditions[pkg.TypesInfo.ObjectOf(n)]
		return v, ok
	case *ast.ParenExpr:
		return methodTest(pkg, n.X, method, conditions)
	case *ast.UnaryExpr:
		if n.Op.String() == "!" {
			v, ok := methodTest(pkg, n.X, method, conditions)
			return !v, ok
		}
	case *ast.BinaryExpr:
		op := n.Op.String()
		if (op == "==" || op == "!=") && methodSelector(n.X) && literal(pkg, n.Y) != "" {
			return (literal(pkg, n.Y) == method) == (op == "=="), true
		}
		if op == "||" || op == "&&" {
			a, aok := methodTest(pkg, n.X, method, conditions)
			b, bok := methodTest(pkg, n.Y, method, conditions)
			if op == "||" {
				return a || b, aok && bok
			}
			return a && b, aok && bok
		}
	}
	return false, false
}

func (g *generator) call(w *wireRoute, pkg *packages.Package, n *ast.CallExpr) {
	fn := name(n.Fun)
	switch fn {
	case "JSON":
		if len(n.Args) == 3 && name(n.Args[0]) == "w" {
			w.output[g.expression(pkg, n.Args[2], false)] = true
		}
		return
	case "lookup", "Problem", "Internal", "Respond", "Upstream", "DownloadFailed", "Downloads", "PathID", "respond", "upstream", "replyError", "adminResult", "jobResult":
		return
	case "Decode", "DecodeLimit":
		var target ast.Expr
		switch {
		case fn == "Decode" && (len(n.Args) == 3 || len(n.Args) == 1):
			target = n.Args[len(n.Args)-1]
		case fn == "DecodeLimit" && len(n.Args) == 4:
			target = n.Args[2]
		}
		if ref, ok := target.(*ast.UnaryExpr); ok && ref.Op.String() == "&" {
			w.input[g.expression(pkg, ref.X, true)] = true
		}
		return
	case "Get":
		s, ok := n.Fun.(*ast.SelectorExpr)
		if !ok || len(n.Args) != 1 {
			break
		}
		var keys []string
		if key := literal(pkg, n.Args[0]); key != "" {
			keys = []string{key}
		} else if id, ok := n.Args[0].(*ast.Ident); ok {
			keys = w.queryKeys[pkg.TypesInfo.ObjectOf(id)]
		}
		for _, key := range keys {
			switch {
			case w.fromRequest(pkg, s.X):
				w.query[key] = "string"
			case requestHeader(pkg, s.X):
				w.headers[key] = "string"
			}
		}
	case "WriteHeader":
		if len(n.Args) == 1 {
			value := pkg.TypesInfo.Types[n.Args[0]].Value
			if value != nil && value.Kind() == constant.Int && (value.ExactString() == "204" || value.ExactString() == "202") {
				w.output["void"] = true
			}
		}
	case "page":
		if len(n.Args) >= 2 && pkg.Name == "httpapi" {
			slice, _ := pkg.TypesInfo.TypeOf(n.Args[1]).Underlying().(*types.Slice)
			if slice != nil {
				t, err := types.Instantiate(nil, pkg.Types.Scope().Lookup("listPage").Type(), []types.Type{slice.Elem()}, true)
				if err == nil {
					w.output[g.goType(t, false, false)] = true
				}
			}
		}
		return
	}
	f := function(pkg, n.Fun)
	if f == nil || f.Pkg() == nil || (f.Pkg().Path() != pkg.PkgPath && f.Pkg().Path() != module+"/internal/plugin") {
		return
	}
	params := f.Signature().Params()
	for _, arg := range n.Args {
		t := pkg.TypesInfo.TypeOf(arg)
		if t != nil && (t.String() == "*net/http.Request" || w.fromRequest(pkg, arg) || t.String() == "net/http.ResponseWriter") {
			for j, arg := range n.Args {
				if j < params.Len() && w.fromRequest(pkg, arg) {
					w.requestQuery[params.At(j)] = true
				}
			}
			g.method(w, f)
			break
		}
	}
}

// fromRequest reports whether e is the request's query: r.URL.Query() or a value holding it.
func (w *wireRoute) fromRequest(pkg *packages.Package, e ast.Expr) bool {
	switch n := e.(type) {
	case *ast.ParenExpr:
		return w.fromRequest(pkg, n.X)
	case *ast.Ident:
		return w.requestQuery[pkg.TypesInfo.ObjectOf(n)]
	case *ast.CallExpr:
		s, ok := n.Fun.(*ast.SelectorExpr)
		if !ok || s.Sel.Name != "Query" {
			return false
		}
		u, ok := s.X.(*ast.SelectorExpr)
		t := pkg.TypesInfo.TypeOf(u)
		if !ok || u.Sel.Name != "URL" || t == nil || t.String() != "*net/url.URL" {
			return false
		}
		rt := pkg.TypesInfo.TypeOf(u.X)
		return rt != nil && rt.String() == "*net/http.Request"
	}
	return false
}

// requestHeader reports whether e is the request's own headers, not an upstream response's.
func requestHeader(pkg *packages.Package, e ast.Expr) bool {
	s, ok := e.(*ast.SelectorExpr)
	if !ok || s.Sel.Name != "Header" {
		return false
	}
	t := pkg.TypesInfo.TypeOf(s.X)
	return t != nil && t.String() == "*net/http.Request"
}
