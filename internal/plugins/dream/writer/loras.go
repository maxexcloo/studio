package writer

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// loraSummary builds the concise LoRA brief passed to Dream writers: name, description, role,
// slider poles or trigger words, and any prompting guidance from the LoRA record or guides table.
func loraSummary(id string, known loras.LoRAs, guide string) string {
	l := known.Of(id)
	name := known.Name(id)
	head := strings.TrimSpace(name)
	if desc := strings.TrimSpace(l.Description); desc != "" {
		head = strings.TrimSpace(head + ": " + desc)
	}
	var parts []string
	if head != "" {
		parts = append(parts, head)
	}
	if l.Role != "" {
		parts = append(parts, "role: "+string(l.Role))
	}
	if l.SliderPositive != "" || l.SliderNegative != "" {
		var poles []string
		if l.SliderPositive != "" {
			poles = append(poles, `positive "`+l.SliderPositive+`"`)
		}
		if l.SliderNegative != "" {
			poles = append(poles, `negative "`+l.SliderNegative+`"`)
		}
		parts = append(parts, "slider: "+strings.Join(poles, ", "))
	} else {
		var triggers []string
		seen := map[string]bool{}
		for _, t := range l.Triggers() {
			t = strings.TrimSpace(t)
			key := strings.ToLower(t)
			if t != "" && !seen[key] {
				seen[key] = true
				triggers = append(triggers, t)
			}
		}
		if len(triggers) > 0 {
			parts = append(parts, "triggers: "+strings.Join(triggers, ", "))
		}
	}
	var guidance []string
	if g := strings.TrimSpace(l.Guidance); g != "" {
		guidance = append(guidance, g)
	}
	if g := strings.TrimSpace(guide); g != "" && !slices.Contains(guidance, g) {
		guidance = append(guidance, g)
	}
	if len(guidance) > 0 {
		parts = append(parts, "prompting guide: "+strings.Join(guidance, " "))
	}
	return radiance.Line(strings.Join(parts, "; "), loraCharacters)
}

// hydrateLoRAAbout reads what Library says of each LoRA (loraSummary), with the LoRAs' records where
// known has none. A guide that can't be read leaves its LoRA's record to speak for it.
func (s *Service) hydrateLoRAAbout(ctx context.Context, a accounts.Account, known loras.LoRAs, ids []string) (loras.LoRAs, map[string]string) {
	if len(ids) == 0 {
		return known, nil
	}
	about := map[string]string{}
	if err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		if known == nil {
			if known, err = loras.Read(ctx, tx); err != nil {
				return err
			}
		}
		for _, id := range ids {
			guide, failed := guides.Text(ctx, tx, a, id)
			about[id], err = loraSummary(id, known, guide), errors.Join(err, failed)
		}
		return err
	}); err != nil {
		slog.Warn("Dream's writer could not read LoRA details from Library", "error", err)
	}
	return known, about
}

// described are LoRAs by ID, each with what Library says of it (hydrateLoRAAbout).
func described(ids []string, about map[string]string) []string {
	out := make([]string, len(ids))
	for i, id := range ids {
		if out[i] = id; about[id] != "" {
			out[i] = id + " (" + about[id] + ")"
		}
	}
	return out
}

// chosen are up to two of the LoRAs offered that a writer named, leaving out one that doesn't suit
// its prompt or the other.
func chosen(offered []wire.LoRA, known loras.LoRAs, named []string, prompt string) []wire.LoRA {
	var stack []wire.LoRA
	for _, name := range named {
		i := slices.IndexFunc(offered, func(l wire.LoRA) bool { return l.Name == strings.TrimSpace(name) })
		if i >= 0 && len(stack) < 2 && known.Conflict(learn.Names(stack), offered[i].Name, prompt) == "" {
			stack = append(stack, offered[i])
		}
	}
	return stack
}
