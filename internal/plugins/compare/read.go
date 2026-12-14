package compare

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const pageSize = 30

// variantMedia is a variant's media IDs as a JSON array: its job's results, or the media it compares.
const variantMedia = "iif(j.id IS NULL,json_array(v.media_id),(SELECT json_group_array(m.id ORDER BY m.id) FROM media m WHERE m.job_id=j.id))"

type comparison struct {
	ID         int64  `json:"id"`
	Title      string `json:"title"`
	Prompt     string `json:"prompt"`
	Status     string `json:"status"`
	CreatedAt  int64  `json:"createdAt"`
	ArchivedAt *int64 `json:"archivedAt,omitempty"`
	ParentID   *int64 `json:"parentId,omitempty"`
	SourceID   *int64 `json:"sourceId,omitempty"`
	// Seed is the seed every variant shares, if they share one.
	Seed     *int64 `json:"seed,omitempty"`
	WinnerID *int64 `json:"winnerId,omitempty"`
	// SetID is the set the comparison's results share, once it has any.
	SetID    *int64    `json:"setId,omitempty"`
	Variants []variant `json:"variants"`
}

type variant struct {
	Position int            `json:"position"`
	Label    string         `json:"label"`
	Kind     string         `json:"kind"`
	Provider store.Provider `json:"provider"`
	Model    string         `json:"model"`
	JobID    *int64         `json:"jobId,omitempty"`
	Status   string         `json:"status"`
	Progress int            `json:"progress"`
	Error    string         `json:"error,omitempty"`
	// Media are the variant's results, or the media it compares, still visible.
	Media []store.Media `json:"media"`
	ids   []int64
}

// orders are the list's sorts. Newest and oldest page by ID; the rest page by offset.
var orders = map[string]string{
	"": "id DESC", "oldest": "id", "most": "variants DESC, id DESC", "fewest": "variants, id DESC",
	"name": "lower(title), id DESC", "nameReverse": "lower(title) DESC, id DESC",
}

type listOptions struct {
	id       int64
	cursor   int64
	offset   int64
	media    int64
	sort     string
	archived bool
	status   string
	kind     string
	verdict  string
	search   string
}

func (s *service) list(w http.ResponseWriter, r *http.Request, a store.Account) {
	values := r.URL.Query()
	opts := listOptions{sort: values.Get("sort"), status: values.Get("status"),
		verdict: values.Get("verdict"), kind: values.Get("kind"), search: strings.TrimSpace(values.Get("q")),
		archived: values.Get("archived") == "true", cursor: math.MaxInt64}
	byID := opts.sort == "" || opts.sort == "oldest"
	if opts.sort == "oldest" {
		opts.cursor = 0
	}
	if raw := values.Get("cursor"); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || n <= 0 {
			plugin.Problem(w, http.StatusBadRequest, "Invalid comparison cursor")
			return
		}
		if byID {
			opts.cursor = n
		} else {
			opts.offset = n
		}
	}
	if raw := values.Get("media"); raw != "" {
		n, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || n <= 0 {
			plugin.Problem(w, http.StatusBadRequest, "Invalid media ID")
			return
		}
		opts.media = n
	}
	if _, ok := orders[opts.sort]; !ok || len(opts.search) > 512 || (opts.verdict != "" && opts.verdict != "star" && opts.verdict != "hide") ||
		(opts.status != "" && opts.status != "running" && opts.status != "ready" && opts.status != "failed") ||
		(opts.kind != "" && opts.kind != "image" && opts.kind != "video") {
		plugin.Problem(w, http.StatusBadRequest, "Invalid comparison filter")
		return
	}
	list, err := s.read(r.Context(), a.ID, opts)
	if plugin.Respond(w, err, notFound) {
		var nextCursor string
		if len(list) > pageSize {
			list = list[:pageSize]
			nextCursor = strconv.FormatInt(list[pageSize-1].ID, 10)
			if !byID {
				nextCursor = strconv.FormatInt(opts.offset+pageSize, 10)
			}
		}
		plugin.JSON(w, http.StatusOK, map[string]any{"comparisons": list, "nextCursor": nextCursor})
	}
}

func (s *service) detail(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "comparison")
	if !ok {
		return
	}
	out, err := s.one(r.Context(), a.ID, id)
	if plugin.Respond(w, err, notFound) {
		plugin.JSON(w, http.StatusOK, out)
	}
}

func (s *service) one(ctx context.Context, account, id int64) (comparison, error) {
	list, err := s.read(ctx, account, listOptions{id: id, cursor: math.MaxInt64})
	if err == nil && len(list) == 0 {
		err = sql.ErrNoRows
	}
	if err != nil {
		return comparison{}, err
	}
	return list[0], nil
}

func (s *service) read(ctx context.Context, account int64, opts listOptions) ([]comparison, error) {
	items := []comparison{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		order := orders[opts.sort]
		rows, err := tx.QueryContext(ctx, `WITH runs AS (
			SELECT c.*,
			 (SELECT count(*) FROM comparison_variants v WHERE v.comparison_id=c.id) AS variants,
			 CASE WHEN EXISTS(SELECT 1 FROM comparison_variants v JOIN jobs j ON v.job_id=j.id
			                WHERE v.comparison_id=c.id AND j.status IN ('queued','running','cancelling')) THEN 'running'
			      WHEN EXISTS(SELECT 1 FROM comparison_variants v LEFT JOIN jobs j ON v.job_id=j.id
			                WHERE v.comparison_id=c.id AND v.media_id IS NULL AND (j.status IS NULL OR j.status!='done')) THEN 'failed'
			      ELSE 'ready' END AS status
			FROM comparisons c
			WHERE c.account_id=?1 AND (?2!=0 AND c.id=?2 OR ?2=0 AND (c.archived_at IS NOT NULL)=?3)
			AND (?4 NOT IN ('','oldest') OR (?4='oldest' AND c.id>?5) OR (?4='' AND c.id<?5)) AND (?6='' OR EXISTS(SELECT 1 FROM comparison_variants v LEFT JOIN jobs j ON j.id=v.job_id
			     JOIN json_each(`+variantMedia+`) ids JOIN media m ON m.id=ids.value
			     WHERE v.comparison_id=c.id AND m.verdict=?6 AND m.deleted_at IS NULL AND NOT m.hidden))
			AND (?7='' OR instr(lower(c.title||' '||c.prompt),lower(?7))>0
			 OR EXISTS(SELECT 1 FROM comparison_variants v WHERE v.comparison_id=c.id AND instr(lower(v.label),lower(?7))>0))
			AND (?8='' OR EXISTS(SELECT 1 FROM comparison_variants v WHERE v.comparison_id=c.id AND v.kind=?8))
			AND (?11=0 OR EXISTS(SELECT 1 FROM comparison_variants v WHERE v.comparison_id=c.id
			 AND (v.media_id=?11 OR v.job_id=(SELECT job_id FROM media WHERE id=?11 AND account_id=?1))))
		), page AS (
			SELECT * FROM runs WHERE ?9='' OR status=?9
			ORDER BY `+order+` LIMIT ?10 OFFSET ?12
		)
		SELECT id,title,prompt,status,created_at,archived_at,parent_id,source_id,winner_id,set_id,
		 (SELECT iif(count(*)=count(seed) AND count(DISTINCT seed)=1,min(seed),NULL)
				FROM comparison_variants WHERE comparison_id=page.id),
		 (SELECT json_group_array(json_object('position',v.position,'label',v.label,'kind',v.kind,'provider',v.provider,
				'model',v.model,'jobId',v.job_id,'status',iif(v.media_id IS NULL,coalesce(j.status,'cleared'),'done'),'progress',coalesce(j.progress,0),
				'error',coalesce(j.error,''),'mediaIds',json((SELECT json_group_array(m.id ORDER BY ids.key)
				FROM json_each(`+variantMedia+`) ids JOIN media m ON m.id=ids.value WHERE NOT m.hidden AND m.deleted_at IS NULL)))
				ORDER BY v.position)
		  FROM comparison_variants v LEFT JOIN jobs j ON j.id=v.job_id WHERE v.comparison_id=page.id)
		FROM page ORDER BY `+order,
			account, opts.id, opts.archived, opts.sort, opts.cursor, opts.verdict, opts.search, opts.kind, opts.status, pageSize+1,
			opts.media, opts.offset)
		if err != nil {
			return err
		}
		items, err = store.Collect(rows, func(rows *sql.Rows) (comparison, error) {
			var c comparison
			var data []byte
			if err := rows.Scan(&c.ID, &c.Title, &c.Prompt, &c.Status, &c.CreatedAt, &c.ArchivedAt,
				&c.ParentID, &c.SourceID, &c.WinnerID, &c.SetID, &c.Seed, &data); err != nil {
				return c, err
			}
			var variants []struct {
				variant
				MediaIDs []int64 `json:"mediaIds"`
			}
			if err := json.Unmarshal(data, &variants); err != nil {
				return c, err
			}
			c.Variants = make([]variant, len(variants))
			for i, v := range variants {
				c.Variants[i], c.Variants[i].ids = v.variant, v.MediaIDs
			}
			return c, nil
		})
		if err != nil {
			return err
		}
		return embedMedia(ctx, tx, account, items)
	})
	return items, err
}

type dreamResult struct {
	CardID  int64  `json:"cardId"`
	MediaID int64  `json:"mediaId"`
	Prompt  string `json:"prompt"`
	Model   string `json:"model"`
	Kind    string `json:"kind"`
	Verdict string `json:"verdict"`
}

func (s *service) dreamKept(w http.ResponseWriter, r *http.Request, a store.Account) {
	out := []dreamResult{}
	if !s.Enabled("dream") || !a.Access.Features["dream"] {
		plugin.JSON(w, http.StatusOK, map[string]any{"results": out})
		return
	}
	err := s.Store.Read(r.Context(), func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(r.Context(), `SELECT c.id,m.id,m.prompt,m.model,m.kind,c.verdict
			FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id AND d.active
			JOIN jobs j ON j.id=d.job_id JOIN media m ON m.job_id=j.id
			WHERE c.account_id=?1 AND c.status='decided' AND m.account_id=?1 AND m.hidden=0 AND m.deleted_at IS NULL
			ORDER BY c.id DESC,m.id LIMIT 50`, a.ID)
		if err != nil {
			return err
		}
		out, err = store.Collect(rows, func(rows *sql.Rows) (dreamResult, error) {
			var result dreamResult
			err := rows.Scan(&result.CardID, &result.MediaID, &result.Prompt, &result.Model, &result.Kind, &result.Verdict)
			return result, err
		})
		return err
	})
	if plugin.Respond(w, err, notFound) {
		plugin.JSON(w, http.StatusOK, map[string]any{"results": out})
	}
}

// embedMedia fills each variant's media with one query for the page.
func embedMedia(ctx context.Context, tx *sql.Tx, account int64, items []comparison) error {
	var ids []int64
	for _, c := range items {
		for _, v := range c.Variants {
			ids = append(ids, v.ids...)
		}
	}
	found, err := store.MediaByID(ctx, tx, account, ids)
	if err != nil {
		return err
	}
	for _, c := range items {
		for i, v := range c.Variants {
			c.Variants[i].Media = make([]store.Media, 0, len(v.ids))
			for _, id := range v.ids {
				if m, ok := found[id]; ok {
					c.Variants[i].Media = append(c.Variants[i].Media, m)
				}
			}
		}
	}
	return nil
}
