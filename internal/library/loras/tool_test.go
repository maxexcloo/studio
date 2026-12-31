package loras

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/library/core"
	"github.com/maxexcloo/studio/internal/library/librarytest"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Several models' LoRAs come once for each family, and Radiance is never asked about a model that
// takes none, whose refusal would list every model it serves.
func TestLoRAsListOncePerFamilyAndSkipModelsWithoutThem(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := librarytest.Store(t)
	image := func(id, family, bases string) string {
		return fmt.Sprintf(`{"id":%q,"state":"resident","capabilities":{"image_generation":true},"metadata":{"family_name":%q,"lora_base_models":%s}}`, id, family, bases)
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			fmt.Fprintf(w, `{"data":[%s]}`, strings.Join([]string{image("krea-a", "krea2", `["Krea 2"]`), image("krea-b", "krea2", `["Krea 2","SDXL"]`),
				image("lone", "", `["SDXL"]`), image("plain", "moss_image", `[]`)}, ","))
		case "/v1/loras":
			if model := r.URL.Query().Get("model"); model == "plain" || strings.HasPrefix(model, "grok") || model == "missing" {
				t.Errorf("Radiance was asked for the LoRAs of %s", model)
			}
			fmt.Fprint(w, `{"data":[{"id":"ink","metadata":{"base_model":"Krea 2","studio":{"description":"Ink wash."}}},{"id":"grain","metadata":{"base_model":"SDXL"}},{"id":"soft_focus","metadata":{"base_model":"SDXL"}}]}`)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)
	// A name that says no more than its LoRA's ID is left out.
	if err := records.Import(ctx, db, []records.Entry{{Kind: "loras", ID: "grain", Name: "Harbour Film", Data: []byte(`{}`)}, {Kind: "loras", ID: "soft_focus", Name: "Soft-Focus", Data: []byte(`{}`)}}); err != nil {
		t.Fatal(err)
	}
	if err := db.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `UPDATE library_items SET reviewed_at=1`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	s := New(core.New(plugin.Services{Store: db, Radiance: radiance.New(upstream.URL, "")}), nil)
	a := accounts.Account{Role: accounts.Administrator, Access: accounts.Access{AllModels: true, Features: map[string]bool{"loras": true, "uncensoredModels": true}}}
	for arguments, want := range map[string]string{
		`{"action":"list","models":["krea-a","krea-b","krea-a","plain","grok-imagine-image","lone","missing"]}`: `{"families":[` +
			`{"family":"krea2","models":["krea-a","krea-b"],"loras":[{"name":"ink","description":"Ink wash."},{"name":"grain","title":"Harbour Film","models":["krea-b"]},{"name":"soft_focus","models":["krea-b"]}]},` +
			`{"models":["lone"],"loras":[{"name":"grain","title":"Harbour Film"},{"name":"soft_focus"}]}],` +
			`"skipped":[{"model":"plain","reason":"does not support LoRAs"},{"model":"grok-imagine-image","reason":"does not support LoRAs"},` +
			`{"model":"missing","reason":"is not a model Studio lists; use an id from the models tool"}]}`,
		`{"action":"list","model":"krea-a"}`:                          `[{"name":"ink","description":"Ink wash."}]`,
		`{"action":"list","model":"lone"}`:                            `[{"name":"grain","title":"Harbour Film"},{"name":"soft_focus"}]`,
		`{"action":"list","model":"plain"}`:                           `[]`,
		`{"action":"list","model":"grok-imagine-image"}`:              `[]`,
		`{"action":"info","model":"grok-imagine-image","name":"ink"}`: `grok-imagine-image does not support LoRAs`,
		`{"action":"info","model":"plain","name":"ink"}`:              `plain does not support LoRAs`,
		`{"action":"list","model":"missing"}`:                         `missing is not a model Studio lists; use an id from the models tool`,
		`{"action":"info","model":"krea-a","name":"ink"}`:             `{"id":"ink","catalogue":null,"available":true,"managed":false}`,
	} {
		out, err := s.tool(ctx, a, json.RawMessage(arguments))
		got := ""
		if err != nil {
			got = plugin.ToolRefusal(err)
		} else {
			raw, _ := json.Marshal(out)
			got = string(raw)
		}
		if got != want {
			t.Errorf("%s\n got %s\nwant %s", arguments, got, want)
		}
	}
}

func TestBrieflySkipsALicencePreamble(t *testing.T) {
	t.Parallel()
	for description, want := range map[string]string{
		"Ink wash  over\nrough paper.": "Ink wash over rough paper.",
		"Licensed under the Example Community License v2.0. All rights reserved. Adds ink wash.": "Adds ink wash.",
		"License: apache-2.0\nAdds ink wash. Works from 0.6.":                                    "Adds ink wash. Works from 0.6.",
		"Example 2 Community License Agreement\n\nAdds ink wash.":                                "Adds ink wash.",
		"A licence plate close up. Reads well.":                                                  "A licence plate close up. Reads well.",
		// One that says nothing else keeps what it says.
		"For non-commercial use only.": "For non-commercial use only.",
		"":                             "",
	} {
		if got := briefly(description); got != want {
			t.Errorf("%q reads %q, want %q", description, got, want)
		}
	}
	if long := briefly(strings.Repeat("é", 500)); utf8.RuneCountInString(long) != mostBrief+1 || !strings.HasSuffix(long, "…") {
		t.Errorf("a long description reads %q", long)
	}
}
