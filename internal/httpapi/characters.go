package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) characters(w http.ResponseWriter, r *http.Request, session auth.Session) {
	ctx, owner := r.Context(), session.Account.ID
	var id int64
	if raw := r.PathValue("id"); raw != "" {
		var err error
		if id, err = positive(raw); err != nil {
			plugin.Problem(w, http.StatusBadRequest, "Invalid character ID")
			return
		}
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		characters, err := a.DB.Characters(ctx, owner)
		if lookup(w, err) {
			plugin.JSON(w, http.StatusOK, characters)
		}
	case http.MethodDelete:
		if lookup(w, a.DB.DeleteCharacter(ctx, owner, id)) {
			a.Events.Publish(owner, "character.deleted", map[string]int64{"id": id})
			w.WriteHeader(http.StatusNoContent)
		}
	default:
		var form struct {
			Name        string `json:"name"`
			Appearance  string `json:"appearance"`
			Face        int64  `json:"face,omitempty"`
			Body        int64  `json:"body,omitempty"`
			Scene       int64  `json:"scene,omitempty"`
			Angle       int64  `json:"angle,omitempty"`
			Expressions int64  `json:"expressions,omitempty"`
		}
		if !plugin.Decode(w, r, &form) {
			return
		}
		form.Name, form.Appearance = strings.TrimSpace(form.Name), strings.TrimSpace(form.Appearance)
		if form.Name == "" || utf8.RuneCountInString(form.Name) > 80 || form.Appearance == "" || len(form.Appearance) > 2000 {
			plugin.Problem(w, http.StatusBadRequest, "Provide a name and an appearance within 2,000 characters")
			return
		}
		saved, err := a.DB.SaveCharacter(ctx, owner, store.Character{ID: id, Name: form.Name, Appearance: form.Appearance, Face: form.Face, Body: form.Body, Scene: form.Scene,
			Angle: form.Angle, Expressions: form.Expressions})
		switch {
		case errors.Is(err, store.ErrCharacterName):
			err = plugin.ConflictError(err.Error())
		case errors.Is(err, store.ErrCharacterPicture):
			err = plugin.InputError(err.Error())
		}
		if lookup(w, err) {
			a.Events.Publish(owner, "character.saved", saved)
			plugin.JSON(w, http.StatusOK, saved)
		}
	}
}

// characterCards lists the reference pictures a character is given, with the prompts that make them.
func (a API) characterCards(w http.ResponseWriter, _ *http.Request, _ auth.Session) {
	plugin.JSON(w, http.StatusOK, prompts.Cards)
}
