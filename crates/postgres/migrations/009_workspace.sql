-- Browser working copies are private. They never enter the public graph or
-- automation queues, even when the owner has enabled automatic extraction.
CREATE TABLE composer_drafts (
    owner text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    slot text NOT NULL CHECK (char_length(slot) BETWEEN 1 AND 256),
    revision uuid NOT NULL DEFAULT gen_random_uuid(),
    snapshot jsonb NOT NULL,
    images jsonb NOT NULL DEFAULT '[]'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner, slot)
);
CREATE INDEX demands_by_author ON demands(author,question);
CREATE INDEX notices_unread ON notices(owner,created_at DESC,id DESC) WHERE NOT seen;
-- Deferral is private, keyed to the reviewed version. A revised proposal reappears.
CREATE TABLE deferred_reviews (
    owner text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    slot text NOT NULL,
    PRIMARY KEY (owner,slot)
);
