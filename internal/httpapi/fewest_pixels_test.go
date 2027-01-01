package httpapi_test

import (
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/mcp"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A model whose card needs about four megapixels is never run under them, whoever asks.
func TestImagesKeepToTheModelsFewestPixels(t *testing.T) {
	t.Parallel()
	base := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/models" {
			base.ServeHTTP(w, r)
			return
		}
		rec := httptest.NewRecorder()
		base.ServeHTTP(rec, r)
		body := strings.ReplaceAll(rec.Body.String(), `"image_default_size":"1024x1024"`, `"image_default_size":"2048x2048","image_max_output_pixels":4194304,"image_size_multiple":32`)
		body = strings.ReplaceAll(body, `"family_name":"sdxl"`, `"family_name":"sdxl","min_pixels":4194304,"speed":"fast"`)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{"library": library.Plugin{}, "mcp": mcp.Plugin{}},
		map[string]config.Plugin{"mcp": {Enabled: true, Settings: map[string]any{"signing-key-env": "STUDIO_TEST_SIGNING"}}})
	token := apitest.ReadJSON[struct{ Token string }](t, apitest.Request(t, f, "POST", "/api/plugins/mcp/tokens", `{"label":"Agent"}`, nil, 201)).Token
	generate := func(arguments string) apitest.ToolReply {
		t.Helper()
		return apitest.ReadJSON[struct{ Result apitest.ToolReply }](t, apitest.Request(t, f, "POST", "/mcp",
			fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"generate","arguments":{"prompts":["a gum tree"],"models":[%q],%s}}}`, radiancefake.ImageModel, arguments),
			map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25"}, 200)).Result
	}
	apitest.Request(t, f, "GET", "/api/models", "", nil, 200).Body.Close()
	newest := func() (size string) {
		t.Helper()
		if err := f.DB.Read(t.Context(), func(tx *sql.Tx) error {
			return tx.QueryRowContext(t.Context(), `SELECT coalesce(request->>'$.size','') FROM jobs ORDER BY id DESC LIMIT 1`).Scan(&size)
		}); err != nil {
			t.Fatal(err)
		}
		return size
	}
	for arguments, want := range map[string]string{
		`"count":10,"aspect":"2:3"`:     "1664x2496",
		`"count":10,"size":"1664x2496"`: "1664x2496",
		`"count":10,"resolution":"2K"`:  "2048x2048",
		`"count":1,"aspect":"portrait"`: "1664x2496",
	} {
		if reply := generate(arguments); reply.IsError {
			t.Fatalf("%s: %+v", arguments, reply)
		}
		if size := newest(); size != want {
			t.Errorf("%s ran at %s, want %s", arguments, size, want)
		}
	}
	for _, arguments := range []string{`"count":10,"resolution":"1K"`, `"count":10,"size":"832x1248"`, `"count":1,"size":"1024x1024"`} {
		if reply := generate(arguments); !reply.IsError {
			t.Errorf("%s was accepted: %+v", arguments, reply)
		}
	}
	apitest.Request(t, f, "POST", "/api/jobs", `{"kind":"image","model":"`+radiancefake.ImageModel+`","request":{"prompt":"a gum tree","count":10,"size":"832x1248"}}`, nil, 400).Body.Close()
}
