package assistant

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/seeing"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/safety"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Inspection is what the vision model saw: "clear", or an "issue" it found; for a fault a person
// named, "found" with its Area and the instruction that puts it right (Repair), or "not-found"; else
// "unavailable". Reason says why there is no more.
type Inspection struct {
	Status string `json:"status"`
	Issue  string `json:"issue,omitempty"`
	Reason string `json:"reason,omitempty"`
	Area   *Area  `json:"area,omitempty"`
	Repair string `json:"repair,omitempty"`
}

type InspectRequest struct {
	MediaID int64 `json:"mediaId"`
	// Fault is what a person says is wrong, to find where it is.
	Fault string `json:"fault,omitempty"`
	// Role is which of a character's pictures (prompts.Cards) the image is, to check that it shows
	// them whole, in place of its prompt, and Appearance the character's.
	Role       string `json:"role,omitempty"`
	Appearance string `json:"appearance,omitempty"`
}

func (s *Service) ServeInspect(ctx context.Context, a accounts.Account, in InspectRequest) (Inspection, error) {
	return s.Inspect(ctx, a, in)
}

// Inspect has the assistant's vision model look for a clear defect in a gallery image or a miss of
// its prompt or, given the fault a person names, for where that is. Given a role it checks a
// character's picture as Dream does its own.
func (s *Service) Inspect(ctx context.Context, a accounts.Account, in InspectRequest) (Inspection, error) {
	if !a.Access.Features["promptAssistant"] {
		return Inspection{}, accounts.FeatureError("promptAssistant")
	}
	fault := strings.TrimSpace(in.Fault)
	card, known := prompts.CardOf(in.Role)
	if in.MediaID < 1 || len([]rune(fault)) > seeing.MaxFault || in.Role != "" && (!known || fault != "") || len([]rune(in.Appearance)) > maxAppearance {
		return Inspection{}, ErrInput
	}
	if safety.Refused(fault) {
		return Inspection{}, failures.FieldError{Field: "fault", Err: safety.ErrRefused}
	}
	item, err := s.Store.Items.Media(ctx, a.ID, in.MediaID)
	if err != nil {
		return Inspection{}, err
	}
	if item.Kind != "image" || item.Hidden {
		return Inspection{}, sql.ErrNoRows
	}
	var image string
	if fault != "" {
		image, err = s.Media.PictureJPEG(ctx, item, seeing.PlaceEdge)
	} else {
		image, err = s.Media.ThumbnailURL(item, 1<<20)
	}
	if err != nil {
		slog.Warn("Inspect Image could not read the image", "media", in.MediaID, "error", err)
		return Inspection{Status: "unavailable", Reason: "Studio could not read this image"}, nil
	}
	if fault != "" {
		return s.locateImage(ctx, a, item.Prompt, fault, image), nil
	}
	if known {
		return s.inspectCharacter(ctx, a, card, in.Appearance, image), nil
	}
	return s.inspectImage(ctx, a, item.Prompt, image), nil
}

// maxAppearance is the longest appearance a character keeps, in characters.
const maxAppearance = 2000

// inspectCharacter checks that a character's picture shows them as its card asks.
func (s *Service) inspectCharacter(ctx context.Context, a accounts.Account, card prompts.Card, appearance, image string) Inspection {
	seen, err := s.reader(a).Character(ctx, card, appearance, image)
	if err != nil && !errors.Is(err, choosing.ErrNoVision) {
		slog.Warn("Inspect Image got no inspection of a character's picture", "role", card.Role, "error", err)
	}
	return inspected(seen.Fault, err)
}

// inspectImage looks for a clear defect, or a miss of the prompt, in an image.
func (s *Service) inspectImage(ctx context.Context, a accounts.Account, prompt, image string) Inspection {
	issue, err := s.reader(a).Fault(ctx, prompt, image)
	if err != nil && !errors.Is(err, choosing.ErrNoVision) {
		slog.Warn("Inspect Image got no inspection", "error", err)
	}
	return inspected(issue, err)
}

// inspected is a look's answer as people read it, its fault empty for none.
func inspected(fault string, err error) Inspection {
	switch {
	case errors.Is(err, choosing.ErrNoVision):
		return Inspection{Status: "unavailable", Reason: "No model can read images right now"}
	case err != nil:
		return Inspection{Status: "unavailable", Reason: "Studio could not inspect this image right now"}
	case fault == "":
		return Inspection{Status: "clear", Reason: "No clear problem found"}
	}
	return Inspection{Status: "issue", Issue: fault}
}

// reader asks about pictures for an account.
func (s *Service) reader(a accounts.Account) seeing.Reader {
	return seeing.Reader{Texts: s.Texts(), Account: a}
}
