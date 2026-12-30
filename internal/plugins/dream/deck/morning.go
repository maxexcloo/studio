package deck

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
)

const (
	morningPicks = 10
	// morningLines is how many comparisons' lessons, ratings' lessons and unliked models each show.
	morningLines = 3
	// morningLeast is how many of a day's results say something about a model, LoRA or tag.
	morningLeast = 3
	// morningLean is how far from the day's like rate one of them must be to count as learnt.
	morningLean = .2
)

// builtMorning is a summary as dream_mornings keeps it.
type builtMorning struct {
	Cards   []int64             `json:"cards"`
	Learnt  []wire.Lesson       `json:"learnt"`
	Unliked []wire.UnlikedModel `json:"unliked"`
}

// Morning answers the latest summary's picks still to judge, first building a new one from existing
// records once Upkeep's and Dream's hours have both closed since it was built.
func (s *Service) Morning(ctx context.Context, a accounts.Account, _ plugin.None) (wire.Morning, error) {
	out := wire.Morning{Cards: []wire.Card{}, Learnt: []wire.Lesson{}, Unliked: []wire.UnlikedModel{}}
	now, closed := time.Now(), s.Background.LastClose(s.Hours).UnixMilli()
	var built builtMorning
	var off bool
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		state, err := s.ReadState(ctx, tx, a)
		if err != nil || state.TurnedOff {
			off = true
			return err
		}
		out.BuiltAt, built, err = readMorning(ctx, tx, a.ID)
		return err
	})
	if err != nil || off {
		return out, err
	}
	if out.BuiltAt < closed {
		since := cmp.Or(out.BuiltAt, now.AddDate(0, 0, -1).UnixMilli())
		if built, err = s.buildMorning(ctx, a.ID, since); err != nil || len(built.Cards) == 0 {
			return out, err
		}
		raw, err := json.Marshal(built)
		if err != nil {
			return out, err
		}
		// Of two builds at once, the first is kept.
		if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			if _, err := tx.ExecContext(ctx, `INSERT INTO dream_mornings(account_id,built_at,summary) VALUES (?,?,?) ON CONFLICT(account_id)
				DO UPDATE SET built_at=excluded.built_at,summary=excluded.summary WHERE built_at<?`, a.ID, now.UnixMilli(), string(raw), closed); err != nil {
				return err
			}
			out.BuiltAt, built, err = readMorning(ctx, tx, a.ID)
			return err
		}); err != nil {
			return out, err
		}
	}
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		cards, err := ReadCardsByID(ctx, tx, a.ID, built.Cards)
		if err != nil {
			return err
		}
		out.Cards = slices.DeleteFunc(cards, func(c wire.Card) bool { return c.Status != "ready" })
		return EmbedMedia(ctx, tx, a.ID, out.Cards)
	})
	if err != nil {
		return out, err
	}
	nameOf := radiance.ModelNamer(ctx, s.Store.Models)
	nameCards(out.Cards, modelrecords.LoadFamilies(ctx, s.Radiance, s.Store), nameOf)
	out.Learnt = append(out.Learnt, built.Learnt...)
	for i, l := range out.Learnt {
		if l.Kind == "model" {
			out.Learnt[i].ModelName = nameOf(l.Name)
		}
	}
	out.Unliked = append(out.Unliked, built.Unliked...)
	for i, m := range out.Unliked {
		out.Unliked[i].ModelName = nameOf(m.Model)
	}
	return out, nil
}

func readMorning(ctx context.Context, tx *sql.Tx, account int64) (int64, builtMorning, error) {
	var at int64
	var raw []byte
	var built builtMorning
	err := tx.QueryRowContext(ctx, "SELECT built_at,summary FROM dream_mornings WHERE account_id=?", account).Scan(&at, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, built, nil
	}
	if err == nil {
		err = json.Unmarshal(raw, &built)
	}
	return at, built, err
}

// buildMorning picks the best results made since a time that wait in the deck, and sums up what the
// verdicts since then taught. A pick is a card of one result, which one verdict judges and Dream can
// steer by; a comparison, pair or series is judged whole in the deck.
func (s *Service) buildMorning(ctx context.Context, account, since int64) (builtMorning, error) {
	var out builtMorning
	cardOf := map[int64]int64{}
	var media []int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		// A prompt made twice looks the same, whether or not its results have vectors yet.
		rows, err := tx.QueryContext(ctx, `SELECT max(m.id),c.id FROM dream_cards c JOIN dream_jobs d ON d.card_id=c.id AND d.active=1
			JOIN media m ON m.job_id=d.job_id AND m.deleted_at IS NULL
			WHERE c.account_id=? AND c.status='ready' AND c.members=1 AND m.created_at>=? GROUP BY c.kind,c.prompt ORDER BY 1 DESC`, account, since)
		if err != nil {
			return err
		}
		media, err = database.Collect(rows, func(rows *sql.Rows) (int64, error) {
			var id, card int64
			err := rows.Scan(&id, &card)
			cardOf[id] = card
			return id, err
		})
		if err != nil || len(media) == 0 {
			return err
		}
		if out.Learnt, err = s.lessons(ctx, tx, account, since); err != nil {
			return err
		}
		out.Unliked, err = unlikedModels(ctx, tx, account, since)
		return err
	})
	if err != nil || len(media) == 0 {
		return out, err
	}
	best, err := s.Gallery.Best(ctx, account, media, morningPicks)
	for _, id := range best {
		out.Cards = append(out.Cards, cardOf[id])
	}
	return out, err
}

// lessons are what comparisons answered since a time preferred, then what was liked clearly more or
// less often than the rest, the clearest first.
func (s *Service) lessons(ctx context.Context, tx *sql.Tx, account, since int64) ([]wire.Lesson, error) {
	scores, err := learn.AxisScores(ctx, tx, account, s.Compare(), since)
	if err != nil {
		return nil, err
	}
	type weighed struct {
		wire.Lesson
		weight float64
	}
	clearest := func(list []weighed) []weighed {
		slices.SortFunc(list, func(x, y weighed) int {
			return cmp.Or(cmp.Compare(y.weight, x.weight), cmp.Compare(x.Kind, y.Kind), cmp.Compare(x.Name, y.Name))
		})
		return list[:min(len(list), morningLines)]
	}
	var won, rated []weighed
	for attribute, score := range scores {
		kind, name, _ := strings.Cut(attribute, ":")
		l := wire.Lesson{Kind: kind, Name: name}
		if kind == "strength" {
			at := strings.LastIndex(name, "@")
			l.Kind, l.Name = "lora", name[:at]
			l.Strength, _ = strconv.ParseFloat(name[at+1:], 64)
		}
		if score > 0 && (l.Kind == "model" || l.Kind == "lora") {
			won = append(won, weighed{l, score})
		}
	}
	// Too Similar and Glitch say nothing about taste.
	rows, err := tx.QueryContext(ctx, `WITH outcomes AS (
			SELECT m.id,m.model,dm.choice='like' AS liked FROM dream_cards c
			 JOIN dream_members dm ON dm.card_id=c.id JOIN media m ON m.id=dm.media_id
			WHERE c.account_id=?1 AND c.status='decided' AND c.decided_by='you' AND c.decided_at>=?2 AND c.source NOT IN ('comparison','character')
			 AND c.pass_reason NOT IN ('similar','glitch') AND dm.choice IN ('like','pass')
		), named AS (
			SELECT 'model' AS kind,model AS name,liked FROM outcomes
			UNION ALL SELECT 'lora',l.name,o.liked FROM outcomes o JOIN media_loras l ON l.media_id=o.id
			UNION ALL SELECT 'tag',t.tag,o.liked FROM outcomes o JOIN media_tags t ON t.media_id=o.id
		)
		SELECT kind,name,sum(liked),count(*),(avg(liked)-(SELECT avg(liked) FROM outcomes)) FROM named
		GROUP BY kind,name HAVING count(*)>=?3`, account, since, morningLeast)
	if err != nil {
		return nil, err
	}
	rated, err = database.Collect(rows, func(rows *sql.Rows) (w weighed, err error) {
		err = rows.Scan(&w.Kind, &w.Name, &w.Liked, &w.Decided, &w.weight)
		return w, err
	})
	if err != nil {
		return nil, err
	}
	rated = slices.DeleteFunc(rated, func(w weighed) bool { return math.Abs(w.weight) < morningLean })
	for i, w := range rated {
		rated[i].weight = math.Abs(w.weight) * float64(w.Decided)
	}
	var out []wire.Lesson
	for _, w := range append(clearest(won), clearest(rated)...) {
		if !slices.ContainsFunc(out, func(l wire.Lesson) bool { return l.Kind == w.Kind && l.Name == w.Name }) {
			out = append(out, w.Lesson)
		}
	}
	return out, nil
}

// unlikedModels are the models whose results judged since a time, by the person or by Dream's own
// checks, earned no like, those that took longest first.
func unlikedModels(ctx context.Context, tx *sql.Tx, account, since int64) ([]wire.UnlikedModel, error) {
	rows, err := tx.QueryContext(ctx, `SELECT model,sum(results),sum(took) FROM (
			SELECT j.model,count(*) AS results,sum(dm.choice='like' OR m.verdict='star') AS liked,
			 CASE WHEN j.updated_at>j.started_at THEN j.updated_at-j.started_at ELSE 0 END AS took
			FROM dream_cards c JOIN dream_members dm ON dm.card_id=c.id JOIN media m ON m.id=dm.media_id JOIN jobs j ON j.id=m.job_id
			WHERE c.account_id=? AND c.source!='character' AND c.status='decided' AND c.decided_at>=? AND dm.choice!='' GROUP BY j.id
		) GROUP BY model HAVING sum(liked)=0 AND sum(results)>=? AND sum(took)>0 ORDER BY 3 DESC LIMIT ?`, account, since, morningLeast, morningLines)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (m wire.UnlikedModel, err error) {
		return m, rows.Scan(&m.Model, &m.Results, &m.TookMS)
	})
}
