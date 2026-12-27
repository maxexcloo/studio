package chat

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func TestFreshVariationsEnforcesVariety(t *testing.T) {
	t.Parallel()
	source := "A red fox standing on a mossy stone bridge over a misty forest stream at golden hour, 35mm film"
	earlier := []string{
		"A red fox curled asleep beneath snowy pine roots during quiet blue-hour twilight, 35mm film",
	}

	if _, got := freshVariations(source, earlier, []string{
		"A red fox standing on a mossy stone bridge over a misty forest stream at golden hour, 35mm film, warm glow",
	}, 2); !strings.Contains(got, "source prompt") {
		t.Fatalf("near-copy of source should be rejected, got %q", got)
	}

	if _, got := freshVariations(source, earlier, []string{
		"A red fox curled asleep beneath snowy pine roots during quiet blue-hour twilight, 35mm film grain",
	}, 2); !strings.Contains(got, "earlier variation") {
		t.Fatalf("repeat of earlier variation should be rejected, got %q", got)
	}

	if _, got := freshVariations(source, earlier, []string{
		"A red fox trotting across sunlit desert dunes at noon in crisp shadows, wide angle 35mm film",
		"A red fox trotting across sunlit desert dunes at noon with crisp shadows, wide shot 35mm film",
	}, 2); !strings.Contains(got, "too alike") {
		t.Fatalf("near-duplicate pair should be rejected, got %q", got)
	}

	if _, got := freshVariations(source, earlier, []string{
		"Close-up of a red fox peeking through rain-streaked greenhouse glass under overcast daylight, 35mm film",
		"Wide low-angle view of a red fox bounding across wet harbor cobbles beneath neon night reflections, 35mm film",
	}, 2); got != "" {
		t.Fatalf("distinct variations should pass, got %q", got)
	}
}

// moreFox is a source whose long description of its subject every variation has to repeat.
const moreFox = "A slender young red fox with a narrow muzzle, bright amber eyes, black-tipped ears, a torn left ear, a white chest patch shaped like a crescent, " +
	"dark stockings on all four legs, a thick russet brush with a snowy tip, a faded blue canvas collar, a small brass bell and one silver whisker"

// More runs what a writer gets right over its two replies, and what is freshest of what it doesn't.
func TestMoreRunsWhatTheWriterGetsRight(t *testing.T) {
	t.Parallel()
	source := moreFox + ". It stands on a mossy stone bridge over a misty stream at golden hour."
	scenes := []string{
		moreFox + ". It rides a wooden rowing boat across an alpine lake at sunrise, wide view from the shore, pale tones.",
		moreFox + ". It digs through flour in a rustic farmhouse kitchen, close view from above, golden lamplight.",
		moreFox + ". It waits alone on a rainy train platform at midnight, low angle, neon reflections across wet concrete.",
		moreFox + ". It climbs a sandstone canyon trail under harsh noon sun, seen from behind, dramatic cliffs towering ahead.",
	}
	copies := []string{source + " Warm glow.", source + " Soft warm evening glow.", source + " Warm.", source + " Glow."}
	for name, c := range map[string]struct {
		replies [][]string
		want    []string
		calls   int
	}{
		"four scenes of one subject":              {[][]string{scenes}, scenes, 1},
		"a second reply fills in for copies":      {[][]string{{scenes[0], copies[0], scenes[1], copies[1]}, {scenes[2], scenes[3]}}, scenes, 2},
		"two short replies run what they have":    {[][]string{{scenes[0], copies[0]}, {copies[1], scenes[1]}}, scenes[:2], 2},
		"only copies run the freshest":            {[][]string{copies, copies}, copies[1:2], 2},
		"a broken first reply doesn't waste more": {[][]string{nil, {scenes[0], copies[0]}}, scenes[:1], 2},
		"the source itself never runs":            {[][]string{{source}, {source}}, nil, 2},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			calls := 0
			s, a := testChat(t, func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
				reply := c.replies[calls]
				calls++
				if reply == nil {
					return radiance.ChatMessage{Role: "assistant", Content: "Here are some ideas."}, nil
				}
				data, _ := json.Marshal(map[string]any{"prompts": reply})
				return radiance.ChatMessage{Role: "assistant", Content: string(data)}, nil
			}, func(string, any) {})
			a.Access.Features["promptAssistant"], a.Access.AllModels = true, true
			hub := events.New()
			files, err := media.New(filepath.Join(t.TempDir(), "studio"), s.Store, hub)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(t.Context())
			s.Queue = queue.New(ctx, s.Store, files, hub, map[string]queue.Provider{"image": endless{}})
			t.Cleanup(func() { cancel(); s.Queue.Wait() })
			item := store.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 8, Height: 8, Path: "p.png", Prompt: source, Model: "m"}
			if _, err := s.Store.IngestMedia(t.Context(), "fixture", &item); err != nil {
				t.Fatal(err)
			}
			jobs, err := s.More(t.Context(), a, MoreInput{ID: item.ID, Count: 4, Model: "cloud/talker"})
			if c.want == nil {
				if !errors.Is(err, radiance.ErrUnusable) {
					t.Fatalf("queued %d jobs, %v", len(jobs), err)
				}
				return
			}
			got := []string{}
			for _, job := range jobs {
				var request struct{ Prompt string }
				if err := json.Unmarshal(job.Request, &request); err != nil {
					t.Fatal(err)
				}
				got = append(got, request.Prompt)
			}
			if err != nil || !slices.Equal(got, c.want) || calls != c.calls {
				t.Fatalf("queued %q after %d replies: %v", got, calls, err)
			}
		})
	}
}

// endless is a provider whose runs last until they are stopped.
type endless struct{}

func (endless) Run(ctx context.Context, _ store.Job, _ *queue.Reporter) error {
	<-ctx.Done()
	return ctx.Err()
}

func (endless) Cancel(context.Context, store.Job) error { return nil }
