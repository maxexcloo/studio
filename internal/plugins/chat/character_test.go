package chat

import (
	"context"
	"testing"

	"github.com/maxexcloo/studio/internal/radiance"
)

// TestWriteCharacter checks that a few words come back as a name and one line of appearance.
func TestWriteCharacter(t *testing.T) {
	t.Parallel()
	s, a, asked := replying(t, `{"name":"Tom"}`, `{"name":" Tom ","appearance":"a retired sailor\nwith a silver beard"}`)
	a.Access.Features = map[string]bool{"cloudModels": true, "promptAssistant": true}
	s.Cloud.Models = func(context.Context) ([]radiance.Model, error) {
		talker := radiance.Model{ID: "cloud/talker"}
		talker.Capabilities.Chat = true
		return []radiance.Model{talker}, nil
	}
	draft, err := s.assist(t.Context(), a, assistantInput{Action: "character", Model: "cloud/talker", Prompt: "an old sailor"})
	if err != nil || draft.Name != "Tom" || draft.Text != "a retired sailor with a silver beard" {
		t.Fatalf("draft = %+v, %v", draft, err)
	}
	if len(*asked) != 2 {
		t.Fatalf("asked %+v", *asked)
	}
	if _, err := s.assist(t.Context(), a, assistantInput{Action: "character", Model: "cloud/talker"}); err == nil {
		t.Fatal("nothing to write from should be refused")
	}
}
