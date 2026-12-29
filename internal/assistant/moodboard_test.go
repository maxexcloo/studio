package assistant_test

import (
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A moodboard names the look its images share, with the model that made most of them and the LoRA
// most of those used at its usual strength.
func TestMoodboardFindsWhatImagesShare(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(radiancefake.New())
	t.Cleanup(upstream.Close)
	f := apitest.PluginStudio(t, upstream.URL, map[string]plugin.Plugin{}, nil)
	with := func(strength string) apitest.FixtureItem {
		return apitest.FixtureItem{Kind: "image", Prompt: "A jetty", Width: 1024, Height: 1024,
			Params: `{"loras":[{"name":"` + radiancefake.Adapter + `","strength":` + strength + `}]}`}
	}
	ids := apitest.AddItems(t, f, []apitest.FixtureItem{with("0.6"), with("0.8"), with("0.8"),
		{Kind: "image", Prompt: "A pier", Params: "{}", Width: 512, Height: 1024}, {Kind: "video", Prompt: "Waves", Params: "{}"}})
	apitest.Exec(t, f, "UPDATE media SET model=? WHERE id<>?", radiancefake.ImageModel, ids[3])
	const path = "/api/assistant/moodboard"
	board := apitest.ReadJSON[struct {
		Name, Brief, Look, Prompt, Model, Size string
		Loras                                  []struct {
			Name     string
			Strength float64
		}
	}](t, apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d,%d,%d,%d]}`, ids[0], ids[1], ids[2], ids[3]), nil, 200))
	if board.Name != "Quiet Coast" || board.Brief == "" || board.Look == "" || board.Prompt == "" || board.Model != radiancefake.ImageModel {
		t.Fatalf("board: %+v", board)
	}
	if len(board.Loras) != 1 || board.Loras[0].Name != radiancefake.Adapter || board.Loras[0].Strength != .8 {
		t.Fatalf("its LoRAs: %+v", board.Loras)
	}
	apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d,%d]}`, ids[0], ids[1]), nil, 400).Body.Close()
	apitest.Request(t, f, "POST", path, fmt.Sprintf(`{"ids":[%d,%d,%d]}`, ids[0], ids[1], ids[4]), nil, 400).Body.Close()
}
