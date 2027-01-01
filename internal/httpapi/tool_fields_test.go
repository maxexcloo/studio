package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

var (
	unknownField = regexp.MustCompile(`^Unknown field "([^"]*)"; (?:this tool takes no arguments|the tool takes: (.+?))(?:\. Did you mean "([^"]+)"\?)?$`)
	takenField   = regexp.MustCompile(`(\S+) \([^)]+\)`)
)

// What each tool says it takes, once a caller names a field it doesn't have, is what its schema offers that
// caller, no more and no less, all of which it does take.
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
	refused := func(name string, admin bool, fields ...string) (string, []string) {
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
			said = tools[name].Refusal(admin, json.RawMessage(arguments), err)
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

	for name, tool := range tools {
		for _, admin := range []bool{false, true} {
			// An MCP call is an administrator's here.
			if name == "upload_link" && !admin {
				continue
			}
			var schema struct{ Properties map[string]json.RawMessage }
			if err := json.Unmarshal(tool.Schema(admin), &schema); err != nil {
				t.Fatal(name, err)
			}
			offered := slices.Sorted(maps.Keys(schema.Properties))
			if _, listed := refused(name, admin); !slices.Equal(listed, offered) {
				t.Errorf("%s lists %q, and its schema offers %q", name, listed, offered)
			}
			if field, _ := refused(name, admin, offered...); field != never {
				t.Errorf("%s offers %s in its schema, which it doesn't take", name, field)
			}
		}
	}
}

// A tool offers nothing of a part that is off.
func TestToolsHideInactiveFeatures(t *testing.T) {
	bare := httpapi.Tools(plugin.Services{SingleUser: true, Enabled: func(string) bool { return false }})
	for _, absent := range []string{"accounts", "delete_account", "delete_benchmark"} {
		if _, ok := bare[absent]; ok {
			t.Errorf("single-user without benchmarks offered %s", absent)
		}
	}
	for name, needle := range map[string]string{
		"control_queue": "run_locally",
		"maintenance":   "run_benchmark",
	} {
		if strings.Contains(string(bare[name].InputSchema), needle) {
			t.Errorf("%s schema leaked %q while its feature was off", name, needle)
		}
	}
	// The assistant is part of every Studio, so its arguments are always offered.
	for name, needle := range map[string]string{"set_preferences": "enhance", "set_settings": "imageCount", "generate": "enhance_add_ons", "reuse": "enhance"} {
		if !strings.Contains(string(bare[name].InputSchema), needle) {
			t.Errorf("%s schema left out %q", name, needle)
		}
	}
	if strings.Contains(string(bare["control_queue"].InputSchema), "pause_dream") {
		t.Error("control_queue offered pause_dream while Dream was off")
	}
	full := httpapi.Tools(plugin.Services{
		Enabled: func(string) bool { return true },
		Admin: &plugin.Admin{
			Benchmarks:  func(context.Context, accounts.Account, plugin.BenchmarkQuery) (any, error) { return nil, nil },
			CheckUpdate: func(context.Context, accounts.Account, plugin.None) (any, error) { return nil, nil },
		},
	})
	if !strings.Contains(full["maintenance"].Description, "update") {
		t.Errorf("maintenance description omitted updates when updater is available: %q", full["maintenance"].Description)
	}
	if !strings.Contains(string(full["maintenance"].InputSchema), "Administration › Performance") {
		t.Error("maintenance doesn't say where a benchmark's result is")
	}
	if !full["delete_benchmark"].MCPOnly || !full["delete_benchmark"].Destructive {
		t.Errorf("delete_benchmark should be destructive and MCP-only: %+v", full["delete_benchmark"])
	}
	if strings.Contains(bare["models"].Description, "cloud") || strings.Contains(string(bare["maintenance"].InputSchema), "cloud") {
		t.Error("schemas mentioned cloud while the cloud plugin was off")
	}
	multi := httpapi.Tools(plugin.Services{Enabled: func(string) bool { return false }})
	for _, forbidden := range []string{"cloudModels", "dream"} {
		if strings.Contains(string(multi["accounts"].InputSchema), forbidden) {
			t.Errorf("accounts features enum leaked %q while its plugin was off", forbidden)
		}
	}
}

// A wrong field inside an object is answered with where it is and what that object takes.
func TestAToolNamesTheObjectAWrongFieldIsIn(t *testing.T) {
	t.Parallel()
	f, tools := everyTool(t)
	account, err := f.DB.Accounts.Account(t.Context(), "local", "Studio")
	if err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct{ arguments, says string }{
		"edit_project":  {`{"name":"Gums","brief":{"desc":"Gum trees"}}`, `Unknown field "desc" in brief; brief takes: `},
		"reuse":         {`{"ids":[1],"swap":{"form":"day"}}`, `Unknown field "form" in swap; swap takes: from (string), to (string). Did you mean "from"?`},
		"delete_recipe": {`{"recipe":"Ink"}`, `Unknown field "recipe"; the tool takes: name (string). Did you mean "name"?`},
	} {
		_, err := tools[name].Call(t.Context(), account, json.RawMessage(c.arguments))
		if said := tools[name].Refusal(true, json.RawMessage(c.arguments), err); !strings.HasPrefix(said, c.says) {
			t.Errorf("%s said %s, want %s", name, said, c.says)
		}
	}
}
