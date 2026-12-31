package activity

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

type jobQuery struct {
	core.PageQuery
	Group  string   `json:"-" query:"group"`
	IDs    []string `json:"-" query:"id"`
	Status string   `json:"-" query:"status"`
}

func (a API) listJobs(ctx context.Context, account accounts.Account, in jobQuery) (core.Page[jobs.Job], error) {
	var none core.Page[jobs.Job]
	if len(in.IDs) > 0 {
		if len(in.IDs) > 200 {
			return none, plugin.ToolError{Message: "Too many job IDs"}
		}
		ids := make([]int64, 0, len(in.IDs))
		for _, raw := range in.IDs {
			id, err := core.Positive(raw)
			if err != nil {
				return none, plugin.ToolError{Message: "Invalid job ID"}
			}
			ids = append(ids, id)
		}
		listed, err := a.DB.Jobs.JobsByID(ctx, account.ID, ids)
		a.Queue.Annotate(ctx, listed)
		return core.Page[jobs.Job]{Items: listed}, core.ItemError(err)
	}
	before, limit, err := in.Before()
	if err != nil {
		return none, err
	}
	var statuses []string
	if in.Status != "" {
		statuses = strings.Split(in.Status, ",")
		for _, status := range statuses {
			if !slices.Contains(jobs.JobStatuses, status) {
				return none, plugin.ToolError{Message: "Unknown job status"}
			}
		}
	}
	var group int64
	if in.Group != "" {
		if group, err = core.Positive(in.Group); err != nil {
			return none, plugin.ToolError{Message: "Invalid job group"}
		}
	}
	listed, err := a.DB.Jobs.ListJobs(ctx, account.ID, group, before, limit+1, statuses...)
	if err != nil {
		return none, core.ItemError(err)
	}
	a.Queue.Annotate(ctx, listed)
	return core.PageOf(listed, limit, func(job jobs.Job) int64 { return job.ID }), nil
}

type jobID struct {
	ID int64 `json:"-" path:"id" label:"job"`
}

func (a API) job(ctx context.Context, account accounts.Account, in jobID) (jobs.Job, error) {
	job, err := a.DB.Jobs.Job(ctx, account.ID, in.ID)
	// An administrator may read anyone's job while Unfinished Items lists it.
	if errors.Is(err, sql.ErrNoRows) && account.Role == accounts.Administrator {
		job, err = a.DB.Jobs.AnyJob(ctx, account.ID, in.ID)
	}
	if err != nil {
		return jobs.Job{}, core.ItemError(err)
	}
	annotated := []jobs.Job{job}
	a.Queue.Annotate(ctx, annotated)
	return annotated[0], nil
}

type jobHistory struct {
	Steps provenance.PromptHistory `json:"steps"`
}

// jobHistory is the steps a job's prompt has taken, for one whose results don't show them: a failed
// one in Activity, and a chat's run.
func (a API) jobHistory(ctx context.Context, account accounts.Account, in jobID) (jobHistory, error) {
	steps, err := a.DB.Jobs.JobPromptHistory(ctx, account.ID, in.ID)
	out := jobHistory{Steps: prompthistory.Shown(ctx, a.DB.Models, steps)}
	if out.Steps == nil {
		out.Steps = provenance.PromptHistory{}
	}
	return out, core.ItemError(err)
}

type jobSettings struct {
	Settings provenance.Settings `json:"settings"`
	Mask     string              `json:"mask,omitempty"`
	// Characters are the saved characters the job shows.
	Characters []int64 `json:"characters"`
}

// jobSettings answers what a job asked for, by Studio's names and with its mask, for Edit in
// Composer to restore.
func (a API) jobSettings(ctx context.Context, account accounts.Account, in jobID) (jobSettings, error) {
	job, err := a.DB.Jobs.JobRequest(ctx, account.ID, in.ID)
	if err != nil {
		return jobSettings{}, core.ItemError(err)
	}
	var request struct {
		Mask string `json:"mask"`
	}
	_ = json.Unmarshal(job.Request, &request)
	return jobSettings{provenance.SettingsOf(job.Request, job.References, job.LoRATriggers), request.Mask, job.Characters}, nil
}

func (a API) cancelJob(ctx context.Context, account accounts.Account, in jobID) (jobs.Job, error) {
	job, err := a.Queue.Cancel(ctx, account.ID, in.ID)
	if errors.Is(err, failures.ErrFinishing) {
		err = plugin.ConflictError("Job results are being saved")
	}
	return job, core.ItemError(err)
}

func (a API) preview(w http.ResponseWriter, r *http.Request, account accounts.Account) {
	n, ok := plugin.PathID(w, r, "id", "job")
	if !ok {
		return
	}
	index, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || index < 0 {
		plugin.Problem(w, http.StatusNotFound, "Preview not found")
		return
	}
	preview, ok := a.Queue.Preview(account.ID, n, index)
	if !ok {
		plugin.Problem(w, http.StatusNotFound, "Preview not found")
		return
	}
	w.Header().Set("Content-Type", preview.MIME)
	w.Header().Set("Content-Length", strconv.Itoa(len(preview.Data)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(preview.Data)
	}
}
