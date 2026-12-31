package quality

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/review"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/plugins/dream/writer"
)

// placementRemake is the placement mark at or below which Dream doesn't show an image it made:
// it sets the card aside as a glitch and makes the idea once more with the fault fixed in its
// prompt. A remake that marks as poorly is set aside without another.
const placementRemake = 4

// remakable are the sources of the single-image cards Dream remakes with a rewritten prompt; a
// comparison, a series or a change of a liked picture asks about something that would lose.
var remakable = []string{"explore", "taste", "steer", "project", "revisit"}

// wrong is what a check found plainly wrong with a picture: someone placed as no body could be, and
// where, or malformed or there twice, and how.
type wrong struct {
	misplaced        bool
	where, malformed string
}

// remake sets a card with a plain fault aside and, unless it is a remake itself, queues its idea again
// once, whatever the faults: with a misplaced person put right in its prompt by the writer, or as it
// was where someone is only malformed, which another seed may mend. So it does for a change of a liked
// picture too, which a rewritten prompt would lose. A card already judged, or one the writer can't put
// right, stays.
func (s *Service) remake(ctx context.Context, account, id int64, model string, fault wrong) error {
	var c struct {
		status, format, source, prompt string
		members                        int
		remade                         bool
	}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT c.status,c.format,c.source,c.prompt,c.members,
			EXISTS(SELECT 1 FROM dream_cards p WHERE p.id=c.parent_card AND p.decided_by='dream' AND p.pass_reason='glitch')
			FROM dream_cards c WHERE c.id=? AND c.account_id=?`, id, account).Scan(&c.status, &c.format, &c.source, &c.prompt, &c.members, &c.remade)
	})
	rewrites := fault.misplaced && slices.Contains(remakable, c.source)
	again := rewrites || fault.malformed != "" && (c.source == "change" || slices.Contains(remakable, c.source))
	if errors.Is(err, sql.ErrNoRows) || err == nil && (c.status != "ready" || c.format != "single" || c.members != 1 || !again) {
		return nil
	}
	if err != nil {
		return err
	}
	prompt := c.prompt
	if rewrites && !c.remade {
		a, err := s.Store.Accounts.EnabledAccount(ctx, account)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		lean, err := s.learn.ReadLeaning(ctx, account)
		if err != nil {
			return err
		}
		change := "Place every person as a real body could be, with their weight on something that can carry it and nothing passing through anything else."
		if fault.where != "" {
			change += " The last picture went wrong here: " + fault.where
		}
		written, err := s.writer.Changed(ctx, a, writer.Writing{Kind: "image", Model: model, Mode: "remake", Change: change, Source: c.prompt,
			Excluded: lean.Steering.Phrases()})
		switch {
		case err == nil:
			prompt = written
		case fault.malformed == "":
			return nil
		}
	}
	var outcome review.Decision
	var next int64
	err = s.Store.Write(ctx, func(tx *sql.Tx) (err error) {
		if outcome, err = s.review.Decide(ctx, tx, account, id, wire.Feedback{Action: "dislike", Reason: "glitch"}); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE dream_cards SET decided_by='dream' WHERE id=?", id); err != nil || c.remade {
			return err
		}
		// Only the picture made in its place counts towards the day's limit and what its model has made.
		if _, err = tx.ExecContext(ctx, "UPDATE dream_jobs SET remade=1 WHERE card_id=? AND active=1", id); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,question,axis,subject,kind,status,prompt,reason,
			source_id,parent_card,created_at,project_id,provider,inputs)
			SELECT account_id,format,members,source,question,axis,subject,kind,'pending',?,reason,source_id,id,?,project_id,provider,json_remove(inputs,'$.params.seed')
			FROM dream_cards WHERE id=? RETURNING id`, prompt, time.Now().UnixMilli(), id).Scan(&next)
	})
	if errors.Is(err, core.ErrConflict) {
		return nil
	}
	if err != nil {
		return err
	}
	slog.Info("Dream set aside an image with a plain fault", "account", account, "card", id, "model", model, "misplaced", fault.where, "malformed", fault.malformed, "remake", next)
	s.review.Decided(account, id, "dislike", outcome)
	if next != 0 {
		plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: next, Status: "pending"})
	}
	return nil
}
