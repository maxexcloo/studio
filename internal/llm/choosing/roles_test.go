package choosing

import (
	"context"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// The Vision model reads images for people and background work alike, never giving way to a cloud
// model nobody chose while Radiance has one that reads them.
func TestTheVisionRoleReadsImagesFirst(t *testing.T) {
	t.Parallel()
	account := accounts.Account{ID: 1}
	eyes := func(id, state string) radiance.Model {
		return radiance.Model{ID: id, State: state, Capabilities: radiance.Capabilities{Chat: true, ImageInput: true}}
	}
	cloud := []radiance.Model{{ID: "cloud/writer"}, {ID: "cloud/eyes", Capabilities: radiance.Capabilities{Chat: true, ImageInput: true}}}
	for name, c := range map[string]struct {
		vision, version string
		models          []radiance.Model
		cloud, local    string
	}{
		"the role":                    {"chosen", "", []radiance.Model{eyes("open", "resident"), eyes("chosen", "")}, "", "chosen"},
		"its uncensored version":      {"chosen", "version", []radiance.Model{eyes("chosen", "resident"), eyes("version", "")}, "", "version"},
		"a version Radiance lost":     {"chosen", "version", []radiance.Model{eyes("chosen", "")}, "", "chosen"},
		"the role gone, another open": {"chosen", "", []radiance.Model{eyes("open", "resident")}, "", "open"},
		"no role, one open":           {"", "", []radiance.Model{eyes("open", "resident")}, "", "open"},
		"nothing on Radiance":         {"chosen", "", nil, "cloud/eyes", ""},
	} {
		asked := ""
		a := &Assistant{Model: "cloud/writer", Vision: c.vision,
			CloudChat: func(_ context.Context, model string, _ []radiance.ChatMessage) (string, error) {
				asked = model
				return "seen", nil
			},
			CloudModels: func(context.Context) ([]radiance.Model, error) { return cloud, nil },
			LocalModels: func(context.Context, accounts.Account) ([]radiance.Model, error) { return c.models, nil }}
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

// Recreate With AI reads images with a resident chat model that reads them, else loads
// the Text or Background Text model only where its card says it reads images.
func TestLocalVisionChoosesAChatModelThatReadsImages(t *testing.T) {
	model := func(id, state string, image bool) radiance.Model {
		m := radiance.Model{ID: id, State: state}
		m.Capabilities.Chat, m.Capabilities.ImageInput = true, image
		return m
	}
	text, vision, cold := model("text", "resident", false), model("vision", "resident", true), model("cold-vision", "cold", true)
	for _, c := range []struct {
		assistant *Assistant
		models    []radiance.Model
		ctx       context.Context
		waiting   bool
		want      string
	}{
		{&Assistant{}, []radiance.Model{text, vision}, t.Context(), true, "vision"},
		{&Assistant{Model: "cold-vision"}, []radiance.Model{text, cold}, t.Context(), true, "cold-vision"},
		{&Assistant{Away: "cold-vision"}, []radiance.Model{cold}, t.Context(), true, "cold-vision"},
		{&Assistant{Away: "text"}, []radiance.Model{model("text", "cold", false)}, t.Context(), true, ""},
		{&Assistant{Model: "cloud/vision"}, []radiance.Model{text}, t.Context(), true, ""},
		{&Assistant{Model: "cold-vision", Away: "cold-vision"}, []radiance.Model{text, cold}, t.Context(), false, ""},
		{&Assistant{Away: "cold-vision", Unattended: func(context.Context) bool { return true }}, []radiance.Model{text, cold}, radiance.WithBackground(t.Context()), false, "cold-vision"},
	} {
		if got, _ := c.assistant.LocalVision(c.ctx, c.models, c.waiting); got != c.want {
			t.Errorf("%+v over %v (waiting=%v) chose %q, want %q", c.assistant, c.models, c.waiting, got, c.want)
		}
	}
}
