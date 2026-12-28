package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin"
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
	// Group is the submenu an Animate or change template sits under; an ungrouped one is a row of its own.
	Group TemplateGroup `json:"group,omitempty"`
	// Unreviewed says no administrator has reviewed it, so choosers leave it out.
	Unreviewed bool `json:"unreviewed,omitempty"`
}

// Decides are the parts of a clip an Animate template or modifier settles, and whether it asks for
// people to speak: a Camera template only the move and any other what happens, with a camera or
// speech only where it names one.
func (t Template) Decides() (parts motion.Parts, talk bool) {
	if t.Instruction == "" {
		return motion.Parts{}, false
	}
	named := motion.Named(t.Instruction)
	switch {
	case t.Modifier:
		return motion.Parts{Camera: named.Camera, Speech: named.Speech}, false
	case t.Group == GroupCamera:
		return motion.Parts{Camera: true}, false
	case t.Group == GroupActing:
		return motion.Parts{Events: true, Speech: true}, !strings.Contains(t.Instruction, "Nobody speaks")
	}
	return motion.Parts{Events: true}, false
}

// TemplateGroup is a submenu Animate and change templates are grouped under.
type TemplateGroup string

const (
	GroupActing   TemplateGroup = "Acting"
	GroupAction   TemplateGroup = "Action"
	GroupCamera   TemplateGroup = "Camera"
	GroupCleanUp  TemplateGroup = "Clean Up"
	GroupEveryday TemplateGroup = "Everyday"
	GroupFilm     TemplateGroup = "Film"
	GroupLighting TemplateGroup = "Lighting & Weather"
	GroupOutfit   TemplateGroup = "Outfit & Setting"
	GroupPose     TemplateGroup = "Pose & Action"
	GroupReframe  TemplateGroup = "Reframe"
	GroupStyle    TemplateGroup = "Style"
	GroupSurprise TemplateGroup = "Surprise"
)

// Choices lists every TemplateGroup.
func (TemplateGroup) Choices() []TemplateGroup {
	return []TemplateGroup{GroupActing, GroupAction, GroupCamera, GroupCleanUp, GroupEveryday, GroupFilm, GroupLighting, GroupOutfit, GroupPose, GroupReframe, GroupStyle, GroupSurprise}
}

func (g TemplateGroup) valid() bool { return g == "" || slices.Contains(g.Choices(), g) }

var ErrTemplate = errors.New("Choose a known Library style")

func templateOf(e Entry) (Template, bool) {
	var data struct {
		Kind, Instruction, Video string
		Label                    string
		Modifier                 bool
		Enabled                  *bool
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
	return Template{ID: e.ID, Name: name, Description: e.Description, Kind: data.Kind, Instruction: data.Instruction, Video: data.Video,
		Modifier: data.Modifier, Actions: data.Actions, Group: data.Group, Unreviewed: e.Version > 0 && e.Reviewed == nil}, true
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
