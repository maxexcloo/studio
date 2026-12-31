package templates

import (
	"cmp"
	"context"
	"math/rand/v2"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/writer"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Choice is one of several templates to choose for one picture, which then runs as though the person had picked it:
// what Pick for Me chooses of its folder, or a clip's modifier (Modifying). The zero Choice is for any other template.
type Choice struct {
	// Asks is what is asked, such as Pick for Me's own words, and Among the templates to choose from.
	Asks  string
	Among []Template
}

// Open reports whether there is anything to choose.
func (c Choice) Open() bool { return c.Asks != "" }

// Choice is what a Pick for Me template chooses among: all in its folder that action (edit, recreate, or neither)
// may use, in an order drawn by rng so none is always first.
func (t Template) Choice(ctx context.Context, db *store.Store, a accounts.Account, action string, rng *rand.Rand) (Choice, error) {
	list, err := List(ctx, db, a, t.Kind)
	if err != nil {
		return Choice{}, err
	}
	list = slices.DeleteFunc(list, func(other Template) bool {
		return other.Group != t.Group || !other.Dynamic || other.Pick || other.Modifier || other.Uncensored || other.Unreviewed || action != "" && !other.Allows(action)
	})
	rng.Shuffle(len(list), func(i, j int) { list[i], list[j] = list[j], list[i] })
	return Choice{t.Instruction, list}, nil
}

// Modifying is the choice of one of modifiers for a clip, or none: None is one of the choices like the rest, in an
// order drawn by rng, and has no instruction. Without modifiers there is nothing to choose.
func Modifying(modifiers []Template, rng *rand.Rand) Choice {
	if len(modifiers) == 0 {
		return Choice{}
	}
	list := append(slices.Clone(modifiers), Template{Name: "None", Description: "The clip as the picture suggests it."})
	rng.Shuffle(len(list), func(i, j int) { list[i], list[j] = list[j], list[i] })
	return Choice{"Choose what suits a clip that opens on this picture best: one of these modifiers, or None.", list}
}

// Make has a text model choose by the templates' names and descriptions, from what is written of the picture and
// the images it may see. It fails where the model names none of them, twice.
func (c Choice) Make(ctx context.Context, shown string, images []string, ask func(context.Context, []radiance.ChatMessage) (string, error)) (Template, error) {
	switch len(c.Among) {
	case 0:
		return Template{}, ErrUnknown
	case 1:
		return c.Among[0], nil
	}
	approaches := make([]writer.Approach, len(c.Among))
	for i, t := range c.Among {
		approaches[i] = writer.Approach{Name: t.Name, Is: cmp.Or(t.Description, t.Instruction)}
	}
	var picked Template
	_, err := asking.Write(asking.WithJob(ctx, "template-pick"),
		[]radiance.ChatMessage{{Role: "system", Content: writer.Choose(c.Asks, approaches)}, {Role: "user", Content: shown, Images: images}}, ask,
		func(reply *struct{ Choice string }) string {
			// Some answer with the whole line.
			name, _, _ := strings.Cut(reply.Choice, ":")
			i := slices.IndexFunc(c.Among, func(t Template) bool {
				return strings.EqualFold(t.Name, strings.TrimSpace(reply.Choice)) || strings.EqualFold(t.Name, strings.TrimSpace(name))
			})
			if i < 0 {
				return `Your reply's "choice" is none of the names given.`
			}
			picked = c.Among[i]
			return ""
		})
	return picked, err
}
