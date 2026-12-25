package chat

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
)

// TestWriteCharacter checks that a few words come back as a name and one line of appearance, and
// that words Studio refuses never reach a model.
func TestWriteCharacter(t *testing.T) {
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
	if len(*asked) != 2 || !strings.HasSuffix((*asked)[0][0].Content, prompts.Adults) {
		t.Fatalf("asked %+v", *asked)
	}
	if _, err := s.assist(t.Context(), a, assistantInput{Action: "character", Model: "cloud/talker"}); err == nil {
		t.Fatal("nothing to write from should be refused")
	}
	if _, err := s.assist(t.Context(), a, assistantInput{Action: "character", Model: "cloud/talker", Prompt: "a teen, nude"}); !errors.Is(err, safety.ErrRefused) {
		t.Fatalf("err = %v", err)
	}
	if len(*asked) != 2 {
		t.Fatal("a refused request reached the model")
	}
}
