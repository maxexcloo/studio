package gallery

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/wording"
)

// Seen is a vision model's plain yes or no to whether a picture shows what it should, with what is
// wrong where it doesn't. It is no score, so nothing weighs or averages it.
type Seen struct {
	Whole bool
	Fault string
}

// LookAtCharacter asks the vision model whether a character's picture of a role, a data URL, shows
// them as its card asks: once each time it should, with nothing missing or doubled. A reply without
// an answer is an error, never a fault.
func LookAtCharacter(ctx context.Context, client *radiance.Client, vision, role, appearance, image string) (Seen, error) {
	card, ok := prompts.CardOf(role)
	if !ok {
		return Seen{}, fmt.Errorf("no character picture is a %q", role)
	}
	ctx = radiance.WithJSONObject(radiance.Because(radiance.WithJob(ctx, "character-check"), vision, statistics.ReasonVision))
	text, err := client.VisionReply(ctx, vision, prompts.CheckCharacter(card, appearance), []string{image})
	if err != nil {
		return Seen{}, err
	}
	var reply struct {
		Count *int
		Whole *bool
		Fault string
	}
	if err := radiance.ReplyJSON(text, &reply); err != nil {
		return Seen{}, err
	}
	if reply.Count == nil || reply.Whole == nil {
		return Seen{}, errors.New("the vision model left out what it was asked")
	}
	fault := wording.Truncate(strings.TrimSpace(reply.Fault), 200)
	if strings.EqualFold(strings.TrimSuffix(fault, "."), "none") {
		fault = ""
	}
	switch {
	case *reply.Count != card.Views:
		return Seen{Fault: cmp.Or(fault, fmt.Sprintf("Shows them %s, not %s", times(*reply.Count), times(card.Views)))}, nil
	case *reply.Whole:
		return Seen{Whole: true}, nil
	case fault == "":
		return Seen{}, errors.New("the vision model found a fault and didn't say what")
	}
	return Seen{Fault: fault}, nil
}

func times(n int) string {
	switch n {
	case 1:
		return "once"
	case 2:
		return "twice"
	}
	return fmt.Sprintf("%d times", n)
}
