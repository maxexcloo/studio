// Package storyboard keeps shot lists: a storyboard's shots in playing order, each with its prompt,
// length, camera and characters, written by Chat's text model or by hand, and the still that stands
// for it once made and approved, then a clip from each still and the video they join into.
package storyboard

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"net/http"
	"sync"

	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/jobs"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Plugin struct{}

func (Plugin) Description() string {
	return "Plans a video shot by shot, then makes it from stills you approve."
}

// On plans videos from the start; it makes nothing until asked.
func (Plugin) On() bool { return true }

// References are where a storyboard names the models that make its stills and clips.
func (Plugin) References() []plugin.Reference {
	return []plugin.Reference{
		{Kind: "model", Table: "storyboards", Column: "image_model"},
		{Kind: "model", Table: "storyboards", Column: "video_model"},
	}
}

type service struct {
	plugin.Services
	mu sync.Mutex
	// writing holds the storyboards whose shots are being written.
	writing map[int64]bool
	woken   chan struct{}
}

func (Plugin) Configure(deps plugin.Services, settings map[string]any) (plugin.Contribution, error) {
	if len(settings) != 0 {
		return plugin.Contribution{}, errors.New("Storyboard has no plugin settings")
	}
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return plugin.Contribution{}, err
	}
	s := &service{Services: deps, writing: map[int64]bool{}, woken: make(chan struct{}, 1)}
	return plugin.Contribution{
		Migrations: files,
		Routes: []plugin.Route{
			{Method: "GET", Path: "/storyboards", Handler: plugin.Handle(s.list)},
			{Method: "POST", Path: "/storyboards", Handler: plugin.HandleStatus(http.StatusCreated, s.create)},
			{Method: "GET", Path: "/storyboards/{id}", Handler: plugin.Handle(s.detail)},
			{Method: "PATCH", Path: "/storyboards/{id}", Handler: plugin.Handle(s.edit)},
			{Method: "DELETE", Path: "/storyboards/{id}", Handler: plugin.Handle(s.remove)},
			{Method: "POST", Path: "/storyboards/{id}/write", Handler: plugin.Handle(s.write)},
			{Method: "PUT", Path: "/storyboards/{id}/order", Handler: plugin.Handle(s.order)},
			{Method: "POST", Path: "/storyboards/{id}/stills", Handler: plugin.Handle(s.makeStills)},
			{Method: "PUT", Path: "/storyboards/{id}/approval", Handler: plugin.Handle(s.approve)},
			{Method: "POST", Path: "/storyboards/{id}/video", Handler: plugin.Handle(s.makeVideo)},
			{Method: "POST", Path: "/storyboards/{id}/shots", Handler: plugin.HandleStatus(http.StatusCreated, s.addShots)},
			{Method: "PATCH", Path: "/storyboards/{id}/shots/{shot}", Handler: plugin.Handle(s.editShot)},
			{Method: "DELETE", Path: "/storyboards/{id}/shots/{shot}", Handler: plugin.Handle(s.removeShot)},
		},
		Tools:   s.tools(),
		Observe: map[string]func(int64, any){jobs.JobDone.Name(): s.jobDone},
		Tasks:   []func(context.Context){s.joiner},
	}, nil
}

type change struct {
	ID int64 `json:"id"`
}

var storyboardChanged = events.Of[change]("storyboard.changed")

func (s *service) changed(account, id int64) {
	storyboardChanged.Publish(s.Publish, account, change{ID: id})
}
