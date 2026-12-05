package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugins/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var (
	errNothing = errors.New("no Dream card fits today's allowance")
	errLimits  = errors.New("no configured Dream model meets the project's limits")
)

// inputs is what a card was made from, kept as its Why and read again when its jobs are built.
type inputs struct {
	Idea       string   `json:"idea,omitempty"`
	Project    string   `json:"project,omitempty"`
	Likes      []string `json:"likes,omitempty"`
	Styles     string   `json:"styles,omitempty"`
	Person     string   `json:"person,omitempty"`
	Axis       string   `json:"axis,omitempty"`
	Sides      []side   `json:"sides,omitempty"`
	Prompts    []string `json:"prompts,omitempty"`
	Model      string   `json:"model,omitempty"`
	References []int64  `json:"referenceIds,omitempty"`
	Steered    int64    `json:"steeredBy,omitempty"`
	SourceID   int64    `json:"sourceMedia,omitempty"`
}

// side is one variant of a comparison: same idea and seed, one setting changed.
type side struct {
	Label  string         `json:"label"`
	Model  string         `json:"model,omitempty"`
	Params map[string]any `json:"params,omitempty"`
}

var subjects = []string{
	"an observatory above a sea of clouds in blue twilight",
	"a ceramic market after rain, reflected in the cobblestones",
	"an abandoned railway reclaimed by yellow wildflowers",
	"an alpine lake beneath shifting ribbons of dawn light",
	"the silhouette of a lighthouse in wind-driven sea spray",
	"a sunlit courtyard of terracotta, climbing vines and patterned shadows",
	"a small boat drifting through bioluminescent coastal water",
	"a desert rock arch at dusk, under the first bright stars",
}

var framing = []string{
	"a wide composition with a clear foreground",
	"an off-centre subject and generous negative space",
	"a close composition with a tactile texture",
}
var lighting = []string{"soft diffused light", "a warm rim light", "cool reflected light", "long directional shadows"}

// seriesBeats vary a series' members around one idea.
var seriesBeats = []string{"Establish the scene in a wide view.", "Move closer to the main subject.",
	"Show a telling detail.", "End on a quiet closing moment."}

const seriesLength = 4

const defaultMotion = "Use natural motion and a deliberate camera move."

// category is the deck mix group a card's source belongs to.
func category(source string) string {
	switch source {
	case "comparison":
		return "comparison"
	case "revisit", "series", "remaster", "animate":
		return "existing"
	case "love":
		return ""
	}
	return "new"
}

// deckOrder lists the mix categories furthest below their share of the recent deck first, as
// legacy's deckOrder did.
func deckOrder(counts map[string]int, p personal) []string {
	mix := map[string]int{"new": p.MixNew, "comparison": p.MixComparisons, "existing": p.MixExisting}
	sum := float64(p.MixNew + p.MixComparisons + p.MixExisting)
	total := float64(counts["new"] + counts["comparison"] + counts["existing"])
	deficit := func(kind string) float64 {
		have := 0.0
		if total > 0 {
			have = float64(counts[kind]) / total
		}
		return float64(mix[kind])/sum - have
	}
	order := slices.DeleteFunc([]string{"new", "comparison", "existing"}, func(kind string) bool { return mix[kind] == 0 })
	slices.SortStableFunc(order, func(a, b string) int {
		switch da, db := deficit(a), deficit(b); {
		case da > db:
			return -1
		case da < db:
			return 1
		}
		return mix[b] - mix[a]
	})
	return order
}

// turn spreads a share of turns evenly: it is true for about share of consecutive values of n.
func turn(n int, share float64) bool {
	return math.Floor(float64(n+1)*share) > math.Floor(float64(n)*share)
}

// exploreShare is how often new ideas explore. Adaptive follows how well explored ideas keep
// against learnt ones; Familiar and Adventurous lean to either side.
func exploreShare(ctx context.Context, tx *sql.Tx, account int64, bias string) (float64, error) {
	const start, low, high = .3, .1, .6
	rates := map[bool][2]float64{}
	rows, err := tx.QueryContext(ctx, `SELECT c.source='explore',
		count(CASE WHEN EXISTS(SELECT 1 FROM dream_members m WHERE m.card_id=c.id AND m.choice IN ('keep','like')) THEN 1 END),count(*)
		FROM (SELECT * FROM dream_cards WHERE account_id=? AND status='decided' AND source IN ('explore','taste','project','steer')
		ORDER BY id DESC LIMIT 200) c GROUP BY 1`, account)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	for rows.Next() {
		var explored bool
		var kept, total float64
		if err := rows.Scan(&explored, &kept, &total); err != nil {
			return 0, err
		}
		rates[explored] = [2]float64{kept, total}
	}
	rate := func(explored bool) float64 { return (rates[explored][0] + 1) / (rates[explored][1] + 2) }
	adaptive := min(high, max(low, start*rate(true)/rate(false)))
	switch bias {
	case "familiar":
		return (adaptive + low) / 2, rows.Err()
	case "adventurous":
		return (adaptive + high) / 2, rows.Err()
	}
	return adaptive, rows.Err()
}

func (s *service) propose(ctx context.Context, a store.Account, state accountState, kind, provider string, models []string, available int) (card, error) {
	prompts, err := taste.Inspiration(ctx, s.Store, a.ID, "dream")
	if err != nil {
		return card{}, err
	}
	axes := s.axes(ctx, a, kind, provider, models)
	var c card
	err = s.Store.Write(ctx, func(tx *sql.Tx) error {
		current, err := s.readState(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		if current.Paused || current.Version != state.Version {
			return errConflict
		}
		b := builder{s: s, tx: tx, ctx: ctx, account: a, settings: current.Effective, kind: kind, provider: provider,
			models: models, available: available, prompts: prompts, axes: axes}
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM dream_cards WHERE account_id=?`, a.ID).Scan(&b.count); err != nil {
			return err
		}
		if c, err = b.steered(); err != nil {
			return err
		}
		if c.Prompt != "" {
			return b.insert(&c)
		}
		counts := map[string]int{}
		rows, err := tx.QueryContext(ctx, `SELECT source FROM dream_cards WHERE account_id=? AND status!='withdrawn' ORDER BY id DESC LIMIT 50`, a.ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var source string
			if err := rows.Scan(&source); err != nil {
				rows.Close()
				return err
			}
			counts[category(source)]++
		}
		rows.Close()
		for _, group := range deckOrder(counts, current.Effective) {
			switch group {
			case "new":
				c, err = b.idea()
			case "comparison":
				c, err = b.comparison()
			case "existing":
				c, err = b.existing()
			}
			if err != nil {
				return err
			}
			if c.Prompt != "" && c.Members <= available {
				return b.insert(&c)
			}
		}
		return errNothing
	})
	return c, err
}

// builder writes one new card for an account inside the proposing transaction.
type builder struct {
	s         *service
	tx        *sql.Tx
	ctx       context.Context
	account   store.Account
	settings  personal
	kind      string
	provider  string
	models    []string
	available int
	prompts   []string
	axes      []axis
	count     int
}

func (b builder) insert(c *card) error {
	if c.Prompt == "" {
		return nil
	}
	c.Kind, c.Provider, c.CreatedAt = b.kind, b.provider, time.Now().UnixMilli()
	if c.Format == "" {
		c.Format = "single"
	}
	if c.Members == 0 {
		c.Members = 1
	}
	if b.kind == "video" && c.Source != "animate" && c.Source != "remaster" {
		c.Prompt += " " + defaultMotion
	}
	if len(c.Inputs) == 0 {
		c.Inputs = json.RawMessage("{}")
	}
	return b.tx.QueryRowContext(b.ctx, `INSERT INTO dream_cards(account_id,format,members,source,question,kind,status,prompt,reason,source_id,created_at,project_id,provider,inputs)
		VALUES (?,?,?,?,?,?,'pending',?,?,?,?,?,?,?) RETURNING id`, b.account.ID, c.Format, c.Members, c.Source, c.Question, c.Kind,
		c.Prompt, c.Reason, c.SourceID, c.CreatedAt, c.ProjectID, c.Provider, string(c.Inputs)).Scan(&c.ID)
}

func withInputs(c card, in inputs) card {
	c.Inputs, _ = json.Marshal(in)
	return c
}

// steered is the next More Like This idea, while the account's steer lasts.
func (b builder) steered() (card, error) {
	if b.kind != "image" || b.available < 1 {
		return card{}, nil
	}
	var cardID, mediaID int64
	var prompt, model string
	err := b.tx.QueryRowContext(b.ctx, `SELECT s.card_id,s.media_id,m.prompt,m.model FROM dream_steers s JOIN media m ON m.id=s.media_id
		WHERE s.account_id=? AND s.remaining>0 AND m.deleted_at IS NULL`, b.account.ID).Scan(&cardID, &mediaID, &prompt, &model)
	if errors.Is(err, sql.ErrNoRows) {
		return card{}, nil
	}
	if err != nil {
		return card{}, err
	}
	if _, err := b.tx.ExecContext(b.ctx, `UPDATE dream_steers SET remaining=remaining-1 WHERE account_id=?`, b.account.ID); err != nil {
		return card{}, err
	}
	c := card{Source: "steer", SourceID: &mediaID, Reason: "More like a result you kept",
		Prompt: trimPrompt(prompt) + "\nExplore a fresh take on this idea with " + framing[b.count%len(framing)] + "."}
	return withInputs(c, inputs{Idea: "steer", Steered: cardID, SourceID: mediaID, Model: model, Likes: []string{prompt}}), nil
}

// idea is a new idea: a project's brief, a prompt learnt from the account's likes, or exploration.
func (b builder) idea() (card, error) {
	share, err := exploreShare(b.ctx, b.tx, b.account.ID, b.settings.Exploration)
	if err != nil {
		return card{}, err
	}
	if !turn(b.count, share) && b.count%2 == 0 {
		p, err := enabledProject(b.ctx, b.tx, b.account.ID)
		if err != nil {
			return card{}, err
		}
		if p.ID != 0 {
			return b.projectIdea(p)
		}
	}
	if len(b.prompts) > 0 && !turn(b.count, share) {
		like := b.prompts[b.count%len(b.prompts)]
		c := card{Source: "taste", Reason: "Learnt from your ratings",
			Prompt: trimPrompt(like) + "\nTry " + framing[b.count%len(framing)] + "."}
		return withInputs(c, inputs{Idea: "taste", Likes: []string{like}}), err
	}
	var legacyCount int
	if err := b.tx.QueryRowContext(b.ctx, `SELECT min(count(*),100) FROM dream_legacy_history h,
		json_each(h.value,'$.recent') WHERE h.account_id=? AND h.kind='dream'`, b.account.ID).Scan(&legacyCount); err != nil {
		return card{}, err
	}
	index := b.count + legacyCount
	subject := subjects[index%len(subjects)]
	frame := framing[(index/len(subjects))%len(framing)]
	light := lighting[(index/(len(subjects)*len(framing)))%len(lighting)]
	c := card{Source: "explore", Reason: "Exploring " + subject,
		Prompt: "Create a scene of " + subject + " with " + frame + " and " + light + "."}
	return withInputs(c, inputs{Idea: "explore"}), nil
}

func (b builder) projectIdea(p project) (card, error) {
	prompt := p.Brief.Description
	if p.Brief.Styles != "" {
		prompt += "\nStyle: " + p.Brief.Styles
	}
	if p.Brief.Avoid != "" {
		prompt += "\nAvoid: " + p.Brief.Avoid
	}
	in := inputs{Idea: "project", Project: p.Name, Styles: p.Brief.Styles}
	if p.Person != "" && b.account.Access.Features["characters"] {
		var name, description string
		var data []byte
		err := b.tx.QueryRowContext(b.ctx, `SELECT name,description,data FROM library_items WHERE owner_id=? AND kind='people' AND id=?`,
			b.account.ID, p.Person).Scan(&name, &description, &data)
		if err == nil {
			var refs struct{ ReferenceIDs []int64 }
			_ = json.Unmarshal(data, &refs)
			limit := 4
			if b.kind == "video" {
				limit = 1
			}
			in.Person, in.References = name, refs.ReferenceIDs[:min(limit, len(refs.ReferenceIDs))]
			prompt += "\nFeaturing " + name + ". " + sentence(description)
		} else if !errors.Is(err, sql.ErrNoRows) && !strings.Contains(err.Error(), "no such table") {
			return card{}, err
		}
	}
	c := card{Source: "project", ProjectID: &p.ID, Reason: "Following the project brief for " + p.Name, Prompt: trimPrompt(prompt)}
	return withInputs(c, in), nil
}

// axis is one setting a comparison can vary, with the values for its sides.
type axis struct {
	name, question string
	sides          []side
}

// axes lists what an image comparison can vary for these models: the model itself, and the
// first model's steps and guidance where Radiance or Library give it defaults.
func (s *service) axes(ctx context.Context, a store.Account, kind, provider string, models []string) []axis {
	if kind != "image" {
		return nil
	}
	var out []axis
	if len(models) >= 2 {
		x := axis{name: "model", question: "Which model suits it?"}
		for _, model := range models[:min(3, len(models))] {
			x.sides = append(x.sides, side{Label: model, Model: model})
		}
		out = append(out, x)
	}
	jobKind := kind
	if provider == "cloud" {
		return out
	}
	prepared, err := s.Queue.Prepare(ctx, a, store.Job{Kind: jobKind, Model: models[0], Request: json.RawMessage(`{"prompt":"x"}`)})
	if err != nil {
		return out
	}
	var params map[string]json.RawMessage
	_ = json.Unmarshal(prepared.Request, &params)
	var steps int
	if json.Unmarshal(params["num_inference_steps"], &steps) == nil && steps >= 2 {
		x := axis{name: "steps", question: "How many steps?"}
		for _, n := range []int{max(1, steps/2), steps, min(150, steps*2)} {
			x.sides = append(x.sides, side{Label: strconv.Itoa(n) + " Steps", Model: models[0], Params: map[string]any{"num_inference_steps": n}})
		}
		out = append(out, x)
	}
	var guidance float64
	if json.Unmarshal(params["guidance_scale"], &guidance) == nil && guidance > 0 {
		x := axis{name: "cfg", question: "How much guidance?"}
		for _, g := range []float64{max(1, guidance-1.5), guidance, guidance + 1.5} {
			g = math.Round(g*10) / 10
			x.sides = append(x.sides, side{Label: "Guidance " + strconv.FormatFloat(g, 'f', -1, 64), Model: models[0], Params: map[string]any{"guidance_scale": g}})
		}
		out = append(out, x)
	}
	return out
}

// comparison is a new idea made two or three ways with one seed, varying one setting.
func (b builder) comparison() (card, error) {
	if len(b.axes) == 0 || b.available < 2 {
		return card{}, nil
	}
	x := b.axes[b.count%len(b.axes)]
	size := 2
	three := len(x.sides) >= 3 && b.available >= 3
	if three && (b.settings.ComparisonSize == "preferThree" || (b.settings.ComparisonSize == "auto" && b.count%3 == 2)) {
		size = 3
	}
	c, err := b.idea()
	if err != nil || c.Prompt == "" {
		return c, err
	}
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	in.Axis, in.Sides = x.name, x.sides[:size]
	c.Format, c.Members, c.Source, c.Question = "pair", size, "comparison", x.question
	return withInputs(c, in), nil
}

// existing revisits the account's kept or liked work: an image again or as a series, a video
// remastered on the preferred model, or a liked image animated.
func (b builder) existing() (card, error) {
	if b.kind == "video" {
		return b.existingVideo()
	}
	var id int64
	var prompt, model string
	err := b.tx.QueryRowContext(b.ctx, `SELECT m.id,m.prompt,m.model FROM media m WHERE m.account_id=?1 AND m.kind='image'
		AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!='' AND (m.verdict='like'
			OR EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice IN ('keep','like')))
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND c.source_id=m.id AND c.source IN ('revisit','series') AND c.created_at>?2)
		ORDER BY m.verdict='like' DESC,m.id DESC LIMIT 1`, b.account.ID, time.Now().Add(-7*24*time.Hour).UnixMilli()).Scan(&id, &prompt, &model)
	if errors.Is(err, sql.ErrNoRows) {
		return card{}, nil
	}
	if err != nil {
		return card{}, err
	}
	share := map[string]float64{"off": 0, "occasional": .25, "moreOften": .5}[b.settings.ImageSeries]
	if b.available >= seriesLength && turn(b.count, share) {
		in := inputs{Idea: "series", SourceID: id, Model: model, Likes: []string{prompt}}
		for _, beat := range seriesBeats {
			in.Prompts = append(in.Prompts, trimPrompt(prompt)+"\n"+beat)
		}
		c := card{Format: "set", Members: seriesLength, Source: "series", SourceID: &id, Reason: "A series from a result you liked", Prompt: trimPrompt(prompt)}
		return withInputs(c, in), nil
	}
	c := card{Source: "revisit", SourceID: &id, Reason: "Revisiting a result you kept", Prompt: trimPrompt(prompt)}
	return withInputs(c, inputs{Idea: "revisit", SourceID: id, Model: model, Likes: []string{prompt}}), nil
}

func (b builder) existingVideo() (card, error) {
	var id int64
	var prompt string
	if b.settings.VideoRemasters == "whenEligible" && len(b.models) > 0 {
		err := b.tx.QueryRowContext(b.ctx, `SELECT m.id,m.prompt FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id
			JOIN media m ON m.id=dm.media_id WHERE c.account_id=?1 AND m.account_id=?1 AND m.kind='video' AND dm.choice IN ('keep','like')
			AND m.deleted_at IS NULL AND m.model!=?2 AND m.prompt!='' AND NOT EXISTS(SELECT 1 FROM dream_cards r
				WHERE r.account_id=?1 AND r.source_id=m.id AND r.source='remaster')
			ORDER BY dm.choice='like' DESC,m.id DESC LIMIT 1`, b.account.ID, b.models[0]).Scan(&id, &prompt)
		if err == nil {
			c := card{Source: "remaster", SourceID: &id, Reason: "Remastering a video you kept on " + b.models[0], Prompt: trimPrompt(prompt)}
			return withInputs(c, inputs{Idea: "remaster", SourceID: id, Model: b.models[0]}), nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return card{}, err
		}
	}
	var theme string
	var projectID *int64
	err := b.tx.QueryRowContext(b.ctx, `SELECT m.id,m.prompt,
		coalesce((SELECT json_extract(p.options,'$.animationTheme') FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id
			JOIN dream_projects p ON p.id=c.project_id WHERE dm.media_id=m.id),''),
		(SELECT c.project_id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id WHERE dm.media_id=m.id)
		FROM media m WHERE m.account_id=?1 AND m.kind='image' AND m.deleted_at IS NULL AND m.hidden=0 AND m.prompt!=''
		AND (m.verdict='like' OR EXISTS(SELECT 1 FROM dream_members dm WHERE dm.media_id=m.id AND dm.choice IN ('keep','like')))
		AND NOT EXISTS(SELECT 1 FROM dream_cards c WHERE c.account_id=?1 AND c.source_id=m.id AND c.source='animate')
		ORDER BY m.verdict='like' DESC,m.id DESC LIMIT 1`, b.account.ID).Scan(&id, &prompt, &theme, &projectID)
	if errors.Is(err, sql.ErrNoRows) {
		return card{}, nil
	}
	if err != nil {
		return card{}, err
	}
	motion := defaultMotion
	if theme != "" {
		motion = sentence(theme)
	}
	c := card{Source: "animate", SourceID: &id, ProjectID: projectID, Reason: "Animating an image you liked",
		Prompt: trimPrompt(prompt) + "\nAnimate this image. " + motion}
	return withInputs(c, inputs{Idea: "animate", SourceID: id, References: []int64{id}}), nil
}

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

// makeJobs builds a card's jobs, keeping a project card within its project's limits, and the
// inputs it adds to the card's Why.
func (s *service) makeJobs(ctx context.Context, a store.Account, c card, models []string, settings personal) ([]store.Job, string, error) {
	var in inputs
	if len(c.Inputs) > 0 {
		if err := json.Unmarshal(c.Inputs, &in); err != nil {
			return nil, "", err
		}
	}
	var p *project
	if c.ProjectID != nil {
		err := s.Store.Read(ctx, func(tx *sql.Tx) error {
			found, err := getProject(ctx, tx, a.ID, *c.ProjectID)
			p = &found
			return err
		})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, "", err
		}
		// An archived project no longer constrains its cards.
		if errors.Is(err, sql.ErrNoRows) || p.Archived {
			p = nil
		}
	}
	if p != nil && len(p.Constraints.Models) > 0 {
		models = slices.DeleteFunc(slices.Clone(models), func(m string) bool { return !slices.Contains(p.Constraints.Models, m) })
		if len(models) == 0 {
			return nil, "", errLimits
		}
	}
	jobs := make([]store.Job, 0, c.Members)
	start := rand.IntN(len(models))
	seed := rand.Uint32()
	kind := c.Kind
	if c.Provider == "cloud" {
		kind = "cloud." + kind
	}
	used := []string{}
	for i := range c.Members {
		model := models[(start+i)%len(models)]
		if in.Model != "" && slices.Contains(models, in.Model) {
			model = in.Model
		}
		params := map[string]any{}
		memberSeed := uint64(seed) + uint64(i)
		prompt := c.Prompt
		if i < len(in.Sides) {
			memberSeed = uint64(seed)
			if in.Sides[i].Model != "" {
				model = in.Sides[i].Model
			}
			for key, value := range in.Sides[i].Params {
				params[key] = value
			}
		}
		if i < len(in.Prompts) {
			prompt = in.Prompts[i]
		}
		params["prompt"], params["seed"] = prompt, memberSeed
		if c.Kind == "video" && settings.VideoSeconds > 0 {
			params["seconds"] = strconv.Itoa(settings.VideoSeconds)
		}
		if len(in.References) > 0 {
			params["referenceIds"] = in.References
		}
		request, err := json.Marshal(params)
		if err != nil {
			return nil, "", fmt.Errorf("encode Dream input: %w", err)
		}
		job := store.Job{Kind: kind, Model: model, Request: request, ParentID: c.SourceID, StagedSet: stagedSet(c.ID)}
		if p != nil {
			if job, err = s.constrain(ctx, a, job, *p, i); err != nil {
				return nil, "", err
			}
		}
		jobs = append(jobs, job)
		if !slices.Contains(used, model) {
			used = append(used, model)
		}
	}
	why, _ := json.Marshal(map[string]any{"models": used, "seed": seed})
	return jobs, string(why), nil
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
	kind := strings.TrimPrefix(job.Kind, "cloud.")
	applyLimits(params, p, kind, a.Access.Features["loras"], index)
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
	if len(c.Resolutions) > 0 {
		params["size"] = c.Resolutions[index%len(c.Resolutions)]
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
