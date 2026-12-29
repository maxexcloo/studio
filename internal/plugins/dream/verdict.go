package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

// feedback is a card verdict: keep (Accept), like or dislike, or a comparison's tie, neither,
// winner or rate. Members decides each result on its own: keep, like, dislike or pass (discard);
// Reason says why a dislike or discard happened.
type feedback struct {
	named
	Action   string            `json:"action"`
	WinnerID int64             `json:"winnerId,omitempty"`
	Ratings  map[int64]float64 `json:"ratings,omitempty"`
	Members  map[int64]string  `json:"members,omitempty"`
	Reasons  map[int64]string  `json:"reasons,omitempty"`
	Reason   string            `json:"reason,omitempty"`
	// CharacterID is the character the person saved from a character card themselves, by Edit First.
	CharacterID int64 `json:"characterId,omitempty"`
}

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

func (v feedback) choose(ids []int64) (map[int64]choice, error) {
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
	card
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

func (s *service) verdict(ctx context.Context, a store.Account, in feedback) (plugin.None, error) {
	var outcome decision
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var err error
		outcome, err = s.decide(ctx, tx, a.ID, in.ID, in)
		return err
	})
	if err == nil {
		s.decided(a.ID, in.ID, in.Action, outcome)
	}
	return plugin.None{}, err
}

type decision struct {
	kept      []int64
	variation int64
	// character is whom a character card's verdict saved.
	character *store.Character
}

// decide records a verdict on a ready card: its members' choices, the taste rating, the media
// verdicts a like or a disliking pass sets, and a variation card for the first liked result, but for a
// clip whose picture had its own (retakes).
func (s *service) decide(ctx context.Context, tx *sql.Tx, account, id int64, vote feedback) (decision, error) {
	var out decision
	c, err := readCard(ctx, tx, account, id)
	if err != nil {
		return out, err
	}
	if c.Status != "ready" && !(c.Status == "decided" && c.decidedBy == "dream") {
		return out, errConflict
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
	choices, err := vote.choose(ids)
	if err != nil {
		return out, err
	}
	weights := map[int64]float64{}
	var passed []int64
	var liked int64
	for _, media := range ids {
		ch := choices[media]
		verdict := ""
		if ch.verdict == "like" {
			verdict = "star"
		}
		if c.teaches {
			switch {
			case ch.verdict == "like":
				// The star counts 1 in Taste as well.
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
		if ch.verdict == "like" {
			if liked == 0 {
				liked = media
			}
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
	if _, err := tx.ExecContext(ctx, `UPDATE dream_cards SET status='decided',verdict=?,rating_id=?,decided_at=?,pass_reason=?,decided_by='you',undone_at=NULL WHERE id=?`,
		vote.Action, rating, now, reason, id); err != nil {
		return out, err
	}
	if liked != 0 && c.Kind == "video" {
		if again, err := retakes(ctx, tx, account, c, liked); err != nil || again {
			return out, err
		}
	}
	if liked != 0 {
		err = tx.QueryRowContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,question,kind,status,prompt,reason,source_id,parent_card,created_at,project_id,provider,inputs)
			VALUES (?,'pair',2,'love','Which take?',?,'pending',?,'Growing an idea you loved',?,?,?,?,?,json_object('sourceMedia',?)) RETURNING id`,
			account, c.Kind, c.Prompt, liked, id, now, c.ProjectID, c.Provider, liked).Scan(&out.variation)
	}
	return out, err
}

// retakes reports whether a liked clip gets no love pair: it is one's take itself, or a standing card
// already made more clips from its opening picture. So a picture gets one pair, however many of its
// clips are liked. An image's takes are written as new scenes, so they need no such limit.
func retakes(ctx context.Context, tx *sql.Tx, account int64, c cardRow, clip int64) (again bool, err error) {
	if c.Source == "love" {
		return true, nil
	}
	err = tx.QueryRowContext(ctx, `SELECT coalesce(`+openingOf("m.job_id")+` IN `+retaken("'love','comparison','remaster'", "0")+`,0) FROM media m WHERE m.id=?2`, account, clip).Scan(&again)
	return again, err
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

func (s *service) decided(account, id int64, action string, outcome decision) {
	plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: id, Status: "decided", Verdict: action, TasteChanged: true, GalleryAdded: &outcome.kept})
	if outcome.variation != 0 {
		plugin.DreamCardChanged.Publish(s.Publish, account, plugin.DreamCard{ID: outcome.variation, Status: "pending"})
	}
	if outcome.character != nil {
		store.CharacterSaved.Publish(s.Publish, account, *outcome.character)
	}
	s.signal(account)
	s.proposals.signal(account)
}

// upscaleSince is how far back Upscale Kept Results reaches for kept results without an upscale.
const upscaleSince = 7 * 24 * time.Hour

// upscaleNext queues Upscale Kept Results' upscale of one result kept or liked in Dream this past
// week without one, on the first upscaler Radiance serves for its kind, once non-Dream work
// has been idle for the image delay and no other Dream upscale waits or runs. Each that
// finishes wakes Dream for the next. A character's pictures are references, so they stay as made.
func (s *service) upscaleNext(ctx context.Context, a store.Account, state accountState, idle bool, now time.Time) error {
	if state.Effective.UpscaleKept == "off" || !idle {
		return nil
	}
	var candidates []int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT m.id FROM dream_cards c JOIN dream_members dm ON dm.card_id=c.id JOIN media m ON m.id=dm.media_id
			WHERE c.account_id=?1 AND m.account_id=?1 AND dm.choice IN ('keep','like') AND c.decided_at>=?2 AND c.source!='character' AND m.deleted_at IS NULL
			AND m.upscale_id IS NULL AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.account_id=?1 AND j.kind='upscale' AND j.parent_id=m.id)
			AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.account_id=?1 AND j.kind='upscale' AND j.origin='dream' AND j.status IN ('queued','running','cancelling'))
			ORDER BY c.decided_at DESC LIMIT 20`, a.ID, now.Add(-upscaleSince).UnixMilli())
		if err != nil {
			return err
		}
		candidates, err = store.Collect(rows, func(rows *sql.Rows) (int64, error) {
			var id int64
			return id, rows.Scan(&id)
		})
		return err
	})
	if err != nil || len(candidates) == 0 {
		return err
	}
	for _, media := range candidates {
		item, err := s.Store.Media(ctx, a.ID, media)
		if err != nil {
			continue
		}
		size := ""
		switch {
		case state.Effective.UpscaleKept == "4x":
			size = "4x"
		case state.Effective.UpscaleKept == "auto" && item.Kind == "image":
			size = "4096"
		}
		started, err := s.Queue.UpscaleIdle(ctx, a, item, size, "")
		if err != nil {
			slog.Warn("Dream could not upscale a kept result", "media", media, "error", err)
		}
		if err != nil || started {
			return nil
		}
	}
	return nil
}

// holdsUpgrades reports whether the upgrades of an account's liked drafts wait for Dream's hours, as
// they do only where Dream runs for it.
func (s *service) holdsUpgrades(ctx context.Context, a store.Account) bool {
	if s.hours.Next(time.Now()).IsZero() || !a.Access.Features["dream"] {
		return false
	}
	var state accountState
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var err error
		state, err = s.readState(ctx, tx, a)
		return err
	})
	return err != nil || !state.Paused
}

func (s *service) teaching(ctx context.Context, tx *sql.Tx, account int64, project bool) (bool, error) {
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
	return store.Collect(rows, func(rows *sql.Rows) (int64, error) {
		var id int64
		err := rows.Scan(&id)
		return id, err
	})
}

func (s *service) undo(ctx context.Context, a store.Account, in named) (plugin.None, error) {
	var cancelled, removed, galleryRemoved []int64
	var unsaved int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		c, err := readCard(ctx, tx, a.ID, in.ID)
		if err != nil {
			return err
		}
		var rating *int64
		if err := tx.QueryRowContext(ctx, "SELECT rating_id FROM dream_cards WHERE id=?", in.ID).Scan(&rating); err != nil {
			return err
		}
		if c.Status != "decided" {
			return errConflict
		}
		var retired bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM dream_members m JOIN media x ON x.id=m.media_id
			WHERE m.card_id=? AND x.deleted_at IS NOT NULL)`, in.ID).Scan(&retired); err != nil {
			return err
		}
		if retired {
			return errConflict
		}
		rows, err := tx.QueryContext(ctx, `SELECT c.id,c.status,d.job_id FROM dream_cards c LEFT JOIN dream_jobs d ON c.id=d.card_id AND d.active=1
			WHERE c.status!='withdrawn' AND (c.parent_card=?1 OR c.account_id=?2 AND c.status!='decided' AND c.source IN ('remaster','extend')
			AND c.source_id IN (SELECT media_id FROM dream_members WHERE card_id=?1))`, in.ID, a.ID)
		if err != nil {
			return err
		}
		for rows.Next() {
			var child int64
			var state string
			var job *int64
			if err := rows.Scan(&child, &state, &job); err != nil {
				rows.Close()
				return err
			}
			if state == "decided" {
				rows.Close()
				return errConflict
			}
			if !slices.Contains(removed, child) {
				removed = append(removed, child)
			}
			if job != nil {
				cancelled = append(cancelled, *job)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		if rating != nil {
			if err := s.Taste().Unrate(ctx, tx, a.ID, []int64{*rating}); err != nil {
				return err
			}
		}
		if err := s.restoreVerdicts(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		if err := s.Taste().Unpass(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		if c.Source == "character" {
			if unsaved, err = s.unsaveCharacter(ctx, tx, a.ID, c); err != nil {
				return err
			}
		}
		hidden, err := tx.QueryContext(ctx, `UPDATE media SET hidden=1 WHERE account_id=? AND hidden=0 AND id IN (
			SELECT m.id FROM dream_jobs d JOIN jobs j ON j.id=d.job_id JOIN media m ON m.job_id=j.id
			WHERE d.card_id=? AND d.active=1) RETURNING id`, a.ID, in.ID)
		if err != nil {
			return err
		}
		if galleryRemoved, err = store.Collect(hidden, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) }); err != nil {
			return err
		}
		// A withdrawn remake or continuation gives up its clip, so one liked again is made again.
		ids, _ := json.Marshal(removed)
		if _, err := tx.ExecContext(ctx, `UPDATE dream_cards SET status='withdrawn',source_id=iif(source IN ('remaster','extend'),NULL,source_id)
			WHERE id IN (SELECT value FROM json_each(?))`, string(ids)); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM dream_steers WHERE card_id=?", in.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE dream_cards SET status='ready',verdict='',decided_at=NULL,rating_id=NULL,pass_reason='',decided_by='you',undone_at=? WHERE id=?",
			time.Now().UnixMilli(), in.ID); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return plugin.None{}, err
	}
	for _, job := range cancelled {
		// A job already saving its results can't stop; they are deleted once it finishes.
		if _, err := s.Queue.Cancel(s.Context, a.ID, job); err != nil && !errors.Is(err, queue.ErrFinishing) {
			slog.Warn("Dream could not cancel a withdrawn card's job", "job", job, "error", err)
		}
	}
	s.discardWithdrawn(s.Context, a.ID)
	if unsaved != 0 {
		store.CharacterDeleted.Publish(s.Publish, a.ID, store.RemovedID{ID: unsaved})
	}
	for _, child := range removed {
		plugin.DreamCardChanged.Publish(s.Publish, a.ID, plugin.DreamCard{ID: child, Status: "withdrawn"})
	}
	plugin.DreamCardChanged.Publish(s.Publish, a.ID, plugin.DreamCard{ID: in.ID, Status: "ready", TasteChanged: true, GalleryRemoved: &galleryRemoved})
	s.signal(a.ID)
	return plugin.None{}, nil
}

// discardWithdrawn deletes the results of withdrawn cards' finished jobs, so work that
// finished as its card was withdrawn isn't kept hidden for good.
func (s *service) discardWithdrawn(ctx context.Context, account int64) {
	var ids []int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT m.id FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id
			JOIN jobs j ON j.id=d.job_id AND j.status='done' JOIN media m ON m.job_id=j.id
			WHERE c.account_id=? AND c.status='withdrawn' AND m.deleted_at IS NULL`, account)
		if err != nil {
			return err
		}
		ids, err = store.Collect(rows, func(rows *sql.Rows) (int64, error) {
			var id int64
			err := rows.Scan(&id)
			return id, err
		})
		return err
	})
	for _, id := range ids {
		if delErr := s.Media.Delete(ctx, account, id); delErr != nil && !errors.Is(delErr, sql.ErrNoRows) {
			err = errors.Join(err, delErr)
		}
	}
	if err != nil && !errors.Is(err, context.Canceled) {
		slog.Warn("Dream could not discard a withdrawn card's results", "error", err)
	}
}

// verdictStands keeps a card's member m whose item x still has the verdict the card's decision set, v
// being the item's newest verdict record: one given since, even the same again, is the person's.
const verdictStands = `x.verdict=iif(m.choice='like','star','hide') AND v.previous=m.previous_verdict
	AND v.id=(SELECT max(id) FROM media_verdicts WHERE media_id=x.id)`

// restoreVerdicts puts back the media verdicts a card's decision set, but for those given anew since,
// and clears its member choices.
func (s *service) restoreVerdicts(ctx context.Context, tx *sql.Tx, account, card int64) error {
	type set struct {
		media, verdict int64
		previous       string
	}
	held, err := tx.QueryContext(ctx, `SELECT x.id,v.id,m.previous_verdict FROM dream_members m JOIN media x ON x.id=m.media_id
		JOIN media_verdicts v ON v.media_id=x.id WHERE m.card_id=? AND x.account_id=? AND `+verdictStands, card, account)
	if err != nil {
		return err
	}
	standing, err := store.Collect(held, func(rows *sql.Rows) (v set, err error) { return v, rows.Scan(&v.media, &v.verdict, &v.previous) })
	if err != nil {
		return err
	}
	for _, v := range standing {
		if _, err := tx.ExecContext(ctx, "DELETE FROM media_verdicts WHERE id=?", v.verdict); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE media SET verdict=? WHERE id=?", v.previous, v.media); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, "UPDATE dream_members SET choice='',previous_verdict=NULL WHERE card_id=?", card)
	return err
}

type memberForm struct {
	named
	MediaID int64 `json:"mediaId,omitempty"`
}

// more keeps a single card's result (or names a kept member of a decided card) and steers the
// next new image ideas toward it.
func (s *service) more(ctx context.Context, a store.Account, in memberForm) (plugin.None, error) {
	var outcome *decision
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		c, err := readCard(ctx, tx, a.ID, in.ID)
		if err != nil {
			return err
		}
		if c.Source == "character" {
			return errVerdict
		}
		if c.Status == "ready" {
			if c.Members != 1 {
				return errVerdict
			}
			kept, err := s.decide(ctx, tx, a.ID, in.ID, feedback{Action: "keep"})
			if err != nil {
				return err
			}
			if len(kept.kept) == 0 {
				return errConflict
			}
			outcome = &kept
			in.MediaID = kept.kept[0]
		}
		var chosen string
		if err := tx.QueryRowContext(ctx, `SELECT choice FROM dream_members WHERE card_id=? AND media_id=?`, in.ID, in.MediaID).Scan(&chosen); err != nil {
			return err
		}
		if chosen != "keep" && chosen != "like" {
			return errVerdict
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO dream_steers VALUES (?,?,?,?) ON CONFLICT(account_id)
			DO UPDATE SET card_id=excluded.card_id,media_id=excluded.media_id,remaining=excluded.remaining`, a.ID, in.ID, in.MediaID, steerCount)
		return err
	})
	if errors.Is(err, errVerdict) {
		return plugin.None{}, plugin.Refuse(http.StatusConflict, "Choose a kept result, or rate the whole card first")
	}
	if err != nil {
		return plugin.None{}, err
	}
	if outcome != nil {
		s.decided(a.ID, in.ID, "keep", *outcome)
	} else {
		s.signal(a.ID)
	}
	return plugin.None{}, nil
}

// steerCount is how many new image ideas More Like This steers.
const steerCount = 2

type variationsForm struct {
	memberForm
	Count int `json:"count"`
}

// variations keeps a result and queues new seeds of it as the account's own job, which joins the
// gallery as it finishes.
func (s *service) variations(ctx context.Context, a store.Account, in variationsForm) (store.Job, error) {
	if in.Count < 1 || in.Count > 8 {
		return store.Job{}, plugin.ToolError{Message: "Choose 1 to 8 variations"}
	}
	var source store.Job
	var ready bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		c, err := readCard(ctx, tx, a.ID, in.ID)
		if err != nil {
			return err
		}
		ready = c.Status == "ready"
		if c.ProjectID != nil {
			if p, err := getProject(ctx, tx, a.ID, *c.ProjectID); err == nil && !p.Archived {
				in.Count = countWithin(in.Count, p.Constraints)
			} else if !errors.Is(err, sql.ErrNoRows) && err != nil {
				return err
			}
		}
		if c.Kind != "image" || (ready && c.Members != 1) || (!ready && c.Status != "decided") {
			return errVerdict
		}
		if ready {
			ids, err := resultIDs(ctx, tx, in.ID, a.ID)
			if err != nil || len(ids) != 1 {
				return errors.Join(err, errConflict)
			}
			in.MediaID = ids[0]
		}
		var chosen string
		if !ready {
			if err := tx.QueryRowContext(ctx, "SELECT choice FROM dream_members WHERE card_id=? AND media_id=?", in.ID, in.MediaID).Scan(&chosen); err != nil {
				return err
			}
			if chosen != "keep" && chosen != "like" {
				return errVerdict
			}
		}
		var request, references, triggers []byte
		err = tx.QueryRowContext(ctx, `SELECT j.kind,j.provider,j.model,j.request,j.lora_triggers,j.enhance,(SELECT json_group_array(json_object('id',r.media_id,'role',r.role)
			ORDER BY r.position) FROM job_references r WHERE r.job_id=j.id) FROM dream_jobs d JOIN jobs j ON j.id=d.job_id
			JOIN media m ON m.job_id=j.id WHERE d.card_id=? AND d.active AND m.id=? AND j.account_id=?`, in.ID, in.MediaID, a.ID).
			Scan(&source.Kind, &source.Provider, &source.Model, &request, &triggers, &source.Enhance, &references)
		if err != nil {
			return err
		}
		source.Request = request
		return errors.Join(json.Unmarshal(references, &source.References), json.Unmarshal(triggers, &source.LoRATriggers))
	})
	if errors.Is(err, errVerdict) {
		return store.Job{}, plugin.Refuse(http.StatusConflict, "Variations are for a single image card or a kept image")
	}
	if err != nil {
		return store.Job{}, err
	}
	var params map[string]json.RawMessage
	if err := json.Unmarshal(source.Request, &params); err != nil {
		return store.Job{}, err
	}
	delete(params, "seed")
	params["n"], _ = json.Marshal(in.Count)
	body, _ := json.Marshal(params)
	job, err := s.Queue.Admit(ctx, a, store.Job{Kind: source.Kind, Provider: source.Provider, Model: source.Model, Request: body,
		References: source.References, LoRATriggers: source.LoRATriggers, Enhance: source.Enhance, ParentID: &in.MediaID, Action: "recreate"})
	if err != nil {
		return store.Job{}, err
	}
	if ready {
		var outcome decision
		err = s.Store.Write(ctx, func(tx *sql.Tx) error {
			var err error
			outcome, err = s.decide(ctx, tx, a.ID, in.ID, feedback{Action: "keep"})
			return err
		})
		if err == nil {
			s.decided(a.ID, in.ID, "keep", outcome)
		} else if !errors.Is(err, errConflict) {
			return store.Job{}, err
		}
	}
	return job, nil
}

// acceptDiscard keeps a passed result after all, taking back what its pass taught and any dislike it
// set, but for a verdict given anew since.
func (s *service) acceptDiscard(ctx context.Context, a store.Account, in named) (plugin.None, error) {
	var card int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		var previous *string
		var rating *int64
		err := tx.QueryRowContext(ctx, `SELECT m.card_id,(SELECT v.previous FROM media_verdicts v WHERE v.media_id=x.id AND `+verdictStands+`),c.rating_id FROM dream_members m JOIN dream_cards c ON c.id=m.card_id
			JOIN media x ON x.id=m.media_id WHERE m.media_id=? AND m.choice='pass' AND c.account_id=? AND x.deleted_at IS NULL`, in.ID, a.ID).
			Scan(&card, &previous, &rating)
		if err != nil {
			return err
		}
		if previous != nil {
			if _, err := tx.ExecContext(ctx, "INSERT INTO media_verdicts(media_id,previous,created_at) SELECT id,verdict,? FROM media WHERE id=?",
				time.Now().UnixMilli(), in.ID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE media SET verdict=? WHERE id=?", *previous, in.ID); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "UPDATE media SET hidden=0 WHERE id=? AND account_id=?", in.ID, a.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE dream_members SET choice='keep',previous_verdict=NULL WHERE card_id=? AND media_id=?", card, in.ID); err != nil {
			return err
		}
		if rating != nil {
			if err := s.Taste().Unrate(ctx, tx, a.ID, []int64{*rating}, in.ID); err != nil {
				return err
			}
		}
		// What the card's other disliked results show stays learnt.
		rows, err := tx.QueryContext(ctx, `SELECT m.media_id FROM dream_members m JOIN media x ON x.id=m.media_id
			WHERE m.card_id=? AND m.choice='pass' AND x.verdict='hide'`, card)
		if err != nil {
			return err
		}
		disliked, err := store.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		if err != nil {
			return err
		}
		return s.Taste().Unpass(ctx, tx, a.ID, card, disliked...)
	})
	if err == nil {
		plugin.DreamCardChanged.Publish(s.Publish, a.ID, plugin.DreamCard{ID: card, Status: "decided", TasteChanged: true, GalleryAdded: &[]int64{in.ID}})
	}
	return plugin.None{}, err
}

type deleted struct {
	Deleted int `json:"deleted"`
}

type deleteDiscardsQuery struct {
	All string `json:"-" query:"all"`
}

// deleteDiscards removes passed results and their files for good and tells each card's views its
// results went. Results Dream set aside itself stay until reviewed (viewed or decided by the user),
// unless all=true is asked. Their rows stay, hidden, so what Dream and Taste learnt lasts.
func (s *service) deleteDiscards(ctx context.Context, a store.Account, in deleteDiscardsQuery) (deleted, error) {
	includeAll := in.All == "true" || in.All == "1"
	var ids []int64
	cards := map[int64][]int64{}
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		reviewed := ""
		if !includeAll {
			reviewed = " AND (c.decided_by='you' OR m.viewed_at IS NOT NULL)"
		}
		rows, err := tx.QueryContext(ctx, `SELECT c.id,m.id FROM dream_members dm JOIN dream_cards c ON c.id=dm.card_id
			JOIN media m ON m.id=dm.media_id WHERE c.account_id=?1 AND m.account_id=?1 AND dm.choice='pass'
			AND c.status='decided' AND m.hidden AND m.deleted_at IS NULL`+reviewed+` ORDER BY m.id`, a.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var card, id int64
			if err := rows.Scan(&card, &id); err != nil {
				return err
			}
			ids = append(ids, id)
			cards[card] = append(cards[card], id)
		}
		return rows.Err()
	})
	if err != nil {
		return deleted{}, err
	}
	for _, id := range ids {
		if err := s.Media.Retire(ctx, a.ID, id); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return deleted{}, err
		}
	}
	for card, removed := range cards {
		plugin.DreamCardChanged.Publish(s.Publish, a.ID, plugin.DreamCard{ID: card, Status: "decided", GalleryRemoved: &removed})
	}
	return deleted{len(ids)}, nil
}
