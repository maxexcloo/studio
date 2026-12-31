package quality

import (
	"bytes"
	"database/sql"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/maxexcloo/studio/internal/config"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
)

// A look that can't be answered is asked for again, but never holds its picture for ever: not a model
// that answers without an answer, nor a Radiance too busy to.
func TestALookWithoutAnAnswerLetsThePictureStand(t *testing.T) {
	t.Parallel()
	for name, test := range map[string]struct {
		status int
		// after is how much later each look is asked for, and stands the first at which none is.
		after  []time.Duration
		stands time.Duration
	}{
		"nonsense": {200, []time.Duration{0, 2 * time.Minute, 4 * time.Minute}, 6 * time.Minute},
		"busy":     {503, []time.Duration{0, 11 * time.Minute, 22 * time.Minute, 33 * time.Minute}, 25 * time.Hour},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			db, a := dreamtest.DreamStore(t)
			files, err := media.New(filepath.Join(t.TempDir(), "media"), db, events.New())
			if err != nil {
				t.Fatal(err)
			}
			defer files.Close()
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.URL.Path == "/v1/models":
					io.WriteString(w, `{"data":[{"id":"vis","state":"resident","capabilities":{"chat":true,"image":true}}]}`)
				case test.status != 200:
					w.WriteHeader(test.status)
				default:
					apitest.ChatReply(w, `{"count":1}`)
				}
			}))
			defer srv.Close()
			var buf bytes.Buffer
			if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 16, 16))); err != nil {
				t.Fatal(err)
			}
			picture, err := files.Ingest(ctx, "face", media.Input{Record: items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 16, Height: 16, Model: "m", Hidden: true}, Body: io.NopCloser(&buf)})
			if err != nil {
				t.Fatal(err)
			}
			s := New(&core.Service{Services: plugin.Services{Store: db, Media: files, Radiance: radiance.New(srv.URL, ""),
				Models: config.Models{Vision: "vis"}, Switches: config.Background{DreamReviews: true}}})
			card := wire.Card{ID: 1, Character: &characters.Character{Appearance: "a sailor"},
				Jobs: []wire.CardJob{{ID: 1, Label: "face", Status: "done", Media: []items.Media{picture}}}}
			start := time.UnixMilli(picture.CreatedAt)
			for i, after := range test.after {
				if changed, again, err := s.LookAtCharacter(ctx, a, card, start.Add(after)); err != nil || changed || !again.After(start.Add(after)) {
					t.Fatalf("look %d: changed %v, again at %v: %v", i+1, changed, again, err)
				}
			}
			if changed, again, err := s.LookAtCharacter(ctx, a, card, start.Add(test.stands)); err != nil || changed || !again.IsZero() {
				t.Fatalf("the picture still waits until %v: %v", again, err)
			}
			var faulty int
			if err := db.Read(ctx, func(tx *sql.Tx) error {
				return tx.QueryRowContext(ctx, "SELECT count(*) FROM dream_quality WHERE whole IS NOT NULL").Scan(&faulty)
			}); err != nil || faulty != 0 {
				t.Fatalf("a look without an answer judged the picture: %v", err)
			}
		})
	}
}
