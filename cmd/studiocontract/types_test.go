package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/provenance"
)

func TestAStorePartsTypeIsNamedAsTheStores(t *testing.T) {
	if got := typeName(reflect.TypeFor[provenance.Settings]()); got != "StoreSettings" {
		t.Errorf("provenance.Settings is %s, want StoreSettings", got)
	}
}

// The store's parts name their types alike, so no two may use one name. Each part's Store and the
// database's DB are never sent.
func TestNoTwoStorePartsNameATypeAlike(t *testing.T) {
	files, err := filepath.Glob("../../internal/store/*/*.go")
	if err != nil {
		t.Fatal(err)
	}
	root, err := filepath.Glob("../../internal/store/*.go")
	if err != nil {
		t.Fatal(err)
	}
	named := map[string]string{}
	for _, file := range append(root, files...) {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		f, err := parser.ParseFile(token.NewFileSet(), file, nil, parser.SkipObjectResolution)
		if err != nil {
			t.Fatal(err)
		}
		for _, decl := range f.Decls {
			types, ok := decl.(*ast.GenDecl)
			if !ok || types.Tok != token.TYPE {
				continue
			}
			for _, spec := range types.Specs {
				name := spec.(*ast.TypeSpec).Name.Name
				if !ast.IsExported(name) || name == "Store" || name == "DB" {
					continue
				}
				if other, ok := named[name]; ok {
					t.Errorf("%s and %s both name a type %s", other, file, name)
				}
				named[name] = file
			}
		}
	}
	if len(named) < 50 {
		t.Fatalf("read only %d types", len(named))
	}
}
