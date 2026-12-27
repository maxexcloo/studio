package httpapi

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/store"
)

type characterID struct {
	ID int64 `json:"-" path:"id" label:"character"`
}

func (a API) characters(ctx context.Context, account store.Account, _ plugin.None) ([]store.Character, error) {
	characters, err := a.DB.Characters(ctx, account.ID)
	return characters, itemError(err)
}

func (a API) deleteCharacter(ctx context.Context, account store.Account, in characterID) (plugin.None, error) {
	err := a.DB.DeleteCharacter(ctx, account.ID, in.ID)
	if err == nil {
		store.CharacterDeleted.Publish(a.Events.Publish, account.ID, store.RemovedID{ID: in.ID})
	}
	return plugin.None{}, itemError(err)
}

type characterFields struct {
	Name        string `json:"name"`
	Appearance  string `json:"appearance"`
	Face        int64  `json:"face,omitempty"`
	Body        int64  `json:"body,omitempty"`
	Scene       int64  `json:"scene,omitempty"`
	Angle       int64  `json:"angle,omitempty"`
	Expressions int64  `json:"expressions,omitempty"`
	Turnaround  int64  `json:"turnaround,omitempty"`
}

type characterForm struct {
	characterID
	characterFields
}

func (a API) createCharacter(ctx context.Context, account store.Account, in characterFields) (store.Character, error) {
	return a.saveCharacter(ctx, account, characterForm{characterFields: in})
}

func (a API) saveCharacter(ctx context.Context, account store.Account, in characterForm) (store.Character, error) {
	in.Name, in.Appearance = strings.TrimSpace(in.Name), strings.TrimSpace(in.Appearance)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 80 || in.Appearance == "" || len(in.Appearance) > 2000 {
		return store.Character{}, plugin.ToolError{Message: "Provide a name and an appearance within 2,000 characters"}
	}
	saved, err := a.DB.SaveCharacter(ctx, account.ID, store.Character{ID: in.ID, Name: in.Name, Appearance: in.Appearance, Face: in.Face, Body: in.Body, Scene: in.Scene,
		Angle: in.Angle, Expressions: in.Expressions, Turnaround: in.Turnaround})
	switch {
	case errors.Is(err, store.ErrCharacterName):
		err = plugin.ConflictError(err.Error())
	case errors.Is(err, store.ErrCharacterPicture):
		err = plugin.InputError(err.Error())
	case err == nil:
		store.CharacterSaved.Publish(a.Events.Publish, account.ID, saved)
	}
	return saved, itemError(err)
}

// characterCards lists the reference pictures a character is given, with the prompts that make them.
func characterCards(context.Context, store.Account, plugin.None) (prompts.CharacterCards, error) {
	return prompts.Cards, nil
}
