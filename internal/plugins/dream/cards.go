package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type card struct {
	ID     int64  `json:"id"`
	Format string `json:"format"`
	// Members is how many results the card holds: a comparison has two or three sides, a set a series.
	Members int `json:"members"`
	// Source names where the idea came from (explore, taste, project, steer, comparison, series,
	// revisit, change, remaster, animate, extend or love); a comparison's Question is what it asks,
	// Axis the setting its sides vary and Subject what they show.
	Source string `json:"source"`
	// SourceGroup is where the card came from as the deck's Filters offer it: a key of sourceGroups.
	SourceGroup string         `json:"sourceGroup,omitempty"`
	Question    string         `json:"question,omitempty"`
	Axis        string         `json:"axis,omitempty"`
	Subject     string         `json:"subject,omitempty"`
	Kind        string         `json:"kind"`
	Status      string         `json:"status"`
	Prompt      string         `json:"prompt"`
	Reason      string         `json:"reason"`
	Error       string         `json:"error,omitempty"`
	Verdict     string         `json:"verdict,omitempty"`
	CreatedAt   int64          `json:"createdAt"`
	SourceID    *int64         `json:"sourceId,omitempty"`
	ParentCard  *int64         `json:"parentCardId,omitempty"`
	Jobs        []cardJob      `json:"jobs"`
	Provider    store.Provider `json:"provider"`
	ProjectID   *int64         `json:"projectId,omitempty"`
	Notes       string         `json:"notes,omitempty"`
	PassReason  string         `json:"passReason,omitempty"`
	// Inputs records why the card was made: its project, the likes and styles drawn and its sides.
	Inputs  json.RawMessage `json:"inputs"`
	Choices []memberState   `json:"choices"`
	// Parent is what the first result was made from, shown as its original.
	Parent *store.Media `json:"parent,omitempty"`
	// clip is what a video card's motion writer is given while it is proposed.
	clip clipWriting
}

// rests reports whether the card must run on a model that is resting (makeJobs): its results' own,
// not one drawn for a new idea.
func (c card) rests(resting map[string]time.Time) bool {
	var in inputs
	_ = json.Unmarshal(c.Inputs, &in)
	models := []string{}
	if slices.Contains([]string{"remaster", "comparison", "extend", "change"}, c.Source) {
		models = append(models, in.Model)
	}
	for _, side := range in.Sides {
		models = append(models, side.Model)
	}
	return slices.ContainsFunc(models, func(m string) bool { return !resting[m].IsZero() })
}

// memberState is one result's verdict and Dream's own review of it against a project brief.
type memberState struct {
	MediaID int64  `json:"mediaId"`
	Choice  string `json:"choice,omitempty"`
	AIScore *int   `json:"aiScore,omitempty"`
	AINote  string `json:"aiNote,omitempty"`
}

type cardJob struct {
	ID       int64  `json:"id"`
	Model    string `json:"model"`
	Label    string `json:"label,omitempty"`
	Status   string `json:"status"`
	Progress int    `json:"progress"`
	// Media are the job's results in order.
	Media []store.Media `json:"media"`
	ids   []int64
}

type cardPage struct {
	Cards      []card `json:"cards"`
	NextCursor string `json:"nextCursor,omitempty"`
	// Facets is what the deck's ready cards of the kind differ by, for its Filters.
	Facets *deckFacets `json:"facets,omitempty"`
}

// deckFacets is what the deck's ready cards differ by: where they came from (a key of
// sourceGroups), their models and their projects.
type deckFacets struct {
	Sources  []string `json:"sources"`
	Models   []string `json:"models"`
	Projects []int64  `json:"projects"`
}

// sourceGroups gathers card sources as the deck's Filters offer them.
var sourceGroups = map[string][]string{
	"ideas":       {"explore", "taste", "steer"},
	"likes":       {"love", "revisit", "series", "change", "animate", "remaster", "extend"},
	"comparisons": {"comparison"},
	"projects":    {"project"},
}

func groupOf(source string) string {
	for group, sources := range sourceGroups {
		if slices.Contains(sources, source) {
			return group
		}
	}
	return ""
}

// deckFilter narrows the deck: by kind, where cards came from, model and project, oldest first or
// mixed if asked.
type deckFilter struct {
	kind, source, model string
	project             int64
	oldest, mixed       bool
}

// mixedPool is how many of the newest ready cards a mixed deck is drawn from.
const mixedPool = 1000

// mixedDeck is n of the ready cards (newest first), old and new: the newest half and the rest
// spread evenly through the older ones, taken in turn from each, each unlike the one before it
// where one is left (in kind, where it came from and model).
func mixedDeck(cards []card, n int) []card {
	if len(cards) <= n {
		return interleave(cards, nil)
	}
	newer, older := cards[:n/2], cards[n/2:]
	picked := make([]card, 0, n-n/2)
	for i := range n - n/2 {
		picked = append(picked, older[i*len(older)/(n-n/2)])
	}
	return interleave(newer, picked)
}

// interleave takes from a and b in turn, each time the first card unlike the last taken, or the
// first where none is.
func interleave(a, b []card) []card {
	key := func(c card) string {
		model := ""
		if len(c.Jobs) > 0 {
			model = c.Jobs[0].Model
		}
		return c.Kind + "|" + groupOf(c.Source) + "|" + model
	}
	a, b = slices.Clone(a), slices.Clone(b)
	out := make([]card, 0, len(a)+len(b))
	for turn := 0; len(a)+len(b) > 0; turn++ {
		from := &a
		if turn%2 == 1 && len(b) > 0 || len(a) == 0 {
			from = &b
		}
		i := 0
		if len(out) > 0 {
			last := key(out[len(out)-1])
			if j := slices.IndexFunc(*from, func(c card) bool { return key(c) != last }); j >= 0 {
				i = j
			}
		}
		out = append(out, (*from)[i])
		*from = slices.Delete(*from, i, i+1)
	}
	return out
}

// apart counts a card apart from the feed's other ready cards, against its own unseen limit: a
// comparison, or any card with more than one result to judge, such as a series.
const apart = `(c.source='comparison' OR (SELECT count(*) FROM dream_jobs d JOIN media m ON m.job_id=d.job_id
	WHERE d.card_id=c.id AND d.active=1 AND m.deleted_at IS NULL)>1)`

// cards is the Dream feed: the ready cards, comparisons and sets among them; the unfinished ones are
// counted apart.
func (s *service) cards(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.cardsView(w, r, a, "active", 0)
}

func (s *service) projectResults(w http.ResponseWriter, r *http.Request, a store.Account) {
	if id, ok := plugin.PathID(w, r, "id", "card"); ok {
		s.cardsView(w, r, a, "project", id)
	}
}

func (s *service) cardsView(w http.ResponseWriter, r *http.Request, a store.Account, view string, projectID int64) {
	const limit = 20
	query := r.URL.Query()
	sort := query.Get("sort")
	if !slices.Contains([]string{"", "mixed", "newest", "oldest"}, sort) {
		plugin.Problem(w, http.StatusBadRequest, "Choose mixed, newest or oldest")
		return
	}
	f := deckFilter{kind: query.Get("kind"), source: query.Get("source"), model: query.Get("model"), project: projectID,
		oldest: view == "active" && sort == "oldest", mixed: view == "active" && (sort == "" || sort == "mixed")}
	if f.kind != "" && f.kind != "image" && f.kind != "video" {
		plugin.Problem(w, http.StatusBadRequest, "Choose image or video")
		return
	}
	if _, ok := sourceGroups[f.source]; f.source != "" && !ok {
		plugin.Problem(w, http.StatusBadRequest, "Choose ideas, likes, comparisons or projects")
		return
	}
	if text := query.Get("project"); text != "" && view == "active" {
		number, err := strconv.ParseInt(text, 10, 64)
		if err != nil || number <= 0 {
			plugin.Problem(w, http.StatusBadRequest, "Invalid Dream project")
			return
		}
		f.project = number
	}
	cursor := int64(math.MaxInt64)
	if view == "active" {
		cursor = 0
	}
	if text := query.Get("cursor"); text != "" {
		number, err := strconv.ParseInt(text, 10, 64)
		if err != nil || number <= 0 {
			plugin.Problem(w, http.StatusBadRequest, "Invalid Dream card cursor")
			return
		}
		cursor = number
	}
	out := cardPage{Cards: []card{}}
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		var err error
		if projectID != 0 {
			if _, err := getProject(r.Context(), tx, a.ID, projectID); err != nil {
				return err
			}
		}
		if f.mixed {
			if out.Cards, err = readCards(r.Context(), tx, a.ID, view, f, cursor, mixedPool); err != nil {
				return err
			}
			out.Cards = mixedDeck(out.Cards, limit)
		} else if out.Cards, err = readCards(r.Context(), tx, a.ID, view, f, cursor, limit+1); err != nil {
			return err
		}
		if view == "active" {
			if out.Facets, err = readFacets(r.Context(), tx, a.ID, f.kind); err != nil {
				return err
			}
		}
		return embedMedia(r.Context(), tx, a.ID, out.Cards)
	})
	if replyError(w, err) {
		if len(out.Cards) > limit {
			out.Cards = out.Cards[:limit]
			// The deck deals its newest cards first and doesn't page.
			if view != "active" {
				out.NextCursor = strconv.FormatInt(out.Cards[limit-1].ID, 10)
			}
		}
		plugin.JSON(w, http.StatusOK, out)
	}
}

// readFacets reads what the ready cards of a kind differ by.
func readFacets(ctx context.Context, tx *sql.Tx, account int64, kind string) (*deckFacets, error) {
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT c.source,coalesce(c.project_id,0),coalesce(j.model,'') FROM dream_cards c
		LEFT JOIN dream_jobs d ON d.card_id=c.id AND d.active=1 LEFT JOIN jobs j ON j.id=d.job_id
		WHERE c.account_id=?1 AND c.status='ready' AND (?2='' OR c.kind=?2)`, account, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := deckFacets{Sources: []string{}, Models: []string{}, Projects: []int64{}}
	for rows.Next() {
		var source, model string
		var project int64
		if err := rows.Scan(&source, &project, &model); err != nil {
			return nil, err
		}
		if g := groupOf(source); g != "" && !slices.Contains(out.Sources, g) {
			out.Sources = append(out.Sources, g)
		}
		if model != "" && !slices.Contains(out.Models, model) {
			out.Models = append(out.Models, model)
		}
		if project != 0 && !slices.Contains(out.Projects, project) {
			out.Projects = append(out.Projects, project)
		}
	}
	slices.Sort(out.Sources)
	slices.Sort(out.Models)
	slices.Sort(out.Projects)
	return &out, rows.Err()
}

func readCards(ctx context.Context, tx *sql.Tx, account int64, view string, f deckFilter, cursor int64, limit int) ([]card, error) {
	sources := ""
	if f.source != "" {
		raw, _ := json.Marshal(sourceGroups[f.source])
		sources = string(raw)
	}
	rows, err := tx.QueryContext(ctx, `SELECT c.id,c.format,c.members,c.source,c.question,c.axis,c.subject,c.kind,c.status,c.prompt,c.reason,c.error,c.verdict,c.created_at,c.source_id,c.parent_card,
		c.provider,c.project_id,c.notes,c.pass_reason,c.inputs,
		(SELECT json_group_array(json_object('id',j.id,'model',j.model,'label',d.label,'status',j.status,'progress',j.progress,'mediaIds',json((SELECT json_group_array(m.id ORDER BY m.id) FROM media m WHERE m.job_id=j.id))) ORDER BY j.id)
		FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1),
		(SELECT json_group_array(json_object('mediaId',m.media_id,'choice',m.choice,'aiScore',m.ai_score,'aiNote',m.ai_note) ORDER BY m.media_id)
		FROM dream_members m WHERE m.card_id=c.id)
		FROM dream_cards c WHERE c.account_id=?1 AND (?2='' OR c.kind=?2)
		AND (CASE ?3 WHEN 'active' THEN c.status='ready' AND c.id>?5 AND (?4=0 OR c.project_id=?4)
			WHEN 'project' THEN c.project_id=?4 AND c.status!='withdrawn' AND c.id<?5 END)
		AND (?7='' OR c.source IN (SELECT value FROM json_each(?7)))
		AND (?8='' OR EXISTS (SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1 AND j.model=?8))
		ORDER BY iif(?9, c.id, -c.id) LIMIT ?6`, account, f.kind, view, f.project, cursor, limit, sources, f.model, f.oldest)
	if err != nil {
		return nil, err
	}
	result, err := store.Collect(rows, func(rows *sql.Rows) (card, error) {
		var c card
		var jobs, choices, inputs []byte
		if err := rows.Scan(&c.ID, &c.Format, &c.Members, &c.Source, &c.Question, &c.Axis, &c.Subject, &c.Kind, &c.Status, &c.Prompt, &c.Reason, &c.Error, &c.Verdict, &c.CreatedAt, &c.SourceID, &c.ParentCard,
			&c.Provider, &c.ProjectID, &c.Notes, &c.PassReason, &inputs, &jobs, &choices); err != nil {
			return c, err
		}
		c.Inputs, c.SourceGroup = inputs, groupOf(c.Source)
		var jobRows []struct {
			cardJob
			MediaIDs []int64 `json:"mediaIds"`
		}
		if err := json.Unmarshal(jobs, &jobRows); err != nil {
			return c, err
		}
		c.Jobs = make([]cardJob, len(jobRows))
		for i, r := range jobRows {
			c.Jobs[i], c.Jobs[i].ids = r.cardJob, r.MediaIDs
		}
		if err := json.Unmarshal(choices, &c.Choices); err != nil {
			return c, err
		}
		return c, nil
	})
	return result, err
}

// embedMedia fills each card job's results, and each card's parent, with one query for the page.
func embedMedia(ctx context.Context, tx *sql.Tx, account int64, cards []card) error {
	var ids []int64
	for _, c := range cards {
		for _, j := range c.Jobs {
			ids = append(ids, j.ids...)
		}
	}
	found, err := store.MediaByID(ctx, tx, account, ids)
	if err != nil {
		return err
	}
	var parents []int64
	for i, c := range cards {
		for j, job := range c.Jobs {
			cards[i].Jobs[j].Media = make([]store.Media, 0, len(job.ids))
			for _, id := range job.ids {
				if m, ok := found[id]; ok {
					cards[i].Jobs[j].Media = append(cards[i].Jobs[j].Media, m)
				}
			}
		}
		if first := firstMedia(c); first != nil && first.ParentID != nil {
			parents = append(parents, *first.ParentID)
		}
	}
	found, err = store.MediaByID(ctx, tx, account, parents)
	if err != nil {
		return err
	}
	for i, c := range cards {
		if first := firstMedia(c); first != nil && first.ParentID != nil {
			if m, ok := found[*first.ParentID]; ok {
				cards[i].Parent = &m
			}
		}
	}
	return nil
}

func firstMedia(c card) *store.Media {
	for _, j := range c.Jobs {
		if len(j.Media) > 0 {
			return &j.Media[0]
		}
	}
	return nil
}
