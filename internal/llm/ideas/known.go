package ideas

import (
	"context"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/wording"
)

// Known is a character somebody asked for, from the person's words, pictures of them or both. Described says what a
// picture shows where the writer can't read one.
type Known struct {
	Words     string
	Images    []string
	Described string
	// Taste is the person's, of which only what it rules out counts here, and never what the words themselves name.
	Taste taste.Steering
}

// Someone is the brief of someone new to be a character: base, with what Studio knows of the person, unlike those in
// its Beside.
func Someone(base Brief) Brief {
	// Pictures are no measure of who a new person should be.
	base.Recent = nil
	base.Goal = "Each idea is one adult to be a character in many pictures: who they are to look at, leaving out what they are doing and where, and as unlike the others as real people are."
	return base
}

// Write names them and writes their appearance, for a.
func (k Known) Write(ctx context.Context, a accounts.Account, ask Ask) (Person, error) {
	var text []string
	if k.Words != "" {
		text = append(text, "Words: "+k.Words)
	}
	if len(k.Images) > 0 {
		text = append(text, "Pictures of them are attached.")
	}
	if k.Described != "" {
		text = append(text, "A picture of them: "+k.Described)
	}
	never := k.Taste.Allowing(text...).Phrases()
	messages := prompts.Written(a, prompts.Lines(prompts.WriteCharacter, taste.Never(never)), strings.Join(text, "\n"))
	messages[1].Images = k.Images
	person, by, err := asking.Write(ctx, messages, ask, func(p *Person) string {
		p.Name, p.Appearance = wording.Line(p.Name, 80), wording.Line(p.Appearance, 1000)
		if p.Appearance == "" {
			return `Your reply had no "appearance".`
		}
		// Pictures of them show what they show.
		if len(k.Images) > 0 {
			return ""
		}
		return taste.Unwanted(p.Appearance, never)
	})
	person.By = by
	return person, err
}
