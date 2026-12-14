package library

import (
	"context"
	"database/sql"
	"net/http"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

type loraRating struct {
	Name   string  `json:"name"`
	Rating *string `json:"rating"`
}

// LoRARatings reads the account's starred and hidden LoRAs.
func LoRARatings(ctx context.Context, db *store.Store, account int64) ([]loraRating, error) {
	list := []loraRating{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT name,rating FROM library_lora_ratings WHERE account_id=? ORDER BY name", account)
		if err != nil {
			return err
		}
		list, err = store.Collect(rows, func(rows *sql.Rows) (loraRating, error) {
			r := loraRating{Rating: new(string)}
			err := rows.Scan(&r.Name, r.Rating)
			return r, err
		})
		return err
	})
	return list, err
}

// RateLoRAs stars, hides or clears (a null rating) LoRAs for the account.
func RateLoRAs(ctx context.Context, db *store.Store, account int64, ratings []loraRating) error {
	if len(ratings) == 0 || len(ratings) > 500 {
		return errInvalid
	}
	for _, r := range ratings {
		if r.Name == "" || len(r.Name) > 512 || r.Rating != nil && *r.Rating != "star" && *r.Rating != "hide" {
			return errInvalid
		}
	}
	return db.Write(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		for _, r := range ratings {
			var err error
			if r.Rating == nil {
				_, err = tx.ExecContext(ctx, "DELETE FROM library_lora_ratings WHERE account_id=? AND name=?", account, r.Name)
			} else {
				_, err = tx.ExecContext(ctx, `INSERT INTO library_lora_ratings VALUES (?,?,?,?)
					ON CONFLICT(account_id,name) DO UPDATE SET rating=excluded.rating,updated_at=excluded.updated_at`, account, r.Name, *r.Rating, now)
			}
			if err != nil {
				return err
			}
		}
		return nil
	})
}

func (l library) loraRatings(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["loras"] {
		plugin.Respond(w, store.FeatureError("loras"), notFound)
		return
	}
	ctx := r.Context()
	if r.Method == http.MethodPut {
		var form struct {
			Ratings []loraRating `json:"ratings"`
		}
		if !plugin.Decode(w, r, &form) || !plugin.Respond(w, RateLoRAs(ctx, l.Store, a.ID, form.Ratings), notFound) {
			return
		}
		l.Publish(a.ID, "lora.rated", form.Ratings)
	}
	list, err := LoRARatings(ctx, l.Store, a.ID)
	if plugin.Respond(w, err, notFound) {
		plugin.JSON(w, http.StatusOK, map[string][]loraRating{"items": list})
	}
}
