package generate

import (
	"time"

	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/projects"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/wording"
)

// history fills in what the writer learns from the account's taste and Dream's latest work.
func (b builder) history(w *writer.Writing) error {
	w.Steering, w.Excluded, w.Avoided = b.steering.Sampled(b.rng, plugin.SampledTaste).Lines(), b.steering.Phrases(), writer.SoftDislikes(b.steering)
	if b.steering.On {
		notes, err := b.s.Taste().Notes(b.ctx, b.tx, b.account.ID, writer.ShownNotes)
		if err != nil {
			return err
		}
		for _, n := range notes {
			w.Notes = append(w.Notes, n.Text)
		}
	}
	var err error
	if w.Kind == "image" || w.Kind == "video" {
		w.Far = w.Aim != "" && b.settings.Exploration == "exploratory"
		if w.Basis != "" {
			if w.Saved, err = core.Column(b.ctx, b.tx, "SELECT appearance FROM characters WHERE account_id=? AND trim(appearance)<>'' ORDER BY id DESC LIMIT ?", b.account.ID, writer.ShownSaved); err != nil {
				return err
			}
		}
	}
	if w.Recent, err = core.Column(b.ctx, b.tx, `SELECT prompt FROM dream_cards WHERE account_id=? AND source IN ('explore','taste','project','steer','comparison')
		AND status!='withdrawn' ORDER BY id DESC LIMIT ?`, b.account.ID, ideas.RecentIdeas); err != nil {
		return err
	}
	if w.Project != nil {
		// The project's own come first, as ideas are kept furthest from the latest shown.
		own, err := core.Column(b.ctx, b.tx, `SELECT prompt FROM dream_cards WHERE account_id=? AND project_id=? AND source IN ('explore','taste','project','steer','comparison')
			AND status!='withdrawn' ORDER BY id DESC LIMIT ?`, b.account.ID, w.Project.ID, projects.ProjectIdeas)
		if err != nil {
			return err
		}
		w.Recent = wording.Distinct(append(own, w.Recent...), ideas.RecentIdeas)
		if w.Sources, err = projects.SourceLines(b.ctx, b.tx, b.account.ID, w.Project.ID); err != nil {
			return err
		}
		if w.Characters, err = characters.CharactersByID(b.ctx, b.tx, b.account.ID, w.Project.Cast.Characters); err != nil {
			return err
		}
	}
	disliked, err := core.Column(b.ctx, b.tx, `SELECT title FROM (
		SELECT x.title,c.decided_at AS at FROM dream_cards c JOIN dream_members dm ON dm.card_id=c.id JOIN media x ON x.id=dm.media_id
		WHERE c.account_id=?1 AND x.account_id=?1 AND c.decided_by='you' AND dm.choice='pass'
		AND (c.pass_reason IN ('taste','skip') OR c.pass_reason='similar' AND c.decided_at>=?3)
		AND c.source NOT IN ('comparison','character') AND x.title!=''
		UNION ALL
		SELECT x.title,x.created_at AS at FROM media x
		WHERE x.account_id=?1 AND x.verdict='hide' AND x.deleted_at IS NULL AND x.title!=''
	) ORDER BY at DESC LIMIT ?2`, b.account.ID, writer.RecentDisliked*3, time.Now().Add(-writer.SimilarPause).UnixMilli())
	if err != nil {
		return err
	}
	w.Disliked = wording.Distinct(disliked, writer.RecentDisliked)
	return nil
}
