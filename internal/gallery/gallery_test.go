package gallery

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/testsqlite"
	"github.com/maxexcloo/studio/internal/upkeep"
)

// A cloud embedding model gets JPEG thumbnails. One it refuses fails alone, while a gateway that
// refuses the model itself counts against no item and says why.
func TestCloudModelEmbedsTheGallery(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	var blocked atomic.Bool
	blocked.Store(true)
	var alone atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Input [][]struct{ Image struct{ Data string } }
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		if blocked.Load() {
			w.WriteHeader(403)
			io.WriteString(w, `{"error":{"message":"model_blocked: not allowed for virtual key"}}`)
			return
		}
		data := []map[string]any{}
		for i, input := range request.Input {
			raw, ok := strings.CutPrefix(input[0].Image.Data, "data:image/jpeg;base64,")
			picture, _ := base64.StdEncoding.DecodeString(raw)
			size, format, err := image.DecodeConfig(bytes.NewReader(picture))
			if !ok || err != nil || format != "jpeg" {
				t.Errorf("sent %.40q: %v", input[0].Image.Data, err)
			}
			if size.Width == 32 {
				if len(request.Input) == 1 {
					alone.Add(1)
				}
				w.WriteHeader(400)
				io.WriteString(w, `{"error":{"message":"refused"}}`)
				return
			}
			data = append(data, map[string]any{"index": i, "embedding": []float64{1, 0}})
		}
		json.NewEncoder(w).Encode(map[string]any{"data": data})
	}))
	defer gateway.Close()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	for i, width := range []int{64, 32, 64} {
		var picture bytes.Buffer
		if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, width, 64))); err != nil {
			t.Fatal(err)
		}
		if _, err := files.Ingest(ctx, string(rune('a'+i)), media.Input{Record: items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png"}, Body: io.NopCloser(&picture)}); err != nil {
			t.Fatal(err)
		}
	}
	client := radiance.New("http://127.0.0.1:1", "")
	client.Gateway = radiance.NewGateway(gateway.URL, "key")
	service := func() *Service {
		return New(db, files, client, upkeep.New(client.FleetLoad, upkeep.Window{}, 6000), hub,
			config.Models{Embedding: "cloud/embedder"}, config.Background{Embeddings: true}, nil)
	}
	s := service()
	if worked, err := s.embedNext(ctx); !worked || err != nil {
		t.Fatal(worked, err)
	}
	if status, err := s.Status(ctx); err != nil || status.DescriptionStatus.Vectors != 3 || !strings.Contains(status.Refusal, "doesn't allow Studio's key") {
		t.Fatalf("while the key is blocked: %+v %v", status, err)
	}
	if due, err := db.Items.NextRetry(ctx); err != nil || !due.IsZero() {
		t.Fatalf("a blocked key counted against an item: %v %v", due, err)
	}
	blocked.Store(false)
	s = service()
	for worked := true; worked; {
		if worked, err = s.embedNext(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if status, err := s.Status(ctx); err != nil || status.DescriptionStatus.Vectors != 1 || alone.Load() != 1 {
		t.Fatalf("one refused picture: %+v, asked alone %d times, %v", status, alone.Load(), err)
	}
	if due, err := db.Items.NextRetry(ctx); err != nil || time.Until(due) <= 0 {
		t.Fatalf("the refused picture waits for no retry: %v %v", due, err)
	}
}

type captioner struct {
	Radiance
	calls int
}

func (c *captioner) IsGateway() bool { return false }

func (c *captioner) Vision(context.Context, string, string, []string, radiance.ChatSettings) (radiance.ChatMessage, error) {
	c.calls++
	return radiance.ChatMessage{Content: `{"title":"Gums","caption":"Gum trees at dusk.","tags":["gum"]}`}, nil
}

// A picture another pass is captioning, or has captioned while this one waited its turn, isn't
// captioned again.
func TestAPictureIsCaptionedOnce(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db, err := testsqlite.OpenAt(ctx, filepath.Join(dir, "studio.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	a, err := db.Accounts.SignIn(ctx, "local", "Studio", true)
	if err != nil {
		t.Fatal(err)
	}
	hub := events.New()
	files, err := media.New(filepath.Join(dir, "studio"), db, hub)
	if err != nil {
		t.Fatal(err)
	}
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 64, 64))); err != nil {
		t.Fatal(err)
	}
	item, err := files.Ingest(ctx, "gums", media.Input{Record: items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png"}, Body: io.NopCloser(&picture)})
	if err != nil {
		t.Fatal(err)
	}
	client := &captioner{}
	s := New(db, files, client, upkeep.New(nil, upkeep.Window{}, 60000), hub, config.Models{Vision: "vis"}, config.Background{Captions: true}, nil)
	done, ok := s.Claim(ctx, item.ID)
	if !ok {
		t.Fatal("couldn't claim a picture without a caption")
	}
	for _, step := range []struct {
		name  string
		calls int
	}{{"while another pass writes its caption", 0}, {"once that pass gave up", 1}, {"after it has one", 1}} {
		if err := s.describe(ctx, item); err != nil || client.calls != step.calls {
			t.Fatalf("%s: %d captions, want %d (%v)", step.name, client.calls, step.calls, err)
		}
		done()
	}
}
