package httpapi

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type characterID struct {
	ID int64 `json:"-" path:"id" label:"character"`
}

func (a API) characters(ctx context.Context, account accounts.Account, _ plugin.None) ([]characters.Character, error) {
	characters, err := a.DB.Characters.All(ctx, account.ID)
	return characters, core.ItemError(err)
}

func (a API) deleteCharacter(ctx context.Context, account accounts.Account, in characterID) (plugin.None, error) {
	err := a.DB.Characters.DeleteCharacter(ctx, account.ID, in.ID)
	if err == nil {
		characters.CharacterDeleted.Publish(a.Events.Publish, account.ID, events.RemovedID{ID: in.ID})
	}
	return plugin.None{}, core.ItemError(err)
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

func (a API) createCharacter(ctx context.Context, account accounts.Account, in characterFields) (characters.Character, error) {
	return a.saveCharacter(ctx, account, characterForm{characterFields: in})
}

func (a API) saveCharacter(ctx context.Context, account accounts.Account, in characterForm) (characters.Character, error) {
	in.Name, in.Appearance = strings.TrimSpace(in.Name), strings.TrimSpace(in.Appearance)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 80 || in.Appearance == "" || len(in.Appearance) > 2000 {
		return characters.Character{}, plugin.ToolError{Message: "Provide a name and an appearance within 2,000 characters"}
	}
	saved, err := a.DB.Characters.SaveCharacter(ctx, account.ID, characters.Character{ID: in.ID, Name: in.Name, Appearance: in.Appearance, Face: in.Face, Body: in.Body, Scene: in.Scene,
		Angle: in.Angle, Expressions: in.Expressions, Turnaround: in.Turnaround})
	switch {
	case errors.Is(err, characters.ErrCharacterName):
		err = plugin.ConflictError(err.Error())
	case errors.Is(err, characters.ErrCharacterPicture):
		err = plugin.InputError(err.Error())
	case err == nil:
		characters.CharacterSaved.Publish(a.Events.Publish, account.ID, saved)
	}
	return saved, core.ItemError(err)
}

// pictureForm asks for one of a character's reference pictures, saved or not: its role, the picture
// they started from, and the run that gathers the character's pictures into one set.
type pictureForm struct {
	// ID is the character's once saved.
	ID int64 `json:"id,omitempty"`
	characterFields
	Role     string              `json:"role"`
	Source   int64               `json:"source,omitempty"`
	Model    string              `json:"model"`
	Provider provenance.Provider `json:"provider,omitempty"`
	Run      string              `json:"run,omitempty"`
}

func (a API) createCharacterPicture(ctx context.Context, account accounts.Account, in pictureForm) (jobs.Job, error) {
	models, err := a.Radiance.Catalogue(ctx, a.DB.Models, account)
	if err != nil {
		return jobs.Job{}, plugin.UpstreamError(err)
	}
	caps, ok, err := modelrecords.Generation(ctx, a.DB, a.Plugins["cloud"].Cloud, models, in.Model)
	if err != nil {
		return jobs.Job{}, core.ItemError(err)
	}
	character := characters.Character{ID: in.ID, Appearance: in.Appearance, Face: in.Face, Body: in.Body}
	job, known := jobrequest.CharacterPicture(character, in.Role, in.Source, in.Provider, in.Model, caps)
	if !ok || !known || caps.Kind != "image" || len(in.Run) > 64 || len(in.Name) > items.MaxTitle ||
		!slices.Contains([]provenance.Provider{"", provenance.ProviderRadiance, provenance.ProviderCloud}, in.Provider) {
		return jobs.Job{}, plugin.ToolError{Message: "Choose one of a character's pictures and an image model"}
	}
	if job.Run = in.Run; job.Run != "" {
		job.SetTitle = cmp.Or(strings.TrimSpace(in.Name), "New Character")
	}
	job, err = a.Queue.Admit(ctx, account, job)
	return job, core.ItemError(err)
}
