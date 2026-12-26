package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"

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
	// Uncensored means it is offered only to accounts with Uncensored Models.
	Uncensored bool `json:"uncensored,omitempty"`
	// Unreviewed says no administrator has reviewed it, so choosers leave it out.
	Unreviewed bool `json:"unreviewed,omitempty"`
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

func (g TemplateGroup) valid() bool {
	switch g {
	case "", GroupActing, GroupAction, GroupCamera, GroupCleanUp, GroupEveryday, GroupFilm, GroupLighting,
		GroupOutfit, GroupPose, GroupReframe, GroupStyle, GroupSurprise:
		return true
	}
	return false
}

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
		Modifier: data.Modifier, Actions: data.Actions, Group: data.Group, Uncensored: e.Uncensored, Unreviewed: e.Version > 0 && e.Reviewed == nil}, true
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
				if style.Uncensored && !a.Access.Features["uncensoredModels"] {
					return Template{}, store.FeatureError("uncensoredModels")
				}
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

// templates lists Improve Prompt templates (kind improve), Animate templates and modifiers (kind
// animate) or change templates (kind change).
func (l library) templates(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind := r.PathValue("kind")
	if kind != "improve" && kind != "animate" && kind != "change" {
		plugin.Problem(w, http.StatusNotFound, "Choose improve, animate or change styles")
		return
	}
	list, err := Templates(r.Context(), l.Store, a, kind)
	if plugin.Respond(w, err, notFound) {
		plugin.JSON(w, http.StatusOK, map[string][]Template{"items": list})
	}
}
