package mcp_test

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/compare"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A comparison an assistant starts, adds to or runs again keeps to the models, LoRAs, shapes and sizes Taste
// never uses, as generate does and in its words. The person's own is theirs to choose.
func TestAnAssistantsComparisonsKeepToNever(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"mcp": mcp.Plugin{}, "compare": compare.Plugin{}, "taste": taste.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}, "compare": {Enabled: true}, "taste": {Enabled: true}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201))
	headers := map[string]string{"Authorization": "Bearer " + token.Token, "Content-Type": "application/json",
		"Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}
	call := func(name, arguments string) apitest.ToolReply {
		t.Helper()
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":%s}}`, name, arguments)
		return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp", body, headers, 200)).Result
	}
	never := func(kind, id string) {
		t.Helper()
		if reply := call("edit_taste", fmt.Sprintf(`{"dislikes":{"text":"","refs":[{"kind":%q,"id":%q,"never":true}]}}`, kind, id)); reply.IsError {
			t.Fatalf("edit_taste: %+v", reply)
		}
	}
	const (
		image    = radiancefake.ImageModel
		cold     = radiancefake.ColdModel
		adapter  = radiancefake.Adapter
		portrait = `{"kind":"image","model":"` + image + `","settings":{"size":"512x768","seed":1}}`
		square   = `{"kind":"image","model":"` + image + `","settings":{"size":"512x512","seed":2}}`
		inked    = `{"kind":"image","model":"` + image + `","settings":{"size":"512x512","seed":3,"loras":[{"name":"` + adapter + `","strength":1}]}}`
		other    = `{"kind":"image","model":"` + cold + `","settings":{"size":"512x512","seed":4}}`
	)
	run := func(rest string) string { return `{"action":"run","prompt":"a quiet street",` + rest + `}` }
	made := apitest.ReadJSON[struct{ ID int64 }](t, apitest.Request(t, f, "POST", "/api/plugins/compare/comparisons",
		`{"prompt":"a quiet street","variants":[`+portrait+`,`+square+`]}`, nil, 202))
	for name, c := range map[string]struct{ kind, id, arguments, refused string }{
		"a shape":            {"shapes", "portrait", run(`"variants":[` + square + `,` + portrait + `]`), `never uses shape "portrait"`},
		"a size varied":      {"shapes", "portrait", run(`"vary":{"axis":"size","base":` + square + `,"values":["512x512","512x768"]}`), `never uses shape "portrait"`},
		"a size":             {"resolutions", "up-to-1k", run(`"variants":[` + square + `,` + square + `]`), `never uses resolution`},
		"a LoRA":             {"loras", adapter, run(`"variants":[` + square + `,` + inked + `]`), `never uses LoRA "` + adapter + `"`},
		"a model":            {"models", cold, run(`"variants":[` + square + `,` + other + `]`), `never uses model "` + cold + `"`},
		"a model varied":     {"models", cold, run(`"vary":{"axis":"model","base":` + square + `,"values":["` + image + `","` + cold + `"]}`), `never uses model "` + cold + `"`},
		"a matrix's model":   {"models", cold, run(`"matrix":{"prompts":["a street"],"models":["` + image + `","` + cold + `"],"count":4,"scout":true}`), `never uses model "` + cold + `"`},
		"one added":          {"shapes", "portrait", fmt.Sprintf(`{"action":"add","id":%d,"variants":[%s]}`, made.ID, portrait), `never uses shape "portrait"`},
		"the person's again": {"shapes", "portrait", fmt.Sprintf(`{"action":"again","id":%d}`, made.ID), `never uses shape "portrait"`},
	} {
		never(c.kind, c.id)
		if reply := call("variants", c.arguments); !reply.IsError || !strings.Contains(reply.Content[0].Text, "The user's taste "+c.refused) || !strings.HasSuffix(reply.Content[0].Text, "; choose another option") {
			t.Errorf("%s: %+v", name, reply)
		}
	}
	never("shapes", "portrait")
	if reply := call("variants", run(`"variants":[`+square+`,`+inked+`]`)); reply.IsError {
		t.Errorf("a comparison that keeps to it was refused: %+v", reply)
	}
	apitest.Request(t, f, "POST", fmt.Sprintf("/api/plugins/compare/comparisons/%d/again", made.ID), `{}`, nil, 202)
	apitest.Request(t, f, "POST", fmt.Sprintf("/api/plugins/compare/comparisons/%d/variants", made.ID), `{"variants":[`+portrait+`]}`, nil, 202)
}
