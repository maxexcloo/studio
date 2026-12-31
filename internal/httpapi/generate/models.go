package generate

import (
	"cmp"
	"context"
	"net/http"

	"github.com/maxexcloo/studio/internal/generation"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type modelEntry struct {
	ID string `json:"id"`
	// Name is the Library record's name for the model, else its ID read as words.
	Name string `json:"name"`
	// State is the model's place in Radiance's router: cold, loading, resident, closing,
	// failed or parked.
	State        string         `json:"state"`
	Capabilities capability.Set `json:"capabilities"`
	Family       string         `json:"family,omitempty"`
	FamilyName   string         `json:"familyName,omitempty"`
	// Civitai is the model page of a fine-tune, from its card.
	Civitai string `json:"civitai,omitempty"`
	// LoRABases are the base models whose LoRAs it takes, from its card.
	LoRABases []string `json:"loraBases,omitempty"`
	// TwoWays says it runs both alone on both cards and beside text, so its Speed can be chosen.
	TwoWays bool `json:"twoWays,omitempty"`
	// Unreviewed says no administrator has reviewed its Library record, so choosers leave it out.
	Unreviewed bool `json:"unreviewed,omitempty"`
	// Disabled says an administrator turned it off, so choosers leave it out.
	Disabled bool `json:"disabled,omitempty"`
}

// catalogue is the models Studio offers, as an OpenAI list.
type catalogue struct {
	Object string       `json:"object"`
	Data   []modelEntry `json:"data"`
	// Speeds are the models Fast and Quality come to for the account, by kind (image, edit or video)
	// then class, and Defaults what each kind does with no model named (generation.Service.ResolveModel).
	Speeds   map[string]map[string]string     `json:"speeds"`
	Defaults map[string]generation.Resolution `json:"defaults"`
}

func (a API) models(ctx context.Context, account accounts.Account, _ plugin.None) (catalogue, error) {
	// Everything here reads one list, so what is offered and what each class comes to agree.
	choices := a.Generation.Once(ctx, account)
	models, err := choices.Models(ctx, account)
	if err != nil {
		return catalogue{}, plugin.UpstreamError(err)
	}
	unread := plugin.Refuse(http.StatusInternalServerError, "Studio could not read the Library's models")
	offered, err := choices.Offered(ctx, account)
	if err != nil {
		return catalogue{}, unread
	}
	unreviewed, err := a.DB.Models.Unreviewed(ctx, "models")
	if err != nil {
		return catalogue{}, unread
	}
	disabled, err := a.DB.Models.Disabled(ctx, "models")
	if err != nil {
		return catalogue{}, unread
	}
	speeds, err := choices.SpeedModels(ctx, account)
	if err != nil {
		return catalogue{}, unread
	}
	defaults, err := choices.Resolved(ctx, account)
	if err != nil {
		return catalogue{}, unread
	}
	brands := radiance.Brands(models)
	entries := make([]modelEntry, 0, len(offered))
	for _, o := range offered {
		model := o.Model
		var familyName string
		if model.Metadata.FamilyName != "" {
			familyName = cmp.Or(brands[model.Metadata.FamilyName], modelnames.FromID(model.Metadata.FamilyName))
		}
		var loraBases []string
		if !model.NoLoRAs() {
			loraBases = model.Metadata.LoRABaseModels
		}
		entries = append(entries, modelEntry{model.ID, o.Name, model.State, o.Capabilities, model.Metadata.FamilyName, familyName, model.Metadata.Civitai, loraBases, a.Queue.TwoWays(model.ID), unreviewed[model.ID], disabled[model.ID]})
	}
	return catalogue{"list", entries, speeds, defaults}, nil
}

// modelTimes is how long each media model usually takes here, from Studio's own finished jobs.
func (a API) modelTimes(ctx context.Context, account accounts.Account, _ plugin.None) (map[string]float64, error) {
	times, err := a.Generation.ModelTimes(ctx, account)
	if err != nil {
		return nil, plugin.Refuse(http.StatusInternalServerError, "Studio could not read model times")
	}
	return times, nil
}

func (a API) upscaleOptions(ctx context.Context, account accounts.Account, _ plugin.None) (jobrequest.UpscaleOptions, error) {
	options, err := a.Queue.UpscaleOptions(ctx, account)
	return options, core.ItemError(err)
}

type modelQuery struct {
	Model string `json:"-" query:"model"`
}

type libraryVoices struct {
	Voices []string `json:"voices"`
}

// libraryVoices lists the library voices Radiance offers an audio model.
func (a API) libraryVoices(ctx context.Context, account accounts.Account, in modelQuery) (libraryVoices, error) {
	if err := a.DB.Accounts.CheckModel(ctx, account, in.Model); err != nil {
		return libraryVoices{}, core.ItemError(err)
	}
	names, err := a.Radiance.Voices(ctx, in.Model)
	return libraryVoices{names}, plugin.UpstreamError(err)
}
