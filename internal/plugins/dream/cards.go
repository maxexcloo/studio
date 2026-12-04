package dream

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type card struct {
	ID         int64     `json:"id"`
	Format     string    `json:"format"`
	Kind       string    `json:"kind"`
	Status     string    `json:"status"`
	Prompt     string    `json:"prompt"`
	Reason     string    `json:"reason"`
	Error      string    `json:"error,omitempty"`
	Verdict    string    `json:"verdict,omitempty"`
	CreatedAt  int64     `json:"createdAt"`
	SourceID   *int64    `json:"sourceId,omitempty"`
	ParentCard *int64    `json:"parentCardId,omitempty"`
	Jobs       []cardJob `json:"jobs"`
}

type cardJob struct {
	ID       int64   `json:"id"`
	Model    string  `json:"model"`
	Status   string  `json:"status"`
	Progress int     `json:"progress"`
	MediaIDs []int64 `json:"mediaIds"`
}

func (s *service) cards(w http.ResponseWriter, r *http.Request, a store.Account) {
	result := []card{}
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(r.Context(), `SELECT c.id,c.format,c.kind,c.status,c.prompt,c.reason,c.error,c.verdict,c.created_at,c.source_id,c.parent_card,
		  (SELECT json_group_array(json_object('id',j.id,'model',j.model,'status',j.status,'progress',j.progress,'mediaIds',json(j.result_ids)) ORDER BY j.id)
		   FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active=1)
		  FROM dream_cards c WHERE c.account_id=? AND c.status IN ('pending','generating','ready','failed')
		  ORDER BY c.id LIMIT 20`, a.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var c card
			var jobs []byte
			if err := rows.Scan(&c.ID, &c.Format, &c.Kind, &c.Status, &c.Prompt, &c.Reason, &c.Error, &c.Verdict, &c.CreatedAt, &c.SourceID, &c.ParentCard, &jobs); err != nil {
				return err
			}
			if err := json.Unmarshal(jobs, &c.Jobs); err != nil {
				return err
			}
			result = append(result, c)
		}
		return rows.Err()
	})
	if replyError(w, err) {
		plugin.JSON(w, 200, map[string]any{"cards": result})
	}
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
			SELECT 'next:'||printf('%020d',id),json_object('id',id,'kind',kind,'format',format,'verdict',verdict,'prompt',prompt,'decidedAt',decided_at)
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
