package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
)

type Share struct {
	ID        string `json:"id"`
	CreatedAt int64  `json:"createdAt"`
	// Salt, with the server's share key, rebuilds the link's token; older and unsigned links have none.
	Salt string `json:"-"`
}

// ShareHash is what Studio stores of a share token, which it looks shares up by.
func ShareHash(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}

func (s *Store) CreateShare(ctx context.Context, account, item int64, link Share, token string) error {
	return s.write.QueryRowContext(ctx, `INSERT INTO media_shares(id,token_hash,media_id,created_at,salt) SELECT ?,?,?,?,?
		WHERE EXISTS (SELECT 1 FROM media WHERE account_id=? AND id=? AND deleted_at IS NULL AND hidden=0 AND EXISTS
		(SELECT 1 FROM accounts WHERE id=media.account_id AND disabled=0 AND deleted=0)) RETURNING id`,
		link.ID, ShareHash(token), item, link.CreatedAt, link.Salt, account, item).Scan(&link.ID)
}

func (s *Store) Shares(ctx context.Context, account, item int64) ([]Share, error) {
	rows, err := s.read.QueryContext(ctx, `SELECT id,created_at,salt FROM media_shares
		WHERE media_id=(SELECT id FROM media WHERE id=? AND account_id=?) ORDER BY created_at DESC,id`, item, account)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Share{}
	for rows.Next() {
		var link Share
		if err := rows.Scan(&link.ID, &link.CreatedAt, &link.Salt); err != nil {
			return nil, err
		}
		out = append(out, link)
	}
	return out, rows.Err()
}

func (s *Store) RevokeShare(ctx context.Context, account, item int64, id string) error {
	return s.write.QueryRowContext(ctx, `DELETE FROM media_shares WHERE id=? AND
		media_id=(SELECT id FROM media WHERE id=? AND account_id=?) RETURNING id`, id, item, account).Scan(&id)
}

func (s *Store) SharedMedia(ctx context.Context, token string) (Media, error) {
	return scanMedia(s.read.QueryRowContext(ctx, "SELECT "+mediaColumns+` FROM media WHERE deleted_at IS NULL AND hidden=0
		AND id=(SELECT media_id FROM media_shares WHERE token_hash=?)
		AND EXISTS (SELECT 1 FROM accounts WHERE id=media.account_id AND disabled=0 AND deleted=0)`, ShareHash(token)))
}
