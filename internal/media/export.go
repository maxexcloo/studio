package media

import (
	"archive/zip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store/items"
)

// Pages yields the items to export a page at a time. Export reads them twice, for the manifest and
// then the files, so a whole gallery streams without being held in memory.
type Pages func(yield func([]items.Media) error) error

// Items exports a list already in hand.
func Items(listed []items.Media) Pages {
	return func(yield func([]items.Media) error) error { return yield(listed) }
}

// Export streams a ZIP named name: manifest.json listing the items, then each item's file.
func (f *Files) Export(ctx context.Context, w http.ResponseWriter, name string, pages Pages) {
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name + ".zip"}))
	archive := zip.NewWriter(w)
	defer archive.Close()
	entry, err := archive.Create("manifest.json")
	if err != nil {
		return
	}
	if _, err := io.WriteString(entry, "["); err != nil {
		return
	}
	encoder := json.NewEncoder(entry)
	written := 0
	err = pages(func(items []items.Media) error {
		for _, item := range items {
			if written++; written > 1 {
				if _, err := io.WriteString(entry, ","); err != nil {
					return err
				}
			}
			if err := encoder.Encode(item); err != nil {
				return err
			}
		}
		return ctx.Err()
	})
	if err != nil {
		return
	}
	if _, err := io.WriteString(entry, "]\n"); err != nil {
		return
	}
	names := map[string]bool{}
	err = pages(func(items []items.Media) error {
		for _, item := range items {
			if err := ctx.Err(); err != nil {
				return err
			}
			if err := f.exportMedia(archive, item, entryName(names, item)); err != nil {
				entry, err := archive.Create(fmt.Sprintf("%d-unavailable.txt", item.ID))
				if err != nil {
					return err
				}
				if _, err := io.WriteString(entry, "Studio could not read this media file."); err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil && ctx.Err() == nil {
		slog.Error("export media", "name", name, "error", err)
		if entry, err := archive.Create("incomplete.txt"); err == nil {
			_, _ = io.WriteString(entry, "Studio could not read the rest of the media, so this archive is missing files.")
		}
	}
}

// entryName is the item's file name, numbered when an earlier entry already took it.
func entryName(taken map[string]bool, item items.Media) string {
	name := FileName(item)
	extension := path.Ext(name)
	stem := strings.TrimSuffix(name, extension)
	for n := 2; taken[strings.ToLower(name)]; n++ {
		name = fmt.Sprintf("%s-%d%s", stem, n, extension)
	}
	taken[strings.ToLower(name)] = true
	return name
}

func (f *Files) exportMedia(z *zip.Writer, item items.Media, name string) error {
	file, err := f.Open(item, false)
	if err != nil {
		return err
	}
	defer file.Close()
	entry, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store, Modified: time.UnixMilli(item.CreatedAt)})
	if err != nil {
		return err
	}
	_, err = io.Copy(entry, file)
	return err
}
