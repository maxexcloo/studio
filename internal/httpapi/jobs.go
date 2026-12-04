package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/auth"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func (a API) models(w http.ResponseWriter, r *http.Request, session auth.Session) {
	models, err := a.Radiance.Models(r.Context())
	if err != nil {
		problem(w, http.StatusBadGateway, "Could not load models from Radiance")
		return
	}
	if session.Account.Access.AllModels && session.Account.Access.Features["uncensoredModels"] {
		send(w, http.StatusOK, models)
		return
	}
	var envelope map[string]json.RawMessage
	var candidates []json.RawMessage
	if json.Unmarshal(models, &envelope) != nil || envelope == nil || json.Unmarshal(envelope["data"], &candidates) != nil {
		problem(w, http.StatusBadGateway, "Radiance returned an invalid model catalogue")
		return
	}
	restricted := map[string]bool{}
	if !session.Account.Access.Features["uncensoredModels"] {
		restricted, err = a.DB.RestrictedModels(r.Context())
		if err != nil {
			internal(w, err)
			return
		}
	}
	selected := []json.RawMessage{}
	for _, candidate := range candidates {
		var model struct{ ID string }
		if json.Unmarshal(candidate, &model) == nil && session.Account.AllowsModel(model.ID) && !restricted[model.ID] {
			selected = append(selected, candidate)
		}
	}
	envelope["data"], _ = json.Marshal(selected)
	send(w, http.StatusOK, envelope)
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
	if !session.Account.AllowsModel(input.Model) {
		problem(w, http.StatusForbidden, "Your group does not grant access to this model")
		return
	}
	if !session.Account.Access.Features["uncensoredModels"] {
		restricted, err := a.DB.RestrictedModel(r.Context(), input.Model)
		if err != nil {
			internal(w, err)
			return
		}
		if restricted {
			problem(w, http.StatusForbidden, "Your account does not have access to uncensored models")
			return
		}
	}
	if !session.Account.Access.Features["loras"] {
		var params map[string]json.RawMessage
		_ = json.Unmarshal(input.Request, &params)
		var prompt string
		_ = json.Unmarshal(params["prompt"], &prompt)
		if hasAdapter(params["lora"]) || hasAdapter(params["loras"]) || strings.Contains(strings.ToLower(prompt), "<lora:") {
			problem(w, http.StatusForbidden, "Your account does not have access to LoRAs")
			return
		}
	}
	job, err = a.Queue.Create(r.Context(), store.Job{
		AccountID: session.Account.ID, Kind: input.Kind, Model: input.Model, Request: input.Request, ParentID: input.ParentID,
	})
	if errors.Is(err, queue.ErrUnknownKind) {
		problem(w, http.StatusBadRequest, "Unknown job kind")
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
	jobs, err := a.DB.ListJobs(r.Context(), session.Account.ID, before, limit+1)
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

func hasAdapter(raw json.RawMessage) bool {
	switch string(raw) {
	case "", "null", `""`, "[]", "{}":
		return false
	default:
		return true
	}
}
