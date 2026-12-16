package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/store"
)

// GuideTexts are the instructions of a model's prompting guide, filed under the first of kin that
// has one (kin from radiance.Kin). Guides serve every task, so the task is unused.
func GuideTexts(ctx context.Context, db *store.Store, a store.Account, kin []string, _ string) ([]string, error) {
	for _, key := range kin {
		guide, err := get(ctx, db, 0, "guides", key)
		if errors.Is(err, sql.ErrNoRows) || err == nil && guide.Uncensored && !a.Access.Features["uncensoredModels"] {
			continue
		}
		if err != nil {
			return nil, err
		}
		var data struct{ Instruction string }
		if json.Unmarshal(guide.Data, &data) == nil && data.Instruction != "" {
			return []string{data.Instruction}, nil
		}
	}
	return nil, nil
}
