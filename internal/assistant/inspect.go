package assistant

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/radiance"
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
	if in.MediaID < 1 || len([]rune(fault)) > MaxFault || in.Role != "" && (!known || fault != "") || len([]rune(in.Appearance)) > maxAppearance {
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
		image, err = s.Media.PictureJPEG(ctx, item, placeEdge)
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
	reply, err := s.look(asking.WithJSONObject(ctx), a, "character-check", prompts.CheckCharacter(card, appearance), image)
	if errors.Is(err, ErrNoVision) {
		return Inspection{Status: "unavailable", Reason: "No model can read images right now"}
	}
	var seen gallery.Seen
	if err == nil {
		seen, err = gallery.ReadLook(card, reply)
	}
	switch {
	case err != nil:
		slog.Warn("Inspect Image got no inspection of a character's picture", "role", card.Role, "error", err)
		return Inspection{Status: "unavailable", Reason: "Studio could not inspect this image right now"}
	case seen.Whole:
		return Inspection{Status: "clear", Reason: "No clear problem found"}
	}
	return Inspection{Status: "issue", Issue: seen.Fault}
}

// look asks about an image, as the job named, in the way chat's image reads do: a cloud model that reads images (AskVision),
// else a Radiance one (LocalVision); ErrNoVision without either.
func (s *Service) look(ctx context.Context, a accounts.Account, job, instruction, image string) (string, error) {
	ctx, done := asking.WithCall(asking.WithJob(choosing.WithAccount(ctx, a), job))
	defer done()
	reply, ok, err := s.lookCloud(ctx, instruction, image)
	if err != nil || ok {
		return reply, err
	}
	return s.lookLocal(ctx, a, instruction, image)
}

// lookCloud is look's cloud half; ok is false where no cloud model can answer now.
func (s *Service) lookCloud(ctx context.Context, instruction, image string) (reply string, ok bool, err error) {
	return s.Assistant.AskVision(ctx, []radiance.ChatMessage{{Role: "user", Content: instruction, Images: []string{image}}})
}

// lookLocal is look's Radiance half.
func (s *Service) lookLocal(ctx context.Context, a accounts.Account, instruction, image string) (string, error) {
	models, err := s.Radiance.Catalogue(ctx, s.Store.Models, a)
	if err != nil {
		return "", err
	}
	return s.readLocal(ctx, models, instruction, []string{image})
}

// readLocal asks about images as the assistant's Radiance vision model, and as the preset that chose it
// sets it up where one did; ErrNoVision without one.
func (s *Service) readLocal(ctx context.Context, models []radiance.Model, instruction string, images []string) (string, error) {
	model, found := s.Assistant.LocalVision(ctx, models, true)
	if !found {
		return "", ErrNoVision
	}
	return s.Assistant.AsPreset(ctx, model, []radiance.ChatMessage{{Role: "user", Content: instruction, Images: images}}, func(ctx context.Context) (string, error) {
		return asking.See(ctx, s.Radiance, model, instruction, images)
	})
}

// inspectImage looks for a clear defect, or a miss of the prompt, in an image.
func (s *Service) inspectImage(ctx context.Context, a accounts.Account, prompt, image string) Inspection {
	input := []rune(prompt)
	summary, _ := json.Marshal(string(input[:min(4096, len(input))]))
	reply, err := s.look(ctx, a, "inspect", prompts.Lines("Look for a significant visual defect or mismatch with the generation prompt, and name it in one short line in Australian English; an empty string when there is no clear problem.",
		prompts.Data("the quoted prompt"), prompts.JSON(`{"issue": "<the problem, or empty>"}`), "Original generation prompt: "+string(summary)), image)
	if errors.Is(err, ErrNoVision) {
		return Inspection{Status: "unavailable", Reason: "No model can read images right now"}
	}
	var outcome struct {
		Issue *string `json:"issue"`
	}
	if err == nil {
		err = asking.ReplyJSON(reply, &outcome)
	}
	if err != nil || outcome.Issue == nil {
		slog.Warn("Inspect Image got no inspection", "error", err)
		return Inspection{Status: "unavailable", Reason: "Studio could not inspect this image right now"}
	}
	issue := []rune(strings.TrimSpace(*outcome.Issue))
	if len(issue) == 0 {
		return Inspection{Status: "clear", Reason: "No clear problem found"}
	}
	return Inspection{Status: "issue", Issue: string(issue[:min(200, len(issue))])}
}
