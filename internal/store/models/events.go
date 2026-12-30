package models

import "github.com/maxexcloo/studio/internal/events"

// ModelLoading is a model Radiance is loading for a request.
type ModelLoading struct {
	Model string `json:"model"`
}

// ModelWaiting is how far Radiance has got with a model that text being written for the account waits
// on, such as "Loading Qwen · 40% Read"; empty once it waits no more.
type ModelWaiting struct {
	Model   string `json:"model"`
	Waiting string `json:"waiting"`
}

// Last reports whether the text waits no more.
func (w ModelWaiting) Last() bool { return w.Waiting == "" }

var (
	ModelLoads = events.Of[ModelLoading]("model.loading")
	ModelWaits = events.Of[ModelWaiting]("model.waiting")
)
