package chat

import (
	"context"
	"encoding/json"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/safety"
)

// leftOut stands in for a message the adults-only check keeps from the model.
const leftOut = "(Studio left this message out.)"

// sendable is a conversation's messages and summary as its model may read them, beside what it is
// told. It holds them to the adults-only check in order: a message refused by itself, or with what
// goes before it, is left out in its place, and the turn is refused where that is the person's latest.
func (s *service) sendable(ctx context.Context, account int64, told []string, summary string, records []Message) ([]Message, string, error) {
	if safety.Refused(told...) {
		return nil, "", safety.ErrRefused
	}
	latest := -1
	for i, m := range records {
		if m.Role == "user" && m.ID != 0 {
			latest = i
		}
	}
	given := slices.Clone(told)
	if len(safety.Keep(&given, []string{summary}, func(text string) []string { return []string{text} })) == 0 {
		summary = ""
	}
	sent := slices.Clone(records)
	// What a tool returned describes work that already exists, much of it unrelated, so each result is
	// held only to itself and what is asked for now.
	var asked string
	if latest >= 0 {
		asked = records[latest].Content
	}
	for i, m := range records {
		if m.Role == "tool" {
			if safety.Refused(asked, m.Content) {
				refusal, _ := json.Marshal(map[string]string{"error": safety.ErrRefused.Error()})
				sent[i].Content = string(refusal)
			}
			continue
		}
		texts := []string{m.Content}
		for _, call := range m.Calls {
			texts = append(texts, call.Function.Arguments)
		}
		for _, file := range m.ChatMessage.Files {
			texts = append(texts, file.Name)
			if strings.HasPrefix(file.MIME, "text/") {
				texts = append(texts, string(file.Data))
			}
		}
		refused := len(safety.Keep(&given, []Message{m}, func(Message) []string { return texts })) == 0
		if !refused && len(m.Images) > 0 {
			err := s.adults(ctx, account, m.Images, texts...)
			if refused = err != nil; refused && err != safety.ErrRefused {
				return nil, "", err
			}
		}
		if !refused {
			continue
		}
		if i == latest {
			return nil, "", safety.ErrRefused
		}
		sent[i].Content, sent[i].ChatMessage.Images, sent[i].ChatMessage.Files = leftOut, nil, nil
		sent[i].Calls = slices.Clone(m.Calls)
		for j := range sent[i].Calls {
			sent[i].Calls[j].Function = radiance.ChatFunction{Name: m.Calls[j].Function.Name, Arguments: "{}"}
		}
	}
	return sent, summary, nil
}
