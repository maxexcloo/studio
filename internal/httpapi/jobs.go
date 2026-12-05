package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) models(w http.ResponseWriter, r *http.Request, session auth.Session) {
	models, err := a.Radiance.Catalogue(r.Context(), a.DB, session.Account)
	if err != nil {
		problem(w, http.StatusBadGateway, "Could not load models from Radiance")
		return
	}
	type entry struct {
		ID           string             `json:"id"`
		Card         json.RawMessage    `json:"card"`
		Capabilities queue.Capabilities `json:"capabilities"`
	}
	entries := make([]entry, 0, len(models))
	for _, model := range models {
		entries = append(entries, entry{model.ID, model.Card, queue.ModelCapabilities(model)})
	}
	send(w, http.StatusOK, map[string]any{"object": "list", "data": entries})
}

func (a API) createJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	var job store.Job
	r.Body = http.MaxBytesReader(w, r.Body, 32<<20)
	decoder := json.NewDecoder(r.Body)
	var input struct {
		Kind     string          `json:"kind"`
		Model    string          `json:"model"`
		Request  json.RawMessage `json:"request"`
		ParentID *int64          `json:"parentId"`
	}
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&input)
	if err == nil {
		err = decoder.Decode(new(any))
	}
	if !errors.Is(err, io.EOF) || strings.TrimSpace(input.Model) == "" || len(input.Request) == 0 || input.Request[0] != '{' {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			problem(w, http.StatusRequestEntityTooLarge, "Job request exceeds 32 MiB")
			return
		}
		problem(w, http.StatusBadRequest, "Provide a job kind, model and request object")
		return
	}
	job, err = a.Queue.Admit(r.Context(), session.Account, store.Job{
		Kind: input.Kind, Model: input.Model, Request: input.Request, ParentID: input.ParentID,
	})
	if errors.Is(err, queue.ErrDailyLimit) {
		problem(w, http.StatusTooManyRequests, err.Error())
		return
	}
	if errors.Is(err, store.ErrForbidden) || errors.Is(err, store.ErrModelAccess) || errors.Is(err, queue.ErrAdapterAccess) {
		problem(w, http.StatusForbidden, err.Error())
		return
	}
	if errors.Is(err, queue.ErrUnknownKind) || errors.Is(err, queue.ErrInvalidJob) || errors.Is(err, queue.ErrReference) {
		problem(w, http.StatusBadRequest, err.Error())
		return
	}
	if lookup(w, err) {
		send(w, http.StatusAccepted, job)
	}
}

func (a API) listJobs(w http.ResponseWriter, r *http.Request, session auth.Session) {
	before, limit, ok := pagination(w, r)
	if !ok {
		return
	}
	var statuses []string
	if raw := r.URL.Query().Get("status"); raw != "" {
		statuses = strings.Split(raw, ",")
		for _, status := range statuses {
			if !slices.Contains([]string{"queued", "running", "cancelling", "done", "failed", "cancelled"}, status) {
				problem(w, http.StatusBadRequest, "Unknown job status")
				return
			}
		}
	}
	jobs, err := a.DB.ListJobs(r.Context(), session.Account.ID, before, limit+1, statuses...)
	if lookup(w, err) {
		page(w, jobs, limit, func(job store.Job) int64 { return job.ID })
	}
}

func (a API) job(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	job, err := a.DB.Job(r.Context(), session.Account.ID, n)
	if lookup(w, err) {
		send(w, http.StatusOK, job)
	}
}

func (a API) cancelJob(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	job, err := a.Queue.Cancel(r.Context(), session.Account.ID, n)
	if errors.Is(err, queue.ErrFinishing) {
		problem(w, http.StatusConflict, "Job results are being saved")
		return
	}
	if lookup(w, err) {
		send(w, http.StatusAccepted, job)
	}
}

func (a API) preview(w http.ResponseWriter, r *http.Request, session auth.Session) {
	n, ok := id(w, r)
	if !ok {
		return
	}
	index, err := strconv.Atoi(r.PathValue("index"))
	if err != nil || index < 0 {
		problem(w, http.StatusNotFound, "Preview not found")
		return
	}
	preview, ok := a.Queue.Preview(session.Account.ID, n, index)
	if !ok {
		problem(w, http.StatusNotFound, "Preview not found")
		return
	}
	w.Header().Set("Content-Type", preview.MIME)
	w.Header().Set("Content-Length", strconv.Itoa(len(preview.Data)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(preview.Data)
	}
}
