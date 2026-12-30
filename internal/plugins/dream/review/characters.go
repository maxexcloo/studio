package review

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/deck"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/characters"
)

// decideCharacter records a character card's verdict: a like or an accept saves them, with the
// pictures the card holds, unless characterId names the one the person saved from it themselves,
// and a dislike drops them. An accept teaches Taste as a like does, from their appearance rather
// than from their pictures, whose studio prompts say nothing of taste.
func (s *Service) decideCharacter(ctx context.Context, tx *sql.Tx, account int64, c cardRow, ids []int64, vote wire.Feedback) (Decision, error) {
	var out Decision
	choices, err := choicesOf(vote, ids)
	if err != nil {
		return out, err
	}
	if !slices.Contains([]string{"keep", "like", "dislike", "members"}, vote.Action) {
		return out, errVerdict
	}
	chose := func(verdict string) bool {
		return slices.ContainsFunc(ids, func(id int64) bool { return choices[id].verdict == verdict })
	}
	kept := vote.Action == "like" || vote.Action == "keep" || chose("like") || chose("keep")
	if vote.CharacterID != 0 && !kept {
		return out, errVerdict
	}
	cards, err := deck.ReadCardsByID(ctx, tx, account, []int64{c.ID})
	if err == nil {
		err = deck.EmbedMedia(ctx, tx, account, cards)
	}
	if err != nil {
		return out, err
	}
	var in wire.Inputs
	if err := json.Unmarshal(cards[0].Inputs, &in); err != nil {
		return out, err
	}
	choice, appearance := "pass", cards[0].Character.Appearance
	if kept {
		choice, out.kept = "keep", ids
		saved := *cards[0].Character
		if vote.CharacterID != 0 {
			mine, err := characters.CharactersByID(ctx, tx, account, []int64{vote.CharacterID})
			if err != nil {
				return out, err
			}
			if len(mine) == 0 {
				return out, sql.ErrNoRows
			}
			saved = mine[0]
		} else {
			// A name someone has already gains a number.
			saved.ID = 0
			name := saved.Name
			for n := 2; ; n++ {
				added, err := characters.PutCharacter(ctx, tx, account, saved)
				if err == nil {
					saved = added
					break
				}
				if !errors.Is(err, characters.ErrCharacterName) {
					return out, err
				}
				saved.Name = fmt.Sprintf("%s %d", name, n)
			}
			out.character = &saved
		}
		in.Character.Saved, appearance = &saved, saved.Appearance
	}
	for _, media := range ids {
		if err := setMember(ctx, tx, account, c.ID, media, choice, "", false); err != nil {
			return out, err
		}
	}
	reason := cmp.Or(vote.Reason, map[bool]string{false: "skip"}[kept])
	if c.teaches && (kept || disliking(reason)) {
		if err := s.Taste().Judged(ctx, tx, account, characterTaught(c.ID), appearance, kept); err != nil {
			return out, err
		}
	}
	raw, err := json.Marshal(in)
	if err != nil {
		return out, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE dream_cards SET status='decided',verdict=?,decided_at=?,pass_reason=?,inputs=?,decided_by='you',undone_at=NULL WHERE id=?`,
		vote.Action, time.Now().UnixMilli(), reason, string(raw), c.ID)
	return out, err
}

// characterTaught names what a character card taught Taste, as what a card's pass taught is named.
func characterTaught(card int64) string { return fmt.Sprintf("dream:%d", card) }

// unsaveCharacter takes back what a character card's verdict did: the character it saved goes from
// Characters, returning their ID, and is refused where they have changed since.
func (s *Service) unsaveCharacter(ctx context.Context, tx *sql.Tx, account int64, c cardRow) (int64, error) {
	if err := s.Taste().Unjudged(ctx, tx, account, characterTaught(c.ID)); err != nil {
		return 0, err
	}
	var in wire.Inputs
	if err := json.Unmarshal(c.Inputs, &in); err != nil || in.Character == nil || in.Character.Saved == nil {
		return 0, err
	}
	saved := *in.Character.Saved
	mine, err := characters.CharactersByID(ctx, tx, account, []int64{saved.ID})
	if err != nil {
		return 0, err
	}
	if len(mine) > 0 && mine[0] != saved {
		return 0, plugin.Refuse(http.StatusConflict, saved.Name+" has changed since, so they stay in Characters")
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM characters WHERE account_id=? AND id=?", account, saved.ID); err != nil {
		return 0, err
	}
	_, err = tx.ExecContext(ctx, "UPDATE dream_cards SET inputs=json_remove(inputs,'$.character.saved') WHERE id=?", c.ID)
	return saved.ID, err
}
