-- Latest live figures reported by each node (rates computed by the panel).
ALTER TABLE nodes ADD COLUMN stats JSONB NOT NULL DEFAULT '{}';
