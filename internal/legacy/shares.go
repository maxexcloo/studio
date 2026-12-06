package legacy

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"

	"github.com/maxexcloo/studio/internal/store"
)

// outputRef names a legacy job's output by its place among the job's outputs.
type outputRef struct {
	job   itemRef
	index int
}

// legacyLink is a legacy MCP short result link: one output, a job's page or a gallery item,
// or several results (a conversation, gallery, sheet or comparison).
type legacyLink struct {
	Owner, JobID, Item, Comparison string
	Index                          *int
	All                            bool
	Gallery, Sheet                 json.RawMessage
}

// shares imports legacy short result links to one result as shares of its media, with the
// link's ID as the share's token, so the link keeps working through Studio's share routes.
func (i *importer) shares(ctx context.Context) error {
	exists, err := i.source.hasTable(ctx, "studio_mcp_links")
	if err != nil || !exists {
		return err
	}
	rows, err := i.source.db.QueryContext(ctx, "SELECT id,value FROM studio_mcp_links ORDER BY id")
	if err != nil {
		return err
	}
	defer rows.Close()
	type share struct {
		token string
		media int64
	}
	var pending []share
	for rows.Next() {
		var token, value string
		if err := rows.Scan(&token, &value); err != nil {
			return err
		}
		id := "legacy:" + token
		i.links = append(i.links, id)
		var link legacyLink
		if err := json.Unmarshal([]byte(value), &link); err != nil {
			i.mismatch("invalid result link", id)
			continue
		}
		if link.All || link.Comparison != "" || link.Gallery != nil || link.Sheet != nil {
			i.note("result link to several results")
			continue
		}
		account, known := i.owners[link.Owner]
		if !known || link.Owner == "" {
			i.note("result link owner missing from accounts")
			continue
		}
		target := i.linkTarget(link)
		if target == 0 {
			i.note("result link to media not in Studio")
			continue
		}
		i.stats.Shares++
		// The media's ID is in the hash, so a share revoked in Studio stays revoked until legacy's media is imported again.
		if !i.dry && i.changed("share", id, rowHash(account, target)) {
			pending = append(pending, share{token, target})
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	return i.writeBatches(ctx, len(pending), func(tx *sql.Tx, n int) error {
		s := pending[n]
		_, err := tx.ExecContext(ctx, `INSERT INTO media_shares(id,token_hash,media_id,created_at) VALUES (?,?,?,?)
			ON CONFLICT(id) DO UPDATE SET media_id=excluded.media_id`, "legacy:"+s.token, store.ShareHash(s.token), s.media, now)
		return err
	})
}

// linkTarget is the media a link to one result shows, or 0. A job's page shows its first output.
func (i *importer) linkTarget(link legacyLink) int64 {
	if link.Item != "" {
		return i.items[itemRef{link.Owner, link.Item}]
	}
	job := itemRef{link.Owner, link.JobID}
	if link.JobID == "" {
		return 0
	}
	if link.Index != nil {
		return i.outputs[outputRef{job, *link.Index}]
	}
	if n := i.outputs[outputRef{job, 0}]; n != 0 {
		return n
	}
	return i.jobs[job]
}
