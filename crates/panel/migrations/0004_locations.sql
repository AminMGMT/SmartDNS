-- Nodes get a country, and users and templates can be limited to some nodes.
-- node_ids NULL means every node, including ones added later.

ALTER TABLE nodes
    ADD COLUMN country TEXT CHECK (country ~ '^[A-Z]{2}$');

ALTER TABLE users
    ADD COLUMN node_ids BIGINT[];

ALTER TABLE user_templates
    ADD COLUMN node_ids BIGINT[];

CREATE INDEX users_node_ids ON users USING gin (node_ids);
