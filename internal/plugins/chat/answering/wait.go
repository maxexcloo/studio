package answering

import (
	"context"

	"github.com/maxexcloo/studio/internal/modelnames"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
)

func (s *Service) displayModelName(ctx context.Context, id string) string {
	if modelnames.IsCloud(id) {
		return modelnames.FromCloudID(id)
	}
	return s.Texts().Name(ctx, id)
}

// PausedLine is a reply cut short because its model made way for another, until that model is back.
const PausedLine = "Paused for another model"

// RetryLine says a reply that failed with err is tried again.
func (s *Service) RetryLine(ctx context.Context, c wire.Conversation, err error) string {
	if radiance.MadeWay(err) {
		return PausedLine
	}
	return "Retrying " + s.displayModelName(ctx, c.Model) + "…"
}
