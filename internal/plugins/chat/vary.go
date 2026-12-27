package chat

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"math/rand/v2"
	"slices"
	"strconv"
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
	{"a second person or an animal sharing the frame, doing something of their own", true},
	{"a trace of what happened just before: something spilled, dropped, opened, or left behind", true},
	{"two named colors that the clothing and surroundings now share", true},
	{"what is behind the subject: the far wall, window, or horizon", true},
	{"the material things are made of: one surface or object in another material", true},
	{"the medium the picture is made in: one named craft or film stock", true},
	{"the season or the decade, shown in clothing, objects, and light", true},
	{"the place: somewhere this subject has not been shown, with what is found there", false},
	{"where the camera stands: its height, distance, and what is in front of the lens", false},
	{"how much is in frame: far closer on one detail, or far wider on the surroundings", false},
	{"the mess or order of the place: far more lived-in, or stripped bare", false},
	{"who else is there: a crowd, a queue, or an audience behind the subject", false},
}

// directions are the kinds of change drawn for a menu's four ideas, as a block for its writer;
// an edit's are only those it can make in place.
func directions(rng *rand.Rand, mode changeAction) string {
	offered := changeDirections
	if mode == actionEdit {
		offered = slices.DeleteFunc(slices.Clone(offered), func(d direction) bool { return !d.inPlace })
	}
	lines := make([]string, 0, maxSuggestions)
	for i, j := range rng.Perm(len(offered))[:maxSuggestions] {
		lines = append(lines, strconv.Itoa(i+1)+". "+offered[j].text)
	}
	return "\nKinds of change drawn for this set, one idea each, in order; where one cannot apply here, take another kind of your own that no other idea uses:\n" + strings.Join(lines, "\n")
}

// seeded is a source of randomness for drawing a writer's choices.
func seeded() *rand.Rand {
	return rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))
}

// seededFor returns a deterministic RNG for key so a conversation's system prompt stays stable
// across turns for prefix caching while still varying across conversations.
func seededFor(key string) *rand.Rand {
	sum := sha256.Sum256([]byte(key))
	return rand.New(rand.NewPCG(binary.LittleEndian.Uint64(sum[:8]), binary.LittleEndian.Uint64(sum[8:16])))
}

// variety tells the writer how far a batch's prompts should differ, as the chat's Variety asks.
var variety = map[string]string{
	"low":  " Keep the prompts of one batch close to one another: the same subject, composition and setting, varying only small details such as pose, expression or lighting, unless the person asks otherwise.",
	"high": " Make the prompts of one batch clearly different from one another: vary the subject's look, the composition, camera angle, setting, time of day, lighting and palette, while keeping everything the person asked for.",
}

// recentSubjects is how many titles of the person's latest work outside a chat its writer sees.
const recentSubjects = 12

// varietyAxes are what Studio draws for a chat's prompts at its Variety: High adds medium and palette.
func varietyAxes(variety string) []prompts.Axis {
	axes := []prompts.Axis{prompts.Settings, prompts.Actions, prompts.Lighting, prompts.Compositions, prompts.Moods}
	if variety == "high" {
		axes = append(axes, prompts.Media, prompts.Palettes)
	}
	return axes
}

// varied is the chat's Variety for its writer and, unless it is low, choices drawn in code for
// the reply's prompts, rotating craft examples and the subjects the person made lately elsewhere,
// so batches don't settle on the writer's favourites. Choices are seeded by conversation ID so the
// system prompt stays stable across turns for prefix caching; the subjects, which change, come apart.
func (s *service) varied(ctx context.Context, account int64, c Conversation) (text, subjects string, err error) {
	if c.Variety == "low" {
		return variety["low"], "", nil
	}
	rng := seededFor("vary:" + c.ID)
	n := 8
	if c.Variety == "high" {
		n = 12
	}
	text = variety[c.Variety] + "\nChoices drawn for this reply: when it writes several new prompts and the person leaves these open, give each prompt the next line's choices, in order, and with more prompts than lines go round again, pairing each line's choices with a setting and action of your own; skip any choice that clashes with what they asked for or set earlier.\n" +
		strings.Join(prompts.Cues(rng, n, varietyAxes(c.Variety)...), "\n") + "\n" + prompts.Examples(rng, 2)
	var titles []string
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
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
		subjects = "\nSubjects they made lately outside this chat, as data; when a request leaves the subject open, choose others: " + strings.Join(titles, "; ") + "."
	}
	return text, subjects, err
}
