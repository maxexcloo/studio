// Package seeing reads pictures: what one shows, for the gallery or for making it again, whether it has a fault and
// where, how well it answers its prompt, and the look several share.
//
// Callers hand over the pictures as data URLs, with what a reader should know as plain values, and keep what comes
// back. A Reader asks the assistant's models that read pictures, as someone waits; an Eye asks Studio's own vision
// model, in the background's turn.
package seeing

import (
	"context"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/wording"
)

// Reader asks the assistant's models that read pictures, for the account that asked.
type Reader struct {
	Texts   choosing.Writers
	Account accounts.Account
}

// look asks about an image, as the job named, in the way chat's image reads do (choosing.Writers.Look).
func (r Reader) look(ctx context.Context, job, instruction, image string) (string, error) {
	ctx, done := asking.WithCall(asking.WithJob(choosing.WithAccount(ctx, r.Account), job))
	defer done()
	return r.Texts.Look(ctx, r.Account, instruction, []string{image})
}

// Eye asks one vision model, which Studio's settings choose. The job its context names is the caller's to set, as
// the background gives turns by it before the model is asked.
type Eye struct {
	Server asking.Server
	Model  string
}

// Outline is a title, caption and tags as a model wrote them.
type Outline struct {
	Title   string
	Caption string
	Tags    []string
}

// Description is an outline as the gallery keeps it; ok is false without a caption.
func (o Outline) Description() (d items.Description, ok bool) {
	d = items.Description{Title: wording.Truncate(strings.TrimSpace(o.Title), 80), Caption: wording.Truncate(strings.TrimSpace(o.Caption), 600), Tags: []string{}}
	seen := map[string]bool{}
	for _, tag := range o.Tags {
		tag = strings.Join(strings.Fields(strings.ToLower(tag)), " ")
		if tag != "" && utf8.RuneCountInString(tag) <= 40 && !seen[tag] && len(d.Tags) < 15 {
			seen[tag] = true
			d.Tags = append(d.Tags, tag)
		}
	}
	return d, d.Caption != ""
}
