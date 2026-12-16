package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// Style is a Library style that shapes a prompt writer: an Improve Prompt style (kind improve), an
// Animate theme or modifier, or an Edit & Recreate change template.
type Style struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Kind        string `json:"kind"`
	Instruction string `json:"instruction"`
	// Video is an Animate theme's direction in the video models' own terms, for Dream's clips when
	// no chat model can write their motion prompt.
	Video    string   `json:"video,omitempty"`
	Modifier bool     `json:"modifier,omitempty"`
	Actions  []string `json:"actions,omitempty"`
	// Group is the menu a change template sits under; an ungrouped one sits under General.
	Group StyleGroup `json:"group,omitempty"`
	// System marks a built-in style, which can't be edited in place.
	System bool `json:"system,omitempty"`
}

// StyleGroup is a menu change templates are grouped under.
type StyleGroup string

const (
	GroupCleanUp  StyleGroup = "Clean Up"
	GroupLighting StyleGroup = "Lighting & Weather"
	GroupOutfit   StyleGroup = "Outfit & Setting"
	GroupPose     StyleGroup = "Pose & Action"
	GroupReframe  StyleGroup = "Reframe"
	GroupStyle    StyleGroup = "Style"
)

func (g StyleGroup) valid() bool {
	switch g {
	case "", GroupCleanUp, GroupLighting, GroupOutfit, GroupPose, GroupReframe, GroupStyle:
		return true
	}
	return false
}

var ErrStyle = errors.New("Choose a known Library style")

func styleOf(e Entry) (Style, bool) {
	var data struct {
		Kind, Instruction, Video string
		Label                    string
		Modifier                 bool
		Enabled                  *bool
		Actions                  []string
		Group                    StyleGroup
	}
	if json.Unmarshal(e.Data, &data) != nil || data.Instruction == "" || data.Enabled != nil && !*data.Enabled {
		return Style{}, false
	}
	name := e.Name
	if name == "" {
		name = data.Label
	}
	return Style{ID: e.ID, Name: name, Description: e.Description, Kind: data.Kind, Instruction: data.Instruction, Video: data.Video,
		Modifier: data.Modifier, Actions: data.Actions, Group: data.Group}, true
}

// Styles lists the built-in and Library styles of one kind (improve, animate or change) the account
// may use. A Library style saved under a built-in's ID, or the previous app's legacy: copy of one,
// takes the built-in's place.
func Styles(ctx context.Context, db *store.Store, a store.Account, kind string) ([]Style, error) {
	styles := []Style{}
	builtIn := map[string]int{}
	for _, style := range systemStyles {
		if style.Kind == kind {
			style.System = true
			builtIn[style.ID] = len(styles)
			styles = append(styles, style)
		}
	}
	after := ""
	for {
		page, err := entries(ctx, db, 0, "styles", "", after, a, 100)
		if err != nil {
			return nil, err
		}
		for _, e := range page {
			style, ok := styleOf(e)
			if !ok || style.Kind != kind {
				continue
			}
			if i, ok := builtIn[strings.TrimPrefix(style.ID, "legacy:")]; ok {
				styles[i] = style
			} else {
				styles = append(styles, style)
			}
		}
		if len(page) < 100 {
			return styles, nil
		}
		after = page[len(page)-1].ID
	}
}

// FindStyle reads one enabled Library or built-in style of a kind; an uncensored style needs
// Uncensored Models. Without a store (Library disabled) only built-in styles are found.
func FindStyle(ctx context.Context, db *store.Store, a store.Account, kind, id string) (Style, error) {
	var entry Entry
	err := sql.ErrNoRows
	if db != nil {
		entry, err = get(ctx, db, 0, "styles", id)
	}
	if errors.Is(err, sql.ErrNoRows) {
		for _, style := range systemStyles {
			if style.ID == id && style.Kind == kind {
				style.System = true
				return style, nil
			}
		}
		return Style{}, ErrStyle
	}
	if err != nil {
		return Style{}, err
	}
	if entry.Uncensored && !a.Access.Features["uncensoredModels"] {
		return Style{}, store.FeatureError("uncensoredModels")
	}
	style, ok := styleOf(entry)
	if !ok || style.Kind != kind {
		return Style{}, ErrStyle
	}
	return style, nil
}

// Allows reports whether a change template may be used for an action (edit or recreate).
func (s Style) Allows(action string) bool {
	return len(s.Actions) == 0 || slices.Contains(s.Actions, action)
}

// styles lists Improve Prompt styles (kind improve), Animate themes and modifiers (kind animate) or
// change templates (kind change).
func (l library) styles(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind := r.PathValue("kind")
	if kind != "improve" && kind != "animate" && kind != "change" {
		plugin.Problem(w, http.StatusNotFound, "Choose improve, animate or change styles")
		return
	}
	list, err := Styles(r.Context(), l.Store, a, kind)
	if plugin.Respond(w, err, notFound) {
		plugin.JSON(w, http.StatusOK, map[string][]Style{"items": list})
	}
}
