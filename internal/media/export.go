package media

import (
	"archive/zip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"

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
	for _, item := range items {
		if ctx.Err() != nil {
			return
		}
		if err = f.exportMedia(archive, item); err != nil {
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

func (f *Files) exportMedia(z *zip.Writer, item store.Media) error {
	extension := ""
	if extensions, _ := mime.ExtensionsByType(item.MIME); len(extensions) > 0 {
		extension = extensions[0]
	}
	file, err := f.Open(item, false)
	if err != nil {
		return err
	}
	defer file.Close()
	entry, err := z.CreateHeader(&zip.FileHeader{Name: fmt.Sprintf("%d%s", item.ID, extension), Method: zip.Store})
	if err != nil {
		return err
	}
	_, err = io.Copy(entry, file)
	return err
}
