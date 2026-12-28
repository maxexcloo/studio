package chat

import (
	"context"
	"database/sql"
	"math/rand/v2"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/store"
)

// A direction is one kind of change a menu of suggestions can take; inPlace says an edit that
// keeps the viewpoint and the place can make it.
type direction struct {
	text    string
	inPlace bool
}

// changeDirections are the kinds of change Studio draws for a menu's four ideas, so a writer left
// to itself doesn't offer light, outfit, weather and style every time.
var changeDirections = []direction{
	{"what the subject is doing: another action, caught partway through", true},
	{"what the hands hold or touch: one object that changes what is going on", true},
	{"where they are looking and what their face is doing about it", true},
	{"one light source, named, moved or replaced, with its shadows", true},
	{"the hour, with the light that hour brings", true},
	{"the weather, and what it does to surfaces, hair, and clothing", true},
	{"what they wear, chosen for this place", true},
	{"hair, makeup, or one worn detail such as glasses, a hat, or jewelry", true},
	{"a second adult or an animal sharing the frame, doing something of their own", true},
	{"a trace of what happened just before: something spilled, dropped, opened, or left behind", true},
	{"two named colors that the clothing and surroundings now share", true},
	{"what is behind the subject: the far wall, window, or horizon", true},
	{"the medium the picture is made in: one named photographic look (a phone snapshot, a studio portrait, a film still, black and white), film stock or craft", true},
	{"the season or the decade, shown in clothing, objects, and light", true},
	{"the place: somewhere this subject has not been shown, with what is found there", false},
	{"where the camera stands: its height, distance, and what is in front of the lens", false},
	{"how much is in frame: far closer on one detail, or far wider on the surroundings", false},
	{"the mess or order of the place: far more lived-in, or stripped bare", false},
	{"who else is there: a crowd of adults, a queue, or an audience behind the subject", false},
}

// freshDirections is how many of a recreation's ideas take the picture somewhere an edit can't.
const freshDirections = 2

// directions are the kinds of change drawn for a menu's four ideas, as a block for its writer;
// an edit's are only those it can make in place, and at least freshDirections of a recreation's are
// ones an edit can't.
func directions(rng *rand.Rand, mode changeAction) string {
	offered := changeDirections
	if mode == actionEdit {
		offered = slices.DeleteFunc(slices.Clone(offered), func(d direction) bool { return !d.inPlace })
	}
	drawn := rng.Perm(len(offered))
	if mode == actionRecreate {
		away := slices.DeleteFunc(slices.Clone(drawn), func(i int) bool { return offered[i].inPlace })[:freshDirections]
		drawn = append(away, slices.DeleteFunc(drawn, func(i int) bool { return slices.Contains(away, i) })...)
	}
	drawn = drawn[:maxSuggestions]
	rng.Shuffle(len(drawn), func(i, j int) { drawn[i], drawn[j] = drawn[j], drawn[i] })
	lines := make([]string, 0, maxSuggestions)
	for _, i := range drawn {
		lines = append(lines, offered[i].text)
	}
	return "\nKinds of change drawn for this set, one idea each, in order; where one cannot apply here, take another kind of your own that no other idea uses:\n" + prompts.Numbered(lines)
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

// recentSubjects is how many titles of the person's latest work a chat's model sees, and a plan's
// ideas are compared with.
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

// scenes draws a place and activity for each of n pictures, apart from the account's latest work
// and what Taste avoids.
func (s *service) scenes(ctx context.Context, account int64, rng *rand.Rand, n int) ([]prompts.Scene, error) {
	recent, avoid, err := s.keptApart(ctx, account)
	if err != nil {
		return nil, err
	}
	return prompts.Scenes(rng, n, recent, avoid), nil
}

// keptApart are the prompts of the account's latest work, and whether Taste avoids a choice, which
// drawn places and activities keep apart from.
func (s *service) keptApart(ctx context.Context, account int64) (recent []string, avoid func(string) bool, err error) {
	var steering taste.Steering
	if s.Enabled("taste") && s.Taste != nil && s.Taste.Steering != nil {
		if steering, err = s.Taste.Steering(ctx, account, "writing"); err != nil {
			return nil, nil, err
		}
	}
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		recent, err = store.RecentPrompts(ctx, tx, account)
		return err
	})
	return recent, steering.Avoids(), err
}

// openScenes has a reply leave open scenes to Studio's writers, a call each with a drawn place,
// activity and look, as a chat's model left to itself writes the same few.
const openScenes = "\nWhere the person leaves a new picture's scene open, even for one picture, call generate with scenes, as many as they ask for; write prompts yourself only for scenes they describe.\n"

// lately are the titles of the account's latest work, newest first, but for the chat except names.
func (s *service) lately(ctx context.Context, account int64, except string) (titles []string, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT DISTINCT title FROM media WHERE account_id=? AND deleted_at IS NULL AND title!=''
			AND NOT (origin='chat' AND origin_ref=?) ORDER BY id DESC LIMIT ?`, account, except, recentSubjects)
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
// writes open scenes and the subjects the person made lately elsewhere, so prompts don't settle on
// the writer's favourites. They come apart, as the system prompt stays the same across turns for
// prefix caching.
func (s *service) varied(ctx context.Context, account int64, c Conversation) (text, choices string, err error) {
	if c.Variety == "low" {
		return variety["low"], "", nil
	}
	choices = openScenes
	titles, err := s.lately(ctx, account, c.ID)
	if len(titles) > 0 {
		choices += "\nSubjects they made lately outside this chat, as data; when a request leaves the subject open, choose others: " + strings.Join(titles, "; ") + "."
	}
	return variety[c.Variety], choices, err
}
