// Package review decides Dream's cards and takes decisions back: verdicts, discards, upscales and variations.
package review

import (
	"context"
	"database/sql"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
)

var errVerdict error = plugin.InputError("Invalid verdict for this Dream card")

// Not My Taste and a plain Dislike (skip) dislike a result; Too Similar and Glitch discard it
// without saying anything about taste.
var passReasons = []string{"taste", "similar", "glitch", "skip"}

func disliking(reason string) bool { return reason == "taste" || reason == "skip" }

const passWeight = -.35

// choice is one member's outcome: its verdict and its weight in the taste rating. Accept (keep) and
// a tie weigh nothing: they keep a result without saying it is liked.
type choice struct {
	verdict string
	weight  float64
}

// choicesOf is each result's outcome under a card's verdict, or errVerdict for one that doesn't fit it.
func choicesOf(v wire.Feedback, ids []int64) (map[int64]choice, error) {
	n := float64(len(ids))
	if v.Reason != "" && (!slices.Contains(passReasons, v.Reason) || (v.Action != "dislike" && v.Action != "neither" && v.Action != "members")) {
		return nil, errVerdict
	}
	if len(v.Reasons) != 0 {
		if v.Action != "members" {
			return nil, errVerdict
		}
		for _, r := range v.Reasons {
			if !slices.Contains(passReasons, r) {
				return nil, errVerdict
			}
		}
	}
	// A whole-card Dislike or Neither without a reason is a plain Dislike. A member passed within
	// Rate Each dislikes only with a disliking reason; otherwise it stays as it was.
	reason := v.Reason
	if reason == "" && v.Action != "members" {
		reason = "skip"
	}
	pass := 0.0
	if disliking(reason) {
		pass = passWeight
	}
	out := map[int64]choice{}
	all := func(verdict string, weight float64) {
		for _, id := range ids {
			out[id] = choice{verdict, weight / n}
		}
	}
	if (v.WinnerID != 0) != (v.Action == "winner") || (len(v.Ratings) != 0) != (v.Action == "rate") || (len(v.Members) != 0) != (v.Action == "members") {
		return nil, errVerdict
	}
	switch v.Action {
	case "keep":
		all("keep", 0)
	case "like":
		all("like", 1)
	case "dislike":
		all("pass", pass*n)
	case "tie":
		all("keep", 0)
	case "neither":
		if pass < 0 {
			all("pass", -1)
		} else {
			all("pass", 0)
		}
	case "winner":
		if !slices.Contains(ids, v.WinnerID) {
			return nil, errVerdict
		}
		all("pass", 0)
		out[v.WinnerID] = choice{"keep", 1}
	case "rate":
		if len(v.Ratings) > len(ids) {
			return nil, errVerdict
		}
		all("pass", 0)
		for id, score := range v.Ratings {
			if !slices.Contains(ids, id) || score < -1 || score > 1 {
				return nil, errVerdict
			}
			out[id] = choice{"pass", score / float64(len(v.Ratings))}
			if score > 0 {
				out[id] = choice{"keep", score / float64(len(v.Ratings))}
			}
		}
	case "members":
		// A result deleted since the card was drawn may still carry a choice; it is ignored.
		for _, id := range ids {
			verdict, ok := v.Members[id]
			weight, known := map[string]float64{"keep": 0, "like": 1, "pass": pass, "dislike": passWeight}[verdict]
			if !ok || !known {
				return nil, errVerdict
			}
			// A member's own Dislike passes it and dislikes it, whatever the card's reason.
			if verdict == "dislike" {
				verdict = "pass"
			}
			out[id] = choice{verdict, weight / n}
		}
	default:
		return nil, errVerdict
	}
	if (v.Action == "tie" || v.Action == "neither" || v.Action == "winner") && len(ids) < 2 {
		return nil, errVerdict
	}
	return out, nil
}

// cardRow is what a decision reads about its card.
type cardRow struct {
	wire.Card
	decidedBy string
	teaches   bool
}

func readCard(ctx context.Context, tx *sql.Tx, account, id int64) (cardRow, error) {
	var c cardRow
	var inputs []byte
	err := tx.QueryRowContext(ctx, `SELECT c.status,c.decided_by,c.kind,c.prompt,c.format,c.members,c.project_id,c.provider,c.source_id,c.source,c.inputs,
		coalesce((SELECT p.local_taste FROM dream_projects p WHERE p.id=c.project_id),0)=0
		FROM dream_cards c WHERE c.id=? AND c.account_id=?`, id, account).
		Scan(&c.Status, &c.decidedBy, &c.Kind, &c.Prompt, &c.Format, &c.Members, &c.ProjectID, &c.Provider, &c.SourceID, &c.Source, &inputs, &c.teaches)
	c.ID, c.Inputs = id, inputs
	return c, err
}

func (s *Service) Verdict(ctx context.Context, a accounts.Account, in wire.Feedback) (plugin.None, error) {
	var outcome Decision
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		outcome, err = s.Decide(ctx, tx, a.ID, in.ID, in)
		return err
	})
	if err == nil {
		s.Decided(a.ID, in.ID, in.Action, outcome)
	}
	return plugin.None{}, err
}

type Decision struct {
	kept []int64
	// character is whom a character card's verdict saved.
	character *characters.Character
}

// Decide records a verdict on a ready card: its members' choices, the taste rating and the media verdicts
// a like or a disliking pass sets. A like teaches; it never has its picture or clip made again.
func (s *Service) Decide(ctx context.Context, tx *sql.Tx, account, id int64, vote wire.Feedback) (Decision, error) {
	var out Decision
	c, err := readCard(ctx, tx, account, id)
	if err != nil {
		return out, err
	}
	if c.Status != "ready" && !(c.Status == "decided" && c.decidedBy == "dream") {
		return out, core.ErrConflict
	}
	// While Dream's taste is off, its verdicts stay out of the account's taste.
	if c.teaches, err = s.teaching(ctx, tx, account, c.teaches); err != nil {
		return out, err
	}
	// The verdict judges the results the card holds now, which are fewer than its members once
	// one is deleted.
	ids, err := resultIDs(ctx, tx, id, account)
	if err != nil {
		return out, err
	}
	if c.Source == "character" {
		return s.decideCharacter(ctx, tx, account, c, ids, vote)
	}
	if vote.CharacterID != 0 {
		return out, errVerdict
	}
	choices, err := choicesOf(vote, ids)
	if err != nil {
		return out, err
	}
	weights := map[int64]float64{}
	var passed []int64
	for _, media := range ids {
		ch := choices[media]
		verdict := ""
		if ch.verdict == "like" {
			verdict = "star"
		}
		if c.teaches {
			switch {
			case ch.verdict == "like":
				// Taste counts the star in its place, once.
				weights[media] = ch.weight
			case ch.verdict == "pass" && ch.weight < 0 && vote.Action != "rate":
				verdict = "hide"
				if vote.Reason == "taste" || vote.Reasons[media] == "taste" {
					passed = append(passed, media)
				}
			case ch.weight != 0:
				weights[media] = ch.weight
			}
		}
		if err := setMember(ctx, tx, account, id, media, ch.verdict, verdict, c.teaches); err != nil {
			return out, err
		}
		if ch.verdict != "pass" {
			out.kept = append(out.kept, media)
		}
	}
	if err := s.Taste().Pass(ctx, tx, account, id, passed); err != nil {
		return out, err
	}
	var rating *int64
	if len(weights) != 0 {
		n, err := s.Taste().Rate(ctx, tx, account, weights)
		if err != nil {
			return out, err
		}
		rating = &n
	}
	now := time.Now().UnixMilli()
	reason := vote.Reason
	if reason == "" && (vote.Action == "dislike" || vote.Action == "neither") {
		reason = "skip"
	}
	_, err = tx.ExecContext(ctx, `UPDATE dream_cards SET status='decided',verdict=?,rating_id=?,decided_at=?,pass_reason=?,decided_by='you',undone_at=NULL WHERE id=?`,
		vote.Action, rating, now, reason, id)
	return out, err
}

// setMember stores a member's choice and, for a like or disliking pass, its media verdict (star or hide), keeping
// the verdict it replaced for Undo. Kept and liked results join the gallery.
func setMember(ctx context.Context, tx *sql.Tx, account, card, media int64, choice, verdict string, teaches bool) error {
	var previous *string
	if verdict != "" {
		var current string
		if err := tx.QueryRowContext(ctx, "SELECT verdict FROM media WHERE id=? AND account_id=?", media, account).Scan(&current); err != nil {
			return err
		}
		if current != verdict {
			previous = &current
			if _, err := tx.ExecContext(ctx, "INSERT INTO media_verdicts(media_id,previous,created_at,teaches) VALUES (?,?,?,?)", media, current, time.Now().UnixMilli(), teaches); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE media SET verdict=? WHERE id=?", verdict, media); err != nil {
				return err
			}
		}
	}
	if choice != "pass" {
		if _, err := tx.ExecContext(ctx, "UPDATE media SET hidden=0 WHERE id=? AND account_id=?", media, account); err != nil {
			return err
		}
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO dream_members(card_id,media_id,choice,previous_verdict) VALUES (?,?,?,?)
		ON CONFLICT(card_id,media_id) DO UPDATE SET choice=excluded.choice,previous_verdict=excluded.previous_verdict`, card, media, choice, previous)
	return err
}

func (s *Service) Decided(account, id int64, action string, outcome Decision) {
	plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: id, Status: "decided", Verdict: action, TasteChanged: true, GalleryAdded: &outcome.kept})
	if outcome.character != nil {
		characters.CharacterSaved.Publish(s.Publish, account, *outcome.character)
	}
	s.Signal(account)
	s.Proposals.Signal(account)
}

func (s *Service) teaching(ctx context.Context, tx *sql.Tx, account int64, project bool) (bool, error) {
	if !project {
		return false, nil
	}
	return s.Taste().Applies(ctx, tx, account, "dream")
}

func resultIDs(ctx context.Context, tx *sql.Tx, cardID, account int64) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, `SELECT m.id FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
		JOIN media m ON m.job_id=j.id
		WHERE d.card_id=? AND d.active=1 AND m.account_id=? AND m.deleted_at IS NULL ORDER BY j.id,m.id`, cardID, account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		err := rows.Scan(&id)
		return id, err
	})
}
