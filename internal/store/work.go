package store

import (
	"context"
	"fmt"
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
// (queue.Capabilities.Speed). An account's image, edit or video model may name one in place of a model.
const (
	SpeedFast    = "fast"
	SpeedQuality = "quality"
)

// IsSpeed reports whether a model choice names a class rather than a model.
func IsSpeed(model string) bool { return model == SpeedFast || model == SpeedQuality }

// Models are Studio's model for each role, Administration › Models: config.Models as it stands now.
// Its fields match config.Models's, so one converts to the other.
type Models struct {
	ImageFast, ImageQuality, VideoFast, VideoQuality string
	Text, BackgroundText                             string
	Vision, Embedding, Mask                          string
}

// SetModels sets Studio's models as it starts and as an administrator changes them.
func (s *Store) SetModels(m Models) { s.models.Store(&m) }

// Models are Studio's models now; ok is false where nothing has set them.
func (s *Store) Models() (m Models, ok bool) {
	if set := s.models.Load(); set != nil {
		return *set, true
	}
	return m, false
}

// RenameModels has the models named take their new names, as their saved settings did.
func (s *Store) RenameModels(names map[string]string) {
	m, ok := s.Models()
	if !ok {
		return
	}
	for _, model := range []*string{&m.ImageFast, &m.ImageQuality, &m.VideoFast, &m.VideoQuality, &m.Text, &m.BackgroundText, &m.Vision, &m.Embedding, &m.Mask} {
		if name := names[*model]; name != "" {
			*model = name
		}
	}
	s.SetModels(m)
}

// WorkDefaults are what new work starts with: Studio's models, which Administration › Models holds
// (Models), and its starting image count (0 for one) and video length, Dream's too (0 for each
// model's own), which Administration › Generation does. An account's own go over them (For). A blank
// image or video model is Fast's, and a blank class's leaves the choice to Studio.
type WorkDefaults struct {
	ImageModel        string `json:"-"`
	ImageModelFast    string `json:"imageModelFast"`
	ImageModelQuality string `json:"imageModelQuality"`
	VideoModel        string `json:"-"`
	VideoModelFast    string `json:"videoModelFast"`
	VideoModelQuality string `json:"videoModelQuality"`
	TextModel         string `json:"textModel"`
	ImageCount        int    `json:"imageCount"`
	VideoSeconds      int    `json:"videoSeconds"`
}

// Prefer is these defaults with each model's uncensored version (UncensoredVersions) in its place
// where that one runs. runs is asked of a kind (image, video or chat) and the version.
func (w WorkDefaults) Prefer(versions map[string]string, runs func(kind, model string) bool) WorkDefaults {
	for _, slot := range []struct {
		kind  string
		model *string
	}{
		{"image", &w.ImageModel}, {"image", &w.ImageModelFast}, {"image", &w.ImageModelQuality},
		{"video", &w.VideoModel}, {"video", &w.VideoModelFast}, {"video", &w.VideoModelQuality},
		{"chat", &w.TextModel},
	} {
		if version := versions[*slot.model]; version != "" && runs(slot.kind, version) {
			*slot.model = version
		}
	}
	return w
}

// OfSpeed is the model chosen for a class of a kind, empty where none is.
func (w WorkDefaults) OfSpeed(kind, speed string) string {
	return map[string]string{
		"image" + SpeedFast: w.ImageModelFast, "image" + SpeedQuality: w.ImageModelQuality,
		"video" + SpeedFast: w.VideoModelFast, "video" + SpeedQuality: w.VideoModelQuality,
	}[kind+speed]
}

// SavedWork is what new work starts with as saved, with the version a later save names.
type SavedWork struct {
	Work    WorkDefaults `json:"work"`
	Version int64        `json:"version"`
}

// ShownWork is defaults as the account may see them: without the models it may not use.
func (s *Store) ShownWork(ctx context.Context, a Account, w WorkDefaults) (WorkDefaults, error) {
	if a.Access.Features["uncensoredModels"] {
		return w, nil
	}
	restricted, err := s.RestrictedModels(ctx)
	if err != nil {
		return WorkDefaults{}, err
	}
	for _, model := range []*string{&w.ImageModelFast, &w.ImageModelQuality, &w.VideoModelFast, &w.VideoModelQuality, &w.TextModel} {
		if restricted.Has(*model) {
			*model = ""
		}
	}
	return w, nil
}

// savedWork is what the "work" setting holds: the defaults that aren't models.
type savedWork struct {
	ImageCount   int `json:"imageCount"`
	VideoSeconds int `json:"videoSeconds"`
}

// SaveWork saves the starting image count and video length for an administrator. The models are
// Administration › Models' settings.
func (s *Store) SaveWork(ctx context.Context, a Account, work WorkDefaults, version *int64) error {
	return s.SaveSetting(ctx, a.ID, "work", savedWork{work.ImageCount, work.VideoSeconds}, version)
}

// PublishWork tells every account of changed defaults, each as it may see them.
func (s *Store) PublishWork(ctx context.Context, publish func(int64, string, any) error, saved SavedWork) error {
	ids, err := s.AccessRecipients(ctx, 0, "*")
	for _, id := range ids {
		// An account that can't be read has no access, so it is sent none of the uncensored models.
		a, _ := s.EnabledAccount(ctx, id)
		work, werr := s.ShownWork(ctx, a, saved.Work)
		if werr != nil {
			return werr
		}
		WorkSaved.Publish(publish, id, SavedWork{Work: work, Version: saved.Version})
	}
	return err
}

// MaxImageCount is the most images one run makes; the queue splits it into Radiance's batches.
const MaxImageCount = 100

// MaxVideoSeconds bounds a chosen video length; the model's card says which lengths it makes.
const MaxVideoSeconds = 60

// ErrWorkDefaults explains what the starting count and length accept.
var ErrWorkDefaults = fmt.Errorf("Choose an image count of 0 to %d and a video length of 0 to %d seconds", MaxImageCount, MaxVideoSeconds)

// Work reads what new work starts with, and the version of what "work" saves of it.
func (s *Store) Work(ctx context.Context) (WorkDefaults, int64, error) {
	var saved savedWork
	version, err := s.Setting(ctx, "work", &saved)
	models, _ := s.Models()
	return WorkDefaults{
		ImageModelFast: models.ImageFast, ImageModelQuality: models.ImageQuality,
		VideoModelFast: models.VideoFast, VideoModelQuality: models.VideoQuality,
		TextModel: models.Text, ImageCount: saved.ImageCount, VideoSeconds: saved.VideoSeconds,
	}, version, err
}

// ImageCount is how many images a request that names no count makes for the account: its
// own count, else Studio's, else one.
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

// WorkOverrides are an account's own Settings › Models: the models a person picks, over Studio's
// roles, and the count and length new work starts with. Unset, blank or 0 takes Studio's.
type WorkOverrides struct {
	EditModel  *string `json:"editModel,omitempty" tool:"Own model ID for image edits, as the Edit menu picks it, or fast or quality; empty suits each image."`
	ImageCount *int    `json:"imageCount,omitempty" tool:"Own starting image count; 0 takes Studio's."`
	ImageModel *string `json:"imageModel,omitempty" tool:"Own default image model ID, or fast or quality; empty is fast."`
	// PreferUncensored has each default run on its model's Uncensored Version (Library) where it names
	// one. It needs Uncensored Models, and a model named for one run, chat or project keeps its place.
	PreferUncensored *bool   `json:"preferUncensored,omitempty" tool:"Run default models as their uncensored versions, where Library names one. Needs access to uncensored models; a model named for a run or chat is kept."`
	TextModel        *string `json:"textModel,omitempty" tool:"Own default text model ID, or a preset's ID from chat_presets, for new chats and prompt writing."`
	// UpscaleEngine is the upscaler the Upscale menu starts on; unset takes the first.
	UpscaleEngine *string `json:"upscaleEngine,omitempty" tool:"Own upscaler's model ID; empty takes the first."`
	VideoModel    *string `json:"videoModel,omitempty" tool:"Own default video model ID, or fast or quality; empty is fast."`
	VideoSeconds  *int    `json:"videoSeconds,omitempty" tool:"Own starting video length in seconds; 0 takes Studio's."`
}

// AccountWork is an account's overrides as an administrator sees them. Uncensored says the account
// may use uncensored models, so it can prefer them.
type AccountWork struct {
	WorkOverrides
	Uncensored bool `json:"uncensored"`
}

// prefersUncensored reports whether Prefer Uncensored is on.
func (o WorkOverrides) prefersUncensored() bool { return deref(o.PreferUncensored) }

// For is the defaults an account sees: its own overrides over these.
func (w WorkDefaults) For(p Preferences) WorkDefaults {
	for _, own := range []struct{ mine, studio *string }{{p.ImageModel, &w.ImageModel}, {p.TextModel, &w.TextModel}, {p.VideoModel, &w.VideoModel}} {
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
	for _, model := range []*string{o.EditModel, o.ImageModel, o.TextModel, o.UpscaleEngine, o.VideoModel} {
		if !validModel(deref(model)) {
			return false
		}
	}
	return WorkDefaults{ImageCount: deref(o.ImageCount), VideoSeconds: deref(o.VideoSeconds)}.Valid()
}

func validModel(m string) bool { return len(m) <= 256 && strings.TrimSpace(m) == m }

func deref[T any](p *T) (v T) {
	if p != nil {
		v = *p
	}
	return v
}

// Valid reports whether the defaults hold a count of 0 to MaxImageCount and a length of 0 to MaxVideoSeconds.
func (w WorkDefaults) Valid() bool {
	return w.ImageCount >= 0 && w.ImageCount <= MaxImageCount && w.VideoSeconds >= 0 && w.VideoSeconds <= MaxVideoSeconds
}
