-- The image and video models a queued message's turn generates on, as the person picked them.
ALTER TABLE chat_messages ADD COLUMN image_model TEXT NOT NULL DEFAULT '';
ALTER TABLE chat_messages ADD COLUMN video_model TEXT NOT NULL DEFAULT '';
