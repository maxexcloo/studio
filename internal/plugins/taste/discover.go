package taste

import (
	"cmp"
	"database/sql"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type suggestion struct {
	ID    int64   `json:"id"`
	Score float64 `json:"score"`
}

func (s *service) discover(w http.ResponseWriter, r *http.Request, a store.Account) {
	strict := 0.2
	if raw := r.URL.Query().Get("strictness"); raw != "" {
		var err error
		strict, err = strconv.ParseFloat(raw, 64)
		if err != nil || strict < 0 || strict > 1 || math.IsNaN(strict) {
			plugin.Problem(w, 400, "Choose a strictness from 0 to 1")
			return
		}
	}
	kind := r.URL.Query().Get("kind")
	q := r.URL.Query().Get("q")
	if kind != "" && kind != "image" && kind != "video" || len(q) > 512 {
		plugin.Problem(w, 400, "Invalid suggestion filter")
		return
	}
	ctx := r.Context()
	rows, err := s.Store.Gallery(ctx, a.ID, store.GalleryFilter{Kind: kind, Search: q}, nil, 320)
	if !respond(w, err) {
		return
	}
	candidates := make([]sample, 0, len(rows))
	for _, m := range rows {
		candidates = append(candidates, sample{id: m.ID, prompt: m.Prompt, title: m.Title, model: m.Model, kind: m.Kind, path: m.Path,
			caption: m.Caption, tagList: m.Tags, tags: strings.Join(m.Tags, " ")})
	}
	results := []suggestion{}
	training, err := s.training(ctx, a.ID)
	if !respond(w, err) {
		return
	}
	scores, err := s.scores(ctx, a.ID, training, candidates)
	if !respond(w, err) {
		return
	}
	for i, score := range scores {
		if score > 0 && score >= strict {
			results = append(results, suggestion{candidates[i].id, score})
		}
	}
	slices.SortStableFunc(results, func(a, b suggestion) int { return cmp.Compare(b.Score, a.Score) })
	plugin.JSON(w, 200, map[string]any{"items": results[:min(50, len(results))]})
}

func (s *service) refresh(w http.ResponseWriter, r *http.Request, a store.Account) {
	err := s.Store.Write(r.Context(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(r.Context(), `INSERT OR IGNORE INTO taste_dirty
		  SELECT account_id,id FROM media WHERE account_id=?1 AND deleted_at IS NULL
		  UNION SELECT ?1,0`, a.ID)
		return err
	})
	if respond(w, err) {
		s.signal()
		s.Publish(a.ID, "refreshing", nil)
		w.WriteHeader(202)
	}
}
