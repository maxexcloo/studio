package plugins_test

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi"
	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/testsqlite"
	"github.com/maxexcloo/studio/internal/upkeep"
)

// everything loads all that is compiled into Studio, each plugin on, over a fresh store and asking url as
// Radiance. It starts no background task.
func everything(t *testing.T, url string) (db *store.Store, loaded map[string]plugin.Contribution, tools map[string]plugin.Tool) {
	t.Helper()
	t.Setenv("STUDIO_TEST_KEY", strings.Repeat("fixture-", 8))
	registered := maps.Clone(plugins.All)
	registered["assistant"], registered["library"] = assistant.Plugin{}, library.Plugin{}
	needed := map[string]map[string]any{"civitai": {"url": url, "api-key-env": "STUDIO_TEST_KEY"}, "cloud": {"url": url, "api-key-env": "STUDIO_TEST_KEY"}, "mcp": {"signing-key-env": "STUDIO_TEST_KEY"}, "reddit": {"redlib-url": url}}
	configs := map[string]config.Plugin{}
	for id := range plugins.All {
		configs[id] = config.Plugin{Enabled: true, Settings: needed[id]}
	}
	hub := events.New()
	db = testsqlite.OpenStore(t)
	dir := t.TempDir()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	client := radiance.New(url, "")
	loaded, err = plugin.Load(t.Context(), registered, configs, plugin.Services{Store: db, Radiance: client, Media: files, DataDir: dir, Queue: queue.New(t.Context(), db, files, hub, nil), PublicURL: "http://studio.invalid",
		Background: upkeep.New(client.FleetLoad, upkeep.Window{}, 6000), Assistant: &choosing.Assistant{}, Models: config.Models{Embedding: "fixture"}, Admin: &plugin.Admin{}}, hub, func(s plugin.Services) map[string]plugin.Tool {
		// Every part adds its own to these.
		tools = httpapi.Tools(s)
		return tools
	})
	if err != nil {
		t.Fatal(err)
	}
	return db, loaded, tools
}

// before are rows the ones in named are put in or beside.
var before = []string{
	"INSERT OR REPLACE INTO account_preferences VALUES (1,'{}')",
	"INSERT OR REPLACE INTO taste_profiles VALUES (1,'{\"likes\":{\"refs\":[]},\"dislikes\":{\"refs\":[]}}')",
	"INSERT INTO comparisons(id,account_id,title,prompt,created_at) VALUES (1,1,'','',1)",
	"INSERT INTO studio_settings(key,value) VALUES ('chat-presets','[]')",
}

// named are the places Studio keeps the name of a model, LoRA, template or guide and changes it, each with a
// statement that keeps one there, ?1. It is written apart from what is declared, to say when that is wrong.
var named = []struct{ at, kind, put string }{
	{"media.model", "model", "INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at) VALUES (1,'image','a.png',1,1,0,'','',?1,1)"},
	{"media_loras.name", "lora", "INSERT INTO media_loras SELECT min(id),1,?1 FROM media"},
	{"media.settings", "lora", "INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,created_at,settings) VALUES (1,'image','b.png',1,1,0,'','','',1,json_object('loras',json_array(json_object('name',?1,'strength',1))))"},
	{"jobs.model", "model", "INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at) VALUES (1,'image',?1,'{}','done',1,1)"},
	{"jobs.upscale_model", "model", "INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,upscale_model) VALUES (1,'image','','{}','done',1,1,?1)"},
	{"jobs.loras", "lora", "INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,loras) VALUES (1,'image','','{}','failed',1,1,json_array(?1))"},
	{"jobs.enhance", "template", "INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,enhance) VALUES (1,'image','','{}','cancelled',1,1,?1)"},
	{"prompt_history.model", "model", "INSERT INTO prompt_history(account_id,field,prompt,model,kind,updated_at) VALUES (1,'','',?1,'image',1)"},
	{"restricted_models.model", "model", "INSERT INTO restricted_models VALUES (?1)"},
	{"account_groups.models", "model", "INSERT INTO account_groups(id,name,models) VALUES ('fixture','',json_array(?1))"},
	{"studio_settings.value", "model", "INSERT INTO studio_settings(key,value) VALUES ('models.text',json_quote(?1))"},
	{"studio_settings.value", "model", "UPDATE studio_settings SET value=json_insert(value,'$[#]',json_object('name','a','model',?1)) WHERE key='chat-presets'"},
	{"studio_settings.value", "model", "UPDATE studio_settings SET value=json_insert(value,'$[#]',json_object('name','b','model','','fallbackModel',?1)) WHERE key='chat-presets'"},
	{"library_items.data", "model", "INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'models','pair','','',json_object('uncensoredVersion',?1),0,1)"},
	{"account_preferences.value", "model", "UPDATE account_preferences SET value=json_set(value,'$.imageModel',?1)"},
	{"account_preferences.value", "model", "UPDATE account_preferences SET value=json_set(value,'$.videoModel',?1)"},
	{"account_preferences.value", "model", "UPDATE account_preferences SET value=json_set(value,'$.editModel',?1)"},
	{"account_preferences.value", "model", "UPDATE account_preferences SET value=json_set(value,'$.textModel',?1)"},
	{"account_preferences.value", "model", "UPDATE account_preferences SET value=json_set(value,'$.upscaleEngine',?1)"},
	{"account_preferences.value", "model", "UPDATE account_preferences SET value=json_set(value,'$.chatPresets',json_array(json_object('name','a','model',?1)))"},
	{"account_preferences.value", "model", "UPDATE account_preferences SET value=json_insert(value,'$.chatPresets[#]',json_object('name','b','model','','fallbackModel',?1))"},
	{"account_preferences.value", "template", "UPDATE account_preferences SET value=json_set(value,'$.enhance',?1)"},
	{"recipes.model", "model", "INSERT INTO recipes VALUES (1,'a','image',?1,'{}')"},
	{"recipes.settings", "lora", "INSERT INTO recipes VALUES (1,'b','image','',json_object('loras',json_array(json_object('name',?1))))"},
	// Saving a record keeps its version, which is all that is left of one since deleted.
	{"library_items.id library_item_versions.id", "guide", "INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'guides',?1,'','','{}',0,1)"},
	{"library_item_versions.id", "guide", "INSERT INTO library_item_versions(owner_id,kind,id,name,description,data,uncensored,version,saved_at) VALUES (0,'guides',?1,'','','{}',0,1,1)"},
	{"chat_conversations.model", "model", "INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at) VALUES ('fixture',1,'',?1,'idle','','',1)"},
	{"chat_conversations.fallback_model", "model", "INSERT INTO chat_conversations(id,account_id,title,model,status,error,turn,updated_at,fallback_model) VALUES ('fallback',1,'','','idle','','',1,?1)"},
	{"chat_recreations.model", "model", "INSERT INTO chat_recreations SELECT min(id),?1,'','{}' FROM media"},
	{"comparison_variants.model", "model", "INSERT INTO comparison_variants(comparison_id,position,label,kind,model,request) VALUES (1,0,'','image',?1,'{}')"},
	{"dream_projects.options", "model", "INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled,options) VALUES (1,'a','','','',0,json_object('models',json_array(?1)))"},
	{"dream_projects.options", "lora", "INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled,options) VALUES (1,'b','','','',0,json_object('loras',json_array(?1)))"},
	{"dream_projects.options", "lora", "INSERT INTO dream_projects(account_id,name,description,styles,avoid,enabled,options) VALUES (1,'c','','','',0,json_object('constraints',json_object('loras',json_array(?1))))"},
	{"storyboards.image_model", "model", "INSERT INTO storyboards(account_id,title,brief,created_at,updated_at,image_model) VALUES (1,'','',1,1,?1)"},
	{"storyboards.video_model", "model", "INSERT INTO storyboards(account_id,title,brief,created_at,updated_at,video_model) VALUES (1,'','',1,1,?1)"},
	{"taste_discards.model", "model", "INSERT INTO taste_discards(account_id,prompt,title,model,kind,width,height,loras,caption,tags,created_at) VALUES (1,'','',?1,'image',1,1,'[]','','[]',1)"},
	{"taste_discards.loras", "lora", "INSERT INTO taste_discards(account_id,prompt,title,model,kind,width,height,loras,caption,tags,created_at) VALUES (1,'','','','image',1,1,json_array(?1),'','[]',1)"},
	{"taste_profiles.value", "model", "UPDATE taste_profiles SET value=json_insert(value,'$.likes.refs[#]',json_object('kind','models','id',?1))"},
	{"taste_profiles.value", "model", "UPDATE taste_profiles SET value=json_insert(value,'$.dislikes.refs[#]',json_object('kind','models','id',?1))"},
	{"taste_profiles.value", "lora", "UPDATE taste_profiles SET value=json_insert(value,'$.likes.refs[#]',json_object('kind','loras','id',?1))"},
	{"taste_profiles.value", "lora", "UPDATE taste_profiles SET value=json_insert(value,'$.dislikes.refs[#]',json_object('kind','loras','id',?1))"},
}

// asIs are rows whose names stay as they are, each with an old one, 'lamp-as-is-i8'.
var asIs = []string{
	// Work still to run runs on what it was asked for.
	"INSERT INTO jobs(account_id,kind,model,request,status,created_at,updated_at,loras,enhance,upscale_model) VALUES (1,'image','lamp-as-is-i8','{}','queued',1,1,'[\"Grain_As_Is\"]','Look_As_Is','lamp-as-is-i8')",
	// Only Administration › Models' settings name models, and a preset isn't one.
	"INSERT INTO studio_settings(key,value) VALUES ('fixture','\"lamp-as-is-i8\"'),('models.fixture','\"preset:lamp-as-is-i8\"')",
	// Only a model's shared record has an Uncensored Version, and only guides go by a model's name.
	"INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,'loras','lamp-as-is-i8','','','{\"uncensoredVersion\":\"lamp-as-is-i8\"}',0,1),(1,'models','own','','','{\"uncensoredVersion\":\"lamp-as-is-i8\"}',0,1)",
	// A liked phrase may be the same words.
	"UPDATE taste_profiles SET value=json_insert(value,'$.likes.refs[#]',json_object('kind','words','id','lamp-as-is-i8'))",
}

// remap is a name Library's Normalise Metadata found, what it maps to and in how many rows.
type remap struct {
	Kind, From, To string
	Rows           int
}

// Library changes a renamed model, LoRA, template or guide wherever the store, the assistant and every plugin
// say they name one. It does so whenever Studio starts, and one wrong declaration stops it for all after it.
func TestEveryPlaceThatNamesAModelIsDeclared(t *testing.T) {
	names := map[string]func(n int) (from, to string){
		"guide": func(n int) (string, string) {
			return fmt.Sprintf("Lamp_%02d_iq8r", n), fmt.Sprintf("lamp-%02d-iq8r", n)
		},
		"lora":     func(n int) (string, string) { return fmt.Sprintf("Grain_%02d", n), fmt.Sprintf("grain-%02d", n) },
		"model":    func(n int) (string, string) { return fmt.Sprintf("lamp-%02d-i8", n), fmt.Sprintf("lamp-%02d-iq8r", n) },
		"template": func(n int) (string, string) { return fmt.Sprintf("Look_%02d", n), fmt.Sprintf("look-%02d", n) },
	}
	cards := []string{`{"id":"lamp-as-is-iq8r"}`}
	for n := range named {
		cards = append(cards, fmt.Sprintf(`{"id":"lamp-%02d-iq8r"}`, n))
	}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"data":[%s]}`, strings.Join(cards, ","))
	}))
	defer upstream.Close()
	db, loaded, _ := everything(t, upstream.URL)
	if _, err := db.Accounts.SignIn(t.Context(), "fixture", "Fixture", true); err != nil {
		t.Fatal(err)
	}
	var want []remap
	if err := db.Write(t.Context(), func(tx *sql.Tx) error {
		for _, statement := range before {
			if _, err := tx.Exec(statement); err != nil {
				return fmt.Errorf("%s: %w", statement, err)
			}
		}
		for _, statement := range asIs {
			if _, err := tx.Exec(statement); err != nil {
				return fmt.Errorf("%s: %w", statement, err)
			}
		}
		for n, place := range named {
			from, to := names[place.kind](n)
			if kind := map[string]string{"lora": "loras", "template": "styles"}[place.kind]; kind != "" {
				if _, err := tx.Exec("INSERT INTO library_items(owner_id,kind,id,name,description,data,uncensored,version) VALUES (0,?,?,'','','{}',0,1)", kind, to); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(place.put, from); err != nil {
				return fmt.Errorf("%s: %w", place.at, err)
			}
			want = append(want, remap{place.kind, from, to, len(strings.Fields(place.at))})
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	normalise := func(method string) (mapped, orphaned []remap) {
		t.Helper()
		for _, route := range loaded["library"].Routes {
			if route.Method == method && route.Path == "/normalise" {
				w := httptest.NewRecorder()
				route.Handler.Serve(w, httptest.NewRequest(method, "/", nil), accounts.Account{Role: accounts.Administrator})
				var reply struct{ Mapped, Orphaned []remap }
				if err := json.Unmarshal(w.Body.Bytes(), &reply); w.Code != 200 || err != nil {
					t.Fatalf("%s: %d %s", method, w.Code, w.Body)
				}
				return reply.Mapped, reply.Orphaned
			}
		}
		t.Fatalf("Library has no %s /normalise", method)
		return nil, nil
	}
	for _, method := range []string{"GET", "POST"} {
		mapped, orphaned := normalise(method)
		for n, w := range want {
			i := slices.IndexFunc(mapped, func(m remap) bool { return m.Kind == w.Kind && m.From == w.From })
			if i < 0 || mapped[i] != w {
				t.Errorf("%s: a %s in %s should be found as %+v; is it declared, with the right column, path and rows?", method, w.Kind, named[n].at, w)
			}
		}
		for _, m := range slices.Concat(mapped, orphaned) {
			if !slices.Contains(want, m) {
				t.Errorf("%s: %+v should stay as it is", method, m)
			}
		}
	}
	if mapped, orphaned := normalise("GET"); len(mapped)+len(orphaned) != 0 {
		t.Errorf("after changing them, %+v and %+v are left", mapped, orphaned)
	}
}

// kept are the columns named for a model or LoRAs that keep the name they were given, with why.
var kept = map[string]string{
	"benchmark_runs.model": "a waiting run keeps what it was asked for",
	"benchmarks.model":     "a benchmark says what it measured",
	// A run waiting for its LoRAs to install runs on what it was asked for, as a waiting job does.
	"civitai_runs.loras":       "a waiting run keeps what it was asked for",
	"civitai_runs.model":       "a waiting run keeps what it was asked for",
	"library_items.model":      "it is read from the record's data",
	"lora_fits.loras":          "what Radiance said of them is asked again under another name",
	"lora_fits.model":          "what Radiance said of it is asked again under another name",
	"media_vectors.model":      "it is the embedding model a vector came from",
	"model_capabilities.model": "it is a card as Radiance listed it",
	"model_samples.model":      "a request's timings say what ran it, and are pruned",
	"queue_model_holds.model":  "a hold goes with waiting jobs, which keep what they were asked for",
}

// A new column for a model or LoRAs is either changed when they are renamed or says here why not.
func TestNoColumnForAModelIsForgotten(t *testing.T) {
	db, _, _ := everything(t, "http://radiance.invalid")
	places := map[string]bool{}
	for _, place := range named {
		for _, at := range strings.Fields(place.at) {
			places[at] = true
		}
	}
	found := map[string]bool{}
	if err := db.Read(t.Context(), func(tx *sql.Tx) error {
		rows, err := tx.Query(`SELECT m.name||'.'||c.name FROM sqlite_master m, pragma_table_xinfo(m.name) c
			WHERE m.type='table' AND (c.name='loras' OR c.name='model' OR c.name LIKE '%\_model' ESCAPE '\')`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var at string
			if err := rows.Scan(&at); err != nil {
				return err
			}
			found[at] = true
			if places[at] == (kept[at] != "") {
				t.Errorf("%s names a model or LoRAs: declare it (plugin.Reference) and give it a row in named, or say in kept why its name stays", at)
			}
		}
		return rows.Err()
	}); err != nil {
		t.Fatal(err)
	}
	for _, at := range slices.SortedFunc(maps.Keys(kept), cmp.Compare[string]) {
		if !found[at] {
			t.Errorf("%s is in kept but isn't there", at)
		}
	}
}
