package compare

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/jobs"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

// scouts is how many images each model makes before the person chooses which continue.
const scouts = 2

// matrix is every prompt on every model: count images each, on the same seeds across the models.
type matrix struct {
	Base    variantInput `json:"base"`
	Prompts []string     `json:"prompts"`
	Models  []string     `json:"models"`
	Count   int          `json:"count,omitempty"`
	// Scout makes two images on each model, then holds the rest until the person chooses the models
	// that continue.
	Scout bool `json:"scout,omitempty"`
}

// variants are the matrix's cells an image each, the scout round first, and how many of them are it.
func (m matrix) variants(provider func(kind, model string) provenance.Provider) ([]variantInput, int, error) {
	count := max(m.Count, 1)
	if len(m.Prompts) == 0 || len(m.Models) == 0 || m.Count < 0 || m.Count > settings.MaxImageCount || len(m.Prompts)*len(m.Models)*count < 2 {
		return nil, 0, errInput
	}
	var seed uint64
	if m.Base.Settings.Seed != nil {
		seed = uint64(*m.Base.Settings.Seed)
	} else {
		seed = uint64(rand.Uint32())
	}
	// Counting on from the largest seed would go round to 0.
	if seed > math.MaxUint64-uint64(count-1) {
		return nil, 0, errInput
	}
	rounds := len(m.Prompts) * count
	first := rounds
	if m.Scout {
		first = min(scouts, rounds)
	}
	one := int64(1)
	out := make([]variantInput, 0, rounds*len(m.Models))
	for i := range rounds {
		prompt, at := m.Prompts[i%len(m.Prompts)], provenance.Seed(seed+uint64(i/len(m.Prompts)))
		if strings.TrimSpace(prompt) == "" || len(prompt) > 16384 {
			return nil, 0, errInput
		}
		for _, model := range m.Models {
			variant := m.Base
			variant.Label, variant.Kind, variant.Model = "", cmp.Or(m.Base.Kind, "image"), model
			variant.Provider = provider(variant.Kind, model)
			// LoRAs belong to the base model's family.
			variant.Settings.LoRAs = nil
			if model == m.Base.Model {
				variant.Settings.LoRAs = slices.Clone(m.Base.Settings.LoRAs)
			}
			variant.Settings.Prompt, variant.Settings.Seed, variant.Settings.Count = prompt, &at, &one
			out = append(out, variant)
		}
	}
	return out, first * len(m.Models), nil
}

// hold keeps the variants a scout round leaves for later, which have no jobs until their models
// are chosen.
func hold(ctx context.Context, tx *sql.Tx, comparison int64, start int, asked []jobs.JobInput, variants []variantInput) error {
	for i, variant := range variants {
		request, err := json.Marshal(asked[i])
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO comparison_variants(comparison_id,position,label,kind,provider,model,request,held)
			VALUES (?,?,?,?,?,?,?,1)`, comparison, start+i, variant.Label, variant.Kind, cmp.Or(variant.Provider, provenance.ProviderRadiance),
			strings.TrimSpace(variant.Model), string(request)); err != nil {
			return err
		}
	}
	return nil
}

type resumeForm struct {
	named
	// Models are those that continue; what is held for any other is dropped, and with none all of it is.
	Models []string `json:"models"`
}

type matrixVariant struct {
	position int
	held     bool
	job      jobs.Job
}

// resume queues what a scout round held for the models chosen and drops the rest of it.
func (s *service) resume(ctx context.Context, a accounts.Account, in resumeForm) (submission, error) {
	var kept []matrixVariant
	var whole []jobs.Job
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		var source *int64
		var held int
		if err := tx.QueryRowContext(ctx, `SELECT source_id,(SELECT count(*) FROM comparison_variants WHERE comparison_id=c.id AND held)
			FROM comparisons c WHERE account_id=? AND id=? AND archived_at IS NULL`, a.ID, in.ID).Scan(&source, &held); err != nil {
			return err
		}
		if held == 0 {
			return plugin.ConflictError("Nothing is waiting in this comparison")
		}
		rows, err := tx.QueryContext(ctx, `SELECT position,held,kind,provider,model,request FROM comparison_variants
			WHERE comparison_id=? ORDER BY position`, in.ID)
		if err != nil {
			return err
		}
		all, err := database.Collect(rows, func(rows *sql.Rows) (matrixVariant, error) {
			var v matrixVariant
			var kind, model string
			var provider provenance.Provider
			var request []byte
			if err := rows.Scan(&v.position, &v.held, &kind, &provider, &model, &request); err != nil {
				return v, err
			}
			var asked jobs.JobInput
			if err := json.Unmarshal(request, &asked); err != nil {
				return v, err
			}
			v.job = asked.Job(kind, provider)
			v.job.Model, v.job.ParentID, v.job.Origin = model, source, "compare"
			return v, nil
		})
		for _, v := range all {
			whole = append(whole, v.job)
			if v.held && slices.Contains(in.Models, v.job.Model) {
				kept = append(kept, v)
			}
		}
		if err == nil && len(in.Models) > 0 && len(kept) == 0 {
			return plugin.InputError("Choose models that have images waiting")
		}
		return err
	})
	if err != nil {
		return submission{}, plugin.Missing(err, notFound)
	}
	out := submission{ID: in.ID, JobIDs: []int64{}}
	settle := func(ctx context.Context, tx *sql.Tx, jobs []jobs.Job) error {
		for i, job := range jobs {
			result, err := tx.ExecContext(ctx, "UPDATE comparison_variants SET job_id=?,held=0 WHERE comparison_id=? AND position=? AND held",
				job.ID, in.ID, kept[i].position)
			if err != nil {
				return err
			}
			// Another tab chose first.
			if n, err := result.RowsAffected(); err != nil || n != 1 {
				return cmp.Or[error](err, plugin.ConflictError("Nothing is waiting in this comparison"))
			}
			if err := claim(ctx, tx, in.ID, job.ID); err != nil {
				return err
			}
			out.JobIDs = append(out.JobIDs, job.ID)
		}
		return drop(ctx, tx, in.ID)
	}
	if len(kept) == 0 {
		err = s.Store.Write(ctx, func(tx *sql.Tx) error { return settle(ctx, tx, nil) })
	} else {
		jobs := make([]jobs.Job, len(kept))
		for i, v := range kept {
			jobs[i] = v.job
		}
		if err := tools.WantedJobs(ctx, s.Services, a, jobs); err != nil {
			return submission{}, err
		}
		err = s.Queue.AdmitBatch(jobrequest.WithBatch(ctx, whole), a, jobs, settle)
	}
	if err == nil {
		s.changed(a.ID, in.ID, "variants")
	}
	return out, plugin.Missing(err, notFound)
}

// drop removes a comparison's held variants and closes the gaps they leave, as a variant's letter is
// its position.
func drop(ctx context.Context, tx *sql.Tx, comparison int64) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM comparison_variants WHERE comparison_id=? AND held", comparison); err != nil {
		return err
	}
	// By way of negative positions, so no two share one on the way.
	if _, err := tx.ExecContext(ctx, `UPDATE comparison_variants SET position=-r.place FROM
		(SELECT position,row_number() OVER (ORDER BY position) AS place FROM comparison_variants WHERE comparison_id=?1) r
		WHERE comparison_id=?1 AND comparison_variants.position=r.position`, comparison); err != nil {
		return fmt.Errorf("close comparison gaps: %w", err)
	}
	_, err := tx.ExecContext(ctx, "UPDATE comparison_variants SET position=-position-1 WHERE comparison_id=?", comparison)
	return err
}
