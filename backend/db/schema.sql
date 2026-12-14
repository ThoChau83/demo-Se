-- Chạy lại nhiều lần vẫn an toàn (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS questions (
  id          INT PRIMARY KEY,
  text        TEXT NOT NULL,
  options     JSONB NOT NULL,
  correct     CHAR(1) NOT NULL CHECK (correct IN ('A', 'B', 'C', 'D')),
  explanation TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS players (
  id           SERIAL PRIMARY KEY,
  mssv         VARCHAR(8) NOT NULL UNIQUE,
  name         VARCHAR(60) NOT NULL,
  token        CHAR(32) NOT NULL UNIQUE,
  joined_at    TIMESTAMPTZ NOT NULL,
  started_at   TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS answers (
  player_id   INT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  question_id INT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  choice      CHAR(1) NOT NULL CHECK (choice IN ('A', 'B', 'C', 'D')),
  answered_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (player_id, question_id)
);

-- Chỉ có một dòng: trạng thái của lượt quiz hiện tại.
CREATE TABLE IF NOT EXISTS quiz_state (
  id           INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  status       TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'open', 'closed')),
  duration_sec INT NOT NULL DEFAULT 360,
  opened_at    TIMESTAMPTZ,
  closes_at    TIMESTAMPTZ,
  finalized_at TIMESTAMPTZ
);

INSERT INTO quiz_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
