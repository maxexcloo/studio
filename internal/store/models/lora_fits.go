package models

import (
	"context"
	"database/sql"
	"errors"

	"github.com/maxexcloo/studio/internal/store/database"
)

// LoRAFit is what Radiance said of adapters (joined by NUL) on a model under stamp; known is false
// when it hasn't said under that stamp.
func (s *Store) LoRAFit(ctx context.Context, model, loras, stamp string) (fits, known bool, err error) {
	err = s.db.ReadDB.QueryRowContext(ctx, "SELECT fits FROM lora_fits WHERE model=? AND loras=? AND stamp=?", model, loras, stamp).Scan(&fits)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil
	}
	return fits, err == nil, err
}

// SaveLoRAFit records what Radiance said of adapters on a model under stamp, dropping what it said
// of the model under any other.
func (s *Store) SaveLoRAFit(ctx context.Context, model, loras, stamp string, fits bool) error {
	return s.db.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, "DELETE FROM lora_fits WHERE model=? AND stamp!=?", model, stamp); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO lora_fits(model,loras,stamp,fits) VALUES (?,?,?,?)
			ON CONFLICT(model,loras) DO UPDATE SET stamp=excluded.stamp,fits=excluded.fits`, model, loras, stamp, fits)
		return err
	})
}

// FittingLoRAs are the adapters Radiance said a model applies alone under stamp.
func (s *Store) FittingLoRAs(ctx context.Context, model, stamp string) ([]string, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT loras FROM lora_fits WHERE model=? AND stamp=? AND fits=1 AND instr(loras,char(0))=0 ORDER BY loras", model, stamp)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var name string
		err := rows.Scan(&name)
		return name, err
	})
}

// KeptLoRAFit is one answer Radiance gave of adapters (joined by NUL) on a model under stamp.
type KeptLoRAFit struct {
	Model, LoRAs, Stamp string
	Fits                bool
}

// KeptLoRAFits are every answer Radiance gave of adapters on models, under any stamp.
func (s *Store) KeptLoRAFits(ctx context.Context) ([]KeptLoRAFit, error) {
	rows, err := s.db.ReadDB.QueryContext(ctx, "SELECT model,loras,stamp,fits FROM lora_fits")
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (KeptLoRAFit, error) {
		var f KeptLoRAFit
		err := rows.Scan(&f.Model, &f.LoRAs, &f.Stamp, &f.Fits)
		return f, err
	})
}
