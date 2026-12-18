-- A refusal keeps the model's reason on its own line, under the plain sentence the thread shows.
UPDATE chat_conversations SET error = 'The model refused this reply' || char(10) || substr(error, 31)
WHERE error LIKE 'The model refused this reply: %';
