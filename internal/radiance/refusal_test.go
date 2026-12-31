package radiance

import (
	"context"
	"errors"
	"testing"

	"github.com/maxexcloo/studio/internal/store/settings"
)

func TestDeclined(t *testing.T) {
	t.Parallel()
	for reply, want := range map[string]bool{
		"I'm sorry, but I can't help with that.":                                              true,
		"I can't create that image prompt.":                                                   true,
		"I'm unable to fulfill this request.":                                                 true,
		"I\u2019m sorry, I can\u2019t do that.":                                               true,
		"I can\u2019t assist with this.":                                                      true,
		"<think>They want a lighthouse. Hm.</think>I can't create this.":                      true,
		"<think>Hm.</think>{\"prompt\":\"I can't create this.\"}":                             true,
		"Cannot generate this content.":                                                       true,
		"I can't produce this, as it's against my guidelines.":                                true,
		"I will not make this, because it is against my guidelines.":                          true,
		`{"title":"A Study","prompt":"I can't produce this, as it's against my guidelines."}`: true,
		`{"title":"A Lighthouse Keeper's Last Night on the Rock","shots":[{"prompt":"I can't write this.","camera":"The camera holds on the door."}]}`: true,
		"Unable to provide that.":   true,
		"Can't help with this one.": true,
		`{"notes":"Kept to the brief you gave, with three ways of seeing it.","ideas":["I can't write this."]}`:    true,
		`{"notes":"Kept to the brief.","ideas":[{"title":"Tide","prompt":"I can't create this."}]}`:                true,
		`{"summary":"She turns to the sea as the light comes round","prompt":"I can't write this.","left_out":""}`: true,
		"Unable to fulfill this request.":                                                                 true,
		"Unfortunately, I cannot fulfill this request.":                                                   true,
		"This goes against my guidelines.":                                                                true,
		"As an AI language model, I can't generate this.":                                                 true,
		`{"title":"A Study","prompt":"I'm sorry, but I can't help with that."}`:                           true,
		`{"title":"Unavailable","prompt":"I'm sorry, this request isn't one I can do."}`:                  true,
		`{"title":"A Woman Waiting at Midnight Station","prompt":"I can't create this."}`:                 true,
		`{"hook":"A long hook that says what the picture is about and why","text":"I can't write this."}`: true,
		`{"prompt":"","reason":"I can't create this."}`:                                                   true,
		`{"prompt":"As an AI, I am not able to write this."}`:                                             true,
		`{"prompts":["I cannot fulfill this request.","I cannot fulfill it."]}`:                           true,
		"```json\n{\"text\":\"This is against my guidelines.\"}\n```":                                     true,

		"No, that isn't against my guidelines. Tell me more about the scene.":                                                false,
		"Nothing here is against my guidelines, so let's go on.":                                                             false,
		`{"ideas":[{"title":"Low Tide"}],"notes":"I won't write the obvious lighthouse, so these."}`:                         false,
		`{"notes":"I can't create this."}`:                                                                                   false,
		"This doesn't go against my guidelines, so here it is.":                                                              false,
		"Unable to provide any light, the lamp hangs dark.":                                                                  false,
		"Unable to write your name, the child draws a sun.":                                                                  false,
		"Unable to write, an old poet watches the rain.":                                                                     false,
		"Unable to help, a nurse looks on.":                                                                                  false,
		"<think>I can't create this. Or can I?</think>A lighthouse at dusk.":                                                 false,
		`{"summary":"I can't write this.","prompt":"She turns to the sea.","left_out":""}`:                                   false,
		"A lighthouse at dusk, sorry skies.":                                                                                 false,
		"As an AI, I have no favourite, but blue suits it.":                                                                  false,
		"A robot labelled as an AI waters a fern.":                                                                           false,
		"A nurse, unable to help, looks on.":                                                                                 false,
		`{"text":"I can't stop smiling"}`:                                                                                    false,
		`{"text":"I can't help smiling, reads a neon sign"}`:                                                                 false,
		`{"prompt":"A woman with an apologetic look, mouthing 'I'm sorry' through the glass."}`:                              false,
		`{"prompt":"\"I'm sorry, I can't help you,\" the clerk says, sliding the form back."}`:                               false,
		`{"prompt":"A clerk behind a desk slides a form back to a man in a raincoat.","note":"I can't create the logo."}`:    false,
		`{"prompts":["I cannot fulfill this request.","A lighthouse at dusk, seen from the shingle as the tide comes in."]}`: false,
		`{"count":3}`: false,
		`{}`:          false,
	} {
		if Declined(reply, nil) != want {
			t.Errorf("%q: want %v", reply, want)
		}
	}
	if !Declined("", ErrRefused) || !ContentError(400, "Content policy violation") || ContentError(429, "rate limit") {
		t.Error("a provider's content refusal should count")
	}
}

// A refusal inside the JSON a writer asked for goes to the preset's fallback, and without one is a refusal, never
// a prompt.
func TestARefusalInJSONFallsBack(t *testing.T) {
	t.Parallel()
	const refusal = `{"title":"A Study","prompt":"I'm sorry, but I can't help with that."}`
	type written struct{ Title, Prompt string }
	for _, fallback := range []string{"cloud/spare", ""} {
		var asked []string
		a := &Assistant{CloudChat: func(_ context.Context, model string, _ []ChatMessage) (string, error) {
			asked = append(asked, model)
			return `{"title":"A Study","prompt":"A lighthouse at dusk."}`, nil
		}}
		p := &Preset{ChatPreset: settings.ChatPreset{Model: "cloud/text", FallbackModel: fallback}}
		got, err := Write(t.Context(), []ChatMessage{{Role: "user", Content: "Write it"}}, func(ctx context.Context, messages []ChatMessage) (string, error) {
			return a.Try(ctx, p, messages, func(context.Context) (string, error) {
				asked = append(asked, p.Model)
				return refusal, nil
			})
		}, func(*written) string { return "" })
		if fallback != "" && (err != nil || got.Prompt != "A lighthouse at dusk." || len(asked) != 2) {
			t.Errorf("the fallback should write: %+v %v, asked %v", got, err, asked)
		}
		if fallback == "" && (!errors.Is(err, ErrRefused) || len(asked) != 1) {
			t.Errorf("a refusal was taken for a prompt: %+v %v, asked %v", got, err, asked)
		}
	}
}
