package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// Style is a Library style that shapes a prompt writer: an Animate theme or modifier, or an
// Edit & Recreate change template.
type Style struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Kind        string   `json:"kind"`
	Instruction string   `json:"instruction"`
	Modifier    bool     `json:"modifier,omitempty"`
	Actions     []string `json:"actions,omitempty"`
}

var ErrStyle = errors.New("choose a known Library style")

func styleOf(e Entry) (Style, bool) {
	var data struct {
		Kind, Instruction string
		Label             string
		Modifier          bool
		Enabled           *bool
		Actions           []string
	}
	if json.Unmarshal(e.Data, &data) != nil || data.Instruction == "" || data.Enabled != nil && !*data.Enabled {
		return Style{}, false
	}
	name := e.Name
	if name == "" {
		name = data.Label
	}
	return Style{ID: e.ID, Name: name, Description: e.Description, Kind: data.Kind, Instruction: data.Instruction,
		Modifier: data.Modifier, Actions: data.Actions}, true
}

// Styles lists the enabled styles of one kind (animate or change) the account may use.
func Styles(ctx context.Context, db *store.Store, a store.Account, kind string) ([]Style, error) {
	styles := []Style{}
	after := ""
	for {
		page, err := entries(ctx, db, 0, "styles", "", after, a, 100)
		if err != nil {
			return nil, err
		}
		for _, e := range page {
			if style, ok := styleOf(e); ok && style.Kind == kind {
				styles = append(styles, style)
			}
		}
		if len(page) < 100 {
			return styles, nil
		}
		after = page[len(page)-1].ID
	}
}

// FindStyle reads one enabled style of a kind; an uncensored style needs Uncensored Models.
func FindStyle(ctx context.Context, db *store.Store, a store.Account, kind, id string) (Style, error) {
	e, err := get(ctx, db, 0, "styles", id)
	if errors.Is(err, sql.ErrNoRows) {
		return Style{}, ErrStyle
	}
	if err != nil {
		return Style{}, err
	}
	if e.Uncensored && !a.Access.Features["uncensoredModels"] {
		return Style{}, store.ErrForbidden
	}
	style, ok := styleOf(e)
	if !ok || style.Kind != kind {
		return Style{}, ErrStyle
	}
	return style, nil
}

// Allows reports whether a change template may be used for an action (edit or recreate).
func (s Style) Allows(action string) bool {
	return len(s.Actions) == 0 || slices.Contains(s.Actions, action)
}

// styles lists Animate themes and modifiers (kind animate) or change templates (kind change).
func (l library) styles(w http.ResponseWriter, r *http.Request, a store.Account) {
	kind := r.PathValue("kind")
	if kind != "animate" && kind != "change" {
		plugin.Problem(w, http.StatusNotFound, "Choose animate or change styles")
		return
	}
	list, err := Styles(r.Context(), l.Store, a, kind)
	if respond(w, err) {
		plugin.JSON(w, http.StatusOK, map[string][]Style{"items": list})
	}
}
