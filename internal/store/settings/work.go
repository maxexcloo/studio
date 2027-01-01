package settings

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/store/accounts"
)

// SpeedFast and SpeedQuality are the classes people choose image and video models by
// (capability.Set.Speed). An account's image, edit or video model may name one in place of a model.
const (
	SpeedFast    = "fast"
	SpeedQuality = "quality"
)

// IsSpeed reports whether a model choice names a class rather than a model.
func IsSpeed(model string) bool { return model == SpeedFast || model == SpeedQuality }

// WorkDefaults are what new work starts with: Studio's models, which Administration › Models holds
// (models.Roles), and its starting image count (0 for one) and video length, Dream's too (0 for each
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
func (s *Store) ShownWork(ctx context.Context, a accounts.Account, w WorkDefaults) (WorkDefaults, error) {
	if a.Access.Features["uncensoredModels"] {
		return w, nil
	}
	restricted, err := s.models.RestrictedModels(ctx)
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
func (s *Store) SaveWork(ctx context.Context, a accounts.Account, work WorkDefaults, version *int64) error {
	return s.SaveSetting(ctx, a.ID, "work", savedWork{work.ImageCount, work.VideoSeconds}, version)
}

// PublishWork tells every account of changed defaults, each as it may see them.
func (s *Store) PublishWork(ctx context.Context, publish func(int64, string, any) error, saved SavedWork) error {
	ids, err := s.accounts.AccessRecipients(ctx, 0, "*")
	for _, id := range ids {
		// An account that can't be read has no access, so it is sent none of the uncensored models.
		a, _ := s.accounts.EnabledAccount(ctx, id)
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
	return s.workOf(saved), version, err
}

// WorkIn is Work read through a transaction already open, which must not wait for a second connection.
func (s *Store) WorkIn(ctx context.Context, tx *sql.Tx) (WorkDefaults, error) {
	var saved savedWork
	_, err := setting(ctx, tx, "work", &saved)
	return s.workOf(saved), err
}

// workOf is the saved count and length with the models of Administration › Models.
func (s *Store) workOf(saved savedWork) WorkDefaults {
	models, _ := s.models.Roles()
	return WorkDefaults{
		ImageModelFast: models.ImageFast, ImageModelQuality: models.ImageQuality,
		VideoModelFast: models.VideoFast, VideoModelQuality: models.VideoQuality,
		TextModel: models.Text, ImageCount: saved.ImageCount, VideoSeconds: saved.VideoSeconds,
	}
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

// Defaults are what an account's new work starts on, before anything is asked of whether it can run.
type Defaults struct {
	WorkDefaults
	// Edit is the account's own model for edits, "" where it chose none and the image model makes them.
	Edit string
	// Versions are the uncensored version each model gives way to where that one runs (UncensoredVersions).
	Versions map[string]string
}

// Defaults are the account's, with prefs its own choices, over those of Studio's it may use.
func (s *Store) Defaults(ctx context.Context, a accounts.Account, prefs Preferences) (Defaults, error) {
	work, _, err := s.Work(ctx)
	if err != nil {
		return Defaults{}, err
	}
	versions, err := s.UncensoredVersions(ctx, a)
	if err != nil {
		return Defaults{}, err
	}
	if work, err = s.ShownWork(ctx, a, work); err != nil {
		return Defaults{}, err
	}
	return Defaults{work.For(prefs), deref(prefs.EditModel), versions}, nil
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

// UncensoredVersions is the uncensored version each model's Library record names, by the model, for
// an account that prefers them (WorkOverrides.PreferUncensored) and may use them. It is nil for any other, and
// leaves out versions turned off. Whether one can run is its caller's to check.
func (s *Store) UncensoredVersions(ctx context.Context, a accounts.Account) (map[string]string, error) {
	if !a.Access.Features["uncensoredModels"] {
		return nil, nil
	}
	prefs, err := s.Preferences(ctx, a.ID)
	if err != nil || !prefs.prefersUncensored() {
		return nil, err
	}
	rows, err := s.db.ReadDB.QueryContext(ctx, `SELECT m.id,m.data->>'$.uncensoredVersion' FROM library_items m
		WHERE m.owner_id=0 AND m.kind='models' AND m.data->>'$.uncensoredVersion'<>'' AND NOT EXISTS (SELECT 1 FROM library_items v
			WHERE v.owner_id=0 AND v.kind='models' AND v.id=m.data->>'$.uncensoredVersion' AND v.data->>'$.enabled'=0)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	versions := map[string]string{}
	for rows.Next() {
		var model, version string
		if err := rows.Scan(&model, &version); err != nil {
			return nil, err
		}
		versions[model] = version
	}
	return versions, rows.Err()
}
