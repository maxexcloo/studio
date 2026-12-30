package learn

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/domains"
	"github.com/maxexcloo/studio/internal/store/database"
)

// halfLife is how long a comparison answer takes to count half as much.
const halfLife = 60 * 24 * time.Hour

// AxisScores learns from the account's answered comparisons, and from the winners picked in Compare:
// the things that differed between sides gain where the liked sides had them and lose where the
// passed ones did, while an accepted side neither gains nor loses; passing every side
// lowers them together, while liking or accepting every side prefers none, so what Dream shows
// most never gains by being shown. Dream reads the scores to
// choose models, LoRAs, strengths and guidance. A comparison Dream's screen passed teaches nothing,
// nor does one answered before since.
func AxisScores(ctx context.Context, tx *sql.Tx, account int64, compare domains.Compare, since int64) (map[string]float64, error) {
	const answered = 500
	type answer struct {
		decided          int64
		chosen, accepted []int64
		sides            []domains.PickSide
	}
	rows, err := tx.QueryContext(ctx, `SELECT c.decided_at,(SELECT json_group_array(m.media_id) FROM dream_members m WHERE m.card_id=c.id AND m.choice='like'),
		(SELECT json_group_array(m.media_id) FROM dream_members m WHERE m.card_id=c.id AND m.choice='keep'),
		(SELECT json_group_array(json_object('model',j.model,'request',json(j.request),'media',json((SELECT json_group_array(m.id ORDER BY m.id) FROM media m WHERE m.job_id=j.id))))
		 FROM dream_jobs d JOIN jobs j ON j.id=d.job_id WHERE d.card_id=c.id AND d.active)
		FROM dream_cards c WHERE c.account_id=? AND c.source='comparison' AND c.status='decided' AND c.decided_by='you' AND c.decided_at>=?
		ORDER BY 1 DESC LIMIT ?`, account, since, answered)
	if err != nil {
		return nil, err
	}
	answers, err := database.Collect(rows, func(rows *sql.Rows) (a answer, err error) {
		var members, kept, jobs []byte
		if err := rows.Scan(&a.decided, &members, &kept, &jobs); err != nil {
			return a, err
		}
		if json.Unmarshal(members, &a.chosen) != nil || json.Unmarshal(kept, &a.accepted) != nil || json.Unmarshal(jobs, &a.sides) != nil {
			a.sides = nil
		}
		return a, nil
	})
	if err != nil {
		return nil, err
	}
	picked, err := compare.Picks(ctx, tx, account, answered)
	if err != nil {
		return nil, err
	}
	for _, p := range picked {
		if p.At >= since {
			answers = append(answers, answer{decided: p.At, chosen: []int64{p.Winner}, sides: p.Sides})
		}
	}
	slices.SortStableFunc(answers, func(a, b answer) int { return cmp.Compare(b.decided, a.decided) })
	answers = answers[:min(len(answers), answered)]
	scores := map[string]float64{}
	now := time.Now()
	for _, answer := range answers {
		decided, chosen, accepted := answer.decided, answer.chosen, answer.accepted
		var likedSides, passedSides, all [][]string
		for _, s := range answer.sides {
			if len(s.Media) == 0 {
				continue
			}
			attrs := attributes(s.Model, s.Request)
			all = append(all, attrs)
			if slices.ContainsFunc(s.Media, func(m int64) bool { return slices.Contains(chosen, m) }) {
				likedSides = append(likedSides, attrs)
			} else if !slices.ContainsFunc(s.Media, func(m int64) bool { return slices.Contains(accepted, m) }) {
				passedSides = append(passedSides, attrs)
			}
		}
		if len(all) < 2 || len(likedSides) == len(all) || len(likedSides)+len(passedSides) == 0 {
			continue
		}
		decay := math.Pow(.5, float64(now.Sub(time.UnixMilli(decided)))/float64(halfLife))
		counts := map[string]int{}
		for _, attrs := range all {
			for _, a := range attrs {
				counts[a]++
			}
		}
		for attr, count := range counts {
			if count == len(all) {
				continue
			}
			if len(passedSides) == len(all) {
				scores[attr] -= .5 * decay
				continue
			}
			share := func(sides [][]string) float64 {
				n := 0
				for _, attrs := range sides {
					if slices.Contains(attrs, attr) {
						n++
					}
				}
				return float64(n) / float64(max(len(sides), 1))
			}
			scores[attr] += (share(likedSides) - share(passedSides)) * decay
		}
	}
	return scores, nil
}

// settleAfter is how many of a subject's latest comparisons, ending without a preference one after
// another, settle it: Dream stops comparing it while they are within halfLife.
const settleAfter = 3

// subjectRecord is how a subject's comparisons ended within halfLife, newest first: true where
// the sides were judged differently.
type subjectRecord []bool

func (r subjectRecord) settled() bool {
	return len(r) >= settleAfter && !slices.Contains(r[:settleAfter], true)
}

// priority is the share of a subject's comparisons that showed a preference, counting one more
// that did, so an untried subject has the most.
func (r subjectRecord) priority() float64 {
	shown := 1
	for _, preferred := range r {
		if preferred {
			shown++
		}
	}
	return float64(shown) / float64(len(r)+1)
}

// SubjectRecords reads how the account's recent comparisons of each subject ended, and how far
// apart each axis's next comparison spreads (model, lora with strength, and cfg): each comparison
// among the axis's latest spreadHistory that judged every side alike widens it one step, up to
// maxSpread, while one with a preference holds it and ages the others out. Accept All, Like, Dislike
// All and a tie judge every side alike, as does a comparison Dream skipped as too similar; judging
// one side differently shows a preference. A glitch says nothing of the sides.
func SubjectRecords(ctx context.Context, tx *sql.Tx, account int64) (map[string]subjectRecord, map[string]int, error) {
	rows, err := tx.QueryContext(ctx, `SELECT c.subject,(SELECT count(DISTINCT m.choice) FROM dream_members m WHERE m.card_id=c.id)>1
		FROM dream_cards c WHERE c.account_id=? AND c.source='comparison' AND c.status='decided' AND c.decided_at>=? AND c.subject!=''
		AND c.pass_reason!='glitch' ORDER BY c.decided_at DESC,c.id DESC`, account, time.Now().Add(-halfLife).UnixMilli())
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	out := map[string]subjectRecord{}
	seen, spread := map[string]int{}, map[string]int{}
	for rows.Next() {
		var subject string
		var preferred bool
		if err := rows.Scan(&subject, &preferred); err != nil {
			return nil, nil, err
		}
		out[subject] = append(out[subject], preferred)
		kind, _, _ := strings.Cut(subject, ":")
		if kind == "strength" {
			kind = "lora"
		}
		if kind == "model" || kind == "lora" || kind == "cfg" {
			if seen[kind]++; seen[kind] <= spreadHistory && !preferred {
				spread[kind] = min(maxSpread, spread[kind]+1)
			}
		}
	}
	return out, spread, rows.Err()
}
