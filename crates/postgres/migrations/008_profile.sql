-- Keep user-supplied profile details across provider sign-ins. Unedited
-- accounts still pick up their name and avatar from the identity provider.
ALTER TABLE users
    ADD COLUMN bio text NOT NULL DEFAULT '' CHECK (char_length(bio) <= 160),
    ADD COLUMN profile_edited boolean NOT NULL DEFAULT false;

-- Only the current image is retained. The public URL changes on replacement
-- and users.avatar stays a short URL in session, feed and search projections.
CREATE TABLE user_avatars (
    owner text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    id uuid NOT NULL UNIQUE,
    data bytea NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 524288)
);
