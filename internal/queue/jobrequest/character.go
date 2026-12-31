package jobrequest

import (
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// CharacterPicture is the job that makes a character's picture of one role (prompts.Cards) on a
// model with these capabilities: an edit of the one picture that shows them best (characterReference)
// where the model takes any, else a picture from their appearance alone. Source is the picture they started from, 0 for
// none. It is false for an unknown role.
func CharacterPicture(c characters.Character, role string, source int64, provider provenance.Provider, model string, caps capability.Set) (jobs.Job, bool) {
	card, ok := prompts.CardOf(role)
	if !ok {
		return jobs.Job{}, false
	}
	parts := []string{card.Prompt}
	var references []provenance.Reference
	if id := characterReference(c, role, source); id != 0 && (caps.Edit || caps.References > 0) {
		references = []provenance.Reference{{ID: id, Role: "reference"}}
		parts = append(parts, prompts.Cards.Keep)
	}
	parts = append(parts, strings.TrimSpace(c.Appearance))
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

// characterReference is the picture of a character one of theirs is made from, 0 for none: their face,
// their body, then the one they started from, which leads for the face. One alone, as a model given a
// second full figure may show two people. A picture is made from itself only where it is the only one.
func characterReference(c characters.Character, role string, source int64) int64 {
	known := []int64{c.Face, c.Body, source}
	if role == "face" {
		known = []int64{source, c.Face, c.Body}
	}
	own := map[string]int64{"face": c.Face, "body": c.Body}[role]
	for _, id := range known {
		if id != 0 && (id != own || id == source) {
			return id
		}
	}
	return own
}
