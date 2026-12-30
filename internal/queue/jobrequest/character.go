package jobrequest

import (
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// characterSources is the most pictures of a person one of theirs is made from: more only blur who
// they are.
const characterSources = 2

// CharacterPicture is the job that makes a character's picture of one role (prompts.Cards) on a
// model with these capabilities: an edit of the pictures there are of them where the model takes
// any, else a picture from their appearance alone. Source is the picture they started from, 0 for
// none. It is false for an unknown role.
func CharacterPicture(c characters.Character, role string, source int64, provider provenance.Provider, model string, caps capability.Set) (jobs.Job, bool) {
	i := slices.IndexFunc(prompts.Cards.Cards, func(card prompts.Card) bool { return card.Role == role })
	if i < 0 {
		return jobs.Job{}, false
	}
	card := prompts.Cards.Cards[i]
	parts := []string{strings.TrimSpace(c.Appearance)}
	var references []provenance.Reference
	if caps.Edit || caps.References > 0 {
		for _, id := range characterReferences(c, role, source) {
			if len(references) < max(caps.References, 1) {
				references = append(references, provenance.Reference{ID: id, Role: "reference"})
			}
		}
	}
	if len(references) > 0 {
		parts = append(parts, prompts.Cards.Keep)
	}
	parts = append(parts, card.Prompt)
	ratio, _ := capability.Ratio(card.Aspect)
	job := jobs.JobInput{
		Settings: provenance.Settings{Size: caps.Fit(ratio, caps.Area()), References: references},
		Prompt:   strings.TrimSpace(strings.Join(parts, "\n\n")),
		// Its prompt runs as written.
		Enhance: "off", EnhanceAddOns: &[]string{},
	}.Job("image", provider)
	job.Model = model
	if c.ID != 0 {
		job.Characters = []int64{c.ID}
	}
	if len(references) > 0 {
		job.ParentID, job.Action = &references[0].ID, "edit"
	}
	return job, true
}

// characterReferences are the pictures of a character one of theirs is made from: their face, their
// body, then the one they started from, which leads for the face. A picture is made from itself only
// where it is the only one.
func characterReferences(c characters.Character, role string, source int64) []int64 {
	known := []int64{c.Face, c.Body, source}
	if role == "face" {
		known = []int64{source, c.Face, c.Body}
	}
	known = slices.DeleteFunc(known, func(id int64) bool { return id == 0 })
	own := map[string]int64{"face": c.Face, "body": c.Body}[role]
	if others := slices.DeleteFunc(slices.Clone(known), func(id int64) bool { return id == own && id != source }); len(others) > 0 {
		known = others
	}
	var out []int64
	for _, id := range known {
		if !slices.Contains(out, id) && len(out) < characterSources {
			out = append(out, id)
		}
	}
	return out
}
