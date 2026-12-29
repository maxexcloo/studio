package assistant

import (
	"context"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/domains/domainstest"
	"github.com/maxexcloo/studio/internal/plugin/taste"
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
	s.Enabled = func(id string) bool { return id == "taste" }
	s.Core = domains.New(domains.Offers{Taste: domainstest.Taste{Steers: taste.Steering{Never: taste.Side{Refs: []taste.Ref{{Kind: "words", ID: "eyepatch", Never: true}}}}}})
	draft, err := s.Assist(t.Context(), a, Input{Action: "character", Model: "cloud/talker", Prompt: "an old sailor"})
	if err != nil || draft.Name != "Tom" || draft.Text != "a retired sailor with a silver beard" {
		t.Fatalf("draft = %+v, %v", draft, err)
	}
	if len(*asked) != 2 || !strings.Contains((*asked)[0][0].Content, "eyepatch") {
		t.Fatalf("asked %+v", *asked)
	}
	if _, err := s.Assist(t.Context(), a, Input{Action: "character", Model: "cloud/talker"}); err == nil {
		t.Fatal("nothing to write from should be refused")
	}
}
