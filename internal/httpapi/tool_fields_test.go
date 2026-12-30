package httpapi_test

import (
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
)

var (
	unknownField = regexp.MustCompile(`^Unknown field "([^"]*)"; (?:this tool takes no arguments|the tool takes: (.+?))(?:\. Did you mean "([^"]+)"\?)?$`)
	takenField   = regexp.MustCompile(`(\S+) \([^)]+\)`)
)

// What each tool says it takes, once a caller names a field it doesn't have, is what it does take:
// all it lists, all its schema offers, and nothing any other tool takes that this one would.
func TestEveryToolNamesTheFieldsItTakes(t *testing.T) {
	t.Parallel()
	f, tools := everyTool(t)
	account, err := f.DB.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	mcp := mcpHeaders(t, f)
	const never = "no such field"
	// refused is the field a call with these fields is refused for, and what the tool says it takes. The
	// last is one no tool has, so the call is always refused before it does anything.
	refused := func(name string, fields ...string) (string, []string) {
		t.Helper()
		var given []string
		for _, field := range append(fields, never) {
			given = append(given, fmt.Sprintf("%q:null", field))
		}
		arguments := "{" + strings.Join(given, ",") + "}"
		var said string
		if name == "upload_link" { // It works only for the account of an MCP token.
			reply := apitest.ReadJSON[struct {
				Result struct{ Content []struct{ Text string } }
			}](t, apitest.Request(t, f, "POST", "/mcp", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"`+name+`","arguments":`+arguments+`}}`, mcp, 200))
			said = reply.Result.Content[0].Text
		} else {
			_, err := tools[name].Call(t.Context(), account, json.RawMessage(arguments))
			said = plugin.ToolRefusal(err)
		}
		match := unknownField.FindStringSubmatch(said)
		if match == nil {
			t.Fatalf("%s given %s: %s", name, arguments, said)
		}
		var takes []string
		for _, field := range takenField.FindAllStringSubmatch(match[2], -1) {
			takes = append(takes, field[1])
		}
		if match[3] != "" && !slices.Contains(takes, match[3]) {
			t.Errorf("%s suggests %s, which it doesn't list", name, match[3])
		}
		return match[1], takes
	}

	listed, offered, every := map[string][]string{}, map[string][]string{}, map[string]bool{}
	for name, tool := range tools {
		_, listed[name] = refused(name)
		for _, admin := range []bool{false, true} {
			var schema struct{ Properties map[string]json.RawMessage }
			if err := json.Unmarshal(tool.Schema(admin), &schema); err != nil {
				t.Fatal(name, err)
			}
			offered[name] = slices.AppendSeq(offered[name], maps.Keys(schema.Properties))
		}
		for _, field := range slices.Concat(listed[name], offered[name]) {
			every[field] = true
		}
	}
	for name := range tools {
		if field, _ := refused(name, listed[name]...); field != never {
			t.Errorf("%s lists %s, which it doesn't take", name, field)
		}
		if field, _ := refused(name, offered[name]...); field != never {
			t.Errorf("%s offers %s in its schema, which it doesn't take", name, field)
		}
		for field := range every {
			// The decoder reads a name in any case.
			if slices.ContainsFunc(listed[name], func(l string) bool { return strings.EqualFold(l, field) }) {
				continue
			}
			if unknown, _ := refused(name, field); unknown != field {
				t.Errorf("%s takes %s, which it doesn't list", name, field)
			}
		}
	}
}
