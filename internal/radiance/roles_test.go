package radiance

import (
	"context"
	"testing"

	"github.com/maxexcloo/studio/internal/store/accounts"
)

// The Vision model reads images for people and background work alike, never giving way to a cloud
// model nobody chose while Radiance has one that reads them.
func TestTheVisionRoleReadsImagesFirst(t *testing.T) {
	t.Parallel()
	account := accounts.Account{ID: 1}
	eyes := func(id, state string) Model {
		return Model{ID: id, State: state, Capabilities: Capabilities{Chat: true, ImageInput: true}}
	}
	cloud := []Model{{ID: "cloud/writer"}, {ID: "cloud/eyes", Capabilities: Capabilities{Chat: true, ImageInput: true}}}
	for name, c := range map[string]struct {
		vision, version string
		models          []Model
		cloud, local    string
	}{
		"the role":                    {"chosen", "", []Model{eyes("open", "resident"), eyes("chosen", "")}, "", "chosen"},
		"its uncensored version":      {"chosen", "version", []Model{eyes("chosen", "resident"), eyes("version", "")}, "", "version"},
		"a version Radiance lost":     {"chosen", "version", []Model{eyes("chosen", "")}, "", "chosen"},
		"the role gone, another open": {"chosen", "", []Model{eyes("open", "resident")}, "", "open"},
		"no role, one open":           {"", "", []Model{eyes("open", "resident")}, "", "open"},
		"nothing on Radiance":         {"chosen", "", nil, "cloud/eyes", ""},
	} {
		asked := ""
		a := &Assistant{Model: "cloud/writer", Vision: c.vision,
			CloudChat: func(_ context.Context, model string, _ []ChatMessage) (string, error) {
				asked = model
				return "seen", nil
			},
			CloudModels: func(context.Context) ([]Model, error) { return cloud, nil },
			LocalModels: func(context.Context, accounts.Account) ([]Model, error) { return c.models, nil }}
		ctx := WithAccount(t.Context(), account)
		if c.version != "" {
			ctx = WithVersions(ctx, map[string]string{c.vision: c.version})
		}
		_, ok, err := a.AskVision(ctx, nil)
		if err != nil || asked != c.cloud || ok != (c.cloud != "") {
			t.Errorf("%s: the cloud's %q was asked, %v: %v", name, asked, ok, err)
		}
		if got, _ := a.LocalVision(ctx, c.models, true); got != c.local {
			t.Errorf("%s: %q reads on Radiance, want %q", name, got, c.local)
		}
	}
}
