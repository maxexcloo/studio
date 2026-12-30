package generate

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"

	libraryloras "github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/requests"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/queue/capability"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// MakeJobs builds a card's jobs, keeping a project card within its project's limits.
func (s *Service) MakeJobs(ctx context.Context, a accounts.Account, c wire.Card, models []string, families map[string]string, cards map[string]capability.Set,
	seconds int, lean learn.Leaning) ([]jobs.Job, error) {
	var in wire.Inputs
	if len(c.Inputs) > 0 {
		if err := json.Unmarshal(c.Inputs, &in); err != nil {
			return nil, err
		}
	}
	var p *wire.Project
	var cast []characters.Character
	var scores map[string]float64
	var loras libraryloras.LoRAs
	var m learn.Mix
	// A card names its jobs and their results until each is described: as its source is titled, else as
	// its writer titled it, else as the liked result it was drawn from.
	title := in.Title
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		// A saved card's writer titles it, as its source's title is whatever it was posted under.
		if c.SourceID != nil && c.Source != "saved" {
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
		if loras, err = libraryloras.Read(ctx, tx); err != nil {
			return err
		}
		if cast, err = characters.CharactersByID(ctx, tx, a.ID, in.Characters); err != nil {
			return err
		}
		if m, err = learn.ReadMix(ctx, tx, a.ID, c.Kind); err != nil {
			return err
		}
		if m.Added, err = modelrecords.Added(ctx, tx); err != nil {
			return err
		}
		if err = s.learn.KeepRun(ctx, tx, a.ID, c.Kind, &m); err != nil {
			return err
		}
		m.Lean = lean
		if err = s.quality.SteerByQuality(ctx, tx, a.ID, &m); err != nil {
			return err
		}
		if scores, err = learn.AxisScores(ctx, tx, a.ID, s.Compare(), 0); err != nil || c.ProjectID == nil {
			return err
		}
		found, err := projects.GetProject(ctx, tx, a.ID, *c.ProjectID)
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
			return nil, ErrLimits
		}
	}
	if c.Kind == "video" && (len(in.References) > 0 || c.Source == "extend") {
		if models = requests.Framed(models, cards, in.Roles); len(models) == 0 {
			return nil, ErrLimits
		}
	}
	// A remaster's model is its point; a side's model is what its comparison asks about; an extend
	// continues its clip on the clip's own model; a change edits on an editing model or recreates
	// on its source's.
	fixed := c.Source == "remaster" || c.Source == "comparison" || c.Source == "extend" || c.Source == "change"
	if in.Model != "" && fixed && !slices.Contains(models, in.Model) {
		return nil, ErrLimits
	}
	if c.Source == "extend" {
		// Every member continues the clip from the one last frame.
		start := jobs.Job{Kind: "video", References: []provenance.Reference{{ID: in.SourceID}}}
		if err := s.Media.Extend(ctx, a.ID, &start); err != nil || start.Action != "extend" {
			return nil, ErrSource
		}
		in.References = []int64{start.References[0].ID}
	}
	set, err := s.CardSet(ctx, a.ID, c.ID)
	if err != nil {
		return nil, err
	}
	var source items.Media
	var made provenance.PromptHistory
	if c.SourceID != nil {
		if source, err = s.Store.Items.Media(ctx, a.ID, *c.SourceID); err == nil {
			made, err = s.Store.Items.MediaPromptHistory(ctx, a.ID, source.ID)
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
	}
	project := ""
	if p != nil {
		project = p.Name
	}
	batch := make([]jobs.Job, 0, c.Members)
	seed := rand.Uint32()
	// A new idea's model was drawn with it; other cards without one draw theirs now.
	model := in.Model
	if !slices.Contains(models, model) {
		model = m.Model(models, scores, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64())))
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
					return nil, ErrLimits
				}
				memberModel = in.Sides[i].Model
			}
			maps.Copy(params, in.Sides[i].Params)
		}
		named := learn.Names(learn.StackOf(params["loras"]))
		if i < len(in.Prompts) {
			prompt = in.Prompts[i]
		}
		requests.WithoutUnwanted(params, lean)
		fits := func(stack []string) bool {
			ok, _ := s.Radiance.LoRAFits(ctx, memberModel, stack...)
			return ok
		}
		learn.FitLoRAs(params, loras, prompt, families[memberModel], fits)
		params["prompt"] = lean.Steering.Complete(prompt)
		negative, _ := params["negative_prompt"].(string)
		history := c.History(in, i, source, made, project, negative)
		// A recreated change keeps its source's seed.
		if _, kept := params["seed"]; !kept || c.Source != "change" {
			params["seed"] = memberSeed
		}
		if c.Kind == "image" {
			if card, ok := cards[memberModel]; ok {
				requests.FitModelParams(params, card, memberModel != in.Model || c.Source == "comparison" || c.Source == "love")
			}
		}
		if c.Kind == "video" {
			requests.ClipSettings(params, cards[memberModel], seconds)
		}
		people := projects.CastReferences(c.Kind, cast, cards[memberModel])
		if _, sized := params["size"]; c.Kind == "image" && len(people) > 0 && !sized && cards[memberModel].DefaultSize != "" {
			// An edit that names no size takes its last reference's shape, such as a turnaround's.
			params["size"] = cards[memberModel].DefaultSize
		}
		request, err := json.Marshal(params)
		if err != nil {
			return nil, fmt.Errorf("encode Dream input: %w", err)
		}
		job := jobs.Job{Kind: c.Kind, Provider: c.Provider, Model: memberModel, Request: request, ParentID: c.SourceID, SetID: &set, Origin: "dream",
			Action: cmp.Or(in.Mode, cardActions[c.Source]), ResultTitle: title}
		for i, id := range in.References {
			ref := provenance.Reference{ID: id, Muted: slices.Contains(in.Muted, id)}
			if i < len(in.Roles) {
				ref.Role = in.Roles[i]
			}
			job.References = append(job.References, ref)
		}
		job.References = append(job.References, people...)
		if len(cast) > 0 {
			job.Characters = characters.CharacterIDs(cast)
		}
		if c.ProjectID != nil {
			job.OriginRef = strconv.FormatInt(*c.ProjectID, 10)
		}
		if c.Kind == "image" && cards[memberModel].Negative {
			s.steerNegative(ctx, a, &job, lean.Steering.Phrases())
		}
		if p != nil {
			if job, err = s.constrain(ctx, a, job, *p, i, cards[memberModel]); err != nil {
				return nil, err
			}
			// The limits may add a favourite or a default, so the fit is checked again.
			if job.Request, err = requests.Refit(job.Request, loras, prompt, families[memberModel], fits); err != nil {
				return nil, err
			}
		}
		steered := provenance.SettingsOf(job.Request, nil, nil).Negative
		kind := provenance.StepDefaults
		if finished := params["prompt"].(string); finished != prompt || len(lean.Steering.Phrases()) > 0 {
			kind = provenance.StepTaste
		}
		job.History = history.With(provenance.PromptStep{Step: kind, Prompt: params["prompt"].(string), Negative: steered})
		// A comparison asks about what its sides name, so one that would run without a LoRA isn't made.
		if c.Source == "comparison" && !requests.Carries(job.Request, named) {
			return nil, ErrLoRAs
		}
		// Nor is one whose sides would run the same request, which shows the same result on each.
		if c.Source == "comparison" && slices.ContainsFunc(batch, func(other jobs.Job) bool {
			return other.Model == job.Model && bytes.Equal(other.Request, job.Request)
		}) {
			return nil, ErrSame
		}
		batch = append(batch, job)
	}
	return batch, nil
}

// steerNegative adds what the account's Taste never includes to an image job's negative prompt,
// after the model's own default (or DefaultNegative when none is configured).
func (s *Service) steerNegative(ctx context.Context, a accounts.Account, job *jobs.Job, never []string) {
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
		base = requests.DefaultNegative
	}
	params["negative_prompt"] = strings.TrimPrefix(strings.Join(append([]string{base}, never...), ", "), ", ")
	job.Request, _ = json.Marshal(params)
}

// CardSet returns the staged set a card's results join, making it the first time.
func (s *Service) CardSet(ctx context.Context, account, card int64) (int64, error) {
	var set *int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "SELECT set_id FROM dream_cards WHERE id=? AND account_id=?", card, account).Scan(&set); err != nil || set != nil {
			return err
		}
		created, err := items.NewSet(ctx, tx, account, "dream", true)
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
func (s *Service) constrain(ctx context.Context, a accounts.Account, job jobs.Job, p wire.Project, index int, card capability.Set) (jobs.Job, error) {
	prepared, err := s.Queue.Prepare(ctx, a, job)
	if err != nil {
		return job, err
	}
	var params map[string]any
	if err := json.Unmarshal(prepared.Request, &params); err != nil {
		return job, err
	}
	requests.ApplyLimits(params, p, job.Kind, a.Access.Features["loras"], index, card)
	job.Request, err = json.Marshal(params)
	return job, err
}
