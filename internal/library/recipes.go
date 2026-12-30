package library

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/models"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Recipe is a saved recipe as it runs now. Gone says, for people, which of its model and LoRAs
// Radiance no longer lists and what Closest, the recipe on the nearest it does, uses instead;
// Closest is nil where no other model can take its place.
type Recipe struct {
	settings.Recipe
	Gone    string           `json:"gone,omitempty"`
	Closest *settings.Recipe `json:"closest,omitempty"`
}

// likedRecipe is a model and LoRAs the account likes clearly more often than it likes anything, at
// the settings of the newest result it liked.
type likedRecipe struct {
	Kind     string              `json:"kind"`
	Model    string              `json:"model"`
	Settings provenance.Settings `json:"settings"`
	Liked    int                 `json:"liked"`
	Rated    int                 `json:"rated"`
}

type recipeList struct {
	Items []Recipe `json:"items"`
	// Suggestions are unsaved combinations the account likes most, best first.
	Suggestions []likedRecipe `json:"suggestions"`
}

const (
	// minRated is how many of its results an account rates before a combination is suggested, as
	// many as Taste needs to state a like rate.
	minRated       = 10
	maxSuggestions = 5
)

// offered is what an account can run now, read from Radiance and the Cloud plugin once and each
// model's LoRAs on first need.
type offered struct {
	plugin.Services
	account    accounts.Account
	restricted map[string]bool // LoRAs
	models     *models.Restricted
	cards      map[string]capability.Set
	unread     map[provenance.Provider]bool
	loras      map[string][]string
}

func newOffered(ctx context.Context, s plugin.Services, a accounts.Account) (*offered, error) {
	o := &offered{Services: s, account: a, cards: map[string]capability.Set{}, unread: map[provenance.Provider]bool{}, loras: map[string][]string{}}
	var err error
	if o.restricted, err = RestrictedLoRAs(ctx, s.Store, a); err != nil {
		return nil, err
	}
	if !a.Access.Features["uncensoredModels"] {
		if o.models, err = s.Store.Models.RestrictedModels(ctx); err != nil {
			return nil, err
		}
	}
	if models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a); err != nil {
		slog.Warn("Studio could not check recipes against Radiance", "error", err)
		o.unread[provenance.ProviderRadiance] = true
	} else if o.cards, err = Capabilities(ctx, s.Store, models); err != nil {
		return nil, err
	}
	if o.cloud() {
		ids, err := s.Cloud.GenerationModels(ctx)
		if err != nil {
			slog.Warn("Studio could not check recipes against the cloud", "error", err)
			o.unread[provenance.ProviderCloud] = true
		}
		for _, id := range ids {
			if card, ok := s.Cloud.Generation(id); ok && !o.models.Has(id) {
				o.cards[id] = card
			}
		}
	}
	return o, nil
}

func (o *offered) cloud() bool {
	return o.account.Access.Features["cloudModels"] && o.Cloud != nil && o.Cloud.GenerationModels != nil && o.Cloud.Generation != nil
}

// allows reports whether the account may see a combination at all: one that needs a feature or
// plugin it doesn't have is left out rather than called gone.
func (o *offered) allows(kind, model string, loras []provenance.LoRA) bool {
	return !o.models.Has(model) && (model == "" || o.Queue.ProviderOf(kind, model) != provenance.ProviderCloud || o.cloud()) &&
		(len(loras) == 0 || o.account.Access.Features["loras"]) &&
		!slices.ContainsFunc(loras, func(l provenance.LoRA) bool { return o.restricted[l.Name] })
}

// lists reports whether a model is there to run; one whose provider couldn't be read counts as there.
func (o *offered) lists(kind, model string) bool {
	_, ok := o.cards[model]
	return ok || o.unread[o.Queue.ProviderOf(kind, model)]
}

// missing are the LoRAs Radiance doesn't list for a model, none while it can't say.
func (o *offered) missing(ctx context.Context, kind, model string, loras []provenance.LoRA) []string {
	if len(loras) == 0 || o.unread[provenance.ProviderRadiance] {
		return nil
	}
	names, read := o.loras[model]
	if !read && o.Queue.ProviderOf(kind, model) != provenance.ProviderCloud {
		var err error
		if names, err = o.Radiance.LoRANames(ctx, model); err != nil {
			return nil
		}
		o.loras[model] = names
	}
	var out []string
	for _, l := range loras {
		if !slices.Contains(names, l.Name) {
			out = append(out, l.Name)
		}
	}
	return out
}

// now is a recipe as it runs now. LoRAs alone are for the model they run on to judge.
func (o *offered) now(ctx context.Context, r settings.Recipe) (Recipe, error) {
	out, target := Recipe{Recipe: r}, r.Model
	if r.Model == "" {
		return out, nil
	}
	var gone []string
	if !o.lists(r.Kind, r.Model) {
		gone, target = append(gone, radiance.NameOfModel(ctx, o.Store.Models, r.Model)), o.nearest(ctx, r)
	} else if gone = o.missing(ctx, r.Kind, r.Model, r.Settings.LoRAs); len(gone) == 0 {
		return out, nil
	}
	known, err := LoadLoRAs(ctx, o.Store)
	if err != nil {
		return out, err
	}
	if target == r.Model {
		for i, name := range gone {
			gone[i] = known.Name(name)
		}
	}
	verb := " is no longer available. "
	if len(gone) > 1 {
		verb = " are no longer available. "
	}
	out.Gone = andList(gone) + verb
	if target == "" {
		out.Gone += "No other model can take its place."
		return out, nil
	}
	closest := r
	var uses, leaves []string
	if target != r.Model {
		uses = append(uses, radiance.NameOfModel(ctx, o.Store.Models, target))
		closest.Model, closest.Settings = target, o.onModel(r, o.cards[target], target)
	}
	absent := o.missing(ctx, r.Kind, target, r.Settings.LoRAs)
	closest.Settings.LoRAs = nil
	unoffered, err := Unoffered(ctx, o.Store, o.account)
	if err != nil {
		return out, err
	}
	used := map[string]bool{}
	for _, l := range r.Settings.LoRAs {
		used[l.Name] = true
	}
	for _, l := range r.Settings.LoRAs {
		if slices.Contains(absent, l.Name) {
			name := known.closest(l.Name, slices.DeleteFunc(slices.Clone(o.loras[target]), func(n string) bool { return unoffered[n] || used[n] }))
			if name == "" {
				leaves = append(leaves, known.Name(l.Name))
				continue
			}
			used[name] = true
			uses = append(uses, known.Name(name))
			low, high := known.Of(name).Range()
			l = provenance.LoRA{Name: name, Strength: min(max(l.Strength, low), high)}
		}
		closest.Settings.LoRAs = append(closest.Settings.LoRAs, l)
	}
	out.Closest = &closest
	var parts []string
	if len(uses) > 0 {
		parts = append(parts, "uses "+andList(uses))
	}
	if len(leaves) > 0 {
		parts = append(parts, "leaves out "+andList(leaves))
	}
	out.Gone += "The closest replacement " + strings.Join(parts, " and ") + "."
	return out, nil
}

// nearest is the working model closest to a recipe's that the account may use: its family's first,
// then one that takes LoRAs where the recipe has some, the most alike by name and as the queue
// ranks them (queue.Nearest), with the cloud's last. Empty without one.
func (o *offered) nearest(ctx context.Context, r settings.Recipe) string {
	ids := o.Queue.Nearest(ctx, r.Kind, r.Model)
	var clouds []string
	for id, card := range o.cards {
		if card.Kind == r.Kind && o.Queue.ProviderOf(r.Kind, id) == provenance.ProviderCloud {
			clouds = append(clouds, id)
		}
	}
	slices.Sort(clouds)
	ids = slices.DeleteFunc(append(ids, clouds...), func(id string) bool { _, ok := o.cards[id]; return !ok || id == r.Model })
	if len(ids) == 0 {
		return ""
	}
	families := LoadModelFamilies(ctx, o.Radiance, o.Store)
	family := families.Family(r.Model)
	score := func(id string) int {
		n := alike([]string{r.Model}, []string{id})
		if family != "" && families.Family(id) == family {
			n += 1000
		}
		if len(r.Settings.LoRAs) > 0 && o.cards[id].LoRAs {
			n += 100
		}
		return n
	}
	slices.SortStableFunc(ids, func(x, y string) int { return cmp.Compare(score(y), score(x)) })
	return ids[0]
}

// onModel is a recipe's settings on another model: its shape and length within the model's card,
// without what was tuned for the old one.
func (o *offered) onModel(r settings.Recipe, card capability.Set, model string) provenance.Settings {
	old := r.Settings
	s := provenance.Settings{Seconds: old.Seconds, Sound: old.Sound, LoRAs: old.LoRAs}
	if card.Transparent {
		s.Background = old.Background
	}
	if o.Queue.ProviderOf(r.Kind, model) == provenance.ProviderCloud {
		s.Aspect, s.Resolution = old.Aspect, old.Resolution
	} else if width, height := radiance.Size(old.Size); width > 0 && height > 0 {
		s.Size = card.Fit(float64(width)/float64(height), width*height)
	} else if ratio, ok := capability.Ratio(old.Aspect); ok {
		s.Size = card.Fit(ratio, card.Area())
	}
	most := card.MaxSeconds
	if l := card.Length; l != nil && l.FPS > 0 {
		most = float64(max(l.MaxFrames, l.MaxLongFrames)) / l.FPS
	}
	if s.Seconds != nil && most > 0 && *s.Seconds > most {
		s.Seconds = &most
	}
	return s
}

// closest is the candidate most like a LoRA by name and trigger words, one of its role first among
// equals, or "" when none resembles it.
func (k LoRAs) closest(name string, candidates []string) string {
	was, best, most := k.Of(name), "", 0
	for _, id := range candidates {
		l := k.Of(id)
		n := 2 * (alike(append([]string{name}, was.names...), append([]string{id}, l.names...)) + 2*alike(was.triggers, l.triggers))
		if n > 0 && l.Role == was.Role {
			n++
		}
		if n > most {
			best, most = id, n
		}
	}
	return best
}

// alike counts the telling words two sets of names share.
func alike(a, b []string) int {
	telling := func(names []string) map[string]bool {
		out := map[string]bool{}
		for _, name := range names {
			for _, w := range wordsOf(name) {
				if len(w) >= 3 && w != "style" && !slices.Contains(plainWords, w) {
					out[w] = true
				}
			}
		}
		return out
	}
	n, other := 0, telling(b)
	for w := range telling(a) {
		if other[w] {
			n++
		}
	}
	return n
}

// andList reads names as "A, B and C".
func andList(names []string) string {
	if last := len(names) - 1; last > 0 {
		return strings.Join(names[:last], ", ") + " and " + names[last]
	}
	return names[0]
}

// Recipes are the account's saved recipes as they run now, by name.
func Recipes(ctx context.Context, s plugin.Services, a accounts.Account) ([]Recipe, error) {
	saved, err := s.Store.Settings.Recipes(ctx, a.ID)
	if err != nil || len(saved) == 0 {
		return []Recipe{}, err
	}
	o, err := newOffered(ctx, s, a)
	if err != nil {
		return nil, err
	}
	return o.recipes(ctx, saved)
}

func (o *offered) recipes(ctx context.Context, saved []settings.Recipe) ([]Recipe, error) {
	out := []Recipe{}
	for _, r := range saved {
		if !o.allows(r.Kind, r.Model, r.Settings.LoRAs) {
			continue
		}
		now, err := o.now(ctx, r)
		if err != nil {
			return nil, err
		}
		out = append(out, now)
	}
	return out, nil
}

// RecipeNamed is the account's recipe of a name, in any case, for a tool to run: with closest, its
// closest replacement where something it uses is gone, which is otherwise refused; with lorasOnly,
// its LoRAs alone.
func RecipeNamed(ctx context.Context, s plugin.Services, a accounts.Account, name string, closest, lorasOnly bool) (settings.Recipe, error) {
	saved, err := s.Store.Settings.Recipes(ctx, a.ID)
	if err != nil {
		return settings.Recipe{}, err
	}
	saved = slices.DeleteFunc(saved, func(r settings.Recipe) bool { return !strings.EqualFold(r.Name, strings.TrimSpace(name)) })
	if lorasOnly {
		for i, r := range saved {
			if len(r.Settings.LoRAs) == 0 {
				return settings.Recipe{}, plugin.InputError("the recipe " + r.Name + " has no LoRAs")
			}
			saved[i] = r.LoRAsOnly()
		}
	}
	o, err := newOffered(ctx, s, a)
	if err != nil {
		return settings.Recipe{}, err
	}
	list, err := o.recipes(ctx, saved)
	switch {
	case err != nil:
		return settings.Recipe{}, err
	case len(list) == 0:
		return settings.Recipe{}, plugin.InputError("no recipe is named " + name + "; recipes lists them")
	case list[0].Gone == "":
		return list[0].Recipe, nil
	case closest && list[0].Closest != nil:
		return *list[0].Closest, nil
	case list[0].Closest != nil:
		return settings.Recipe{}, plugin.InputError(list[0].Gone + " Ask the user before running it with recipe_closest")
	}
	return settings.Recipe{}, plugin.InputError(list[0].Gone)
}

// likelyRate is the like rate a combination's ratings put it above with 95% confidence (the Wilson
// score's lower bound), so a few lucky likes don't read as a favourite.
func likelyRate(liked, rated int) float64 {
	const z = 1.645
	n := float64(rated)
	p := float64(liked) / n
	return (p + z*z/(2*n) - z*math.Sqrt((p*(1-p)+z*z/(4*n))/n)) / (1 + z*z/n)
}

// likedRecipes are the models and LoRAs whose results the account rated minRated times or more and
// likes clearly more often than its average, from its own ratings alone.
func likedRecipes(ctx context.Context, db *store.Store, account int64) ([]likedRecipe, error) {
	var out []likedRecipe
	err := db.Read(ctx, func(tx *sql.Tx) error {
		var average float64
		if err := tx.QueryRowContext(ctx, `SELECT coalesce(avg(verdict='star'),1) FROM media
			WHERE account_id=? AND verdict IN ('star','hide') AND deleted_at IS NULL`, account).Scan(&average); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `WITH stacked AS (
				SELECT media_id,group_concat(name,char(10) ORDER BY name) names FROM media_loras WHERE account_id=?1 GROUP BY media_id
			), rated AS (
				SELECT m.kind,m.model,max(CASE WHEN m.verdict='star' THEN m.id END) newest,sum(m.verdict='star') likes,count(*) ratings
				FROM stacked s JOIN media m ON m.id=s.media_id
				WHERE m.account_id=?1 AND m.verdict IN ('star','hide') AND m.deleted_at IS NULL AND m.model<>'' AND m.kind IN ('image','video','audio')
				GROUP BY m.kind,m.model,s.names HAVING ratings>=?2 AND likes>0
			) SELECT r.kind,r.model,m.settings,r.likes,r.ratings FROM rated r JOIN media m ON m.id=r.newest ORDER BY m.id DESC`, account, minRated)
		if err != nil {
			return err
		}
		out, err = database.Collect(rows, func(rows *sql.Rows) (likedRecipe, error) {
			var r likedRecipe
			var raw []byte
			if err := rows.Scan(&r.Kind, &r.Model, &raw, &r.Liked, &r.Rated); err != nil {
				return r, err
			}
			err := json.Unmarshal(raw, &r.Settings)
			// The shape, length and edit strength suited that one picture, not the combination.
			r.Settings = r.Settings.Reusable()
			r.Settings.Size, r.Settings.Aspect, r.Settings.Seconds, r.Settings.Strength = "", "", nil, nil
			return r, err
		})
		out = slices.DeleteFunc(out, func(r likedRecipe) bool { return likelyRate(r.Liked, r.Rated) <= average })
		return err
	})
	slices.SortStableFunc(out, func(x, y likedRecipe) int {
		return cmp.Compare(likelyRate(y.Liked, y.Rated), likelyRate(x.Liked, x.Rated))
	})
	return out, err
}

// combination is a recipe's kind, model and LoRAs, by which a suggestion counts as saved.
func combination(kind, model string, loras []provenance.LoRA) string {
	names := make([]string, len(loras))
	for i, l := range loras {
		names[i] = l.Name
	}
	slices.Sort(names)
	return strings.Join(append([]string{kind, model}, names...), "\n")
}

// recipes lists the account's recipes and the combinations it may like to save.
func (l library) recipes(ctx context.Context, a accounts.Account, _ plugin.None) (recipeList, error) {
	out := recipeList{Items: []Recipe{}, Suggestions: []likedRecipe{}}
	saved, err := l.Store.Settings.Recipes(ctx, a.ID)
	if err != nil {
		return out, err
	}
	liked, err := likedRecipes(ctx, l.Store, a.ID)
	if err != nil || len(saved)+len(liked) == 0 {
		return out, err
	}
	o, err := newOffered(ctx, l.Services, a)
	if err != nil {
		return out, err
	}
	if out.Items, err = o.recipes(ctx, saved); err != nil {
		return out, err
	}
	have := map[string]bool{}
	for _, r := range saved {
		have[combination(r.Kind, r.Model, r.Settings.LoRAs)] = true
	}
	for _, r := range liked {
		loras := r.Settings.LoRAs
		if len(out.Suggestions) < maxSuggestions && !have[combination(r.Kind, r.Model, loras)] && o.allows(r.Kind, r.Model, loras) &&
			o.lists(r.Kind, r.Model) && len(o.missing(ctx, r.Kind, r.Model, loras)) == 0 {
			out.Suggestions = append(out.Suggestions, r)
		}
	}
	return out, nil
}

func (l library) saveRecipe(ctx context.Context, a accounts.Account, in settings.Recipe) (settings.Recipe, error) {
	saved, err := l.Store.Settings.SaveRecipe(ctx, a.ID, in)
	if errors.Is(err, settings.ErrRecipe) {
		return saved, plugin.InputError(err.Error())
	}
	if err == nil {
		settings.RecipesChanged.Publish(l.Publish, a.ID, struct{}{})
	}
	return saved, err
}

type recipeName struct {
	Name string `json:"-" query:"name"`
}

func (l library) deleteRecipe(ctx context.Context, a accounts.Account, in recipeName) (plugin.None, error) {
	if err := l.Store.Settings.DeleteRecipe(ctx, a.ID, in.Name); err != nil {
		return plugin.None{}, plugin.Missing(err, "Recipe not found")
	}
	settings.RecipesChanged.Publish(l.Publish, a.ID, struct{}{})
	return plugin.None{}, nil
}

func (l library) recipeTools() map[string]plugin.Tool {
	return map[string]plugin.Tool{
		"recipes": {Title: "Recipes", Mutates: true, Call: l.recipesTool, InputSchema: plugin.Schema(readAction(`"list","save"`, "list (default) the user's recipes and the combinations they like most, or save one, over any of the same name; save only when asked.")+`,
"name":{"type":"string","maxLength":60,"description":"save: the recipe's name."},
"id":{"type":"integer","description":"save: a gallery item whose model, LoRAs and settings to keep."},
"kind":{"enum":["image","video","audio"],"description":"save without id: what it makes; image when left out."},
"model":{"type":"string","description":"save without id: the model's ID from models."},
"settings":{"type":"object","description":"save: settings by Studio's names, over the item's: size, seconds, steps, guidance, sampler, scheduler, quality, loras as [{name, strength}]."}`, ""),
			Description: "List or save the user's recipes: a model, LoRAs, strengths and settings under a name, without a prompt or seed; one without a model is LoRAs for any model. Run one by passing its name as recipe to generate or reuse."},
		"delete_recipe": {Title: "Delete Recipe", Mutates: true, Destructive: true, MCPOnly: true, Call: l.deleteRecipeTool,
			InputSchema: plugin.Schema(`"name":{"type":"string","description":"The recipe."}`, `"name"`),
			Description: "Delete a saved recipe. Only when the user asks."},
	}
}

func (l library) deleteRecipeTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct{ Name string }
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if _, err := l.deleteRecipe(ctx, a, recipeName{args.Name}); err != nil {
		return nil, err
	}
	return map[string]string{"deleted": args.Name}, nil
}

func (l library) recipesTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action   string          `json:"action"`
		Name     string          `json:"name"`
		ID       int64           `json:"id"`
		Kind     string          `json:"kind"`
		Model    string          `json:"model"`
		Settings json.RawMessage `json:"settings"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	switch args.Action {
	case "", "list":
		return l.recipes(ctx, a, plugin.None{})
	case "save":
		r := settings.Recipe{Name: args.Name, Kind: cmp.Or(args.Kind, "image"), Model: args.Model}
		if args.ID != 0 {
			item, err := l.Store.Items.Media(ctx, a.ID, args.ID)
			if err != nil {
				return nil, plugin.Missing(err, "Gallery item not found")
			}
			r.Kind, r.Model, r.Settings = item.Kind, item.Model, item.Settings
		}
		if len(args.Settings) > 0 {
			if err := plugin.Arguments(args.Settings, &r.Settings); err != nil {
				return nil, err
			}
		}
		o, err := newOffered(ctx, l.Services, a)
		if err != nil {
			return nil, err
		}
		if card, ok := o.cards[r.Model]; r.Model != "" && (!o.lists(r.Kind, r.Model) || ok && card.Kind != r.Kind && card.Kind != "unknown") {
			return nil, plugin.InputError("there is no " + r.Kind + " model " + r.Model + "; use an id from models")
		}
		if gone := o.missing(ctx, r.Kind, r.Model, r.Settings.LoRAs); len(gone) > 0 {
			return nil, plugin.InputError(r.Model + " has no LoRA named " + strings.Join(gone, " or ") + "; choose from loras")
		}
		return l.saveRecipe(ctx, a, r)
	}
	return nil, plugin.Choose([]string{"list", "save"})
}
