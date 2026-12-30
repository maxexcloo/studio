// Package taste learns what each person likes, from what they rate, make, ask for and tell it, and steers the
// rest of Studio by it.
//
// Its parts are packages of their own, which this one makes and gives their routes, tools and tasks. Each
// imports only those before it, which TestPartsImportOnlyThoseBefore checks:
//
//   - migrations: Taste's schema changes.
//   - phrases: what a person's words ask for, or ask to leave out.
//   - writer: all that Taste's text models are told and asked, and how their replies are read.
//   - preferences: likes, dislikes and the areas they apply in, notes, and what a person keeps asking for.
//   - learnt: what ratings and creations teach, the themes they share, and the steering that comes of it.
//   - tidy: suggested tidy-ups of a person's likes, dislikes and learnt patterns.
//   - promptideas: prompt ideas for a draft, with the model a person chose.
//   - profile: a person's taste as they, their tools and an administrator read, edit and reset it.
//
// writer and phrases know nothing of Taste's storage, routes or jobs. What else a text model reads of Taste is
// its tools' descriptions here, in profile and in preferences, what those tools answer, and the lines
// internal/plugin/taste makes of its steering.
//
// The worker (work.go) and what Taste offers the rest of Studio (offered.go) reach across parts, so are here.
package taste

import (
	"context"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/taste/learnt"
	"github.com/maxexcloo/studio/internal/plugins/taste/migrations"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/plugins/taste/profile"
	"github.com/maxexcloo/studio/internal/plugins/taste/promptideas"
	"github.com/maxexcloo/studio/internal/plugins/taste/tidy"
	"github.com/maxexcloo/studio/internal/plugins/taste/writer"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

type Plugin struct{}

func (Plugin) On() bool { return true }

func (Plugin) Description() string {
	return "Learns what each person likes from their ratings."
}

// References are where Taste's tables name models and LoRAs.
func (Plugin) References() []plugin.Reference {
	return []plugin.Reference{
		{Kind: "model", Table: "taste_discards", Column: "model"},
		{Kind: "lora", Table: "taste_discards", Column: "loras", Array: "$"},
		{Kind: "model", Table: "taste_profiles", Column: "value", Array: "$.likes.refs", Field: "id", RefKind: "models"},
		{Kind: "model", Table: "taste_profiles", Column: "value", Array: "$.dislikes.refs", Field: "id", RefKind: "models"},
		{Kind: "lora", Table: "taste_profiles", Column: "value", Array: "$.likes.refs", Field: "id", RefKind: "loras"},
		{Kind: "lora", Table: "taste_profiles", Column: "value", Array: "$.dislikes.refs", Field: "id", RefKind: "loras"},
	}
}

// service is Taste's parts, and what wakes its worker.
type service struct {
	preferences *preferences.Service
	learnt      *learnt.Service
	tidy        *tidy.Service
	promptideas *promptideas.Service
	profile     *profile.Service
	deps        plugin.Services
	wake        chan struct{}
}

// newService makes the parts; embedder is nil without an embedding model.
func newService(deps plugin.Services, embedder learnt.Embedder) *service {
	s := &service{deps: deps, wake: make(chan struct{}, 1)}
	write := &writer.Service{Assistant: deps.Assistant, Radiance: deps.Radiance, WriteFor: deps.WriteFor, OwnWriterOut: deps.OwnWriterOut,
		Catalogue: func(ctx context.Context, a accounts.Account) ([]radiance.Model, error) {
			return deps.Radiance.Catalogue(ctx, deps.Store.Models, a)
		}}
	s.preferences = preferences.New(deps)
	s.learnt = learnt.New(deps, embedder, write, s.signal)
	s.tidy = tidy.New(deps, s.learnt, write)
	s.promptideas = promptideas.New(deps, write)
	s.profile = profile.New(deps, s.preferences, s.learnt)
	return s
}

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	if len(values) != 0 {
		return plugin.Contribution{}, errors.New("Taste has no plugin settings")
	}
	var embedder learnt.Embedder
	if deps.Models.Embedding != "" {
		embedder = deps.Radiance
	}
	s := newService(deps, embedder)
	stale := func(account int64, _ any) { s.learnt.Stale(account) }
	observe := map[string]func(int64, any){
		items.MediaCreated.Name(): stale, items.MediaDeleted.Name(): stale, items.MediaUpdated.Name(): stale,
		items.MediaVerdict.Name(): stale, items.GalleryPurged.Name(): stale,
		// A first entry or request makes an account due a look for tidy-ups.
		plugin.TasteChanged.Name(): func(account int64, _ any) {
			s.learnt.Stale(account)
			s.signal()
		},
		jobs.JobQueued.Name(): func(int64, any) { s.signal() },
	}
	if deps.Enabled("dream") {
		observe[plugin.DreamCardChanged.Name()] = s.dreamChanged
	}
	chatOn, dreamOn, cloudOn := deps.Enabled("chat"), deps.Enabled("dream"), deps.Enabled("cloud")
	editSchema := profile.TasteEditSchema(chatOn, dreamOn, cloudOn)
	return plugin.Contribution{
		Observe: observe,
		Tools: map[string]plugin.Tool{
			"taste": {Title: "Taste", Call: s.profile.TasteTool("explain"), InputSchema: plugin.Schema("", ""), AdminSchema: plugin.Schema(profile.AccountArgument[1:], ""),
				Description: "Read the user's taste preferences (likes, dislikes, always/never rules, active areas), learnt patterns, recurring asks, and tidy-up suggestions."},
			"edit_taste": {Title: "Edit Taste", Mutates: true, Call: s.profile.EditTasteTool, InputSchema: plugin.Schema(editSchema, ""), AdminSchema: plugin.Schema(editSchema+profile.AccountArgument, ""),
				Description: "Change the user's taste, what they want in the pictures and video Studio makes, when they ask: likes (marking always a word every prompt must include), dislikes (marking never what must never appear) and the areas taste applies in. Each field given replaces the old one whole, so read the taste first and send it back changed. Or keep notes of what they tell you about their taste with note. Only for preferences about generated pictures and video, never general facts or plans."},
			"rate_lora": {Title: "Rate LoRA", Mutates: true, Call: s.profile.RateLoRATool, InputSchema: plugin.Schema(`"name":{"type":"string","description":"The LoRA."},
"rating":{"enum":["like","dislike","none"],"description":"none clears it."}`, `"name","rating"`),
				Description: "Like or dislike a LoRA in the user's taste, or clear it."},
			"tidy_taste": {Title: "Tidy Taste", Mutates: true, Call: s.tidy.Tool, InputSchema: plugin.Schema(`
"suggestion":{"type":"integer","description":"One of taste's suggestions."},
"action":{"enum":["accept","refuse","undo"],"description":"undo takes back an accept or refusal."},
"phrase":{"type":"string","description":"accept: replaces the word the suggestion adds, edited first."}`, `"suggestion","action"`),
				Description: "Accept, refuse or undo one of the tidy-ups Taste suggests for its own lists, which the taste tool lists with why and what each changes. Only when the user asks."},
			"refresh_taste": {Title: "Refresh Taste", Mutates: true, Call: s.profile.TasteTool("refresh"), InputSchema: plugin.Schema("", ""),
				Description: "Relearn the user's taste from their latest ratings now."},
			"reset_taste": {Title: "Reset Taste", Mutates: true, Destructive: true, MCPOnly: true, Call: s.profile.ResetTasteTool, InputSchema: plugin.Schema(`
"ask":{"type":"integer","description":"Forget only this learnt pattern, from taste's asks, for good."},
"everything":{"type":"boolean","description":"Clear the user's own likes, dislikes, always/never rules and notes too."}`, ""), AdminSchema: plugin.Schema(`
"ask":{"type":"integer","description":"Forget only this learnt pattern, from taste's asks, for good."},
"everything":{"type":"boolean","description":"Clear the user's own likes, dislikes, always/never rules and notes too."}`+profile.AccountArgument, ""),
				Description: "Forget what Studio learnt from the user's ratings, creations and requests, keeping their own taste preferences unless everything; or forget one learnt pattern. Only when the user asks."},
		},
		Migrations: migrations.Files,
		Offers:     domains.Offers{Taste: offered{s}},
		Tasks:      []func(context.Context){s.worker},
		Routes: []plugin.Route{
			{Method: "POST", Path: "/refresh", Handler: plugin.HandleStatus(http.StatusAccepted, s.learnt.Refresh)},
			{Method: "POST", Path: "/prompts", Handler: plugin.Handle(s.promptideas.Write)},
			{Method: "GET", Path: "/profile", Handler: plugin.Handle(s.profile.ReadProfile)},
			{Method: "PATCH", Path: "/profile", Handler: plugin.Handle(s.profile.EditProfile)},
			{Method: "POST", Path: "/reset", Handler: plugin.Handle(s.profile.ResetLearnt)},
			{Method: "DELETE", Path: "/asks/{id}", Handler: plugin.Handle(s.preferences.DismissAsk)},
			{Method: "PUT", Path: "/suggestions/{id}", Handler: plugin.Handle(s.tidy.DecideSuggestion)},
			{Method: "DELETE", Path: "/suggestions/{id}", Handler: plugin.Handle(s.tidy.UndoSuggestion)},
			{Method: "POST", Path: "/notes", Handler: plugin.HandleStatus(http.StatusCreated, s.preferences.AddNote)},
			{Method: "PATCH", Path: "/notes/{id}", Handler: plugin.Handle(s.preferences.EditNote)},
			{Method: "DELETE", Path: "/notes/{id}", Handler: plugin.Handle(s.preferences.RemoveNote)},
			{Method: "DELETE", Path: "/profile", Handler: plugin.Handle(s.profile.ClearProfile)},
			{Method: "POST", Path: "/accounts/{id}/reset", Handler: plugin.Handle(s.profile.ResetOwner)},
			{Method: "GET", Path: "/accounts/{id}/profile", Handler: plugin.Handle(s.profile.ReadOwner)},
			{Method: "PATCH", Path: "/accounts/{id}/profile", Handler: plugin.Handle(s.profile.EditOwner)},
		},
	}, nil
}

func (s *service) dreamChanged(account int64, value any) {
	if value.(plugin.DreamCard).TasteChanged {
		s.learnt.Stale(account)
		s.signal()
	}
}
