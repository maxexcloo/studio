package choosing

import (
	"context"

	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Offer is which text models an account may write with, as Text asks of it.
type Offer struct {
	// Cloud reports whether the account may run a cloud model, and Preset whether it may write as a preset with
	// its model, or its fallback, there.
	Cloud, Preset func(id string) bool
	// Served reports whether Radiance serves the account a model.
	Served func(model string) (bool, error)
	// Ready lists Radiance's models Studio may pick itself.
	Ready func() ([]radiance.Model, error)
}

// Text is the text model an account's default comes to: the model or preset chosen, or with none, or one that
// can't run, a cloud Text model of Studio's, else the assistant's local pick, else the first Radiance has. It is
// empty where there is none.
func (a *Assistant) Text(ctx context.Context, account accounts.Account, chosen string, o Offer) (string, error) {
	switch {
	case chosen == "":
	case settings.IsPreset(chosen):
		if o.Preset(chosen) {
			return chosen, nil
		}
	case modelnames.IsCloud(chosen):
		if o.Cloud(chosen) {
			return chosen, nil
		}
	default:
		served, err := o.Served(chosen)
		if err != nil {
			return "", err
		}
		if served {
			return chosen, nil
		}
	}
	models, err := o.Ready()
	if err != nil {
		return "", err
	}
	ctx = WithAccount(ctx, account)
	set, usual := a.Default(ctx)
	if modelnames.IsCloud(usual) && !a.CloudOut(ctx) && o.Cloud(usual) {
		return set, nil
	}
	if model, ok := a.Local(ctx, models, "", true); ok {
		return a.Named(ctx, model), nil
	}
	if len(models) > 0 {
		return models[0].ID, nil
	}
	return "", nil
}
