package taste

import (
	"database/sql"
	"net/http"

	"github.com/maxexcloo/studio/internal/store"
)

func (s *service) refresh(w http.ResponseWriter, r *http.Request, a store.Account) {
	err := s.Store.Write(r.Context(), func(tx *sql.Tx) error {
		// Only the newest items' vectors are kept, so only they are read again.
		_, err := tx.ExecContext(r.Context(), `INSERT OR IGNORE INTO taste_dirty
		  SELECT account_id,id FROM (SELECT account_id,id FROM media WHERE account_id=?1 AND deleted_at IS NULL
		    ORDER BY id DESC LIMIT 2048)
		  UNION SELECT ?1,0`, a.ID)
		return err
	})
	if respond(w, err) {
		s.stale(a.ID)
		s.signal()
		s.Publish(a.ID, "refreshing", nil)
		w.WriteHeader(202)
	}
}
