package ideas

import (
	"context"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/wording"
)

// Person is a character by name and appearance.
type Person struct {
	Name, Appearance string
	// By is the text model that wrote them.
	By string `json:"-"`
}

// NewPerson is a character to name and write the appearance of: from Words about them or, without any, someone new
// inside what the person likes.
type NewPerson struct {
	Words string
	// Taste are the person's taste lines and Liked prompts they liked, for someone new.
	Taste, Liked []string
	// Known are the characters they have or turned down, whom this one is unlike.
	Known []Person
	// Never is what their taste never includes.
	Never    []string
	Explicit bool
	// Adult reports whether an appearance states an adult's age and nothing that reads as younger.
	Adult func(appearance string) bool
}

func (p NewPerson) messages() []radiance.ChatMessage {
	system := []string{prompts.WriteCharacter, `They are always an adult: "appearance" states their age in years.`, prompts.AmericanEnglish, prompts.Content(p.Explicit)}
	var user []string
	if p.Words != "" {
		user = append(user, "Words: "+p.Words)
	} else {
		system = append(system, "Nobody describes them to you: make up someone new, whom the person would like to see again and again, inside what their taste and liked prompts say of people, and copy nobody from a prompt.")
		user = append(user, "Taste profile:\n- "+strings.Join(p.Taste, "\n- "), "Liked prompts:")
		for _, liked := range p.Liked {
			user = append(user, "- "+wording.Line(liked, likeCharacters))
		}
	}
	if len(p.Known) > 0 {
		user = append(user, "People they already have or turned down; make this one clearly different, with another name:")
		for _, k := range p.Known {
			user = append(user, "- "+wording.Line(k.Name+": "+k.Appearance, lineCharacters))
		}
	}
	user = append(user, taste.Never(p.Never))
	return []radiance.ChatMessage{{Role: "system", Content: prompts.Lines(system...)}, {Role: "user", Content: prompts.Lines(user...)}}
}

// Write names them and writes their appearance: an adult, unlike anyone known.
func (p NewPerson) Write(ctx context.Context, ask Ask) (Person, error) {
	person, by, err := asking.Write(asking.WithJob(ctx, "dream"), p.messages(), ask, func(c *Person) string {
		c.Name, c.Appearance = wording.Line(c.Name, 80), wording.Line(c.Appearance, 1000)
		switch {
		case c.Name == "" || c.Appearance == "":
			return `Your reply needs a "name" and an "appearance".`
		case !p.Adult(c.Appearance):
			return `State an adult's age in years in "appearance", and nothing that reads as younger than 18.`
		case slices.ContainsFunc(p.Known, func(k Person) bool { return strings.EqualFold(k.Name, c.Name) }):
			return "They already have or turned down someone named " + c.Name + "; choose another name."
		}
		if i := slices.IndexFunc(p.Never, func(phrase string) bool { return taste.Excluded(c.Appearance, []string{phrase}) }); i >= 0 {
			return `Your appearance includes "` + p.Never[i] + `", which their taste says never to include.`
		}
		// Someone described in words is kept, whoever they are like.
		if p.Words == "" && slices.ContainsFunc(p.Known, func(k Person) bool {
			return wording.Overlap(k.Appearance, c.Appearance, "") >= wording.Repeating
		}) {
			return "They are too like someone they already have or turned down; make up someone clearly different."
		}
		return ""
	})
	person.By = by
	return person, err
}
