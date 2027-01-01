package writer

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/rewriting"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

// Enhancing is how the prompts of a generate call are rewritten before they queue: an Improve Prompt style,
// empty for none, and add-ons.
type Enhancing struct {
	Level  string
	AddOns []string
}

// Follows reports whether the rewrite follows prompting guides.
func (e Enhancing) Follows() bool { return slices.Contains(e.AddOns, settings.AddOnGuides) }

// Rewrites reports whether the prompts themselves are rewritten, rather than only given negative prompts.
func (e Enhancing) Rewrites() bool {
	return settings.Rewrites(e.Level, e.AddOns)
}

// Enhancing is how a call's prompts are rewritten, or nil where they run as written: as the call asks, which
// is the person asking, else as the chat is set. One that only wants the form of a model's guide is left to
// the queue, and so is a style there is none of, which generate refuses.
func (s *Service) Enhancing(ctx context.Context, a accounts.Account, c wire.Conversation, arguments json.RawMessage) (*Enhancing, error) {
	var args struct {
		Kind    string
		Enhance string
		AddOns  *[]string `json:"enhance_add_ons"`
	}
	// Audio's words are spoken as written.
	if json.Unmarshal(arguments, &args) != nil || args.Kind == "audio" || args.Enhance == settings.EnhanceGuides || !a.Access.Features["promptAssistant"] {
		return nil, nil
	}
	prefs, err := s.Store.Settings.Preferences(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	how := Enhancing{c.Enhance, prefs.ChatAddOns(c.EnhanceAddOns)}
	if args.Enhance != "" {
		how.Level = args.Enhance
	}
	if how.Level == settings.EnhanceOff {
		how.Level = ""
	}
	switch {
	case args.AddOns != nil:
		how.AddOns = *args.AddOns
	case args.Enhance == settings.EnhanceOff:
		// Word for word, add-ons too.
		return nil, nil
	}
	level, addOns, err := s.Styled(ctx, a, how.Level, how.AddOns)
	if err != nil || args.Enhance != "" && level != how.Level || args.AddOns != nil && len(addOns) != len(how.AddOns) {
		return nil, err
	}
	how.Level, how.AddOns = level, addOns
	if how.Level == "" && !slices.ContainsFunc(how.AddOns, settings.AddOnWrites) {
		return nil, nil
	}
	return &how, nil
}

// Enhanced rewrites prompts of a generate call together, by the chat's own model, so that they stay as unlike
// as they were. It returns each with its negative prompt, and the guide they were written to.
func (s *Service) Enhanced(ctx context.Context, a accounts.Account, c wire.Conversation, arguments json.RawMessage, how Enhancing, list, said []string) (out []rewriting.Written, guide []string, err error) {
	var args struct {
		LoRAs      []struct{ Name string }
		References []int64
		Negative   string   `json:"negative_prompt"`
		SetAside   []string `json:"set_aside"`
	}
	if err := json.Unmarshal(arguments, &args); err != nil {
		return nil, nil, err
	}
	ctx = guides.Following(ctx, how.Follows())
	model, err := tools.GenerateModel(ctx, s.Services, a, arguments)
	if err != nil {
		return nil, nil, err
	}
	catalogue, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return nil, nil, err
	}
	if guide, err = s.Guides(ctx, a, catalogue, model); err != nil {
		return nil, nil, err
	}
	always, err := s.Always(ctx, a.ID, "chats")
	if err != nil {
		return nil, nil, err
	}
	always = always.Without(args.SetAside)
	addOns := how.AddOns
	if strings.TrimSpace(args.Negative) != "" {
		// Negative Prompt writes one only where the call has none.
		addOns = slices.DeleteFunc(slices.Clone(addOns), func(id string) bool { return id == settings.AddOnNegative })
	}
	ctx, writer := s.writerModel(ctx, a, c.Model)
	ctx, writers := asking.WithWriters(ctx)
	input := assistant.Input{Model: writer, GenerationModel: model, TemplateID: how.Level, AddOns: &addOns, ReferenceIDs: args.References}
	for _, l := range args.LoRAs {
		input.LoRAs = append(input.LoRAs, l.Name)
	}
	out, name, err := s.EnhanceTogether(ctx, a, input, list, rewriting.Asked(said, c.Instructions), args.SetAside)
	if err != nil {
		return nil, nil, err
	}
	for i := range out {
		Wrote(ctx, list[i], out[i].Prompt, provenance.PromptStep{Step: provenance.StepEnhanced, Model: writers.Last(), Detail: name})
		out[i].Prompt = completed(ctx, always, out[i].Prompt)
		if out[i].Negative != "" {
			negated(ctx, out[i].Prompt, out[i].Negative, writers.Last())
		}
	}
	return out, guide, nil
}

// Enhance has a call that runs items again with a prompt of the chat's own rewrite it as the chat is set,
// which the queue does as each runs.
func (s *Service) Enhance(ctx context.Context, a accounts.Account, c wire.Conversation, arguments json.RawMessage) (json.RawMessage, error) {
	var args map[string]json.RawMessage
	if json.Unmarshal(arguments, &args) != nil || args["enhance"] != nil || args["enhance_add_ons"] != nil || len(promptlist.Of(string(arguments))) == 0 {
		return arguments, nil
	}
	how, err := s.Enhancing(ctx, a, c, arguments)
	if err != nil || how == nil {
		return arguments, err
	}
	level := how.Level
	if level == "" {
		level = settings.EnhanceOff
	}
	args["enhance"], _ = json.Marshal(level)
	args["enhance_add_ons"], _ = json.Marshal(append([]string{}, how.AddOns...))
	return json.Marshal(args)
}
