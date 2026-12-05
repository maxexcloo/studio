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
	ID          int64     `json:"id"`
	Format      string    `json:"format"`
	Kind        string    `json:"kind"`
	Status      string    `json:"status"`
	Prompt      string    `json:"prompt"`
	Reason      string    `json:"reason"`
	Error       string    `json:"error,omitempty"`
	Verdict     string    `json:"verdict,omitempty"`
	CreatedAt   int64     `json:"createdAt"`
	SourceID    *int64    `json:"sourceId,omitempty"`
	ParentCard  *int64    `json:"parentCardId,omitempty"`
	Jobs        []cardJob `json:"jobs"`
	Provider    string    `json:"provider"`
	ProjectID   *int64    `json:"projectId,omitempty"`
	Notes       string    `json:"notes,omitempty"`
	ReviewScore *int      `json:"reviewScore,omitempty"`
	ReviewNote  string    `json:"reviewNote,omitempty"`
}

type cardJob struct {
	ID       int64   `json:"id"`
	Model    string  `json:"model"`
	Status   string  `json:"status"`
	Progress int     `json:"progress"`
	MediaIDs []int64 `json:"mediaIds"`
}

type cardPage struct {
	Cards      []card `json:"cards"`
	NextCursor string `json:"nextCursor,omitempty"`
}

func (s *service) cards(w http.ResponseWriter, r *http.Request, a store.Account) {
	s.cardsView(w, r, a, "active", 0)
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
		out.Cards, err = readCards(r.Context(), tx, a.ID, view, kind, projectID, cursor, limit+1)
		return err
	})
	if replyError(w, err) {
		if len(out.Cards) > limit {
			out.Cards = out.Cards[:limit]
			out.NextCursor = strconv.FormatInt(out.Cards[limit-1].ID, 10)
		}
		plugin.JSON(w, http.StatusOK, out)
	}
}

func readCards(ctx context.Context, tx *sql.Tx, account int64, view, kind string, projectID, cursor int64, limit int) ([]card, error) {
	result := []card{}
	rows, err := tx.QueryContext(ctx, `SELECT c.id,c.format,c.kind,c.status,c.prompt,c.reason,c.error,c.verdict,c.created_at,c.source_id,c.parent_card,
		c.provider,c.project_id,c.notes,c.review_score,c.review_note,
		(SELECT json_group_array(json_object('id',j.id,'model',j.model,'status',j.status,'progress',j.progress,'mediaIds',json(j.result_ids)) ORDER BY j.id)
		FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1)
		FROM dream_cards c WHERE c.account_id=?1 AND (?2='' OR c.kind=?2)
		AND (CASE ?3 WHEN 'active' THEN c.status IN ('pending','generating','ready','failed') AND c.id>?5
			WHEN 'discarded' THEN c.status='decided' AND c.id<?5
				AND NOT EXISTS(SELECT 1 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
					JOIN json_each(j.result_ids) ids JOIN media m ON m.id=ids.value
					WHERE d.card_id=c.id AND d.active AND NOT m.hidden AND m.deleted_at IS NULL)
			WHEN 'review' THEN c.status IN ('ready','decided','failed') AND c.id<?5
			WHEN 'project' THEN c.project_id=?4 AND c.status!='withdrawn' AND c.id<?5 END)
		ORDER BY CASE WHEN ?3='active' THEN c.id ELSE -c.id END LIMIT ?6`, account, kind, view, projectID, cursor, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var c card
		var jobs []byte
		if err := rows.Scan(&c.ID, &c.Format, &c.Kind, &c.Status, &c.Prompt, &c.Reason, &c.Error, &c.Verdict, &c.CreatedAt, &c.SourceID, &c.ParentCard,
			&c.Provider, &c.ProjectID, &c.Notes, &c.ReviewScore, &c.ReviewNote, &jobs); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(jobs, &c.Jobs); err != nil {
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
	result := []entry{}
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(r.Context(), `WITH history(source,record) AS (
			SELECT 'legacy:'||source_key,json_object('kind',kind,'mediaId',media_id,'data',json(value))
			  FROM dream_legacy_history WHERE account_id=?1
			UNION ALL
			SELECT 'next:'||printf('%020d',id),json_object('id',id,'kind',kind,'format',format,'verdict',verdict,'prompt',prompt,'decidedAt',decided_at,'notes',notes,'projectId',project_id)
			  FROM dream_cards WHERE account_id=?1 AND status='decided'
			) SELECT source,record FROM history WHERE (?2='' OR source<?2) ORDER BY source DESC LIMIT 51`,
			a.ID, r.URL.Query().Get("before"))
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
