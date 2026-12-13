package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"net/http"
	"strconv"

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
	Source      string         `json:"source"`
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
	PersonScore *int           `json:"personScore,omitempty"`
	PersonNote  string         `json:"personNote,omitempty"`
	PassReason  string         `json:"passReason,omitempty"`
	// Inputs records why the card was made: its project, the likes and styles drawn and its sides.
	Inputs  json.RawMessage `json:"inputs"`
	Choices []memberState   `json:"choices"`
	// Parent is what the first result was made from, shown as its original.
	Parent *store.Media `json:"parent,omitempty"`
	// clip is what a video card's motion writer is given while it is proposed.
	clip clipWriting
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
}

// apart holds a card out of the Dream feed for its own queue: a comparison, or any card with more
// than one result to choose between, such as a series. The feed deals one result per card.
const apart = `(c.source='comparison' OR (SELECT count(*) FROM dream_jobs d JOIN media m ON m.job_id=d.job_id
	WHERE d.card_id=c.id AND d.active=1 AND m.deleted_at IS NULL)>1)`

// cards is the Dream feed: the ready cards but those apart, which wait in the comparisons queue; the
// unfinished ones are counted apart.
func (s *service) cards(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.cardsView(w, r, a, "active", 0)
}

func (s *service) comparisons(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.cardsView(w, r, a, "comparisons", 0)
}

func (s *service) projectResults(w http.ResponseWriter, r *http.Request, a store.Account) {
	if id, ok := plugin.PathID(w, r, "id", "card"); ok {
		s.cardsView(w, r, a, "project", id)
	}
}

func (s *service) cardsView(w http.ResponseWriter, r *http.Request, a store.Account, view string, projectID int64) {
	const limit = 20
	query := r.URL.Query()
	kind := query.Get("kind")
	if kind != "" && kind != "image" && kind != "video" {
		plugin.Problem(w, http.StatusBadRequest, "Choose image or video")
		return
	}
	cursor := int64(math.MaxInt64)
	if view == "active" || view == "comparisons" {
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
		out.Cards, err = readCards(r.Context(), tx, a.ID, view, kind, projectID, cursor, limit+1)
		if err != nil {
			return err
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

func readCards(ctx context.Context, tx *sql.Tx, account int64, view, kind string, projectID, cursor int64, limit int) ([]card, error) {
	result := []card{}
	rows, err := tx.QueryContext(ctx, `SELECT c.id,c.format,c.members,c.source,c.question,c.axis,c.subject,c.kind,c.status,c.prompt,c.reason,c.error,c.verdict,c.created_at,c.source_id,c.parent_card,
		c.provider,c.project_id,c.notes,c.person_score,c.person_note,c.pass_reason,c.inputs,
		(SELECT json_group_array(json_object('id',j.id,'model',j.model,'label',d.label,'status',j.status,'progress',j.progress,'mediaIds',json((SELECT json_group_array(m.id ORDER BY m.id) FROM media m WHERE m.job_id=j.id))) ORDER BY j.id)
		FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1),
		(SELECT json_group_array(json_object('mediaId',m.media_id,'choice',m.choice,'aiScore',m.ai_score,'aiNote',m.ai_note) ORDER BY m.media_id)
		FROM dream_members m WHERE m.card_id=c.id)
		FROM dream_cards c WHERE c.account_id=?1 AND (?2='' OR c.kind=?2)
		AND (CASE ?3 WHEN 'active' THEN c.status='ready' AND c.id>?5 AND NOT `+apart+`
			WHEN 'comparisons' THEN c.id>?5 AND (c.status='ready' AND `+apart+` OR c.status IN ('pending','generating') AND c.source='comparison')
			WHEN 'project' THEN c.project_id=?4 AND c.status!='withdrawn' AND c.id<?5 END)
		ORDER BY CASE WHEN ?3='comparisons' THEN c.id ELSE -c.id END LIMIT ?6`, account, kind, view, projectID, cursor, limit)
	if err != nil {
		return nil, err
	}
	result, err = store.Collect(rows, func(rows *sql.Rows) (card, error) {
		var c card
		var jobs, choices, inputs []byte
		if err := rows.Scan(&c.ID, &c.Format, &c.Members, &c.Source, &c.Question, &c.Axis, &c.Subject, &c.Kind, &c.Status, &c.Prompt, &c.Reason, &c.Error, &c.Verdict, &c.CreatedAt, &c.SourceID, &c.ParentCard,
			&c.Provider, &c.ProjectID, &c.Notes, &c.PersonScore, &c.PersonNote, &c.PassReason, &inputs, &jobs, &choices); err != nil {
			return c, err
		}
		c.Inputs = inputs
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
