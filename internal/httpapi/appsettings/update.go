package appsettings

import (
	"context"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/updater"
)

var updateChanged = events.Of[updater.Status]("update.changed")

// PublishUpdate sends an updater status change to every administrator's event stream.
func (a API) PublishUpdate(ctx context.Context, status updater.Status) {
	if a.DB == nil || a.Events == nil {
		return
	}
	ids, err := a.DB.Accounts.Administrators(ctx)
	if err != nil {
		return
	}
	for _, id := range ids {
		updateChanged.Publish(a.Events.Publish, id, status)
	}
}

// standalone refuses an account that isn't an administrator, and an update where Studio can't make one.
func (a API) standalone(account accounts.Account) error {
	if err := core.Administrators(account); err != nil {
		return err
	}
	if a.Updater == nil {
		return plugin.Refuse(http.StatusNotFound, "Updates are only available for standalone binaries")
	}
	return nil
}

func updateError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, updater.ErrBusy), errors.Is(err, updater.ErrDevBuild), errors.Is(err, updater.ErrUpToDate):
		return plugin.Refuse(http.StatusConflict, err.Error())
	}
	return plugin.Refuse(http.StatusBadGateway, err.Error())
}

func (a API) UpdateStatus(_ context.Context, account accounts.Account, _ plugin.None) (updater.Status, error) {
	if err := a.standalone(account); err != nil {
		return updater.Status{}, err
	}
	return a.Updater.Status(), nil
}

func (a API) CheckUpdate(ctx context.Context, account accounts.Account, _ plugin.None) (updater.Status, error) {
	if err := a.standalone(account); err != nil {
		return updater.Status{}, err
	}
	status, err := a.Updater.Check(ctx)
	return status, updateError(err)
}

func (a API) ApplyUpdate(ctx context.Context, account accounts.Account, _ plugin.None) (updater.Status, error) {
	if err := a.standalone(account); err != nil {
		return updater.Status{}, err
	}
	if a.Settings != nil {
		if err := a.starts(ctx); err != nil {
			return updater.Status{}, err
		}
	}
	status, err := a.Updater.StartApply(context.WithoutCancel(ctx))
	return status, updateError(err)
}
