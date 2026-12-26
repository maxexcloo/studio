package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/updater"
)

// PublishUpdate sends an updater status change to every administrator's event stream.
func (a API) PublishUpdate(ctx context.Context, status updater.Status) {
	if a.DB == nil || a.Events == nil {
		return
	}
	ids, err := a.DB.Administrators(ctx)
	if err != nil {
		return
	}
	for _, id := range ids {
		a.Events.Publish(id, "update.changed", status)
	}
}

func (a API) updateStatus(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, http.StatusForbidden, "Administrator access required")
		return
	}
	if a.Updater == nil {
		plugin.Problem(w, http.StatusNotFound, "Updates are only available for standalone binaries")
		return
	}
	plugin.JSON(w, http.StatusOK, a.Updater.Status())
}

func (a API) checkUpdate(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, http.StatusForbidden, "Administrator access required")
		return
	}
	if a.Updater == nil {
		plugin.Problem(w, http.StatusNotFound, "Updates are only available for standalone binaries")
		return
	}
	status, err := a.Updater.Check(r.Context())
	if errors.Is(err, updater.ErrBusy) {
		plugin.Problem(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		plugin.Problem(w, http.StatusBadGateway, err.Error())
		return
	}
	plugin.JSON(w, http.StatusOK, status)
}

func (a API) applyUpdate(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, http.StatusForbidden, "Administrator access required")
		return
	}
	if a.Updater == nil {
		plugin.Problem(w, http.StatusNotFound, "Updates are only available for standalone binaries")
		return
	}
	status, err := a.Updater.StartApply(context.WithoutCancel(r.Context()))
	if errors.Is(err, updater.ErrBusy) || errors.Is(err, updater.ErrDevBuild) || errors.Is(err, updater.ErrUpToDate) {
		plugin.Problem(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		plugin.Problem(w, http.StatusBadGateway, err.Error())
		return
	}
	plugin.JSON(w, http.StatusAccepted, status)
}
