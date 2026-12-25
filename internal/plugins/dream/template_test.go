package dream

import (
	"context"
	"testing"

	"github.com/maxexcloo/studio/internal/store"
	"github.com/maxexcloo/studio/internal/testsqlite"
)

func templateStore(migrate func(context.Context, *store.Store) error) func(testing.TB) *store.Store {
	return testsqlite.Template(migrate)
}
