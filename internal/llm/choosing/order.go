package choosing

import (
	"context"
	"errors"
	"log/slog"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Request is writing that names no model, or only one it would like, for InOrder.
type Request struct {
	// Seeing are the messages with their pictures, nil where there are none, and Blind the same without.
	Seeing, Blind []radiance.ChatMessage
	// Preferred is the Radiance model to write where it comes to one of those, which may be empty.
	Preferred string
	// CloudFirst asks the cloud's text model, without the pictures, before any of Radiance's, for a menu someone
	// has open: Radiance's model that reads pictures may have to load, and holds up what is generating.
	CloudFirst bool
	// CloudOnly keeps to the cloud, for work nobody has asked for yet.
	CloudOnly bool
}

// InOrder has a text model write a request's answer, read and checked as asking.Write does, in the one
// order such work follows: the cloud's model that reads pictures, then Radiance's, then without the
// pictures the cloud's text model, then Radiance's. The next is asked where one is out, there is none or its
// replies are unusable, and where Radiance's model that reads pictures fails. A refusal is final. by is who answered.
func InOrder[T any](ctx context.Context, w Writers, a accounts.Account, r Request, check func(*T) string) (answer T, by string, err error) {
	ctx, done := asking.WithCall(WithAccount(ctx, a))
	defer done()
	if r.Seeing != nil {
		answer, by, err := asking.Write(ctx, r.Seeing, w.AskCloudVision, check)
		if !givesWay(ctx, err) {
			return answer, by, err
		}
		if !r.CloudFirst && !r.CloudOnly {
			if model := w.seer(ctx, a); model != "" {
				answer, by, err = WriteAs(ctx, w, a, model, r.Seeing, check)
				if err == nil || ctx.Err() != nil || errors.Is(err, radiance.ErrRefused) {
					return answer, by, err
				}
				slog.Warn("A model that reads images failed; a text writer takes over", "job", asking.Job(ctx), "model", model, "error", err)
			}
		}
	}
	answer, by, err = asking.Write(ctx, r.Blind, w.AskCloud, check)
	if !givesWay(ctx, err) || r.CloudOnly {
		return answer, by, err
	}
	model, none := w.LocalModel(ctx, a, r.Preferred)
	switch {
	case none != nil && errors.Is(err, asking.ErrUnusable):
		// What the cloud wrote says more than that no other model was free.
		return answer, by, err
	case none != nil:
		return answer, by, none
	}
	messages := r.Blind
	if r.CloudFirst && r.Seeing != nil && w.card(ctx, a, model).Capabilities.ImageInput {
		messages = r.Seeing
	}
	return WriteAs(ctx, w, a, model, messages, check)
}

// givesWay reports whether the next writer is asked after a cloud model's err. A refusal, which is an
// unusable reply too, is final.
func givesWay(ctx context.Context, err error) bool {
	return ctx.Err() == nil && !errors.Is(err, radiance.ErrRefused) && (errors.Is(err, ErrCloudOut) || errors.Is(err, asking.ErrUnusable))
}

// seer is the Radiance model that reads pictures for the account, or the preset that chose it by its ID, and
// empty without one. Work in the background loads none while someone is here.
func (w Writers) seer(ctx context.Context, a accounts.Account) string {
	models, err := w.Radiance.Catalogue(ctx, w.Models, a)
	if err != nil {
		slog.Warn("Studio could not list Radiance's models that read images", "error", err)
		return ""
	}
	model, ok := w.Assistant.LocalVision(ctx, models, !radiance.InBackground(ctx))
	if !ok {
		return ""
	}
	return w.Assistant.Named(ctx, model)
}
