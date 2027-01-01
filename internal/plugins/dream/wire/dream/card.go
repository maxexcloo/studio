// Package wire holds what Dream stores and sends: its cards, projects, proposals, settings and screens.
// Every type a Dream route or event carries belongs here. The browser names them all after the plugin,
// whichever of its packages a type is in.
package wire

import (
	"encoding/json"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// KeepWriter keeps with a card's inputs the model that wrote its prompt (By), where one did.
func (c *Card) KeepWriter() {
	var in Inputs
	if c.By != "" && json.Unmarshal(c.Inputs, &in) == nil {
		in.Writer = c.By
		c.Inputs, _ = json.Marshal(in)
	}
}

// History is the steps that led to the prompt of a card's member before Taste finishes it: those of
// the item whose prompt it runs or changes, else Dream's own idea, then what its writer made of it.
func (c Card) History(in Inputs, member int, source items.Media, made provenance.PromptHistory, project, negative string) provenance.PromptHistory {
	prompt := c.Prompt
	if member < len(in.Prompts) {
		prompt = in.Prompts[member]
	}
	rewritten := len(in.Prompts) > 0
	guide := ""
	if len(in.Guides) > 0 {
		guide = in.Guides[min(member, len(in.Guides)-1)]
	}
	detail := func(lead string) string { return strings.Trim(lead+" · "+guide, " ·") }
	var idea provenance.PromptHistory
	if member < len(in.Ideas) && in.Ideas[member].Prompt != "" {
		idea = provenance.PromptHistory{in.Ideas[member]}
	}
	var led provenance.PromptHistory
	if from := strings.TrimSpace(source.Prompt); from != "" && (c.Source == "remaster" || from == strings.TrimSpace(c.Prompt)) {
		led = made.LedTo(source.Prompt, negative)
		rewritten = true
	} else if rewritten {
		led = provenance.PromptHistory{{Step: provenance.StepDream, Detail: project, Prompt: c.Prompt}}
	} else {
		led = provenance.PromptHistory{{Step: provenance.StepDream, Model: in.Writer, Detail: detail(project), Prompt: prompt}}
	}
	for i := range led {
		led[i].Negative = strings.TrimSpace(negative)
	}
	skipped := func(led provenance.PromptHistory) provenance.PromptHistory {
		for _, skip := range []struct {
			it     bool
			detail string
		}{
			{in.Unadapted, "Not adapted to the model, as no text model could rewrite it"},
			{in.Unscripted, "Runs its prompt as it is, as no text model could write how it moves"},
		} {
			if skip.it {
				led = led.With(provenance.PromptStep{Step: provenance.StepSkipped, Detail: skip.detail, Prompt: prompt, Negative: negative})
			}
		}
		return led
	}
	if !rewritten {
		return skipped(append(idea, led...))
	}
	led = append(led, idea...)
	kind := provenance.StepVaried
	if c.Source == "remaster" || c.Axis == "model" {
		kind = provenance.StepAdapted
	}
	return skipped(led.With(provenance.PromptStep{Step: kind, Model: in.Writer, Detail: detail(""), Prompt: prompt, Negative: negative}))
}

// Pictureless reports whether the card is a clip written without a picture only as there was none to open
// on. An exploring or cloud turn, or a project's idea, is written so by choice.
func (c Card) Pictureless() bool {
	return c.Kind == "video" && c.Source == "taste" && c.Provider != provenance.ProviderCloud
}

// A character card (source "character") suggests a whole character: a name, an appearance and the
// pictures the character wizard makes, each its own job, labelled by role. The card alone holds them
// until it is liked or accepted, which saves them to Characters.
type CharacterInput struct {
	Name       string `json:"name,omitempty"`
	Appearance string `json:"appearance,omitempty"`
	// Words describe someone from Taste's old cast, whom the name and appearance are written from.
	Words string `json:"words,omitempty"`
	// Faults is what was plainly wrong with the pictures of each role Dream set aside, at most two:
	// one is made again and a second leaves the role out.
	Faults map[string][]string `json:"faults,omitempty"`
	// Tried is when Dream last started making them.
	Tried int64 `json:"tried,omitempty"`
	// Saved is the character as the card's verdict saved them, for its undo.
	Saved *characters.Character `json:"saved,omitempty"`
}

// CharacterOf is whom a character card holds, with the pictures made so far, or nil for another card.
func CharacterOf(c Card) *characters.Character {
	if c.Source != "character" {
		return nil
	}
	in := ReadInputs(c.Inputs)
	if in.Character == nil {
		return nil
	}
	out := characters.Character{Name: in.Character.Name, Appearance: in.Character.Appearance}
	if in.Character.Saved != nil {
		out.ID = in.Character.Saved.ID
	}
	for _, job := range c.Jobs {
		if picture := out.Picture(job.Label); picture != nil && len(job.Media) > 0 {
			*picture = job.Media[0].ID
		}
	}
	return &out
}

type Card struct {
	ID     int64  `json:"id"`
	Format string `json:"format"`
	// Members is how many results the card holds: a comparison has two or three sides, a set a series.
	Members int `json:"members"`
	// Source names where the idea came from (explore, taste, project, steer, comparison,
	// remaster, animate, extend, character or saved, and series, change, love or
	// revisit on cards from when Dream made again what a person had); a comparison's Question is what it asks,
	// Axis the setting its sides vary and Subject what they show.
	Source string `json:"source"`
	// SourceGroup is where the card came from as the deck's Filters offer it: a key of sourceGroups.
	SourceGroup string `json:"sourceGroup,omitempty"`
	Question    string `json:"question,omitempty"`
	Axis        string `json:"axis,omitempty"`
	Subject     string `json:"subject,omitempty"`
	Kind        string `json:"kind"`
	Status      string `json:"status"`
	Prompt      string `json:"prompt"`
	// Plain is the prompt as one line for people, as items.Media has it.
	Plain      string              `json:"plain,omitempty"`
	Reason     string              `json:"reason"`
	Error      string              `json:"error,omitempty"`
	Verdict    string              `json:"verdict,omitempty"`
	CreatedAt  int64               `json:"createdAt"`
	SourceID   *int64              `json:"sourceId,omitempty"`
	ParentCard *int64              `json:"parentCardId,omitempty"`
	Jobs       []CardJob           `json:"jobs"`
	Provider   provenance.Provider `json:"provider"`
	ProjectID  *int64              `json:"projectId,omitempty"`
	PassReason string              `json:"passReason,omitempty"`
	// Inputs records why the card was made: its project, the likes and styles drawn and its sides.
	Inputs  json.RawMessage `json:"inputs"`
	Choices []memberState   `json:"choices"`
	// Character is whom a character card holds, with the ID they were saved under once kept.
	Character *characters.Character `json:"character,omitempty"`
	// Parent is what the first result was made from, shown as its original.
	Parent *items.Media `json:"parent,omitempty"`
	// Clip is what a video card's motion writer is given while it is proposed.
	Clip ClipWriting `json:"-"`
	// By is the text model that wrote its prompt, since it was proposed or last written.
	By string `json:"-"`
}

// Rests reports whether the card must run on a model that is resting (MakeJobs): its results' own,
// not one drawn for a new idea.
func (c Card) Rests(resting map[string]time.Time) bool {
	in := ReadInputs(c.Inputs)
	models := []string{}
	if slices.Contains([]string{"remaster", "comparison", "extend"}, c.Source) {
		models = append(models, in.Model)
	}
	for _, side := range in.Sides {
		models = append(models, side.Model)
	}
	return slices.ContainsFunc(models, func(m string) bool { return !resting[m].IsZero() })
}

// memberState is one result's verdict and Dream's own review of it against a project brief.
type memberState struct {
	MediaID int64  `json:"mediaId"`
	Choice  string `json:"choice,omitempty"`
	AIScore *int   `json:"aiScore,omitempty"`
	AINote  string `json:"aiNote,omitempty"`
}

type CardJob struct {
	ID        int64  `json:"id"`
	Model     string `json:"model"`
	ModelName string `json:"modelName,omitempty"`
	Family    string `json:"family,omitempty"`
	Label     string `json:"label,omitempty"`
	Status    string `json:"status"`
	Progress  int    `json:"progress"`
	// Media are the job's results in order.
	Media []items.Media `json:"media"`
	IDs   []int64       `json:"-"`
}

type CardPage struct {
	Cards      []Card `json:"cards"`
	Total      int    `json:"total"`
	NextCursor string `json:"nextCursor,omitempty"`
	// Facets is what the deck's ready cards of the kind differ by, for its Filters.
	Facets *DeckFacets `json:"facets,omitempty"`
}

// DeckFacets is what the deck's ready cards differ by, for the deck's Filters.
type DeckFacets struct {
	Aspects     []string          `json:"aspects"`
	Families    []string          `json:"families,omitempty"`
	FamilyNames map[string]string `json:"familyNames,omitempty"`
	Formats     []string          `json:"formats"`
	Lengths     []string          `json:"lengths"`
	LoRAs       []string          `json:"loras"`
	ModelNames  map[string]string `json:"modelNames,omitempty"`
	Models      []string          `json:"models"`
	Projects    []int64           `json:"projects"`
	Sources     []string          `json:"sources"`
}

// Named is a route's card, project, suggestion or discarded result.
type Named struct {
	ID int64 `json:"-" path:"id" label:"card"`
}
