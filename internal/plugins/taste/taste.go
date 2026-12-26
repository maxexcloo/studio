package taste

import (
	"context"
	"database/sql"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

//go:embed migrations/*.sql
var schema embed.FS

type Plugin struct{}

func (Plugin) On() bool { return true }

func (Plugin) Description() string {
	return "Learns what each person likes from their ratings."
}

type embedder interface {
	Embed(context.Context, string, []string) ([][]float64, error)
}

type service struct {
	plugin.Services
	// embedder is nil without an embedding model, which leaves Taste to words, choices and ratings.
	embedder
	model string
	wake  chan struct{}
	// write answers a text model's messages; nil uses the assistant model.
	write func(context.Context, []radiance.ChatMessage) (string, error)

	mu      sync.Mutex
	learnt  map[int64]learnt
	changes int
}

func (Plugin) Configure(deps plugin.Services, values map[string]any) (plugin.Contribution, error) {
	if len(values) != 0 {
		return plugin.Contribution{}, errors.New("Taste has no plugin settings")
	}
	s := &service{Services: deps, model: deps.Models.Embedding, wake: make(chan struct{}, 1), learnt: map[int64]learnt{}}
	if s.model != "" {
		s.embedder = deps.Radiance
	}
	migrations, _ := fs.Sub(schema, "migrations")
	wake := func(account int64, _ any) {
		s.stale(account)
		s.signal()
	}
	enabled := func(id string) bool { return deps.Enabled != nil && deps.Enabled(id) }
	observe := map[string]func(int64, any){
		"media.created": wake, "media.deleted": wake, "media.updated": wake,
		"media.verdict": wake, "gallery.purged": wake, "taste.changed": wake,
		"job.queued": func(int64, any) { s.signal() },
	}
	if enabled("dream") {
		observe["dream.card"] = s.dreamChanged
	}
	chatOn, dreamOn, cloudOn := enabled("chat"), enabled("dream"), enabled("cloud")
	editSchema := tasteEditSchema(chatOn, dreamOn, cloudOn)
	editAbout := "the areas taste applies in"
	if dreamOn {
		editAbout = "the areas taste applies in and Dream's cast"
	}
	return plugin.Contribution{
		Observe: observe,
		Tools: map[string]plugin.Tool{
			"taste": {Title: "Taste", Call: s.tasteTool("explain"), InputSchema: plugin.Schema("", ""), AdminSchema: plugin.Schema(account[1:], ""),
				Description: "Read the user's taste: their own likes and dislikes (text plus picked words, models, model families, LoRAs, LoRA roles, shapes, resolutions, traits and tags; a liked word or tag marked always and a dislike marked never are rules everywhere), the areas taste applies in, what Studio has learnt from their ratings and creations, what they keep asking for (want) or asking to leave out (avoid, a rule everywhere), and the tidy-ups Taste suggests for its lists (suggestions)."},
			"edit_taste": {Title: "Edit Taste", Mutates: true, Call: s.editTasteTool, InputSchema: plugin.Schema(editSchema, ""), AdminSchema: plugin.Schema(editSchema+account, ""),
				Description: "Change the user's taste, what they want in the pictures and video Studio makes, when they ask: likes (marking always a word every prompt must include), dislikes (marking never what must never appear), " + editAbout + ". Each field given replaces the old one whole, so read the taste first and send it back changed. Or keep notes of what they tell you about their taste with note. Never for anything else they ask you to remember, such as a favourite colour, their name or plans: that stays in the conversation."},
			"rate_lora": {Title: "Rate LoRA", Mutates: true, Call: s.rateLoRATool, InputSchema: plugin.Schema(`"name":{"type":"string","description":"The LoRA."},
"rating":{"enum":["like","dislike","none"],"description":"none clears it."}`, `"name","rating"`),
				Description: "Like or dislike a LoRA in the user's taste, or clear it."},
			"tidy_taste": {Title: "Tidy Taste", Mutates: true, Call: s.tidyTool, InputSchema: plugin.Schema(`
"suggestion":{"type":"integer","description":"One of taste's suggestions."},
"action":{"enum":["accept","refuse","undo"],"description":"undo takes back an accept or refusal."},
"phrase":{"type":"string","description":"accept: replaces the word the suggestion adds, edited first."}`, `"suggestion","action"`),
				Description: "Accept, refuse or undo one of the tidy-ups Taste suggests for its own lists, which the taste tool lists with why and what each changes. Only when the user asks."},
			"refresh_taste": {Title: "Refresh Taste", Mutates: true, Call: s.tasteTool("refresh"), InputSchema: plugin.Schema("", ""),
				Description: "Relearn the user's taste from their latest ratings now."},
			"reset_taste": {Title: "Reset Learnt Taste", Mutates: true, Destructive: true, MCPOnly: true, Call: s.resetTasteTool, InputSchema: plugin.Schema(`
"ask":{"type":"integer","description":"Forget only this learnt pattern, from taste's asks, for good."},
"everything":{"type":"boolean","description":"Clear the user's own likes, dislikes and notes too."}`, ""), AdminSchema: plugin.Schema(`
"ask":{"type":"integer","description":"Forget only this learnt pattern, from taste's asks, for good."},
"everything":{"type":"boolean","description":"Clear the user's own likes, dislikes and notes too."}`+account, ""),
				Description: "Forget what Studio learnt from the user's ratings, creations and requests, keeping their own taste preferences unless everything; or forget one learnt pattern. Only when the user asks."},
		},
		Migrations: migrations,
		Taste: &plugin.Taste{Broken: s.broken, Steering: s.steering, Applies: Applies, Notes: Notes, Rate: RecordDream, Unrate: unrate,
			Pass: RecordPass, Unpass: ForgetPass, Judged: RecordJudged, Unjudged: ForgetJudged, Browsed: Browsed, Cast: readCast, AddCast: addCast,
			Facts: func(ctx context.Context) (taste.Facts, error) { return ReadFacts(ctx, s.Services) },
			Inspiration: func(ctx context.Context, f taste.Facts, account int64, area string) ([]taste.Liked, error) {
				return Inspiration(ctx, s.Store, f, account, area)
			},
			Heard: func(ctx context.Context, account int64, source, text string) (bool, error) {
				return Heard(ctx, s.Store, account, source, text)
			}},
		Events: []string{"changed", "vectors", "refreshing"},
		Tasks:  []func(context.Context){s.worker},
		Routes: []plugin.Route{
			{Method: "POST", Path: "/refresh", Handler: s.refresh},
			{Method: "POST", Path: "/prompts", Handler: s.prompts},
			{Method: "GET", Path: "/profile", Handler: s.readProfile},
			{Method: "PATCH", Path: "/profile", Handler: s.editProfile},
			{Method: "POST", Path: "/reset", Handler: s.resetLearnt},
			{Method: "DELETE", Path: "/asks/{id}", Handler: s.dismissAsk},
			{Method: "PUT", Path: "/suggestions/{id}", Handler: s.decideSuggestion},
			{Method: "DELETE", Path: "/suggestions/{id}", Handler: s.undoSuggestion},
			{Method: "POST", Path: "/notes", Handler: s.newNote},
			{Method: "PATCH", Path: "/notes/{id}", Handler: s.editNote},
			{Method: "DELETE", Path: "/notes/{id}", Handler: s.removeNote},
			{Method: "DELETE", Path: "/profile", Handler: s.clearProfile},
			{Method: "POST", Path: "/accounts/{id}/reset", Handler: s.resetOwner},
			{Method: "GET", Path: "/accounts/{id}/profile", Handler: s.ownerProfile},
			{Method: "PATCH", Path: "/accounts/{id}/profile", Handler: s.ownerProfile},
		},
	}, nil
}

type sample struct {
	id                         int64
	prompt, title, model, tags string
	kind, path, shape, caption string
	origin                     string
	resolution                 string
	tagList, loras             []string
	weight                     float64
	// made is an unrated result the person made, rather than one they rated.
	made bool
}

func (s *service) dreamChanged(account int64, value any) {
	if payload, ok := value.(map[string]any); ok && payload["tasteChanged"] == true {
		s.stale(account)
		s.signal()
	}
}

// account is the argument an administrator's taste tools take to work on another account, as
// Administration › Users does.
const account = `,"account":{"type":"integer","description":"An administrator's: another account's taste, by its ID from accounts."}`

// owner names the other account a tool call works on, for ownerProfile and resetOwner.
func owner(id int64) map[string]string { return map[string]string{"id": strconv.FormatInt(id, 10)} }

func (s *service) tasteTool(action string) func(context.Context, store.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
		var args struct {
			Account int64 `json:"account"`
		}
		if err := plugin.Arguments(raw, &args); err != nil {
			return nil, err
		}
		switch {
		case action == "refresh":
			return plugin.Invoke(ctx, s.refresh, a, http.MethodPost, "/", nil, nil)
		case args.Account != 0 && args.Account != a.ID:
			return plugin.Invoke(ctx, s.ownerProfile, a, http.MethodGet, "/", owner(args.Account), nil)
		}
		return s.profile(ctx, a.ID)
	}
}

func tasteSide(cloud bool) string {
	traits := "loras, no-loras, local, uncensored, censored, fast or slow"
	if cloud {
		traits = "loras, no-loras, cloud, local, uncensored, censored, fast or slow"
	}
	return `{"type":"object","additionalProperties":false,"required":["text","refs"],"properties":{
"text":{"type":"string","description":"In the user's words."},
"refs":{"type":"array","description":"Picked values: words, model IDs, model family keys, LoRA names, LoRA roles as character, concept, edit, enhancer, pose, speed or style, shapes as square, landscape or portrait, resolutions by long edge as up-to-1k, 1k-1.5k, 1.5k-2k or over-2k, traits as ` + traits + `, and gallery tags.","items":{"type":"object","additionalProperties":false,"required":["kind","id"],"properties":{
"kind":{"type":"string","enum":["words","models","families","loras","roles","shapes","resolutions","traits","tags"]},"id":{"type":"string"},
"always":{"type":"boolean","description":"Liked words and tags only: every prompt includes it."},
"never":{"type":"boolean","description":"Dislikes only: never include or use it, everywhere."}}}}}}`
}

func tasteEditSchema(chat, dream, cloud bool) string {
	side := tasteSide(cloud)
	var areas []string
	if chat {
		areas = append(areas, "chats")
	}
	if dream {
		areas = append(areas, "dream")
	}
	areas = append(areas, "suggestions", "writing")
	areasJSON, _ := json.Marshal(areas)
	cast := ""
	if dream {
		cast = `"cast":{"type":"array","maxItems":12,"items":{"type":"string","maxLength":200},"description":"Short sketches of the people Dream's taste ideas draw from (age, face, hair, build), so people vary inside what the user likes."},`
	}
	return `"likes":` + side + `,"dislikes":` + side + `,
"areas":{"type":"array","items":{"type":"string","enum":` + string(areasJSON) + `},"description":"Where taste applies."},
` + cast + noteSchema
}

func (s *service) editTasteTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var edit struct {
		preferenceEdit
		Note    *noteAction `json:"note"`
		Account int64       `json:"account"`
	}
	if err := plugin.Arguments(raw, &edit); err != nil {
		return nil, err
	}
	if edit.Account != 0 && edit.Account != a.ID {
		if edit.Note != nil {
			fields := "likes, dislikes or areas"
			if s.Enabled("dream") {
				fields = "likes, dislikes, areas or cast"
			}
			return nil, plugin.ToolError{Message: "Notes are the account's own; edit another account's " + fields}
		}
		return plugin.Invoke(ctx, s.ownerProfile, a, http.MethodPatch, "/", owner(edit.Account), edit.preferenceEdit)
	}
	if edit.Note != nil {
		if edit.Likes != nil || edit.Dislikes != nil || edit.Areas != nil || edit.Cast != nil {
			fields := "likes, dislikes or areas"
			if s.Enabled("dream") {
				fields = "likes, dislikes, areas or cast"
			}
			return nil, plugin.ToolError{Message: "Edit notes separately from " + fields}
		}
		return s.noteTool(ctx, a, *edit.Note)
	}
	return plugin.Invoke(ctx, s.editProfile, a, http.MethodPatch, "/", nil, edit.preferenceEdit)
}

func (s *service) resetTasteTool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Ask        int64 `json:"ask"`
		Everything bool  `json:"everything"`
		Account    int64 `json:"account"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch {
	case args.Account != 0 && args.Account != a.ID:
		if args.Ask != 0 || args.Everything {
			return nil, plugin.ToolError{Message: "Another account's reset forgets only what Studio learnt: leave out ask and everything"}
		}
		return plugin.Invoke(ctx, s.resetOwner, a, http.MethodPost, "/", owner(args.Account), nil)
	case args.Ask != 0 && args.Everything:
		return nil, plugin.ToolError{Message: "Give ask or everything, not both"}
	case args.Ask != 0:
		return plugin.Invoke(ctx, s.dismissAsk, a, http.MethodDelete, "/", map[string]string{"id": strconv.FormatInt(args.Ask, 10)}, nil)
	case args.Everything:
		return plugin.Invoke(ctx, s.clearProfile, a, http.MethodDelete, "/", nil, nil)
	}
	return plugin.Invoke(ctx, s.resetLearnt, a, http.MethodPost, "/", nil, nil)
}

func (s *service) rateLoRATool(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Name   string `json:"name"`
		Rating string `json:"rating"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	args.Name = strings.TrimSpace(args.Name)
	if args.Name == "" {
		return nil, plugin.ToolError{Message: "Name the LoRA to rate"}
	}
	if args.Rating != "like" && args.Rating != "dislike" && args.Rating != "none" {
		return nil, plugin.ToolError{Message: "Choose like, dislike or none"}
	}
	valid := false
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		p, err := readPreferences(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		lora := taste.Ref{Kind: "loras", ID: args.Name}
		for _, side := range []*taste.Side{&p.Likes, &p.Dislikes} {
			side.Refs = slices.DeleteFunc(side.Refs, lora.Same)
		}
		switch args.Rating {
		case "like":
			p.Likes.Refs = append(p.Likes.Refs, lora)
		case "dislike":
			p.Dislikes.Refs = append(p.Dislikes.Refs, lora)
		}
		valid, err = editPreferences(ctx, tx, a.ID, preferenceEdit{Likes: &p.Likes, Dislikes: &p.Dislikes})
		return err
	})
	if err != nil {
		return nil, err
	}
	if !valid {
		return nil, plugin.ToolError{Message: "Keep likes and dislikes within 100 entries each"}
	}
	s.Publish(a.ID, "changed", map[string]string{"action": "preferences"})
	return s.profile(ctx, a.ID)
}
