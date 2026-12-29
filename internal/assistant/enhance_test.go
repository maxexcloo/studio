package assistant

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// A chat's run is a group for each model, yet models that share a prompting guide share one
// adaptation of each prompt, even asked for at once; another guide or run has its own.
func TestAChatsModelsShareTheirGuidesAdaptation(t *testing.T) {
	t.Parallel()
	s, a := partsService(t)
	s.Assistant.Model = "cloud/talker"
	if err := library.Import(t.Context(), s.Store, []library.Entry{
		{Kind: "guides", ID: "sdxl", Name: "Tags", Data: []byte(`{"instruction":"Write tags."}`)},
		{Kind: "guides", ID: radiancefake.PoolModel, Name: "Tags Too", Data: []byte(`{"instruction":"Write tags."}`)},
		{Kind: "guides", ID: radiancefake.InpaintModel, Name: "Prose", Data: []byte(`{"instruction":"Write prose."}`)},
	}); err != nil {
		t.Fatal(err)
	}
	var asked atomic.Int32
	s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		asked.Add(1)
		return radiance.ChatMessage{Role: "assistant", Content: `{"text":"gum tree, dusk"}`}, nil
	}
	adapt := func(set int64, models ...string) int32 {
		t.Helper()
		asked.Store(0)
		var wg sync.WaitGroup
		for i, model := range models {
			wg.Go(func() {
				job := store.Job{ID: set*10 + int64(i), GroupID: set*10 + int64(i), SetID: &set, Origin: "chat", Kind: "image", Model: model, Enhance: store.EnhanceGuides}
				params := map[string]json.RawMessage{"prompt": json.RawMessage(`"a gum tree at dusk"`)}
				if adapted, err := s.Enhance(t.Context(), a, &job, params); err != nil || !adapted || string(params["prompt"]) != `"gum tree, dusk"` {
					t.Errorf("%s adapted %t to %s: %v", model, adapted, params["prompt"], err)
				}
			})
		}
		wg.Wait()
		return asked.Load()
	}
	if got := adapt(1, radiancefake.ImageModel, radiancefake.PoolModel, radiancefake.ImageModel); got != 1 {
		t.Errorf("one guide took %d rewrites, want 1", got)
	}
	if got := adapt(1, radiancefake.PoolModel, radiancefake.InpaintModel); got != 1 {
		t.Errorf("another guide in the run took %d rewrites, want 1", got)
	}
	if got := adapt(2, radiancefake.ImageModel); got != 1 {
		t.Errorf("another run took %d rewrites, want 1", got)
	}
}

// A cloud text model rewrites several of a run's prompts at once, and a Radiance one a prompt at a time.
func TestOnlyACloudWriterRewritesSideBySide(t *testing.T) {
	t.Parallel()
	s, a := partsService(t)
	s.Assistant.Model = "cloud/talker"
	s.Cloud.Converse = func(context.Context, string, []radiance.ChatMessage, []radiance.ChatTool, func(string)) (radiance.ChatMessage, error) {
		return radiance.ChatMessage{}, nil
	}
	if got := s.rewriters(t.Context(), a); got != cloudRewrites {
		t.Errorf("a cloud writer rewrites %d at once, want %d", got, cloudRewrites)
	}
	a.Access.Features["cloudModels"] = false
	if got := s.rewriters(t.Context(), a); got != 1 {
		t.Errorf("a Radiance writer rewrites %d at once, want 1", got)
	}
}
