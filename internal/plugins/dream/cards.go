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
	// revisit, remaster, animate or love) and Question what a comparison asks.
	Source      string        `json:"source"`
	Question    string        `json:"question,omitempty"`
	Kind        string        `json:"kind"`
	Status      string        `json:"status"`
	Prompt      string        `json:"prompt"`
	Reason      string        `json:"reason"`
	Error       string        `json:"error,omitempty"`
	Verdict     string        `json:"verdict,omitempty"`
	CreatedAt   int64         `json:"createdAt"`
	SourceID    *int64        `json:"sourceId,omitempty"`
	ParentCard  *int64        `json:"parentCardId,omitempty"`
	Jobs        []cardJob     `json:"jobs"`
	Provider    store.Backend `json:"provider"`
	ProjectID   *int64        `json:"projectId,omitempty"`
	Notes       string        `json:"notes,omitempty"`
	ReviewScore *int          `json:"reviewScore,omitempty"`
	ReviewNote  string        `json:"reviewNote,omitempty"`
	PassReason  string        `json:"passReason,omitempty"`
	// Inputs records why the card was made: its project, the likes and styles drawn, model choice and seed.
	Inputs  json.RawMessage `json:"inputs"`
	Choices []memberState   `json:"choices"`
}

// memberState is one result's verdict and Dream's own review of it against a project brief.
type memberState struct {
	MediaID     int64  `json:"mediaId"`
	Choice      string `json:"choice,omitempty"`
	ReviewScore *int   `json:"reviewScore,omitempty"`
	ReviewNote  string `json:"reviewNote,omitempty"`
}

type cardJob struct {
	ID       int64   `json:"id"`
	Model    string  `json:"model"`
	Label    string  `json:"label,omitempty"`
	Status   string  `json:"status"`
	Progress int     `json:"progress"`
	MediaIDs []int64 `json:"mediaIds"`
}

type cardPage struct {
	Cards      []card `json:"cards"`
	NextCursor string `json:"nextCursor,omitempty"`
}

// cards is the Dream feed: every active card but comparisons, which wait in their own queue.
func (s *service) cards(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.cardsView(w, r, a, "active", 0)
}

func (s *service) comparisons(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.cardsView(w, r, a, "comparisons", 0)
}

func (s *service) discarded(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.cardsView(w, r, a, "discarded", 0)
}

func (s *service) review(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.cardsView(w, r, a, "review", 0)
}

func (s *service) projectResults(w http.ResponseWriter, r *http.Request, a store.Account) {
	if id, ok := cardID(w, r); ok {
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
		return err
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
	rows, err := tx.QueryContext(ctx, `SELECT c.id,c.format,c.members,c.source,c.question,c.kind,c.status,c.prompt,c.reason,c.error,c.verdict,c.created_at,c.source_id,c.parent_card,
		c.provider,c.project_id,c.notes,c.review_score,c.review_note,c.pass_reason,c.inputs,
		(SELECT json_group_array(json_object('id',j.id,'model',j.model,'label',d.label,'status',j.status,'progress',j.progress,'mediaIds',json(j.result_ids)) ORDER BY j.id)
		FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1),
		(SELECT json_group_array(json_object('mediaId',m.media_id,'choice',m.choice,'reviewScore',m.review_score,'reviewNote',m.review_note) ORDER BY m.media_id)
		FROM dream_members m WHERE m.card_id=c.id)
		FROM dream_cards c WHERE c.account_id=?1 AND (?2='' OR c.kind=?2)
		AND (CASE ?3 WHEN 'active' THEN c.status IN ('pending','generating','ready','failed') AND c.id>?5 AND c.source!='comparison'
			WHEN 'comparisons' THEN c.status IN ('pending','generating','ready','failed') AND c.id>?5 AND c.source='comparison'
			WHEN 'discarded' THEN c.status='decided' AND c.id<?5
				AND EXISTS(SELECT 1 FROM dream_members dm JOIN media m ON m.id=dm.media_id
					WHERE dm.card_id=c.id AND dm.choice='pass' AND m.hidden AND m.deleted_at IS NULL)
			WHEN 'review' THEN c.status IN ('ready','decided','failed') AND c.id<?5
			WHEN 'project' THEN c.project_id=?4 AND c.status!='withdrawn' AND c.id<?5 END)
		ORDER BY CASE WHEN ?3='comparisons' THEN c.id ELSE -c.id END LIMIT ?6`, account, kind, view, projectID, cursor, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var c card
		var jobs, choices, inputs []byte
		if err := rows.Scan(&c.ID, &c.Format, &c.Members, &c.Source, &c.Question, &c.Kind, &c.Status, &c.Prompt, &c.Reason, &c.Error, &c.Verdict, &c.CreatedAt, &c.SourceID, &c.ParentCard,
			&c.Provider, &c.ProjectID, &c.Notes, &c.ReviewScore, &c.ReviewNote, &c.PassReason, &inputs, &jobs, &choices); err != nil {
			return nil, err
		}
		c.Inputs = inputs
		if err := json.Unmarshal(jobs, &c.Jobs); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(choices, &c.Choices); err != nil {
			return nil, err
		}
		result = append(result, c)
	}
	return result, rows.Err()
}

func (s *service) history(w http.ResponseWriter, r *http.Request, a store.Account) {
	type entry struct {
		Source string          `json:"source"`
		Record json.RawMessage `json:"record"`
	}
	if kind := r.URL.Query().Get("kind"); kind != "" && kind != "image" && kind != "video" {
		plugin.Problem(w, http.StatusBadRequest, "Choose image or video")
		return
	}
	result := []entry{}
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		// The page is chosen before its records are built.
		rows, err := tx.QueryContext(r.Context(), `WITH history(source,legacy,card) AS (
			SELECT 'legacy:'||source_key,source_key,NULL FROM dream_legacy_history WHERE account_id=?1
			UNION ALL
			SELECT 'next:'||printf('%020d',id),NULL,id FROM dream_cards WHERE account_id=?1 AND status='decided' AND (?3='' OR kind=?3)
			), page AS MATERIALIZED (SELECT * FROM history WHERE (?2='' OR source<?2) ORDER BY source DESC LIMIT 51)
			SELECT source,coalesce(
			  (SELECT json_object('kind',kind,'mediaId',media_id,'data',json(value)) FROM dream_legacy_history WHERE source_key=page.legacy),
			  (SELECT json_object('id',c.id,'kind',c.kind,'format',c.format,'source',c.source,'verdict',c.verdict,
			    'passReason',c.pass_reason,'prompt',c.prompt,'decidedAt',c.decided_at,'notes',c.notes,'projectId',c.project_id,
			    'members',json((SELECT json_group_array(json_object('mediaId',m.media_id,'choice',m.choice)) FROM dream_members m WHERE m.card_id=c.id AND m.choice!='')))
			  FROM dream_cards c WHERE c.id=page.card))
			FROM page ORDER BY source DESC`,
			a.ID, r.URL.Query().Get("before"), r.URL.Query().Get("kind"))
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var e entry
			var raw []byte
			if err := rows.Scan(&e.Source, &raw); err != nil {
				return err
			}
			e.Record = raw
			result = append(result, e)
		}
		return rows.Err()
	})
	if replyError(w, err) {
		var next string
		if len(result) > 50 {
			result = result[:50]
			next = result[len(result)-1].Source
		}
		plugin.JSON(w, 200, map[string]any{"history": result, "nextCursor": next})
	}
}

func cardID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		plugin.Problem(w, 400, "Invalid card ID")
		return 0, false
	}
	return id, true
}
