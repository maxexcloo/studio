package monitoring

import (
	"context"

	gallerydomain "github.com/maxexcloo/studio/internal/gallery"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/httpapi/gallery"
	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// descriptions reports the administrator's pass over gallery captions and vectors.
func (a API) descriptions(ctx context.Context, account accounts.Account, _ plugin.None) (gallerydomain.Status, error) {
	return a.describing(ctx, account, a.Gallery.Status)
}

// describe starts that pass.
func (a API) describe(ctx context.Context, account accounts.Account, _ plugin.None) (gallerydomain.Status, error) {
	return a.describing(ctx, account, a.Gallery.CatchUp)
}

func (a API) describing(ctx context.Context, account accounts.Account, read func(context.Context) (gallerydomain.Status, error)) (gallerydomain.Status, error) {
	if err := core.Administrators(account); err != nil {
		return gallerydomain.Status{}, err
	}
	if !a.Gallery.Configured() {
		return gallerydomain.Status{}, plugin.ConflictError("Gallery descriptions need a vision or embedding model")
	}
	status, err := read(ctx)
	return status, gallery.Error(err)
}

// assistantStatus is whether anyone is here and the model Studio's background work uses now.
func (a API) assistantStatus(ctx context.Context, account accounts.Account, _ plugin.None) (choosing.AssistantStatus, error) {
	if err := core.Administrators(account); err != nil || a.Assistant == nil {
		return choosing.AssistantStatus{}, err
	}
	return a.Assistant.Status(choosing.WithAccount(ctx, account)), nil
}
