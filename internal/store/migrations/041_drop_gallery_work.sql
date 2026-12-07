-- The gallery always shows the account's unfinished work, so its preference goes.
UPDATE account_preferences SET value = json_remove(value, '$.galleryWork');
