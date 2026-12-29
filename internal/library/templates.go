package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// Template is a Library template that shapes a prompt writer: an Improve Prompt template (kind improve), an
// Animate template or modifier, or an Edit & Recreate change template.
type Template struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Kind        string `json:"kind"`
	Instruction string `json:"instruction"`
	// Video is an Animate theme's direction in the video models' own terms, for Dream's clips when
	// no chat model can write their motion prompt.
	Video string `json:"video,omitempty"`
	// Modifier is an Animate modifier or an Improve Prompt add-on, applied on top of the theme or
	// level chosen.
	Modifier bool     `json:"modifier,omitempty"`
	Actions  []string `json:"actions,omitempty"`
	// Group is the folder an Animate or change template sits under in its menus. Uncensored ones sit
	// under Uncensored instead, whatever their group, and only they, modifiers and the built-ins that
	// lead their menus above its folders (topLevel) may have none.
	Group      TemplateGroup `json:"group,omitempty"`
	Uncensored bool          `json:"uncensored,omitempty"`
	// Dynamic makes the instruction a direction the writer adapts to each picture, not a script.
	Dynamic bool `json:"dynamic,omitempty"`
	// Pick is a built-in that has the writer choose among its folder's dynamic templates.
	Pick bool `json:"pick,omitempty"`
	// Needs is what a built-in modifier takes of a video model, and Opposes the modifier it can't
	// join.
	Needs   Need   `json:"needs,omitempty"`
	Opposes string `json:"opposes,omitempty"`
	// aspect is the shape a built-in made for one screen asks for on Recreate, and speech what a
	// built-in settles of who talks.
	aspect string
	speech speech
	// open is a built-in whose writer finds the idea in the picture itself, so nothing is drawn for
	// it, and fresh one that also keeps apart from the account's latest work.
	open, fresh bool
	// Unreviewed says no administrator has reviewed it, so choosers leave it out.
	Unreviewed bool `json:"unreviewed,omitempty"`
}

// Open reports whether the template's writer finds its idea in the picture itself, with nothing drawn.
func (t Template) Open() bool { return t.open }

// Fresh reports whether the template's idea keeps apart from the account's latest work.
func (t Template) Fresh() bool { return t.fresh }

// Need is what a modifier takes of a video model.
type Need string

const (
	NeedCuts  Need = "cuts"
	NeedSound Need = "sound"
)

// Choices lists every Need.
func (Need) Choices() []Need { return []Need{NeedCuts, NeedSound} }

// Suits reports whether a video model has what a modifier needs.
func (t Template) Suits(c queue.Capabilities) bool {
	return (t.Needs != NeedCuts || c.Cuts) && (t.Needs != NeedSound || c.Audio)
}

// speech is what a template settles of who talks: people do, nobody does, or as its words ask.
type speech int

const (
	speechOpen speech = iota
	speechTalk
	speechSilent
	speechAsked
)

// Decides are the parts of a clip an Animate template or modifier settles, and whether it asks for
// people to speak: a Camera template only the move and any other what happens. A built-in states
// its speech; a person's own template is read for it.
func (t Template) Decides() (parts motion.Parts, talk bool) {
	if t.Instruction == "" {
		return motion.Parts{}, false
	}
	named := motion.Named(t.Instruction)
	switch {
	case t.Modifier:
		parts.Camera = named.Camera
	case t.open:
		parts.Events, parts.Camera, parts.Mood = true, true, true
	case t.Group == GroupCamera:
		parts.Camera = true
	default:
		parts.Events = true
	}
	says := t.speech
	if says == speechOpen && (t.Modifier || t.Group == GroupPeople) && !t.builtIn() {
		switch {
		case named.Silent:
			says = speechSilent
		case t.Group == GroupPeople:
			says = speechTalk
		case named.Speech:
			says = speechAsked
		}
	}
	parts.Speech, parts.Silent = says != speechOpen, says == speechSilent
	return parts, says == speechTalk
}

// topLevel reports whether an ID is a built-in's that lists above its menu's folders.
func topLevel(id string) bool {
	return slices.ContainsFunc(systemTemplates, func(s Template) bool {
		return s.ID == id && s.Group == "" && !s.Modifier && folders[s.Kind] != nil
	})
}

func (t Template) builtIn() bool {
	return slices.ContainsFunc(systemTemplates, func(s Template) bool { return s.ID == t.ID })
}

// TemplateGroup is a folder Animate and change templates sit under.
type TemplateGroup string

const (
	GroupAction TemplateGroup = "Action & Story"
	GroupCamera TemplateGroup = "Camera"
	GroupFix    TemplateGroup = "Fix"
	GroupOutfit TemplateGroup = "Outfit & Pose"
	GroupPeople TemplateGroup = "People"
	GroupScene  TemplateGroup = "Scene"
	GroupSocial TemplateGroup = "Social & Creative"
	GroupStyle  TemplateGroup = "Style"
)

// Choices lists every TemplateGroup.
func (TemplateGroup) Choices() []TemplateGroup {
	return []TemplateGroup{GroupAction, GroupCamera, GroupFix, GroupOutfit, GroupPeople, GroupScene, GroupSocial, GroupStyle}
}

// folders are the groups a kind of template may sit under.
var folders = map[string][]TemplateGroup{
	"animate": {GroupAction, GroupCamera, GroupPeople, GroupSocial},
	"change":  {GroupFix, GroupOutfit, GroupScene, GroupSocial, GroupStyle},
}

var errFolder error = plugin.InputError("Choose a folder for this template")

// Shape is the size or aspect a template made for one screen asks an image model for on Recreate,
// and what to tell its writer of it, both empty for any other. The writer otherwise words the
// picture it is shown.
func (t Template) Shape(c queue.Capabilities, provider store.Provider) (s store.Settings, words string) {
	ratio, ok := queue.Ratio(t.aspect)
	switch {
	case !ok || c.Kind != "image":
		return s, ""
	case provider == store.ProviderCloud:
		s.Aspect = t.aspect
	default:
		s.Size = c.Fit(ratio, c.Area())
	}
	way := "square"
	switch {
	case ratio < 1:
		way = "vertical"
	case ratio > 1:
		way = "horizontal"
	}
	return s, "The result is a " + way + " " + t.aspect + " picture, whatever shape the current picture or prompt has. Compose for that shape and never call it another."
}

// adapted turns a dynamic template's instruction into a direction the writer finds its own way to
// carry out.
const adapted = " This is a direction, not a script. Look at the picture and think of three different ways to do it with the people, objects and place you see, and write only the one that suits it best. Keep the others out of the reply."

// keptSubject leads a change template's direction. Most speak of a face, a hand or an outfit, which
// writers add a person for unless told first that the picture's own subject stays; said after the
// direction, or in the system message, it loses to the template's own words. Fixed templates speak of
// them too. Some ask for passers-by, so those may come in.
const keptSubject = "First see who or what the picture shows: that stays its subject, and nobody else comes in except people the direction puts around it. With no person or animal in it, the main thing or place is the subject, so skip what is said of faces, hands and poses. The direction: "

// pickedFrom is how many approaches Pick for Me's writer chooses among: few enough that it doesn't
// settle on one favourite for every picture, enough that one suits.
const pickedFrom = 4

// Direction is what a template tells its writer: a fixed one its instruction as written, a dynamic
// one a direction to adapt (an open one says itself how to), and Pick for Me a few approaches, drawn by rng in random order, of those
// in its folder that action (edit, recreate, or neither) may use. A change template's is led by
// keptSubject.
func (t Template) Direction(ctx context.Context, db *store.Store, a store.Account, action string, rng *rand.Rand) (string, error) {
	text := t.Instruction
	if t.Pick {
		list, err := Templates(ctx, db, a, t.Kind)
		if err != nil {
			return "", err
		}
		list = slices.DeleteFunc(list, func(other Template) bool {
			return other.Group != t.Group || !other.Dynamic || other.Pick || other.Modifier || other.Uncensored || other.Unreviewed || action != "" && !other.Allows(action)
		})
		for _, i := range rng.Perm(len(list))[:min(pickedFrom, len(list))] {
			text += "\n- " + list[i].Name + ": " + list[i].Instruction
		}
		text += "\nStart the summary with the chosen approach's name and a colon.\n"
	}
	if t.Kind == "change" {
		text = keptSubject + text
	}
	if t.Dynamic && !t.open {
		text += adapted
	}
	return text, nil
}

var ErrTemplate = errors.New("Choose a known Library style")

func templateOf(e Entry) (Template, bool) {
	var data struct {
		Kind, Instruction, Video string
		Label                    string
		Modifier                 bool
		Enabled                  *bool
		Dynamic                  bool
		Actions                  []string
		Group                    TemplateGroup
	}
	if json.Unmarshal(e.Data, &data) != nil || data.Instruction == "" || data.Enabled != nil && !*data.Enabled {
		return Template{}, false
	}
	name := e.Name
	if name == "" {
		name = data.Label
	}
	t := Template{ID: e.ID, Name: name, Description: e.Description, Kind: data.Kind, Instruction: data.Instruction, Video: data.Video,
		Modifier: data.Modifier, Dynamic: data.Dynamic, Actions: data.Actions, Group: data.Group, Uncensored: e.Uncensored, Unreviewed: e.Version > 0 && e.Reviewed == nil}
	// What a built-in is made for stays with it however its wording is edited.
	if i := slices.IndexFunc(systemTemplates, func(s Template) bool { return s.ID == e.ID }); i >= 0 {
		s := systemTemplates[i]
		t.Pick, t.Needs, t.Opposes, t.aspect, t.speech, t.open, t.fresh = s.Pick, s.Needs, s.Opposes, s.aspect, s.speech, s.open, s.fresh
	}
	return t, true
}

// Templates lists the enabled Library templates of one kind (improve, animate or change) the account
// may use; the built-ins are Library records too.
func Templates(ctx context.Context, db *store.Store, a store.Account, kind string) ([]Template, error) {
	styles := []Template{}
	after := ""
	for {
		page, err := entries(ctx, db, 0, "styles", "", after, a, 100)
		if err != nil {
			return nil, err
		}
		for _, e := range page {
			if style, ok := templateOf(e); ok && style.Kind == kind {
				styles = append(styles, style)
			}
		}
		if len(page) < 100 {
			break
		}
		after = page[len(page)-1].ID
	}
	// Built-ins keep their seeded order; the Library's own follow A–Z by ID.
	seeded := func(id string) int {
		if i := slices.IndexFunc(systemTemplates, func(t Template) bool { return t.ID == id }); i >= 0 {
			return i
		}
		return len(systemTemplates)
	}
	slices.SortStableFunc(styles, func(a, b Template) int { return cmp.Compare(seeded(a.ID), seeded(b.ID)) })
	return styles, nil
}

// FindTemplate reads one enabled Library template of a kind; an uncensored template needs Uncensored
// Models. Without a store (Library disabled) the built-in templates stand in.
func FindTemplate(ctx context.Context, db *store.Store, a store.Account, kind, id string) (Template, error) {
	if db == nil {
		for _, style := range systemTemplates {
			if style.ID == id && style.Kind == kind {
				return style, nil
			}
		}
		return Template{}, ErrTemplate
	}
	entry, err := get(ctx, db, 0, "styles", id)
	if errors.Is(err, sql.ErrNoRows) {
		return Template{}, ErrTemplate
	}
	if err != nil {
		return Template{}, err
	}
	if entry.Uncensored && !a.Access.Features["uncensoredModels"] {
		return Template{}, store.FeatureError("uncensoredModels")
	}
	style, ok := templateOf(entry)
	if !ok || style.Kind != kind {
		return Template{}, ErrTemplate
	}
	return style, nil
}

// Allows reports whether a change template may be used for an action (edit or recreate).
func (s Template) Allows(action string) bool {
	return len(s.Actions) == 0 || slices.Contains(s.Actions, action)
}

type templateList struct {
	Items []Template `json:"items"`
}

// templates lists Improve Prompt templates (kind improve), Animate templates and modifiers (kind
// animate) or change templates (kind change).
func (l library) templates(ctx context.Context, a store.Account, in collection) (templateList, error) {
	if in.Kind != "improve" && in.Kind != "animate" && in.Kind != "change" {
		return templateList{}, plugin.Refuse(http.StatusNotFound, "Choose improve, animate or change styles")
	}
	list, err := Templates(ctx, l.Store, a, in.Kind)
	return templateList{list}, err
}
