package assistant

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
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

// More runs what a writer gets right, leaving out copies, and one it can't get fresh in two tries as its
// history says.
func TestMoreRunsWhatTheWriterGetsRight(t *testing.T) {
	t.Parallel()
	source := moreFox + ". It stands on a mossy stone bridge over a misty stream at golden hour."
	ideas := []string{
		"It rides a wooden rowing boat across an alpine lake at sunrise, wide view from the shore, pale tones.",
		"It digs through flour in a rustic farmhouse kitchen, close view from above, golden lamplight.",
		"It waits alone on a rainy train platform at midnight, low angle, neon reflections across wet concrete.",
		"It climbs a sandstone canyon trail under harsh noon sun, seen from behind, dramatic cliffs towering ahead.",
	}
	scenes := make([]string, len(ideas))
	for i, idea := range ideas {
		scenes[i] = moreFox + ". " + idea
	}
	written := func(idea string) string { return moreFox + ". " + idea }
	for name, c := range map[string]struct {
		ideas []string
		write func(idea string) string
		want  []string
		noted bool
	}{
		"four scenes of one subject":      {ideas, written, scenes, false},
		"two ideas run what they have":    {ideas[:2], written, scenes[:2], false},
		"copies of one another run once":  {ideas[:2], func(string) string { return scenes[0] }, scenes[:1], false},
		"one too close is used and noted": {ideas[:1], func(string) string { return source + " Warm glow." }, []string{source + " Warm glow."}, true},
		"the source itself never runs":    {ideas[:1], func(string) string { return source }, nil, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, a, _ := compiling(t, c.ideas, func(idea string) string {
				idea, _, _ = strings.Cut(idea, "\n")
				return c.write(idea)
			})
			a.Access.Features["promptAssistant"], a.Access.AllModels = true, true
			hub := events.New()
			files, err := media.New(filepath.Join(t.TempDir(), "studio"), s.Store, hub)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(t.Context())
			s.Queue = queue.New(ctx, s.Store, files, hub, map[string]queue.Provider{"image": endless{}})
			t.Cleanup(func() { cancel(); s.Queue.Wait() })
			item := items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 8, Height: 8, Path: "p.png", Prompt: source, Model: "m"}
			if _, err := s.Store.Items.IngestMedia(t.Context(), "fixture", &item); err != nil {
				t.Fatal(err)
			}
			jobs, err := s.More(t.Context(), a, MoreInput{ID: item.ID, Count: 4, Model: "cloud/talker"})
			if c.want == nil {
				if !errors.Is(err, asking.ErrUnusable) {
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
				noted := slices.ContainsFunc(job.History, func(step provenance.PromptStep) bool { return strings.Contains(step.Detail, "asked for another try") })
				if job.History[len(job.History)-1].Step != provenance.StepVaried || noted != c.noted {
					t.Errorf("history = %+v", job.History)
				}
			}
			if err != nil || !slices.Equal(got, c.want) {
				t.Fatalf("queued %q: %v", got, err)
			}
		})
	}
}

// endless is a provider whose runs last until they are stopped.
type endless struct{}

func (endless) Run(ctx context.Context, _ jobs.Job, _ *queue.Reporter) error {
	<-ctx.Done()
	return ctx.Err()
}

func (endless) Cancel(context.Context, jobs.Job) error { return nil }

// Variations are written looking at the picture they vary, and a clip's at the one it opens on, where the
// writer reads images.
func TestVariationsAreWrittenFromThePicture(t *testing.T) {
	t.Parallel()
	for _, sees := range []bool{true, false} {
		s, a, asked := compiling(t, []string{"It digs through flour in a farmhouse kitchen.", "It waits on a rainy train platform."}, func(idea string) string { return "A fox. " + idea })
		a.Access.Features["promptAssistant"], a.Access.AllModels = true, true
		listed, _ := s.Cloud.Models(t.Context())
		listed[0].Capabilities.ImageInput = sees
		hub := events.New()
		root := filepath.Join(t.TempDir(), "studio")
		files, err := media.New(root, s.Store, hub)
		if err != nil {
			t.Fatal(err)
		}
		s.Media = files
		ctx, cancel := context.WithCancel(t.Context())
		s.Queue = queue.New(ctx, s.Store, files, hub, map[string]queue.Provider{"image": endless{}, "video": endless{}})
		t.Cleanup(func() { cancel(); s.Queue.Wait() })
		if err := os.WriteFile(filepath.Join(root, "p.png.webp"), []byte("a thumbnail"), 0o600); err != nil {
			t.Fatal(err)
		}
		still := items.Media{AccountID: a.ID, Kind: "image", MIME: "image/png", Width: 8, Height: 8, Path: "p.png", Prompt: "A fox on a bridge.", Model: "m"}
		if _, err := s.Store.Items.IngestMedia(t.Context(), "fixture", &still); err != nil {
			t.Fatal(err)
		}
		clip := items.Media{AccountID: a.ID, Kind: "video", MIME: "video/mp4", Width: 8, Height: 8, Duration: 4, Path: "c.mp4", Prompt: "A fox crosses a bridge.", Model: "v", ParentID: &still.ID}
		if _, err := s.Store.Items.IngestMedia(t.Context(), "clip", &clip); err != nil {
			t.Fatal(err)
		}
		for _, id := range []int64{still.ID, clip.ID} {
			before := len(asked())
			if _, err := s.More(t.Context(), a, MoreInput{ID: id, Count: 1, Model: "cloud/talker"}); err != nil {
				t.Fatal(err)
			}
			all := asked()[before:]
			if len(all) == 0 || slices.ContainsFunc(all, func(m []radiance.ChatMessage) bool { return (len(m[1].Images) == 1) != sees }) {
				t.Errorf("item %d with a writer that sees %t was asked %d times, not each with its picture", id, sees, len(all))
			}
		}
	}
}
