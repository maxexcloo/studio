package generation

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"slices"
	"sync"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/modelnames"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/store/statistics"
)

// Role is what a model is wanted for.
type Role string

const (
	RoleImage Role = "image"
	// RoleEdit is an image model that takes references.
	RoleEdit  Role = "edit"
	RoleVideo Role = "video"
	// RoleAnimate is a video model that starts from a picture.
	RoleAnimate Role = "animate"
	// RoleText starts chats and writes for a person, and RoleBackgroundText writes for nobody waiting.
	RoleText           Role = "text"
	RoleBackgroundText Role = "background-text"
	RoleVision         Role = "vision"
	RoleEmbedding      Role = "embedding"
	RoleMask           Role = "mask"
	RoleUpscale        Role = "upscale"
)

// Choices lists every Role.
func (Role) Choices() []Role {
	return []Role{RoleImage, RoleEdit, RoleVideo, RoleAnimate, RoleText, RoleBackgroundText, RoleVision, RoleEmbedding, RoleMask, RoleUpscale}
}

// Resolution is the model work runs on and why. Switched says the default chosen isn't served any
// more, for the job to say (queue.Switched).
type Resolution struct {
	Model    string                 `json:"model"`
	Reason   statistics.ModelReason `json:"reason"`
	Switched bool                   `json:"-"`
}

// ResolveModel is the one answer to which model work of a role runs on, everywhere in Studio:
//
//  1. explicit, the model or class (fast or quality) named for this run, or the one its chat, board
//     or project chose;
//  2. the account's own default, Settings › Models;
//  3. Studio's, Administration › Models;
//  4. the best one ready.
//
// A default gives way to its uncensored version for an account that prefers those, where Library
// names one it can run; a model named explicitly never does, nor does anything of Studio's go before
// the account's own. One for clips that start from a picture gives way to a video model that can. An image, edit or video default may be a class, blank being Fast: the model
// Studio chose for it, else the best of the class, else the other class's. Text may come to a
// preset's ID. The model is empty where the role has none and nothing to stand in.
func (s Service) ResolveModel(ctx context.Context, a accounts.Account, role Role, explicit string) (Resolution, error) {
	s = s.Once(ctx, a)
	if explicit != "" && !settings.IsSpeed(explicit) {
		return Resolution{Model: explicit, Reason: statistics.ReasonNamed}, nil
	}
	switch role {
	case RoleImage, RoleEdit, RoleVideo, RoleAnimate:
		return s.resolveMedia(ctx, a, role, explicit)
	case RoleText:
		return s.resolveText(ctx, a)
	case RoleBackgroundText:
		return s.resolveBackground(ctx, a)
	case RoleVision:
		return s.resolveVision(ctx, a)
	case RoleEmbedding:
		models := s.StudioModels()
		return Resolution{Model: models.Embedding, Reason: statistics.ReasonDefault}, nil
	case RoleMask:
		if chosen := s.StudioModels().Mask; chosen != "" {
			return Resolution{Model: chosen, Reason: statistics.ReasonDefault}, nil
		}
		models, err := s.Models(ctx, a)
		return Resolution{Model: radiance.DefaultMaskModel(models), Reason: statistics.ReasonReady}, err
	case RoleUpscale:
		options, err := s.Queue.UpscaleOptions(ctx, a)
		if err != nil || len(options.Engines) == 0 {
			return Resolution{}, err
		}
		prefs, err := s.Store.Settings.Preferences(ctx, a.ID)
		out := Resolution{Model: options.Engines[0].ID, Reason: statistics.ReasonReady}
		if prefs.UpscaleEngine != nil && *prefs.UpscaleEngine == out.Model {
			out.Reason = statistics.ReasonAccount
		}
		return out, err
	}
	return Resolution{}, errors.New("tools: unknown model role " + string(role))
}

// Resolved is what image, edit and video come to for the account with no model named, for the app to
// name and run, and SpeedModels what each class does. A role with no model is left out.
func (s Service) Resolved(ctx context.Context, a accounts.Account) (map[string]Resolution, error) {
	s = s.Once(ctx, a)
	out := map[string]Resolution{}
	for _, role := range []Role{RoleImage, RoleEdit, RoleVideo} {
		r, err := s.ResolveModel(ctx, a, role, "")
		if _, none := errors.AsType[Unavailable](err); none {
			continue
		}
		if err != nil {
			return nil, err
		}
		out[string(role)] = r
	}
	return out, nil
}

// StudioText is the text model the account's work would take with none of its own chosen, which
// Settings names beside Default.
func (s Service) StudioText(ctx context.Context, a accounts.Account) (string, error) {
	defaults, err := s.defaultsOver(ctx, a, settings.Preferences{})
	if err != nil {
		return "", err
	}
	model, _, err := s.pickFrom(ctx, a, "chat", defaults.TextModel)
	return model, err
}

// SpeedModels is the model each class (fast and quality) of image, edit and video comes to for the
// account, for the app to name and run. A class with none is left out.
func (s Service) SpeedModels(ctx context.Context, a accounts.Account) (map[string]map[string]string, error) {
	s = s.Once(ctx, a)
	defaults, err := s.defaults(ctx, a)
	if err != nil {
		return nil, err
	}
	out := map[string]map[string]string{}
	for _, role := range []Role{RoleImage, RoleEdit, RoleVideo} {
		kind := string(role)
		out[kind] = map[string]string{}
		for _, speed := range capability.Speeds {
			model, _, err := s.pickClass(ctx, a, kind, speed, defaults)
			if _, none := errors.AsType[Unavailable](err); none {
				continue
			}
			if err != nil {
				return nil, err
			}
			out[kind][speed] = model
		}
	}
	return out, nil
}

// EditModel is the account's own Edit Model, which an edit that names no model runs on in place of
// its picture's; empty where the account chose none.
func (s Service) EditModel(ctx context.Context, a accounts.Account) (string, error) {
	prefs, err := s.Store.Settings.Preferences(ctx, a.ID)
	if err != nil || prefs.EditModel == nil || *prefs.EditModel == "" {
		return "", err
	}
	r, err := s.ResolveModel(ctx, a, RoleEdit, "")
	return r.Model, err
}

// BestModels is Studio's own pick for each image and video class with none chosen, by its setting's
// key (models.image-fast), for Administration to name.
func (s Service) BestModels(ctx context.Context, a accounts.Account) map[string]string {
	s = s.Once(ctx, a)
	entries, err := s.entries(ctx, a, "")
	if err != nil {
		return nil
	}
	out := map[string]string{}
	for _, kind := range []string{"image", "video"} {
		for _, speed := range capability.Speeds {
			out["models."+kind+"-"+speed], _ = s.pickSpeed(ctx, entries, kind, speed)
		}
	}
	return out
}

// resolveMedia is ResolveModel for images, edits and videos, of a class where one is named.
func (s Service) resolveMedia(ctx context.Context, a accounts.Account, role Role, class string) (Resolution, error) {
	kind := string(role)
	if role == RoleAnimate {
		r, err := s.resolveMedia(ctx, a, RoleVideo, class)
		if err != nil {
			return r, err
		}
		return s.animating(ctx, a, r, class)
	}
	defaults, err := s.defaults(ctx, a)
	if err != nil {
		return Resolution{}, err
	}
	model, switched, err := s.pickDefault(ctx, a, kind, cmp.Or(class, defaults.of(kind), settings.SpeedFast), defaults)
	return Resolution{model, defaults.why(kind, model), switched}, err
}

// animating is r, unless its model makes video from words alone and one Studio may pick starts from a picture: of
// the class asked for, or of that model's own where none was, before the other's.
func (s Service) animating(ctx context.Context, a accounts.Account, r Resolution, class string) (Resolution, error) {
	entries, err := s.catalogue(ctx, a, "video")
	if err != nil {
		return Resolution{}, err
	}
	card := s.cardOf(entries, r.Model)
	if card.Kind == "" || card.StartFrame {
		return r, nil
	}
	speeds := capability.Speeds
	if class = cmp.Or(class, card.Speed); class != "" {
		speeds = slices.Concat([]string{class}, speeds)
	}
	for _, speed := range speeds {
		if model, err := s.pickSpeed(ctx, entries, string(RoleAnimate), speed); err != nil {
			return Resolution{}, err
		} else if model != "" {
			return Resolution{Model: model, Reason: statistics.ReasonReady, Switched: true}, nil
		}
	}
	return r, nil
}

// pickDefault is the model a kind's default comes to: the one it names, or a class's, giving way to
// the other class's where it has none that fits, as an edit's may, then to Studio's own pick.
func (s Service) pickDefault(ctx context.Context, a accounts.Account, kind, chosen string, defaults defaultModels) (string, bool, error) {
	if !settings.IsSpeed(chosen) {
		return s.pickFrom(ctx, a, kind, chosen)
	}
	for _, speed := range slices.Concat([]string{chosen}, capability.Speeds) {
		if model, switched, err := s.pickClass(ctx, a, kind, speed, defaults); err == nil {
			return model, switched, nil
		}
	}
	return s.pickFrom(ctx, a, kind, "")
}

// resolveTier is resolveMedia where a call names a class it won't have another stand in for.
func (s Service) resolveTier(ctx context.Context, a accounts.Account, kind, tier string) (string, bool, error) {
	s = s.Once(ctx, a)
	speed := capability.SpeedOf(tier)
	if speed == "" {
		r, err := s.resolveMedia(ctx, a, Role(kind), "")
		return r.Model, r.Switched, err
	}
	defaults, err := s.defaults(ctx, a)
	if err != nil {
		return "", false, err
	}
	if Role(kind) == RoleAnimate {
		model, switched, err := s.pickClass(ctx, a, string(RoleVideo), speed, defaults)
		if err != nil {
			return "", false, err
		}
		r, err := s.animating(ctx, a, Resolution{Model: model, Switched: switched}, speed)
		return r.Model, r.Switched, err
	}
	return s.pickClass(ctx, a, kind, speed, defaults)
}

// Unnamed is the model of a kind (image, edit, video or animate) that an assistant's work runs on where it names none: the
// class's it asks for, else the account's default. One the account's Taste never uses, which WantedSettings would
// refuse, gives way to Studio's pick of the rest, of that class where one is asked for.
func (s Service) Unnamed(ctx context.Context, a accounts.Account, kind, tier string) (string, bool, error) {
	s = s.Once(ctx, a)
	model, switched, err := s.resolveTier(ctx, a, kind, tier)
	if err != nil || model == "" {
		return model, switched, err
	}
	never, facts, err := s.never(ctx, a)
	if err != nil || !neverModel(never, facts, model) {
		return model, switched, err
	}
	output := kind
	switch Role(kind) {
	case RoleEdit:
		output = "image"
	case RoleAnimate:
		output = "video"
	}
	entries, err := s.catalogue(ctx, a, output)
	if err != nil {
		return "", false, err
	}
	entries = slices.DeleteFunc(entries, func(m ModelEntry) bool { return neverModel(never, facts, m.ID) })
	speeds := capability.Speeds
	if speed := capability.SpeedOf(tier); speed != "" {
		speeds = []string{speed}
	}
	for _, speed := range speeds {
		if other, err := s.pickSpeed(ctx, entries, kind, speed); err != nil || other != "" {
			return other, false, err
		}
	}
	// With nothing else to run, the refusal says why.
	return model, switched, nil
}

func (s Service) resolveText(ctx context.Context, a accounts.Account) (Resolution, error) {
	defaults, err := s.defaults(ctx, a)
	if err != nil {
		return Resolution{}, err
	}
	model, switched, err := s.pickFrom(ctx, a, "chat", defaults.TextModel)
	return Resolution{model, defaults.why("chat", model), switched}, err
}

// resolveBackground is the model background work writes with, whoever is here.
func (s Service) resolveBackground(ctx context.Context, a accounts.Account) (Resolution, error) {
	assistant := cmp.Or(s.Assistant, &choosing.Assistant{})
	ctx = s.WriteFor(choosing.WithSteadyModel(radiance.WithBackground(ctx)), a)
	if own := assistant.Preferred(ctx); own.ID != "" {
		return Resolution{Model: own.Named(), Reason: own.Why}, nil
	}
	if model, _ := assistant.For(ctx); model != "" {
		return Resolution{Model: assistant.Named(ctx, model), Reason: statistics.ReasonDefault}, nil
	}
	models, err := s.Models(ctx, a)
	if err != nil {
		return Resolution{}, err
	}
	model, _ := radiance.ResidentChat(models, "")
	return Resolution{Model: model, Reason: statistics.ReasonReady}, nil
}

// resolveVision is the model that reads images for the account.
func (s Service) resolveVision(ctx context.Context, a accounts.Account) (Resolution, error) {
	models, err := s.Models(ctx, a)
	if err != nil {
		return Resolution{}, err
	}
	model, why := cmp.Or(s.Assistant, &choosing.Assistant{}).Sees(s.WriteFor(ctx, a), models)
	return Resolution{Model: model, Reason: why}, nil
}

// defaultModels is what an account's new work starts on: its own models over Studio's, each as its
// uncensored version where the account prefers those and it runs. edits is the same for edits, where
// an image model stands only if it edits, and edit the Edit menu's own choice.
type defaultModels struct {
	settings.WorkDefaults
	edits settings.WorkDefaults
	edit  string
	own   settings.WorkOverrides
	// versions are the uncensored versions that may stand in, by the version.
	versions map[string]bool
}

// of is the model chosen for a kind: image, edit (the Edit menu's own choice, else the image
// default), video or chat. It may name a class (settings.IsSpeed).
func (d defaultModels) of(kind string) string {
	switch kind {
	case "image":
		return d.ImageModel
	case "edit":
		return cmp.Or(d.edit, d.edits.ImageModel)
	case "video":
		return d.VideoModel
	case "chat":
		return d.TextModel
	}
	return ""
}

// ofSpeed is the model chosen for a class of a kind, an edit's the image one.
func (d defaultModels) ofSpeed(kind, speed string) string {
	if kind == "edit" {
		return d.edits.OfSpeed("image", speed)
	}
	return d.OfSpeed(kind, speed)
}

// why is why a kind's default came to model.
func (d defaultModels) why(kind, model string) statistics.ModelReason {
	is := func(own *string) bool { return own != nil && *own == model }
	switch {
	case model == "":
		return ""
	case kind == "image" && is(d.own.ImageModel), kind == "edit" && (is(d.own.EditModel) || is(d.own.ImageModel)),
		kind == "video" && is(d.own.VideoModel), kind == "chat" && is(d.own.TextModel):
		return statistics.ReasonAccount
	case d.versions[model]:
		return statistics.ReasonUncensored
	case kind == "chat" && model == d.TextModel, d.ofSpeed(kind, settings.SpeedFast) == model, d.ofSpeed(kind, settings.SpeedQuality) == model:
		return statistics.ReasonDefault
	}
	return statistics.ReasonReady
}

// roles are what a model that makes output is the default for: its kinds, through a class it is
// chosen for too, then those classes.
func (d defaultModels) roles(output, model string) (roles []string) {
	for _, kind := range []string{"image", "edit", "video", "chat"} {
		chosen := d.of(kind)
		if chosen == "" && kind != "chat" {
			chosen = settings.SpeedFast
		}
		if chosen == model || settings.IsSpeed(chosen) && d.ofSpeed(kind, chosen) == model {
			roles = append(roles, kind)
		}
	}
	for _, speed := range capability.Speeds {
		if d.OfSpeed(output, speed) == model {
			roles = append(roles, speed)
		}
	}
	return roles
}

func (s Service) defaults(ctx context.Context, a accounts.Account) (defaultModels, error) {
	return s.Once(ctx, a).kept.defaults()
}

// defaultsOver is defaults with prefs the account's own.
func (s Service) defaultsOver(ctx context.Context, a accounts.Account, prefs settings.Preferences) (defaultModels, error) {
	work, _, err := s.Store.Settings.Work(ctx)
	if err != nil {
		return defaultModels{}, err
	}
	versions, err := s.Store.Settings.UncensoredVersions(ctx, a)
	if err != nil {
		return defaultModels{}, err
	}
	if work, err = s.Store.Settings.ShownWork(ctx, a, work); err != nil {
		return defaultModels{}, err
	}
	work = work.For(prefs)
	// Read once, and only where an uncensored version is Radiance's.
	entries := sync.OnceValue(func() []ModelEntry {
		entries, err := s.entries(ctx, a, "")
		if err != nil {
			slog.Warn("Studio could not check the uncensored versions of its default models", "error", err)
		}
		return entries
	})
	runs := func(kind, model string) bool { return s.runs(ctx, a, entries, kind, model) }
	edits := func(kind, model string) bool {
		if kind == "image" {
			kind = "edit"
		}
		return runs(kind, model)
	}
	out := defaultModels{WorkDefaults: work.Prefer(versions, runs), edits: work.Prefer(versions, edits), own: prefs.WorkOverrides, versions: map[string]bool{}}
	if prefs.EditModel != nil {
		out.edit = settings.WorkDefaults{ImageModel: *prefs.EditModel}.Prefer(versions, edits).ImageModel
	}
	for _, version := range versions {
		out.versions[version] = true
	}
	return out, nil
}

// runs reports whether an uncensored version of a kind (image, edit, video or chat) can run for the
// account now, else its standard one does.
func (s Service) runs(ctx context.Context, a accounts.Account, entries func() []ModelEntry, kind, model string) bool {
	output := kind
	if kind == "edit" {
		output = "image"
	}
	switch {
	case kind == "chat" && modelnames.IsCloud(model):
		return s.cloudAllowed(ctx, a, kind, model) && s.Assistant.Answers(ctx, model)
	case modelnames.IsCloud(model) || s.Queue.ProviderOf(output, model) == provenance.ProviderCloud:
		if !s.cloudAllowed(ctx, a, output, model) {
			return false
		}
		if card, _ := s.Cloud.Generation(model); kind == "edit" && !card.Edit {
			return false
		}
		if s.Cloud.GenerationModels == nil {
			return true
		}
		// A gateway that can't list its models now may still run them.
		listed, err := s.Cloud.GenerationModels(ctx)
		return err != nil || slices.Contains(listed, model)
	}
	return slices.ContainsFunc(entries(), func(m ModelEntry) bool {
		switch {
		case m.ID != model:
			return false
		case kind == "chat":
			// One that failed to load would fail again.
			return m.Chat && m.state != "failed"
		}
		return (m.Capabilities.Kind == output || m.Capabilities.Kind == "unknown") && (kind != "edit" || m.Edits)
	})
}
