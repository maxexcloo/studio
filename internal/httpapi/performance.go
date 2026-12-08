package httpapi

import (
	"net/http"
	"sync"
	"time"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// PerformanceSample is what an administrator's device measured while the performance probe was on:
// frame gaps while scrolling, long tasks where the browser reports them, and taps to the next frame.
type PerformanceSample struct {
	Path       string  `json:"path"`
	Screen     string  `json:"screen"`
	Standalone bool    `json:"standalone"`
	ScrollMs   float64 `json:"scrollMs"`
	Frames     int     `json:"frames"`
	FrameP50   float64 `json:"frameP50"`
	FrameP95   float64 `json:"frameP95"`
	FrameMax   float64 `json:"frameMax"`
	Dropped    int     `json:"dropped"`
	LongTasks  int     `json:"longTasks"`
	LongTaskMs float64 `json:"longTaskMs"`
	Taps       int     `json:"taps"`
	TapP50     float64 `json:"tapP50"`
	TapMax     float64 `json:"tapMax"`
}

type performanceReport struct {
	PerformanceSample
	Account string `json:"account"`
	At      int64  `json:"at"`
	Browser string `json:"browser"`
	Version string `json:"version"`
}

// The latest reports, newest last, kept in memory only.
var performance struct {
	sync.Mutex
	reports []performanceReport
}

const performanceKept = 200

func (a API) performanceReports(w http.ResponseWriter, r *http.Request, session auth.Session) {
	if session.Account.Role != store.Administrator {
		plugin.Problem(w, http.StatusForbidden, "Only administrators measure performance")
		return
	}
	performance.Lock()
	defer performance.Unlock()
	if r.Method == http.MethodGet {
		plugin.JSON(w, http.StatusOK, performance.reports)
		return
	}
	var sample PerformanceSample
	if !plugin.Decode(w, r, &sample) {
		return
	}
	report := performanceReport{sample, session.Account.Name, time.Now().UnixMilli(), r.UserAgent(), a.Version}
	performance.reports = append(performance.reports, report)
	if extra := len(performance.reports) - performanceKept; extra > 0 {
		performance.reports = performance.reports[extra:]
	}
	w.WriteHeader(http.StatusNoContent)
}
