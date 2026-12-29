package chat

import (
	"context"
	"database/sql"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/store"
)

// variety tells the writer how far a batch's prompts should differ, as the chat's Variety asks.
var variety = map[string]string{
	"low":  " Keep the prompts of one batch close to one another: the same subject, composition and setting, varying only small details such as pose, expression or lighting, unless the person asks otherwise.",
	"high": " Make the prompts of one batch clearly different from one another: vary the subject's look, the composition, camera angle, setting, time of day, lighting and palette, while keeping everything the person asked for.",
}

// recentSubjects is how many titles of the person's latest work a plan's ideas are compared with.
const recentSubjects = 12

// varietyAxes are what Studio draws for a chat's prompts at its Variety beside their scene and light: High adds medium
// and palette.
func varietyAxes(variety string) []prompts.Axis {
	axes := []prompts.Axis{prompts.Compositions, prompts.Moods}
	if variety == "high" {
		axes = append(axes, prompts.Media, prompts.Palettes)
	}
	return axes
}

// openScenes has a reply leave open scenes to Studio's writers, a call each with a drawn place,
// activity and look, as a chat's model left to itself writes the same few.
const openScenes = "\nWhere the person leaves a new picture's scene open, even for one picture, call generate with scenes, as many as they ask for; write prompts yourself only for scenes they describe.\n"

// lately are the titles of the account's latest work, newest first.
func (s *service) lately(ctx context.Context, account int64) (titles []string, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT title FROM media WHERE account_id=? AND deleted_at IS NULL AND title!=''
			ORDER BY id DESC LIMIT ?`, account, recentSubjects)
		if err != nil {
			return err
		}
		titles, err = store.Collect(rows, func(rows *sql.Rows) (string, error) {
			var title string
			return title, rows.Scan(&title)
		})
		return err
	})
	return titles, err
}

// varied is the chat's Variety for its writer and, unless it is low, what follows each message: who
// writes open scenes. They come apart, as the system prompt stays the same across turns for prefix
// caching.
func varied(c Conversation) (text, choices string) {
	if c.Variety == "low" {
		return variety["low"], ""
	}
	return variety[c.Variety], openScenes
}
