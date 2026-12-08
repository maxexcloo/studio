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

// LoRARatings reads the account's liked and disliked LoRAs.
func LoRARatings(ctx context.Context, db *store.Store, account int64) ([]loraRating, error) {
	list := []loraRating{}
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT name,rating FROM library_lora_ratings WHERE account_id=? ORDER BY name", account)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var r loraRating
			r.Rating = new(string)
			if err := rows.Scan(&r.Name, r.Rating); err != nil {
				return err
			}
			list = append(list, r)
		}
		return rows.Err()
	})
	return list, err
}

// RateLoRAs likes, dislikes or clears (a null rating) LoRAs for the account.
func RateLoRAs(ctx context.Context, db *store.Store, account int64, ratings []loraRating) error {
	if len(ratings) == 0 || len(ratings) > 500 {
		return errInvalid
	}
	for _, r := range ratings {
		if r.Name == "" || len(r.Name) > 512 || r.Rating != nil && *r.Rating != "like" && *r.Rating != "dislike" {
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
		respond(w, store.FeatureError("loras"))
		return
	}
	ctx := r.Context()
	if r.Method == http.MethodPut {
		var form struct {
			Ratings []loraRating `json:"ratings"`
		}
		if !plugin.Decode(w, r, &form) || !respond(w, RateLoRAs(ctx, l.Store, a.ID, form.Ratings)) {
			return
		}
		l.Publish(a.ID, "lora.rated", form.Ratings)
	}
	list, err := LoRARatings(ctx, l.Store, a.ID)
	if respond(w, err) {
		plugin.JSON(w, http.StatusOK, map[string][]loraRating{"items": list})
	}
}
