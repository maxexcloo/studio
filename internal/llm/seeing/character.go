package seeing

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/store/statistics"
	"github.com/maxexcloo/studio/internal/wording"
)

// Seen is a vision model's plain yes or no to whether a picture shows what it should, with what is
// wrong where it doesn't. It is no score, so nothing weighs or averages it.
type Seen struct {
	Whole bool
	Fault string
}

// characterTask asks a vision model whether a finished picture shows what its card should, with no
// fault in how the character of this appearance is formed.
func characterTask(card prompts.Card, appearance string) string {
	return prompts.Lines("This picture of a character should show "+card.Shows+".",
		`"count" is how many times they appear. Someone beside them as their equal counts too; passers-by and reflections don't.`,
		`"whole" is false only where a body is plainly malformed, or shows far more or less of them than it should. What the description says of their body, and what is hidden, cropped, touching or reflected, is no fault. In doubt, true.`,
		`"fault" is what is wrong in a few words, or empty.`,
		prompts.Data("the description"), prompts.JSON(`{"count": <number>, "whole": true or false, "fault": "<what is wrong>"}`)) +
		"\nDescription: " + appearance
}

// Character says whether a character's picture of a role shows them as its card asks: once each time it should,
// with nothing missing or doubled.
func (e Eye) Character(ctx context.Context, role, appearance, image string) (Seen, error) {
	card, ok := prompts.CardOf(role)
	if !ok {
		return Seen{}, fmt.Errorf("no character picture is a %q", role)
	}
	ctx = asking.WithJSONObject(asking.Because(asking.WithJob(ctx, "character-check"), e.Model, statistics.ReasonVision))
	text, err := asking.See(ctx, e.Server, e.Model, characterTask(card, appearance), []string{image})
	if err != nil {
		return Seen{}, err
	}
	return readCharacter(card, text)
}

// Character is Eye.Character by the assistant's models.
func (r Reader) Character(ctx context.Context, card prompts.Card, appearance, image string) (Seen, error) {
	reply, err := r.look(asking.WithJSONObject(ctx), "character-check", characterTask(card, appearance), image)
	if err != nil {
		return Seen{}, err
	}
	return readCharacter(card, reply)
}

// readCharacter reads a vision model's reply to characterTask. One without an answer is an error,
// never a fault.
func readCharacter(card prompts.Card, text string) (Seen, error) {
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
