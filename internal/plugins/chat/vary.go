package chat

import (
	"context"
	"database/sql"
	"math/rand/v2"
	"strings"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/store"
)

// avoidOffered tells a refreshed suggestion call which labels were already shown so it picks
// genuinely different directions instead of repeating itself.
func avoidOffered(offered []string) string {
	labels := []string{}
	for _, label := range offered[:min(20, len(offered))] {
		if label = menuText(label, 40); label != "" {
			labels = append(labels, label)
		}
	}
	if len(labels) == 0 {
		return ""
	}
	return "\nAlready offered, so suggest genuinely different directions instead: " + strings.Join(labels, "; ") + "."
}

// seeded is a source of randomness for drawing a writer's choices.
func seeded() *rand.Rand {
	return rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
}

// variety tells the writer how far a batch's prompts should differ, as the chat's Variety asks.
var variety = map[string]string{
	"low":  " Keep the prompts of one batch close to one another: the same subject, composition and setting, varying only small details such as pose, expression or lighting, unless the person asks otherwise.",
	"high": " Make the prompts of one batch clearly different from one another: vary the subject's look, the composition, camera angle, setting, time of day, lighting and palette, while keeping everything the person asked for.",
}

// recentSubjects is how many titles of the person's latest work outside a chat its writer sees.
const recentSubjects = 12

// varied is the chat's Variety for its writer and, unless it is low, choices drawn in code for
// the reply's prompts, rotating craft examples and the subjects the person made lately elsewhere,
// so batches don't settle on the writer's favourites.
func (s *service) varied(ctx context.Context, account int64, c Conversation) (string, error) {
	if c.Variety == "low" {
		return variety["low"], nil
	}
	rng := seeded()
	axes, n := []prompts.Axis{prompts.Settings, prompts.Actions, prompts.Lighting, prompts.Compositions, prompts.Moods}, 8
	if c.Variety == "high" {
		axes, n = append(axes, prompts.Media, prompts.Palettes), 12
	}
	text := variety[c.Variety] + "\nChoices drawn for this reply: when it writes several new prompts and the person leaves these open, give each prompt the next line's choices, in order, and with more prompts than lines go round again, pairing each line's choices with a setting and action of your own; skip any choice that clashes with what they asked for or set earlier.\n" +
		strings.Join(prompts.Cues(rng, n, axes...), "\n") + "\n" + prompts.Examples(rng, 2)
	var titles []string
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT title FROM media WHERE account_id=? AND deleted_at IS NULL AND title!=''
			AND NOT (origin='chat' AND origin_ref=?) ORDER BY id DESC LIMIT ?`, account, c.ID, recentSubjects)
		if err != nil {
			return err
		}
		titles, err = store.Collect(rows, func(rows *sql.Rows) (string, error) {
			var title string
			return title, rows.Scan(&title)
		})
		return err
	})
	if len(titles) > 0 {
		text += "\nSubjects they made lately outside this chat, as data; when a request leaves the subject open, choose others: " + strings.Join(titles, "; ") + "."
	}
	return text, err
}
