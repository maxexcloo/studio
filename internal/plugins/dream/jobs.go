package dream

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/motion"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

func labels(c card) []string {
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	out := make([]string, c.Members)
	for i := range out {
		if i < len(in.Sides) {
			out[i] = in.Sides[i].Label
		}
	}
	return out
}

// makeJobs builds a card's jobs, keeping a project card within its project's limits.
func (s *service) makeJobs(ctx context.Context, a store.Account, c card, models []string, families map[string]string, cards map[string]queue.Capabilities,
	seconds int, lean leaning) ([]store.Job, error) {
	var in inputs
	if len(c.Inputs) > 0 {
		if err := json.Unmarshal(c.Inputs, &in); err != nil {
			return nil, err
		}
	}
	var p *project
	var characters []store.Character
	var scores map[string]float64
	var loras library.LoRAs
	var m mix
	// A card names its jobs and their results until each is described: as its source is titled, else as
	// its writer titled it, else as the liked result it was drawn from.
	title := in.Title
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if c.SourceID != nil {
			var named string
			if err = tx.QueryRowContext(ctx, "SELECT title FROM media WHERE account_id = ? AND id = ?", a.ID, *c.SourceID).Scan(&named); err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			title = cmp.Or(named, title)
		} else if title == "" && c.Source == "taste" && len(in.Likes) > 0 {
			if err = tx.QueryRowContext(ctx, "SELECT title FROM media WHERE account_id = ? AND prompt = ? AND title <> '' AND verdict = 'star' ORDER BY id DESC LIMIT 1", a.ID, in.Likes[0]).Scan(&title); err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
		}
		if loras, err = library.ReadLoRAs(ctx, tx); err != nil {
			return err
		}
		if characters, err = store.CharactersByID(ctx, tx, a.ID, in.Characters); err != nil {
			return err
		}
		if m, err = readMix(ctx, tx, a.ID, c.Kind); err != nil {
			return err
		}
		if m.added, err = library.ModelsAdded(ctx, tx); err != nil {
			return err
		}
		if err = s.keepRun(ctx, tx, a.ID, c.Kind, &m); err != nil {
			return err
		}
		m.lean = lean
		if err = s.steerByQuality(ctx, tx, a.ID, &m); err != nil {
			return err
		}
		if scores, err = axisScores(ctx, tx, a.ID, s.Compare(), 0); err != nil || c.ProjectID == nil {
			return err
		}
		found, err := getProject(ctx, tx, a.ID, *c.ProjectID)
		// An archived project no longer constrains its cards.
		if err == nil && !found.Archived {
			p = &found
		}
		if errors.Is(err, sql.ErrNoRows) {
			err = nil
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	if p != nil && len(p.Constraints.Models) > 0 {
		models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
		if len(models) == 0 {
			return nil, errLimits
		}
	}
	if c.Kind == "video" && (len(in.References) > 0 || c.Source == "extend") {
		if models = framed(models, cards, in.Roles); len(models) == 0 {
			return nil, errLimits
		}
	}
	// A remaster's model is its point; a side's model is what its comparison asks about; an extend
	// continues its clip on the clip's own model; a change edits on an editing model or recreates
	// on its source's.
	fixed := c.Source == "remaster" || c.Source == "comparison" || c.Source == "extend" || c.Source == "change"
	if in.Model != "" && fixed && !slices.Contains(models, in.Model) {
		return nil, errLimits
	}
	if c.Source == "extend" {
		// Every member continues the clip from the one last frame.
		start := store.Job{Kind: "video", References: []store.Reference{{ID: in.SourceID}}}
		if err := s.Media.Extend(ctx, a.ID, &start); err != nil || start.Action != "extend" {
			return nil, errSource
		}
		in.References = []int64{start.References[0].ID}
	}
	set, err := s.cardSet(ctx, a.ID, c.ID)
	if err != nil {
		return nil, err
	}
	var source store.Media
	var made store.PromptHistory
	if c.SourceID != nil {
		if source, err = s.Store.Media(ctx, a.ID, *c.SourceID); err == nil {
			made, err = s.Store.MediaPromptHistory(ctx, a.ID, source.ID)
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	project := ""
	if p != nil {
		project = p.Name
	}
	jobs := make([]store.Job, 0, c.Members)
	seed := rand.Uint32()
	// A new idea's model was drawn with it; other cards without one draw theirs now.
	model := in.Model
	if !slices.Contains(models, model) {
		model = m.model(models, scores, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64())))
	}
	for i := range c.Members {
		params := map[string]any{}
		maps.Copy(params, in.Params)
		memberModel := model
		if c.Members > 1 && len(in.Sides) == 0 && in.Model == "" {
			memberModel = models[(slices.Index(models, model)+i)%len(models)]
		}
		memberSeed := uint64(seed) + uint64(i)
		prompt := c.Prompt
		if i < len(in.Sides) {
			// A comparison's sides share a seed; a love pair's takes each have their own.
			if c.Source != "love" {
				memberSeed = uint64(seed)
			}
			if in.Sides[i].Model != "" {
				if !slices.Contains(models, in.Sides[i].Model) {
					return nil, errLimits
				}
				memberModel = in.Sides[i].Model
			}
			maps.Copy(params, in.Sides[i].Params)
		}
		named := names(stackOf(params["loras"]))
		if i < len(in.Prompts) {
			prompt = in.Prompts[i]
		}
		withoutUnwanted(params, lean)
		fits := func(stack []string) bool {
			ok, _ := s.Radiance.LoRAFits(ctx, memberModel, stack...)
			return ok
		}
		fitLoRAs(params, loras, prompt, families[memberModel], fits)
		params["prompt"] = completePrompt(lean.steering, prompt)
		negative, _ := params["negative_prompt"].(string)
		history := c.history(in, i, source, made, project, negative)
		// A recreated change keeps its source's seed.
		if _, kept := params["seed"]; !kept || c.Source != "change" {
			params["seed"] = memberSeed
		}
		if c.Kind == "image" {
			if card, ok := cards[memberModel]; ok {
				fitModelParams(params, card, memberModel != in.Model || c.Source == "comparison" || c.Source == "love")
			}
		}
		if c.Kind == "video" {
			clipSettings(params, cards[memberModel], seconds)
		}
		people := castReferences(c.Kind, characters, cards[memberModel])
		if _, sized := params["size"]; c.Kind == "image" && len(people) > 0 && !sized && cards[memberModel].DefaultSize != "" {
			// An edit that names no size takes its last reference's shape, such as a turnaround's.
			params["size"] = cards[memberModel].DefaultSize
		}
		request, err := json.Marshal(params)
		if err != nil {
			return nil, fmt.Errorf("encode Dream input: %w", err)
		}
		job := store.Job{Kind: c.Kind, Provider: c.Provider, Model: memberModel, Request: request, ParentID: c.SourceID, SetID: &set, Origin: "dream",
			Action: cmp.Or(in.Mode, cardActions[c.Source]), ResultTitle: title}
		for i, id := range in.References {
			ref := store.Reference{ID: id, Muted: slices.Contains(in.Muted, id)}
			if i < len(in.Roles) {
				ref.Role = in.Roles[i]
			}
			job.References = append(job.References, ref)
		}
		job.References = append(job.References, people...)
		if len(characters) > 0 {
			job.Characters = store.CharacterIDs(characters)
		}
		if c.ProjectID != nil {
			job.OriginRef = strconv.FormatInt(*c.ProjectID, 10)
		}
		if c.Kind == "image" && cards[memberModel].Negative {
			s.steerNegative(ctx, a, &job, lean.steering.Phrases())
		}
		if p != nil {
			if job, err = s.constrain(ctx, a, job, *p, i, cards[memberModel]); err != nil {
				return nil, err
			}
			// The limits may add a favourite or a default, so the fit is checked again.
			if job.Request, err = refit(job.Request, loras, prompt, families[memberModel], fits); err != nil {
				return nil, err
			}
		}
		steered := store.SettingsOf(job.Request, nil, nil).Negative
		kind := store.StepDefaults
		if finished := params["prompt"].(string); finished != prompt || len(lean.steering.Phrases()) > 0 {
			kind = store.StepTaste
		}
		job.History = history.With(store.PromptStep{Step: kind, Prompt: params["prompt"].(string), Negative: steered})
		// A comparison asks about what its sides name, so one that would run without a LoRA isn't made.
		if c.Source == "comparison" && !carries(job.Request, named) {
			return nil, errLoRAs
		}
		// Nor is one whose sides would run the same request, which shows the same result on each.
		if c.Source == "comparison" && slices.ContainsFunc(jobs, func(other store.Job) bool {
			return other.Model == job.Model && bytes.Equal(other.Request, job.Request)
		}) {
			return nil, errSame
		}
		jobs = append(jobs, job)
	}
	return jobs, nil
}

// framed are the video models that can start from a picture, and end on one where roles name an end
// frame; a model without a card is left to try.
func framed(models []string, cards map[string]queue.Capabilities, roles []string) []string {
	needsEnd := slices.Contains(roles, "end")
	return slices.DeleteFunc(slices.Clone(models), func(m string) bool {
		card, ok := cards[m]
		return ok && (!card.StartFrame || needsEnd && !card.EndFrame)
	})
}

// completePrompt applies Taste's Always phrases without corrupting MiniMax H3's trailing
// overall_soundscape / non_diegetic_music sections.
func completePrompt(s taste.Steering, prompt string) string {
	if i := strings.Index(prompt, "\noverall_soundscape:"); i >= 0 {
		cut := i
		for cut > 0 && prompt[cut-1] == '\n' {
			cut--
		}
		return s.Complete(prompt[:cut]) + prompt[cut:]
	}
	return s.Complete(prompt)
}

// carries reports whether a request still loads every LoRA named.
func carries(request json.RawMessage, named []string) bool {
	var params struct {
		LoRAs []lora `json:"loras"`
	}
	_ = json.Unmarshal(request, &params)
	kept := names(params.LoRAs)
	return !slices.ContainsFunc(named, func(name string) bool { return !slices.Contains(kept, name) })
}

// defaultNegative protects guided image models against blur and artifacts when their model
// record omits a default negative prompt.
const defaultNegative = "blurry, low quality, artifacts"

// fitModelParams keeps carried image parameters safe for the target model: drops guidance outside
// the model's recommended range (so CFG-3 and CFG-1 models never bleed into one another) and scales
// carried sizes to the target model's native pixel budget and size multiple.
func fitModelParams(params map[string]any, card queue.Capabilities, crossModel bool) {
	if g, set := number(params["guidance_scale"]); set && len(card.GuidanceRange) == 2 {
		if g < card.GuidanceRange[0] || g > card.GuidanceRange[1] {
			delete(params, "guidance_scale")
		}
	}
	size, _ := params["size"].(string)
	w, h := radiance.Size(size)
	if w <= 0 || h <= 0 {
		return
	}
	dw, dh := radiance.Size(card.DefaultSize)
	nativePixels := dw * dh
	badMultiple := card.SizeMultiple > 0 && (w%card.SizeMultiple != 0 || h%card.SizeMultiple != 0)
	overMax := card.MaxPixels > 0 && w*h > card.MaxPixels
	areaMismatch := crossModel && nativePixels > 0 && (w*h*4 < nativePixels*3 || w*h*3 > nativePixels*4)
	if badMultiple || overMax || areaMismatch {
		pixels := cmp.Or(nativePixels, w*h)
		if fitted := card.Fit(float64(w)/float64(h), pixels); fitted != "" {
			params["size"] = fitted
		}
	}
}

// steerNegative adds what the account's Taste never includes to an image job's negative prompt,
// after the model's own default (or defaultNegative when none is configured).
func (s *service) steerNegative(ctx context.Context, a store.Account, job *store.Job, never []string) {
	var params map[string]any
	if json.Unmarshal(job.Request, &params) != nil {
		return
	}
	negative, set := params["negative_prompt"].(string)
	if !set {
		if prepared, err := s.Queue.Prepare(ctx, a, *job); err == nil {
			var defaults struct {
				Negative string `json:"negative_prompt"`
			}
			_ = json.Unmarshal(prepared.Request, &defaults)
			negative = defaults.Negative
		}
	}
	base := strings.TrimSpace(negative)
	if base == "" {
		base = defaultNegative
	}
	params["negative_prompt"] = strings.TrimPrefix(strings.Join(append([]string{base}, never...), ", "), ", ")
	job.Request, _ = json.Marshal(params)
}

// clipLengths are the lengths in seconds Dream draws a clip's from, shortest first, where Settings ›
// Defaults sets none and the model's card states what it makes. The longest the card allows takes
// longerShare of the draws, so clips lean long.
var clipLengths = []float64{5, 8, 10}

const longerShare = 0.7

// longLengths are the lengths in seconds a long clip draws from, on a model whose card continues a
// clip past its usual longest; longShareFor picks how often Dream's own clips on such a model are
// long, each a scene of several beats.
var longLengths = []float64{15, 20, 30, 45}

func longShareFor(frequency string) float64 {
	switch frequency {
	case "off":
		return 0
	case "often":
		return 0.35
	default:
		return 0.2
	}
}

// longClip makes a clip long according to frequency (off, sometimes, often), only where the model's
// card generates that length in a single window (MaxFrames) rather than rolling-window repetition.
func longClip(params map[string]any, card queue.Capabilities, frequency string) {
	l := card.Length
	share := longShareFor(frequency)
	if l == nil || l.FPS <= 0 || share <= 0 || rand.Float64() >= share {
		return
	}
	lengths := slices.DeleteFunc(slices.Clone(longLengths), func(s float64) bool { return s*l.FPS > float64(l.MaxFrames) })
	if len(lengths) > 0 {
		params["seconds"] = strconv.Itoa(int(lengths[rand.IntN(len(lengths))]))
	}
}

// clipSettings sets a clip's length: Settings › Models' length, else one the model's card makes
// drawn from clipLengths, unless the card carries its source's; either is cut to the longest the
// model makes. A clip drawn long stays long on a model that makes it.
func clipSettings(params map[string]any, card queue.Capabilities, seconds int) {
	_, carried := params["seconds"]
	had, _ := number(params["seconds"])
	l := card.Length
	long := func(s float64) bool {
		return s >= motion.LongSeconds && l != nil && s*l.FPS <= float64(l.MaxLongFrames)
	}
	if seconds > 0 && !long(had) {
		params["seconds"], had, carried = strconv.Itoa(seconds), float64(seconds), true
	}
	switch {
	case l == nil || l.FPS <= 0 || long(had):
	case carried && had*l.FPS > float64(l.MaxFrames):
		params["seconds"] = strconv.Itoa(int(float64(l.MaxFrames) / l.FPS))
	case !carried:
		lengths := slices.DeleteFunc(slices.Clone(clipLengths), func(s float64) bool {
			frames := s * l.FPS
			return frames > float64(l.MaxFrames) || frames < float64(l.MinFrames)
		})
		if len(lengths) > 0 {
			pick := len(lengths) - 1
			if rand.Float64() >= longerShare {
				pick = rand.IntN(len(lengths))
			}
			params["seconds"] = strconv.Itoa(int(lengths[pick]))
		}
	}
}

// withoutUnwanted leaves out of a request's LoRAs those the person never wants or hides.
func withoutUnwanted(params map[string]any, lean leaning) {
	entries, _ := params["loras"].([]any)
	if len(entries) == 0 {
		return
	}
	kept := slices.DeleteFunc(slices.Clone(entries), func(entry any) bool {
		name, _ := entry.(string)
		if l, ok := entry.(map[string]any); ok {
			name, _ = l["name"].(string)
		} else if i := strings.LastIndex(name, ":"); i > 0 {
			if _, err := strconv.ParseFloat(name[i+1:], 64); err == nil {
				name = name[:i]
			}
		}
		return !lean.allows("lora:" + name)
	})
	if len(kept) == 0 {
		delete(params, "loras")
		return
	}
	params["loras"] = kept
}

// cardSet returns the staged set a card's results join, making it the first time.
func (s *service) cardSet(ctx context.Context, account, card int64) (int64, error) {
	var set *int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT set_id FROM dream_cards WHERE id=? AND account_id=?", card, account).Scan(&set); err != nil || set != nil {
			return err
		}
		created, err := store.NewSet(ctx, tx, account, "dream", true)
		if err == nil {
			set = &created
			_, err = tx.ExecContext(ctx, "UPDATE dream_cards SET set_id=? WHERE id=?", created, card)
		}
		return err
	})
	if err != nil {
		return 0, err
	}
	return *set, nil
}

// constrain keeps a project card's request within the project's limits.
func (s *service) constrain(ctx context.Context, a store.Account, job store.Job, p project, index int, card queue.Capabilities) (store.Job, error) {
	prepared, err := s.Queue.Prepare(ctx, a, job)
	if err != nil {
		return job, err
	}
	var params map[string]any
	if err := json.Unmarshal(prepared.Request, &params); err != nil {
		return job, err
	}
	applyLimits(params, p, job.Kind, a.Access.Features["loras"], index, card)
	job.Request, err = json.Marshal(params)
	return job, err
}

// refit drops from a finished request the LoRAs its model can't take.
func refit(request json.RawMessage, loras library.LoRAs, prompt, family string, fits func([]string) bool) (json.RawMessage, error) {
	var params map[string]any
	if err := json.Unmarshal(request, &params); err != nil {
		return nil, err
	}
	fitLoRAs(params, loras, prompt, family, fits)
	return json.Marshal(params)
}

// applyLimits sets a request's LoRAs (adding a favourite when none is set), ranges, size and
// transparency from a project's limits, whether or not the model's defaults name them.
func applyLimits(params map[string]any, p project, kind string, loraAccess bool, index int, card queue.Capabilities) {
	c := p.Constraints
	loras, _ := params["loras"].([]any)
	if c.NoLoRAs {
		loras = nil
	} else if len(c.LoRAs) > 0 {
		loras = slices.DeleteFunc(loras, func(l any) bool {
			entry, _ := l.(map[string]any)
			name, _ := entry["name"].(string)
			return !slices.Contains(c.LoRAs, name)
		})
	}
	if len(loras) == 0 && !c.NoLoRAs && loraAccess {
		for _, favourite := range p.Brief.LoRAs {
			if len(c.LoRAs) == 0 || slices.Contains(c.LoRAs, favourite) {
				loras = []any{map[string]any{"name": favourite, "weight": 1}}
				break
			}
		}
	}
	if len(loras) > 0 {
		params["loras"] = loras
	} else {
		delete(params, "loras")
		delete(params, "lora")
	}
	for name, r := range c.Ranges {
		key := rangeParams[name]
		if key == "n" || (key == "seconds") != (kind == "video") {
			continue
		}
		value, known := number(params[key])
		switch {
		case !known && r.Min != nil && r.Max != nil:
			value = (*r.Min + *r.Max) / 2
		case !known && r.Min != nil:
			value = *r.Min
		case !known:
			value = *r.Max
		}
		if r.Min != nil {
			value = max(value, *r.Min)
		}
		if r.Max != nil {
			value = min(value, *r.Max)
		}
		if key == "guidance_scale" {
			params[key] = math.Round(value*10) / 10
		} else if key == "seconds" {
			params[key] = strconv.Itoa(int(math.Round(value)))
		} else {
			params[key] = math.Round(value)
		}
	}
	resolutions := c.Resolutions.of(kind)
	if len(resolutions) > 0 || len(c.Aspects) > 0 {
		delete(params, "target")
	}
	if len(resolutions) > 0 {
		params["size"] = resolutions[index%len(resolutions)]
	} else if len(c.Aspects) > 0 {
		size, _ := params["size"].(string)
		width, height := radiance.Size(cmp.Or(size, card.DefaultSize))
		if width == 0 || height == 0 {
			width, height = 1024, 1024
		}
		ratio, _ := parseAspect(c.Aspects[index%len(c.Aspects)])
		params["size"] = card.Fit(ratio, width*height)
	}
	if c.Transparent != nil && kind == "image" {
		params["background"] = map[bool]string{true: "transparent", false: "opaque"}[*c.Transparent]
	}
}

// number reads a request number, which seconds carry as text.
func number(value any) (float64, bool) {
	switch v := value.(type) {
	case float64:
		return v, true
	case string:
		n, err := strconv.ParseFloat(v, 64)
		return n, err == nil
	}
	return 0, false
}

// countWithin keeps a variations count within a project's count range.
func countWithin(count int, c constraints) int {
	r, ok := c.Ranges["count"]
	if !ok {
		return count
	}
	if r.Min != nil {
		count = max(count, int(math.Ceil(*r.Min)))
	}
	if r.Max != nil {
		count = min(count, int(*r.Max))
	}
	return max(1, min(8, count))
}
