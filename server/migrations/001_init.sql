-- Accounts. Emails are unique case-insensitively; the display name is what leaderboards show.
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  display_name  text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

-- Sessions: only a SHA-256 of the cookie token is stored, so a leaked table cannot be replayed.
CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- Cloud save: one merged progress document per user (see src/persistence/progressData.ts).
CREATE TABLE progress (
  user_id    uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  data       jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Every design submitted for review, with the result the server computed itself.
CREATE TABLE submissions (
  id           bigserial PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  scenario_id  text NOT NULL,
  design       jsonb NOT NULL,
  passed       boolean NOT NULL,
  score        smallint NOT NULL,
  cost         double precision NOT NULL,
  stars        smallint NOT NULL,
  availability double precision NOT NULL,
  p99_ms       double precision NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
-- Leaderboards read passing designs per scenario, cheapest or best first.
CREATE INDEX submissions_board_cost_idx ON submissions (scenario_id, cost) WHERE passed;
CREATE INDEX submissions_board_score_idx ON submissions (scenario_id, score DESC) WHERE passed;
CREATE INDEX submissions_user_idx ON submissions (user_id, created_at DESC);

-- Share links: an immutable snapshot of a design.
CREATE TABLE shares (
  id          text PRIMARY KEY,
  user_id     uuid REFERENCES users (id) ON DELETE SET NULL,
  scenario_id text,
  title       text,
  design      jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
