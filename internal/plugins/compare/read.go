package compare

import (
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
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
	Seed *provenance.Seed `json:"seed,omitempty"`
	// SetID is the set the comparison's results share, once it has any.
	SetID *int64 `json:"setId,omitempty"`
	// WinnerID is the result picked as the winner, if one is.
	WinnerID *int64    `json:"winnerId,omitempty"`
	Variants []variant `json:"variants"`
}

type variant struct {
	Position int                 `json:"position"`
	Label    string              `json:"label"`
	Kind     string              `json:"kind"`
	Provider provenance.Provider `json:"provider"`
	Model    string              `json:"model"`
	JobID    *int64              `json:"jobId,omitempty"`
	// Status is its job's, "cleared" once that is gone, or "held" while it waits for its model to be
	// chosen.
	Status   string           `json:"status"`
	Progress int              `json:"progress"`
	Error    string           `json:"error,omitempty"`
	Prompt   string           `json:"prompt"`
	Seed     *provenance.Seed `json:"seed,omitempty"`
	// Media are the variant's results, or the media it compares, still visible.
	Media []items.Media `json:"media"`
	ids   []int64
}

type listOptions struct {
	id     int64
	cursor int64
	search string
}

type page struct {
	Comparisons []comparison `json:"comparisons"`
	NextCursor  string       `json:"nextCursor"`
}

// list is the comparisons tool's page: the newest first, those a search finds, after a cursor.
func (s *service) list(ctx context.Context, account int64, query, cursor string) (page, error) {
	opts := listOptions{search: strings.TrimSpace(query), cursor: math.MaxInt64}
	if cursor != "" {
		n, err := strconv.ParseInt(cursor, 10, 64)
		if err != nil || n <= 0 {
			return page{}, plugin.ToolError{Message: "Invalid comparison cursor"}
		}
		opts.cursor = n
	}
	if len(opts.search) > 512 {
		return page{}, plugin.ToolError{Message: "Invalid comparison filter"}
	}
	list, err := s.read(ctx, account, opts)
	out := page{Comparisons: list}
	if len(list) > pageSize {
		out.Comparisons, out.NextCursor = list[:pageSize], strconv.FormatInt(list[pageSize-1].ID, 10)
	}
	return out, err
}

func (s *service) detail(ctx context.Context, a accounts.Account, in named) (comparison, error) {
	out, err := s.one(ctx, a.ID, in.ID)
	return out, plugin.Missing(err, notFound)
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
		rows, err := tx.QueryContext(ctx, `WITH page AS (
			SELECT c.*,
			 CASE WHEN EXISTS(SELECT 1 FROM comparison_variants v JOIN jobs j ON v.job_id=j.id
			                WHERE v.comparison_id=c.id AND j.status IN ('queued','running','cancelling')) THEN 'running'
			      WHEN EXISTS(SELECT 1 FROM comparison_variants v LEFT JOIN jobs j ON v.job_id=j.id
			                WHERE v.comparison_id=c.id AND v.media_id IS NULL AND NOT v.held AND (j.status IS NULL OR j.status!='done')) THEN 'failed'
			      ELSE 'ready' END AS status
			FROM comparisons c
			WHERE c.account_id=?1 AND (?2!=0 AND c.id=?2 OR ?2=0 AND c.archived_at IS NULL AND c.id<?3)
			AND (?4='' OR instr(lower(c.title||' '||c.prompt),lower(?4))>0
			 OR EXISTS(SELECT 1 FROM comparison_variants v WHERE v.comparison_id=c.id AND instr(lower(v.label),lower(?4))>0))
			ORDER BY c.id DESC LIMIT ?5
		)
		SELECT id,title,prompt,status,created_at,archived_at,parent_id,source_id,set_id,winner_id,
		 (SELECT json_group_array(json_object('position',v.position,'label',v.label,'kind',v.kind,'provider',v.provider,
				'model',v.model,'jobId',v.job_id,'status',iif(v.held,'held',iif(v.media_id IS NULL,coalesce(j.status,'cleared'),'done')),
				'prompt',coalesce(v.request->>'$.prompt',''),'seed',json(iif(v.seed>=0,v.request->'$.seed',NULL)),'progress',coalesce(j.progress,0),
				'error',coalesce(j.error,''),'mediaIds',json((SELECT json_group_array(m.id ORDER BY ids.key)
				FROM json_each(`+variantMedia+`) ids JOIN media m ON m.id=ids.value WHERE NOT m.hidden AND m.deleted_at IS NULL)))
				ORDER BY v.position)
		  FROM comparison_variants v LEFT JOIN jobs j ON j.id=v.job_id WHERE v.comparison_id=page.id)
		FROM page ORDER BY id DESC`, account, opts.id, opts.cursor, opts.search, pageSize+1)
		if err != nil {
			return err
		}
		items, err = database.Collect(rows, func(rows *sql.Rows) (comparison, error) {
			var c comparison
			var data []byte
			if err := rows.Scan(&c.ID, &c.Title, &c.Prompt, &c.Status, &c.CreatedAt, &c.ArchivedAt,
				&c.ParentID, &c.SourceID, &c.SetID, &c.WinnerID, &data); err != nil {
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
			c.Seed = sharedSeed(c.Variants)
			return c, nil
		})
		if err != nil {
			return err
		}
		return embedMedia(ctx, tx, account, items)
	})
	return items, err
}

// sharedSeed is the seed the variants share, or nil.
func sharedSeed(variants []variant) *provenance.Seed {
	if len(variants) == 0 || slices.ContainsFunc(variants, func(v variant) bool {
		return v.Seed == nil || variants[0].Seed == nil || *v.Seed != *variants[0].Seed
	}) {
		return nil
	}
	return variants[0].Seed
}

// embedMedia fills each variant's media with one query for the page.
func embedMedia(ctx context.Context, tx *sql.Tx, account int64, listed []comparison) error {
	var ids []int64
	for _, c := range listed {
		for _, v := range c.Variants {
			ids = append(ids, v.ids...)
		}
	}
	found, err := items.MediaByID(ctx, tx, account, ids)
	if err != nil {
		return err
	}
	for _, c := range listed {
		for i, v := range c.Variants {
			c.Variants[i].Media = make([]items.Media, 0, len(v.ids))
			for _, id := range v.ids {
				if m, ok := found[id]; ok {
					c.Variants[i].Media = append(c.Variants[i].Media, m)
				}
			}
		}
	}
	return nil
}
