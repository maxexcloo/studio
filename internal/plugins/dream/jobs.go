package dream

import (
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

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugins/taste"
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
func (s *service) makeJobs(ctx context.Context, a store.Account, c card, models []string, seconds int, catalogue map[string][]string) ([]store.Job, error) {
	var in inputs
	if len(c.Inputs) > 0 {
		if err := json.Unmarshal(c.Inputs, &in); err != nil {
			return nil, err
		}
	}
	var p *project
	var scores map[string]float64
	var loras library.LoRAs
	families, err := s.families(ctx)
	if err != nil {
		return nil, err
	}
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		if loras, err = s.readLoRAs(ctx, tx); err != nil {
			return err
		}
		if scores, err = axisScores(ctx, tx, a.ID); err != nil || c.ProjectID == nil {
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
	// A remaster's model is its point; a side's model is what its comparison asks about; an extend
	// continues its clip on the clip's own model.
	fixed := c.Source == "remaster" || c.Source == "comparison" || c.Source == "extend"
	if in.Model != "" && fixed && !slices.Contains(models, in.Model) {
		return nil, errLimits
	}
	if c.Source == "extend" {
		// The clip is extended from its real last frame, kept in the gallery as its reference.
		clip, err := s.Store.Media(ctx, a.ID, in.SourceID)
		if err != nil || clip.DeletedAt != nil {
			return nil, errSource
		}
		frame, err := s.Media.SaveFrame(ctx, clip, -0.1)
		if err != nil {
			return nil, errSource
		}
		in.References = []int64{frame.ID}
	}
	set, err := s.cardSet(ctx, a.ID, c.ID)
	if err != nil {
		return nil, err
	}
	jobs := make([]store.Job, 0, c.Members)
	seed := rand.Uint32()
	steering, err := taste.SteeringFor(ctx, s.Store, a.ID, "dream")
	if err != nil {
		return nil, err
	}
	// What comparisons taught steers ideas only while Dream's taste is on.
	learnt := steering.On && (c.Source == "taste" || c.Source == "explore")
	model := pickModel(models, scores)
	for i := range c.Members {
		params := map[string]any{}
		maps.Copy(params, in.Params)
		memberModel := model
		if c.Members > 1 && len(in.Sides) == 0 && in.Model == "" {
			memberModel = models[(slices.Index(models, model)+i)%len(models)]
		}
		if in.Model != "" && slices.Contains(models, in.Model) {
			memberModel = in.Model
		}
		memberSeed := uint64(seed) + uint64(i)
		prompt := c.Prompt
		if i < len(in.Sides) {
			memberSeed = uint64(seed)
			if in.Sides[i].Model != "" {
				if !slices.Contains(models, in.Sides[i].Model) {
					return nil, errLimits
				}
				memberModel = in.Sides[i].Model
			}
			maps.Copy(params, in.Sides[i].Params)
		}
		if i < len(in.Prompts) {
			prompt = in.Prompts[i]
		}
		if learnt && c.Kind == "image" {
			prefer(params, memberModel, scores, catalogue[memberModel], rand.Float64())
		}
		fitLoRAs(params, loras, prompt, families[memberModel])
		params["prompt"], params["seed"] = prompt, memberSeed
		if c.Kind == "video" && seconds > 0 {
			params["seconds"] = strconv.Itoa(seconds)
		}
		request, err := json.Marshal(params)
		if err != nil {
			return nil, fmt.Errorf("encode Dream input: %w", err)
		}
		job := store.Job{Kind: c.Kind, Provider: c.Provider, Model: memberModel, Request: request, ParentID: c.SourceID, SetID: &set, Origin: "dream",
			Action: cardActions[c.Source]}
		for _, id := range in.References {
			job.References = append(job.References, store.Reference{ID: id})
		}
		if c.ProjectID != nil {
			job.OriginRef = strconv.FormatInt(*c.ProjectID, 10)
		}
		if p != nil {
			if job, err = s.constrain(ctx, a, job, *p, i); err != nil {
				return nil, err
			}
		}
		jobs = append(jobs, job)
	}
	return jobs, nil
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
func (s *service) constrain(ctx context.Context, a store.Account, job store.Job, p project, index int) (store.Job, error) {
	prepared, err := s.Queue.Prepare(ctx, a, job)
	if err != nil {
		return job, err
	}
	var params map[string]any
	if err := json.Unmarshal(prepared.Request, &params); err != nil {
		return job, err
	}
	applyLimits(params, p, job.Kind, a.Access.Features["loras"], index)
	job.Request, err = json.Marshal(params)
	return job, err
}

// applyLimits sets a request's LoRAs (adding a favourite when none is set), ranges, size and
// transparency from a project's limits, whether or not the model's defaults name them.
func applyLimits(params map[string]any, p project, kind string, loraAccess bool, index int) {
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
		width, height := radiance.Size(size)
		if width == 0 || height == 0 {
			width, height = 1024, 1024
		}
		params["size"] = aspectSize(width*height, c.Aspects[index%len(c.Aspects)])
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

// aspectSize is a size of about this many pixels in an orientation, in multiples of 16.
func aspectSize(area int, aspect string) string {
	ratio := map[string]float64{"landscape": 3.0 / 2, "portrait": 2.0 / 3, "square": 1}[aspect]
	width := math.Round(math.Sqrt(float64(area)*ratio)/16) * 16
	height := math.Round(float64(area)/width/16) * 16
	return fmt.Sprintf("%dx%d", int(width), int(height))
}
