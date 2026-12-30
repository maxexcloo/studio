package radiance

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Radiance says which adapters apply only on an open model; a cold one leaves it unknown, unless
// their ranks already sum past its card's max_lora_rank.
func TestLoRAFitsAsRadianceValidates(t *testing.T) {
	upstream := httptest.NewServer(radiancefake.New())
	defer upstream.Close()
	client := New(upstream.URL, "fixture-key")
	for _, c := range []struct {
		model       string
		names       []string
		fits, known bool
	}{
		{radiancefake.ImageModel, []string{radiancefake.Adapter}, true, true},
		{radiancefake.ImageModel, []string{"another-base"}, false, true},
		{radiancefake.ColdModel, []string{radiancefake.OtherAdapter}, false, false},
		{radiancefake.ColdModel, []string{radiancefake.OtherAdapter, radiancefake.Adapter}, false, true},
	} {
		if fits, known := client.LoRAFits(t.Context(), c.model, c.names...); fits != c.fits || known != c.known {
			t.Errorf("%v on %s: fits %v, known %v", c.names, c.model, fits, known)
		}
	}
}

// What Radiance said of adapters outlasts the client, the model's closing and Radiance's restart,
// after which a cold card states no capabilities, so a restarted Studio asks nothing it already
// knows, and a model that isn't open is never asked.
func TestLoRAFitsAreKept(t *testing.T) {
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	fake := radiancefake.New()
	var asked atomic.Int32
	var closed atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1/loras/validate":
			asked.Add(1)
		// A closed model's card is Radiance's own, without what the open engine adds to it.
		case r.URL.Path == "/v1/models" && closed.Load():
			recorded := httptest.NewRecorder()
			fake.ServeHTTP(recorded, r)
			var list struct {
				Object string           `json:"object"`
				Data   []map[string]any `json:"data"`
			}
			if err := json.Unmarshal(recorded.Body.Bytes(), &list); err != nil {
				t.Error(err)
			}
			for _, card := range list.Data {
				if card["id"] == radiancefake.ImageModel {
					card["state"] = "cold"
					delete(card, "created")
					delete(card, "capabilities")
				}
			}
			_ = json.NewEncoder(w).Encode(list)
			return
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	for i := range 2 {
		closed.Store(i == 1)
		client := New(upstream.URL, "fixture-key")
		client.Fits = db.Models
		if _, err := client.Catalogue(t.Context(), db.Models, accounts.Account{}); err != nil {
			t.Fatal(err)
		}
		if fits, known := client.LoRAFits(t.Context(), radiancefake.ImageModel, radiancefake.Adapter); !fits || !known {
			t.Fatalf("fits %v, known %v", fits, known)
		}
		if _, known := client.LoRAFits(t.Context(), radiancefake.ColdModel, radiancefake.OtherAdapter); known {
			t.Fatal("a cold model's adapters became known")
		}
		if got := client.KnownLoRAs(t.Context(), radiancefake.ImageModel); !slices.Equal(got, []string{radiancefake.Adapter}) {
			t.Fatalf("known LoRAs %v", got)
		}
	}
	if n := asked.Load(); n != 1 {
		t.Fatalf("Radiance was asked %d times", n)
	}
}

// A card's default adapter goes to Radiance with a request's own, so it is checked with them.
func TestLoRAFitsCountTheCardDefaults(t *testing.T) {
	var checked string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"fast","state":"resident","request_defaults":{"loras":[{"name":"lightning","weight":1}]}}]}`))
		case "/v1/loras/validate":
			var body struct{ LoRAs []struct{ Name string } }
			_ = json.NewDecoder(r.Body).Decode(&body)
			for _, l := range body.LoRAs {
				checked += l.Name + " "
			}
			_, _ = w.Write([]byte(`{}`))
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	defer upstream.Close()
	if fits, known := New(upstream.URL, "fixture-key").LoRAFits(t.Context(), "fast", "style"); !fits || !known || checked != "lightning style " {
		t.Errorf("fits %v, known %v, checked %q", fits, known, checked)
	}
}

// An adapter Radiance refuses on a model leaves that model's list, and one it has refused on every
// model it was asked about is unloadable.
func TestRefusedLoRAsLeaveTheList(t *testing.T) {
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	fake := radiancefake.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/loras/validate" {
			http.Error(w, `{"error":{"message":"an adapter's delta doesn't match the base"}}`, http.StatusBadRequest)
			return
		}
		fake.ServeHTTP(w, r)
	}))
	defer upstream.Close()
	client := New(upstream.URL, "fixture-key")
	client.Fits = db.Models
	if names, err := client.LoRANames(t.Context(), radiancefake.ImageModel); err != nil || !slices.Contains(names, radiancefake.Adapter) {
		t.Fatalf("before Radiance refuses it: %v %v", names, err)
	}
	if fits, known := client.LoRAFits(t.Context(), radiancefake.ImageModel, radiancefake.Adapter); fits || !known {
		t.Fatalf("fits %v, known %v", fits, known)
	}
	if names, err := client.LoRANames(t.Context(), radiancefake.ImageModel); err != nil || slices.Contains(names, radiancefake.Adapter) {
		t.Fatalf("a refused adapter stays listed: %v %v", names, err)
	}
	if !client.UnloadableLoRAs(t.Context())[radiancefake.Adapter] {
		t.Fatal("an adapter refused on every model it was asked about should be unloadable")
	}
}

// An adapter whose base says what it makes never joins a model that makes only the other, even one
// whose card names that base.
func TestLoRAsKeepToWhatTheirModelMakes(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/loras" {
			_, _ = w.Write([]byte(`{"data":[
				{"id":"image","metadata":{"base_model":"MiniMax H3 Turbo Image"}},
				{"id":"video","metadata":{"base_model":"MiniMax H3"}},
				{"id":"plain","metadata":{"base_model":"Flux 3"}}]}`))
			return
		}
		const takes = `"metadata":{"lora_base_models":["MiniMax H3","MiniMax H3 Image","Flux 3"]}`
		_, _ = w.Write([]byte(`{"data":[
			{"id":"images","capabilities":{"image_generation":true},` + takes + `},
			{"id":"videos","capabilities":{"video_generation":true},` + takes + `},
			{"id":"both","capabilities":{"image_generation":true,"video_generation":true},` + takes + `},
			{"id":"unsaid",` + takes + `}]}`))
	}))
	defer upstream.Close()
	client := New(upstream.URL, "fixture-key")
	for model, want := range map[string][]string{
		"images": {"image", "plain"},
		"videos": {"video", "plain"},
		"both":   {"image", "video", "plain"},
		"unsaid": {"image", "video", "plain"},
	} {
		if got, err := client.LoRANames(t.Context(), model); err != nil || !slices.Equal(got, want) {
			t.Errorf("%s takes %v (%v), want %v", model, got, err, want)
		}
	}
}
