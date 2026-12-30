package projects

import (
	"context"
	"database/sql"
	"time"

	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
)

// CloseAlike is how alike two ideas are, by meaning, to be the same one.
const CloseAlike = .85

// EmbedTexts are unit embeddings of texts, nil without an embedding model or when it fails, as
// comparing by meaning is a refinement nothing waits on.
func (s *Service) EmbedTexts(ctx context.Context, texts []string, background bool) [][]float32 {
	if s.Models.Embedding == "" || s.Radiance == nil || len(texts) == 0 {
		return nil
	}
	var vectors [][]float64
	embed := func(ctx context.Context) (err error) {
		vectors, err = s.Radiance.Embed(ctx, s.Models.Embedding, texts)
		return err
	}
	var err error
	if background && s.Background != nil {
		err = s.Background.Do(ctx, radiance.Embedding, s.Models.Embedding, embed)
	} else {
		ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		err = embed(ctx)
	}
	if err != nil || len(vectors) != len(texts) {
		return nil
	}
	out := make([][]float32, len(vectors))
	for i, v := range vectors {
		out[i] = items.Unit(v)
	}
	return out
}

// Alikeness is how alike two embeddings are, 0 for two of different models.
func Alikeness(a, b []float32) float64 {
	if len(a) != len(b) {
		return 0
	}
	return items.Dot(a, b)
}

func IdeaText(name, description string) string { return name + ": " + description }

// AccountProjects are all the account's projects, archived ones too.
func AccountProjects(ctx context.Context, tx *sql.Tx, account int64) ([]wire.Project, error) {
	rows, err := tx.QueryContext(ctx, "SELECT "+ProjectFields+ProjectCounts+" FROM dream_projects p WHERE p.account_id=? ORDER BY p.id", account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (wire.Project, error) { return ScanProject(rows) })
}

// Closest is the project most like an idea, archived ones too, but not skip; nil when none is
// CloseAlike.
func (s *Service) Closest(ctx context.Context, account, skip int64, name, description string) (*wire.Project, error) {
	var projects []wire.Project
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		projects, err = AccountProjects(ctx, tx, account)
		return err
	}); err != nil {
		return nil, err
	}
	texts := []string{IdeaText(name, description)}
	for _, p := range projects {
		texts = append(texts, IdeaText(p.Name, p.Brief.Description))
	}
	vectors := s.EmbedTexts(ctx, texts, false)
	if vectors == nil {
		return nil, nil
	}
	var best *wire.Project
	score := CloseAlike
	for i := range projects {
		if v := Alikeness(vectors[0], vectors[i+1]); projects[i].ID != skip && v >= score {
			best, score = &projects[i], v
		}
	}
	return best, nil
}
