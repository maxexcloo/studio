package store

import (
	"context"
	"fmt"
	"slices"
	"strings"
)

// Provider is where a kind of media is made: on Radiance or in the cloud.
type Provider string

const (
	ProviderCloud    Provider = "cloud"
	ProviderRadiance Provider = "radiance"
)

// Choices lists every Provider.
func (Provider) Choices() []Provider {
	return []Provider{ProviderCloud, ProviderRadiance}
}

// SpeedFast and SpeedQuality are the classes people choose image and video models by
// (queue.Capabilities.Speed). A default model or an Edit Model may name one in place of a model.
const (
	SpeedFast    = "fast"
	SpeedQuality = "quality"
)

// IsSpeed reports whether a model choice names a class rather than a model.
func IsSpeed(model string) bool { return model == SpeedFast || model == SpeedQuality }

// WorkDefaults are Settings › Models: each kind's default model, the model each class of a kind
// comes to, the starting image count (0 for one) and the starting video length, Dream's too (0 for
// each model's own). Blank models leave the choice to the client; a class's leaves it to Studio.
// The uncensored ones go before the others for accounts with Uncensored Models, which alone see
// them (Account.ShownWork).
type WorkDefaults struct {
	ImageModel                  string `json:"imageModel"`
	ImageModelFast              string `json:"imageModelFast"`
	ImageModelQuality           string `json:"imageModelQuality"`
	VideoModel                  string `json:"videoModel"`
	VideoModelFast              string `json:"videoModelFast"`
	VideoModelQuality           string `json:"videoModelQuality"`
	TextModel                   string `json:"textModel"`
	ImageModelUncensored        string `json:"imageModelUncensored"`
	ImageModelFastUncensored    string `json:"imageModelFastUncensored"`
	ImageModelQualityUncensored string `json:"imageModelQualityUncensored"`
	VideoModelUncensored        string `json:"videoModelUncensored"`
	VideoModelFastUncensored    string `json:"videoModelFastUncensored"`
	VideoModelQualityUncensored string `json:"videoModelQualityUncensored"`
	TextModelUncensored         string `json:"textModelUncensored"`
	ImageCount                  int    `json:"imageCount"`
	VideoSeconds                int    `json:"videoSeconds"`
}

// uncensored are the uncensored models alone, each in its standard one's place.
func (w WorkDefaults) uncensored() WorkDefaults {
	return WorkDefaults{
		ImageModel: w.ImageModelUncensored, ImageModelFast: w.ImageModelFastUncensored, ImageModelQuality: w.ImageModelQualityUncensored,
		VideoModel: w.VideoModelUncensored, VideoModelFast: w.VideoModelFastUncensored, VideoModelQuality: w.VideoModelQualityUncensored,
		TextModel: w.TextModelUncensored,
	}
}

// withUncensored is these defaults with another's uncensored models.
func (w WorkDefaults) withUncensored(from WorkDefaults) WorkDefaults {
	w.ImageModelUncensored, w.ImageModelFastUncensored, w.ImageModelQualityUncensored = from.ImageModelUncensored, from.ImageModelFastUncensored, from.ImageModelQualityUncensored
	w.VideoModelUncensored, w.VideoModelFastUncensored, w.VideoModelQualityUncensored = from.VideoModelUncensored, from.VideoModelFastUncensored, from.VideoModelQualityUncensored
	w.TextModelUncensored = from.TextModelUncensored
	return w
}

// Prefer is these defaults with each uncensored model that runs in its standard one's place. runs is
// asked of a kind (image, video or chat) and what is chosen for it, which may be a class or a preset.
func (w WorkDefaults) Prefer(runs func(kind, model string) bool) WorkDefaults {
	own := w.uncensored()
	for _, slot := range []struct {
		kind, model string
		standard    *string
	}{
		{"image", own.ImageModel, &w.ImageModel}, {"image", own.ImageModelFast, &w.ImageModelFast}, {"image", own.ImageModelQuality, &w.ImageModelQuality},
		{"video", own.VideoModel, &w.VideoModel}, {"video", own.VideoModelFast, &w.VideoModelFast}, {"video", own.VideoModelQuality, &w.VideoModelQuality},
		{"chat", own.TextModel, &w.TextModel},
	} {
		if slot.model != "" && runs(slot.kind, slot.model) {
			*slot.standard = slot.model
		}
	}
	return w
}

// ShownWork is defaults as the account may see and use them: without the uncensored models unless it
// has Uncensored Models.
func (a Account) ShownWork(w WorkDefaults) WorkDefaults {
	if a.Access.Features["uncensoredModels"] {
		return w
	}
	return w.withUncensored(WorkDefaults{})
}

// OfSpeed is the model chosen for a class of a kind, empty where none is.
func (w WorkDefaults) OfSpeed(kind, speed string) string {
	return map[string]string{
		"image" + SpeedFast: w.ImageModelFast, "image" + SpeedQuality: w.ImageModelQuality,
		"video" + SpeedFast: w.VideoModelFast, "video" + SpeedQuality: w.VideoModelQuality,
	}[kind+speed]
}

// SavedWork is Settings › Models as an administrator saved it, with the version a later save names.
type SavedWork struct {
	Work    WorkDefaults `json:"work"`
	Version int64        `json:"version"`
}

// SaveWork saves Settings › Models for an administrator. One without Uncensored Models, who isn't
// shown the uncensored models, can't set them and leaves them as they are.
func (s *Store) SaveWork(ctx context.Context, a Account, work WorkDefaults, version *int64) error {
	if !a.Access.Features["uncensoredModels"] {
		if work.uncensored() != (WorkDefaults{}) {
			return FeatureError("uncensoredModels")
		}
		saved, current, err := s.Work(ctx)
		if err != nil {
			return err
		}
		work = work.withUncensored(saved)
		if version == nil {
			version = &current
		}
	}
	return s.SaveSetting(ctx, a.ID, "work", work, version)
}

// PublishWork tells every account of saved Settings › Models, each as it may see them.
func (s *Store) PublishWork(ctx context.Context, publish func(int64, string, any) error, saved SavedWork) error {
	ids, err := s.AccessRecipients(ctx, 0, "*")
	for _, id := range ids {
		// An account that can't be read has no access, so it is sent none of the uncensored models.
		a, _ := s.EnabledAccount(ctx, id)
		WorkSaved.Publish(publish, id, SavedWork{Work: a.ShownWork(saved.Work), Version: saved.Version})
	}
	return err
}

// MaxImageCount is the most images one run makes; the queue splits it into Radiance's batches.
const MaxImageCount = 100

// MaxVideoSeconds bounds a chosen video length; the model's card says which lengths it makes.
const MaxVideoSeconds = 60

// ErrWorkDefaults explains what Settings › Models accepts.
var ErrWorkDefaults = fmt.Errorf("Choose model IDs, a text model or a preset offered to everyone, an image count of 0 to %d, and a video length of 0 to %d seconds", MaxImageCount, MaxVideoSeconds)

// Work reads Settings › Models and its version.
func (s *Store) Work(ctx context.Context) (WorkDefaults, int64, error) {
	var work WorkDefaults
	version, err := s.Setting(ctx, "work", &work)
	return work, version, err
}

// ImageCount is how many images a request that names no count makes for the account: its
// Settings › Models count, else one.
func (s *Store) ImageCount(ctx context.Context, account int64) (int, error) {
	work, _, err := s.Work(ctx)
	if err != nil {
		return 0, err
	}
	prefs, err := s.Preferences(ctx, account)
	if err != nil {
		return 0, err
	}
	return max(1, work.For(prefs).ImageCount), nil
}

// WorkOverrides are an account's own values for the fields of WorkDefaults that suit one
// account, and the Edit menu's own model; unset, blank or 0 takes Settings › Models.
type WorkOverrides struct {
	EditModel         *string `json:"editModel,omitempty" tool:"Own model ID for image edits, as the Edit menu picks it, or fast or quality; empty suits each image."`
	ImageCount        *int    `json:"imageCount,omitempty" tool:"Own starting image count; 0 takes Studio's."`
	ImageModel        *string `json:"imageModel,omitempty" tool:"Own default image model ID, or fast or quality."`
	ImageModelFast    *string `json:"imageModelFast,omitempty" tool:"Own image model ID that fast comes to."`
	ImageModelQuality *string `json:"imageModelQuality,omitempty" tool:"Own image model ID that quality comes to."`
	TextModel         *string `json:"textModel,omitempty" tool:"Own default text model ID, or a preset's ID from chat_presets, for new chats and prompt writing."`
	VideoModel        *string `json:"videoModel,omitempty" tool:"Own default video model ID, or fast or quality."`
	VideoModelFast    *string `json:"videoModelFast,omitempty" tool:"Own video model ID that fast comes to."`
	VideoModelQuality *string `json:"videoModelQuality,omitempty" tool:"Own video model ID that quality comes to."`
	VideoSeconds      *int    `json:"videoSeconds,omitempty" tool:"Own starting video length in seconds; 0 takes Studio's."`
	// The uncensored ones go before the others, Studio's uncensored ones before the account's standard
	// ones too, and need Uncensored Models.
	ImageModelUncensored        *string `json:"imageModelUncensored,omitempty" tool:"Own uncensored image model ID, or fast or quality, tried before imageModel. This and the other uncensored ones need access to uncensored models; empty takes Studio's uncensored one, which also goes before the standard one."`
	ImageModelFastUncensored    *string `json:"imageModelFastUncensored,omitempty" tool:"Own uncensored image model ID that fast comes to first."`
	ImageModelQualityUncensored *string `json:"imageModelQualityUncensored,omitempty" tool:"Own uncensored image model ID that quality comes to first."`
	TextModelUncensored         *string `json:"textModelUncensored,omitempty" tool:"Own uncensored text model ID, or a preset's ID from chat_presets, tried before textModel."`
	VideoModelUncensored        *string `json:"videoModelUncensored,omitempty" tool:"Own uncensored video model ID, or fast or quality, tried before videoModel."`
	VideoModelFastUncensored    *string `json:"videoModelFastUncensored,omitempty" tool:"Own uncensored video model ID that fast comes to first."`
	VideoModelQualityUncensored *string `json:"videoModelQualityUncensored,omitempty" tool:"Own uncensored video model ID that quality comes to first."`
}

// AccountWork is an account's overrides as an administrator sees them. Uncensored says both may use
// uncensored models, so those can be set too.
type AccountWork struct {
	WorkOverrides
	Uncensored bool `json:"uncensored"`
}

// namesUncensored reports whether an uncensored model is set.
func (o WorkOverrides) namesUncensored() bool {
	return WorkDefaults{}.For(Preferences{WorkOverrides: o}).uncensored() != (WorkDefaults{})
}

// withoutUncensored is the overrides without the uncensored models.
func (o WorkOverrides) withoutUncensored() WorkOverrides {
	o.ImageModelUncensored, o.ImageModelFastUncensored, o.ImageModelQualityUncensored = nil, nil, nil
	o.VideoModelUncensored, o.VideoModelFastUncensored, o.VideoModelQualityUncensored = nil, nil, nil
	o.TextModelUncensored = nil
	return o
}

// For is the defaults an account sees: its own overrides over these.
func (w WorkDefaults) For(p Preferences) WorkDefaults {
	for _, own := range []struct{ mine, studio *string }{
		{p.ImageModel, &w.ImageModel}, {p.ImageModelFast, &w.ImageModelFast}, {p.ImageModelQuality, &w.ImageModelQuality}, {p.TextModel, &w.TextModel},
		{p.VideoModel, &w.VideoModel}, {p.VideoModelFast, &w.VideoModelFast}, {p.VideoModelQuality, &w.VideoModelQuality},
		{p.ImageModelUncensored, &w.ImageModelUncensored}, {p.ImageModelFastUncensored, &w.ImageModelFastUncensored}, {p.ImageModelQualityUncensored, &w.ImageModelQualityUncensored},
		{p.VideoModelUncensored, &w.VideoModelUncensored}, {p.VideoModelFastUncensored, &w.VideoModelFastUncensored}, {p.VideoModelQualityUncensored, &w.VideoModelQualityUncensored},
		{p.TextModelUncensored, &w.TextModelUncensored},
	} {
		if own.mine != nil && *own.mine != "" {
			*own.studio = *own.mine
		}
	}
	for mine, studio := range map[*int]*int{p.ImageCount: &w.ImageCount, p.VideoSeconds: &w.VideoSeconds} {
		if mine != nil && *mine != 0 {
			*studio = *mine
		}
	}
	return w
}

// Valid reports whether the overrides name trimmed model IDs and a known count and length.
func (o WorkOverrides) Valid() bool {
	return validModel(deref(o.EditModel)) && WorkDefaults{}.For(Preferences{WorkOverrides: o}).Valid()
}

func validModel(m string) bool { return len(m) <= 256 && strings.TrimSpace(m) == m }

func deref[T any](p *T) (v T) {
	if p != nil {
		v = *p
	}
	return v
}

// Shared reports whether the defaults suit every account, as Studio's own must: none names an
// account's own preset.
func (w WorkDefaults) Shared() bool {
	return !IsOwnPreset(w.TextModel) && !IsOwnPreset(w.TextModelUncensored)
}

// Valid reports whether the defaults name trimmed model IDs, each class's a model rather than a class, a count of 0 to MaxImageCount and a length of 0 to MaxVideoSeconds.
func (w WorkDefaults) Valid() bool {
	return w.valid() && w.uncensored().valid()
}

func (w WorkDefaults) valid() bool {
	classes := []string{w.ImageModelFast, w.ImageModelQuality, w.VideoModelFast, w.VideoModelQuality}
	models := append([]string{w.ImageModel, w.VideoModel, w.TextModel}, classes...)
	return !slices.ContainsFunc(classes, IsSpeed) && !slices.ContainsFunc(models, func(m string) bool { return !validModel(m) }) &&
		w.ImageCount >= 0 && w.ImageCount <= MaxImageCount && w.VideoSeconds >= 0 && w.VideoSeconds <= MaxVideoSeconds
}
