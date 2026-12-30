package collections

import (
	"encoding/json"
	"strings"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/modelrecords"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func (s *Service) scope(kind string, account accounts.Account) (int64, bool) {
	switch kind {
	case records.ModelKind, "styles", "guides":
		return 0, true
	case "loras":
		return 0, account.Access.Features["loras"]
	default:
		return 0, false
	}
}

func valid(e *records.Entry) error {
	e.Name = strings.TrimSpace(e.Name)
	var object map[string]json.RawMessage
	if e.ID == "" || len(e.ID) > records.MaxEntryID || e.Version < 0 || e.Name == "" || len(e.Name) > records.MaxEntryName ||
		len(e.Description) > records.MaxEntryDescription || json.Unmarshal(e.Data, &object) != nil || object == nil {
		return records.ErrInvalid
	}
	switch e.Kind {
	case records.ModelKind:
		return modelrecords.Valid(e)
	case "styles":
		return templates.Valid(e)
	case "guides":
		return guides.Valid(e)
	}
	return nil
}
