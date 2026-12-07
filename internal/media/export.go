package media

import (
	"archive/zip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

func (f *Files) Export(ctx context.Context, w http.ResponseWriter, items []store.Media) {
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="studio-media.zip"`)
	archive := zip.NewWriter(w)
	defer archive.Close()
	entry, err := archive.Create("manifest.json")
	if err != nil {
		return
	}
	if err = json.NewEncoder(entry).Encode(items); err != nil {
		return
	}
	names := map[string]bool{}
	for _, item := range items {
		if ctx.Err() != nil {
			return
		}
		if err = f.exportMedia(archive, item, entryName(names, item)); err != nil {
			entry, createErr := archive.Create(fmt.Sprintf("%d-unavailable.txt", item.ID))
			if createErr != nil {
				return
			}
			if _, writeErr := io.WriteString(entry, "Studio could not read this media file."); writeErr != nil {
				return
			}
		}
	}
}

// entryName is the item's file name, numbered when an earlier entry already took it.
func entryName(taken map[string]bool, item store.Media) string {
	name := FileName(item)
	extension := path.Ext(name)
	stem := strings.TrimSuffix(name, extension)
	for n := 2; taken[strings.ToLower(name)]; n++ {
		name = fmt.Sprintf("%s-%d%s", stem, n, extension)
	}
	taken[strings.ToLower(name)] = true
	return name
}

func (f *Files) exportMedia(z *zip.Writer, item store.Media, name string) error {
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
