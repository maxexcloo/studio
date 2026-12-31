package gallery

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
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
// them as its card asks: once each time it should, with nothing missing or doubled.
func LookAtCharacter(ctx context.Context, client *radiance.Client, vision, role, appearance, image string) (Seen, error) {
	card, ok := prompts.CardOf(role)
	if !ok {
		return Seen{}, fmt.Errorf("no character picture is a %q", role)
	}
	ctx = asking.WithJSONObject(asking.Because(asking.WithJob(ctx, "character-check"), vision, statistics.ReasonVision))
	text, err := asking.See(ctx, client, vision, prompts.CheckCharacter(card, appearance), []string{image})
	if err != nil {
		return Seen{}, err
	}
	return ReadLook(card, text)
}

// ReadLook reads a vision model's reply to prompts.CheckCharacter. One without an answer is an error,
// never a fault.
func ReadLook(card prompts.Card, text string) (Seen, error) {
	var reply struct {
		Count *int
		Whole *bool
		Fault string
	}
	if err := asking.ReplyJSON(text, &reply); err != nil {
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
		return Seen{Fault: cmp.Or(fault, fmt.Sprintf("Shows the person %d times, not %d", *reply.Count, card.Views))}, nil
	case *reply.Whole:
		return Seen{Whole: true}, nil
	case fault == "":
		return Seen{}, errors.New("the vision model found a fault and didn't say what")
	}
	return Seen{Fault: fault}, nil
}
