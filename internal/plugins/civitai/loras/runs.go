package loras

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/events"
	"github.com/maxexcloo/studio/internal/library/loras"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

const (
	maxRuns     = 50
	maxRunLoras = 10
	// runPoll is how often waiting runs look at their downloads.
	runPoll = 3 * time.Second
)

var runsChanged = events.Of[struct{}]("civitai.runs.changed")

// runLora is a Civitai LoRA version a run takes.
type runLora struct {
	Version  int64    `json:"version"`
	Strength float64  `json:"strength"`
	Triggers []string `json:"triggers,omitempty"`
}

// runForm is a run on a Radiance model with LoRAs from Civitai that may still need installing.
type runForm struct {
	// Media is the Civitai image or video it recreates, 0 for none.
	Media   int64         `json:"media,omitempty"`
	Kind    string        `json:"kind"`
	Model   string        `json:"model"`
	Request jobs.JobInput `json:"request"`
	Loras   []runLora     `json:"loras"`
}

// waitingRun is a run that waits for its LoRAs.
type waitingRun struct {
	ID        int64    `json:"id"`
	Media     int64    `json:"media,omitempty"`
	Kind      string   `json:"kind"`
	Model     string   `json:"model"`
	Loras     []string `json:"loras"`
	Error     string   `json:"error,omitempty"`
	CreatedAt int64    `json:"createdAt"`
}

type runList struct {
	Items []waitingRun `json:"items"`
}

type runRef struct {
	ID int64 `json:"-" path:"id"`
}

func (s *Service) Runs(ctx context.Context, a accounts.Account, _ plugin.None) (runList, error) {
	var list runList
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,media_id,kind,model,loras,error,created_at FROM civitai_runs
			WHERE account_id=? ORDER BY id DESC`, a.ID)
		if err != nil {
			return err
		}
		list.Items, err = database.Collect(rows, func(rows *sql.Rows) (waitingRun, error) {
			var r waitingRun
			var raw []byte
			if err := rows.Scan(&r.ID, &r.Media, &r.Kind, &r.Model, &raw, &r.Error, &r.CreatedAt); err != nil {
				return r, err
			}
			var loras []provenance.LoRA
			err := json.Unmarshal(raw, &loras)
			for _, lora := range loras {
				r.Loras = append(r.Loras, lora.Name)
			}
			return r, err
		})
		return err
	})
	return list, err
}

// RunWhenReady installs the LoRAs a run lacks and queues it once they have all landed, whether or
// not anyone still has Studio open. The run is checked without them first, so nothing downloads for
// one its model would refuse.
func (s *Service) RunWhenReady(ctx context.Context, a accounts.Account, in runForm) (runList, error) {
	if err := s.MayManageFiles(a); err != nil {
		return runList{}, err
	}
	if len(in.Loras) == 0 || len(in.Loras) > maxRunLoras {
		return runList{}, plugin.ToolError{Message: "Choose 1 to " + strconv.Itoa(maxRunLoras) + " LoRAs"}
	}
	if in.Kind != "image" && in.Kind != "video" {
		return runList{}, plugin.ToolError{Message: "Choose an image or a video"}
	}
	if err := s.Queue.Check(ctx, a, runJob(in.Kind, in.Model, in.Request)); err != nil {
		return runList{}, err
	}
	var held int
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT count(*) FROM civitai_runs WHERE account_id=?", a.ID).Scan(&held)
	}); err != nil {
		return runList{}, err
	}
	if held >= maxRuns {
		return runList{}, plugin.InputError("Too many runs are waiting for their LoRAs")
	}
	loras := make([]provenance.LoRA, 0, len(in.Loras))
	for _, lora := range in.Loras {
		name, err := s.fetchLora(ctx, a, lora.Version)
		if err != nil {
			return runList{}, err
		}
		loras = append(loras, provenance.LoRA{Name: name, Strength: lora.Strength, Triggers: lora.Triggers})
	}
	request, err := json.Marshal(in.Request)
	if err != nil {
		return runList{}, err
	}
	waiting, err := json.Marshal(loras)
	if err != nil {
		return runList{}, err
	}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		// Asking again for the same item takes the place of one that failed.
		if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_runs WHERE account_id=? AND media_id=? AND media_id>0 AND error<>''", a.ID, in.Media); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO civitai_runs(account_id,media_id,kind,model,request,loras,created_at)
			VALUES (?,?,?,?,?,?,?)`, a.ID, in.Media, in.Kind, in.Model, request, waiting, time.Now().UnixMilli())
		return err
	}); err != nil {
		return runList{}, err
	}
	runsChanged.Publish(s.Publish, a.ID, struct{}{})
	select {
	case s.runAdded <- struct{}{}:
	default:
	}
	return s.Runs(ctx, a, plugin.None{})
}

// fetchLora is the name Radiance knows a Civitai LoRA version by: the one installed, the one its
// download under way will have, else that of an install it starts.
func (s *Service) fetchLora(ctx context.Context, a accounts.Account, version int64) (string, error) {
	listing, err := s.Agent.List(ctx)
	if err != nil {
		return "", plugin.DownloadError(err)
	}
	have, err := loras.ImportedVersions(ctx, s.Store, []int64{version}, true)
	if err != nil {
		return "", err
	}
	if name := have[version]; name != "" && landed(listing, name) {
		return name, nil
	}
	// One whose record is missing or not saved yet still says beside it which version it is.
	for _, f := range listing.Files {
		var landed struct {
			Civitai struct {
				ID int64 `json:"id"`
			} `json:"civitai"`
		}
		if f.Directory == "loras" && json.Unmarshal(f.Metadata, &landed) == nil && landed.Civitai.ID == version {
			return loraName(f.Name), nil
		}
	}
	for _, d := range listing.Downloads {
		if _, id, ok := strings.Cut(d.URL, "/api/download/models/"); ok && d.Active() {
			if id, _, _ = strings.Cut(id, "?"); id == strconv.FormatInt(version, 10) {
				return loraName(d.Name), nil
			}
		}
	}
	d, err := s.Install(ctx, a, installation{Version: version})
	return loraName(d.Name), err
}

func loraName(file string) string { return strings.TrimSuffix(file, ".safetensors") }

// landed reports whether a LoRA's file is in place.
func landed(listing agent.Listing, name string) bool {
	return slices.ContainsFunc(listing.Files, func(f agent.File) bool {
		return f.Directory == "loras" && loraName(f.Name) == name
	})
}

func (s *Service) CancelRun(ctx context.Context, a accounts.Account, in runRef) (runList, error) {
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, "DELETE FROM civitai_runs WHERE account_id=? AND id=?", a.ID, in.ID)
		return err
	}); err != nil {
		return runList{}, err
	}
	runsChanged.Publish(s.Publish, a.ID, struct{}{})
	return s.Runs(ctx, a, plugin.None{})
}

// QueueRuns queues waiting runs as their LoRAs land, looking only while there are some.
func (s *Service) QueueRuns(ctx context.Context) {
	if s.Agent == nil {
		return
	}
	for {
		left, err := s.settleRuns(ctx)
		if err != nil && ctx.Err() == nil {
			slog.Warn("Studio could not look at the runs waiting for LoRAs", "error", err)
		}
		var again <-chan time.Time
		if left || err != nil {
			again = time.After(runPoll)
		}
		select {
		case <-ctx.Done():
			return
		case <-s.runAdded:
		case <-again:
		}
	}
}

type heldRun struct {
	id, account int64
	kind, model string
	request     jobs.JobInput
	loras       []provenance.LoRA
}

// settleRuns queues each run whose LoRAs have all landed and fails each that lost one, reporting
// whether any still waits.
func (s *Service) settleRuns(ctx context.Context) (bool, error) {
	var held []heldRun
	if err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id,account_id,kind,model,request,loras FROM civitai_runs WHERE error='' ORDER BY id")
		if err != nil {
			return err
		}
		held, err = database.Collect(rows, func(rows *sql.Rows) (heldRun, error) {
			var r heldRun
			var request, loras []byte
			if err := rows.Scan(&r.id, &r.account, &r.kind, &r.model, &request, &loras); err != nil {
				return r, err
			}
			return r, errors.Join(json.Unmarshal(request, &r.request), json.Unmarshal(loras, &r.loras))
		})
		return err
	}); err != nil || len(held) == 0 {
		return false, err
	}
	listing, err := s.Agent.List(ctx)
	if err != nil {
		return true, err
	}
	left := false
	for _, r := range held {
		ready, why := lorasReady(listing, r.loras)
		if why == "" && !ready {
			left = true
			continue
		}
		if why == "" {
			if err := s.queueRun(ctx, r); err != nil {
				if ctx.Err() != nil {
					return true, ctx.Err()
				}
				why = plugin.Words(err)
				slog.Warn("Studio could not queue a run whose LoRAs installed", "run", r.id, "error", err)
			}
		}
		if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
			if why == "" {
				_, err := tx.ExecContext(ctx, "DELETE FROM civitai_runs WHERE id=?", r.id)
				return err
			}
			_, err := tx.ExecContext(ctx, "UPDATE civitai_runs SET error=? WHERE id=?", why, r.id)
			return err
		}); err != nil {
			return true, err
		}
		runsChanged.Publish(s.Publish, r.account, struct{}{})
	}
	return left, nil
}

// lorasReady reports whether every LoRA is in place, or why one never will be.
func lorasReady(listing agent.Listing, loras []provenance.LoRA) (bool, string) {
	ready := true
	for _, lora := range loras {
		if slices.ContainsFunc(listing.Downloads, func(d agent.Download) bool {
			return d.Directory == "loras" && loraName(d.Name) == lora.Name && d.Active()
		}) {
			ready = false
		} else if !landed(listing, lora.Name) {
			return false, lora.Name + " didn't install"
		}
	}
	return ready, ""
}

func (s *Service) queueRun(ctx context.Context, r heldRun) error {
	a, err := s.Store.Accounts.EnabledAccount(ctx, r.account)
	if err != nil {
		return err
	}
	r.request.LoRAs = append(r.request.LoRAs, r.loras...)
	_, err = s.Queue.Admit(ctx, a, runJob(r.kind, r.model, r.request))
	return err
}

func runJob(kind, model string, request jobs.JobInput) jobs.Job {
	job := request.Job(kind, provenance.ProviderRadiance)
	job.Model = model
	return job
}
