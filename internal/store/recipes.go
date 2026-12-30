package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/store/database"
)

// MaxRecipes is how many recipes an account keeps.
const MaxRecipes = 150

// ErrRecipe explains what a recipe accepts.
var ErrRecipe = errors.New("Give a recipe a name of up to 60 characters, a kind, a model and up to 8 LoRAs, for up to 150 recipes")

// Recipe is a model, its LoRAs and settings under a name, without a prompt or seed. One without a
// kind and model is LoRAs alone, for any model that takes them.
type Recipe struct {
	Name     string   `json:"name"`
	Kind     string   `json:"kind"`
	Model    string   `json:"model"`
	Settings Settings `json:"settings"`
}

// Reusable are the settings a recipe keeps: those that shape any run, without one run's words,
// seed, count, references or mask, or what it was sent as.
func (s Settings) Reusable() Settings {
	s.Negative, s.Instructions, s.Seed, s.Count, s.References = "", "", nil, nil, nil
	s.Feather, s.GuideFrame, s.Served, s.Sent, s.SentNegative = nil, nil, "", "", ""
	return s
}

// LoRAsOnly is a recipe without its kind, model and other settings.
func (r Recipe) LoRAsOnly() Recipe {
	return Recipe{Name: r.Name, Settings: Settings{LoRAs: r.Settings.LoRAs}}
}

func (r Recipe) valid() bool {
	whole := slices.Contains(Kinds, r.Kind) && r.Model != ""
	return r.Name != "" && utf8.RuneCountInString(r.Name) <= 60 && (whole || r.Kind == "" && r.Model == "" && len(r.Settings.LoRAs) > 0) &&
		len(r.Model) <= 256 && lorasValid(r.Settings.LoRAs)
}

func scanRecipe(row interface{ Scan(...any) error }) (Recipe, error) {
	var r Recipe
	var raw []byte
	if err := row.Scan(&r.Name, &r.Kind, &r.Model, &raw); err != nil {
		return r, err
	}
	return r, json.Unmarshal(raw, &r.Settings)
}

// ReadRecipes are the account's recipes by name.
func ReadRecipes(ctx context.Context, tx *sql.Tx, account int64) ([]Recipe, error) {
	rows, err := tx.QueryContext(ctx, "SELECT name,kind,model,settings FROM recipes WHERE account_id=? ORDER BY name", account)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (Recipe, error) { return scanRecipe(rows) })
}

// Recipes are the account's recipes by name.
func (s *Store) Recipes(ctx context.Context, account int64) (list []Recipe, err error) {
	return list, s.Read(ctx, func(tx *sql.Tx) (err error) {
		list, err = ReadRecipes(ctx, tx, account)
		return err
	})
}

// SaveRecipe saves a recipe's reusable settings, over any of its name in any case.
func (s *Store) SaveRecipe(ctx context.Context, account int64, r Recipe) (Recipe, error) {
	r.Name, r.Settings = strings.TrimSpace(r.Name), r.Settings.Reusable()
	if !r.valid() {
		return r, ErrRecipe
	}
	raw, err := json.Marshal(r.Settings)
	if err != nil {
		return r, err
	}
	return r, s.Write(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO recipes(account_id,name,kind,model,settings) VALUES (?,?,?,?,?)
			ON CONFLICT(account_id,name) DO UPDATE SET name=excluded.name,kind=excluded.kind,model=excluded.model,settings=excluded.settings`,
			account, r.Name, r.Kind, r.Model, string(raw)); err != nil {
			return err
		}
		var count int
		if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM recipes WHERE account_id=?", account).Scan(&count); err != nil {
			return err
		}
		if count > MaxRecipes {
			return ErrRecipe
		}
		return nil
	})
}

func (s *Store) DeleteRecipe(ctx context.Context, account int64, name string) error {
	return s.WriteDB.QueryRowContext(ctx, "DELETE FROM recipes WHERE account_id=? AND name=? RETURNING name", account, strings.TrimSpace(name)).Scan(&name)
}
