#!/bin/sh
set -eu

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  -v db_name="$POSTGRES_DB" \
  -v managers_db_password="$MANAGERS_DB_PASSWORD" \
  -v admin_email="$MANAGER_ADMIN_EMAIL" \
  -v admin_password="$MANAGER_ADMIN_PASSWORD" <<'EOSQL'
\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgcrypto;

SELECT format(
  'CREATE ROLE fraktal_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD %L',
  :'managers_db_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fraktal_app')
\gexec

GRANT CONNECT ON DATABASE :"db_name" TO fraktal_app;

CREATE SCHEMA IF NOT EXISTS managers;
REVOKE ALL ON SCHEMA managers FROM PUBLIC;
GRANT USAGE ON SCHEMA managers TO fraktal_app;

CREATE TABLE IF NOT EXISTS managers.roles (
  id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT roles_slug_format CHECK (slug ~ '^[a-z][a-z0-9_-]*$')
);

CREATE TABLE IF NOT EXISTS managers.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  must_change_password boolean NOT NULL DEFAULT true,
  failed_login_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_lower CHECK (email = lower(email)),
  CONSTRAINT users_email_not_blank CHECK (length(btrim(email)) > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON managers.users (email);

CREATE TABLE IF NOT EXISTS managers.user_roles (
  user_id uuid NOT NULL REFERENCES managers.users(id) ON DELETE CASCADE,
  role_id smallint NOT NULL REFERENCES managers.roles(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);

CREATE INDEX IF NOT EXISTS user_roles_role_id_idx ON managers.user_roles (role_id);

CREATE TABLE IF NOT EXISTS managers.sessions (
  token_hash char(64) PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES managers.users(id) ON DELETE CASCADE,
  csrf_token char(64) NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON managers.sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON managers.sessions (expires_at);

INSERT INTO managers.roles (slug, name, description) VALUES
  ('admin', 'Administrador', 'Acceso completo al panel y gestión de usuarios.'),
  ('editor', 'Editor', 'Acceso al panel para edición de contenido.')
ON CONFLICT (slug) DO NOTHING;

WITH inserted_user AS (
  INSERT INTO managers.users (email, name, password_hash, must_change_password)
  SELECT
    lower(btrim(:'admin_email')),
    'Administrador',
    crypt(:'admin_password', gen_salt('bf', 12)),
    true
  WHERE NOT EXISTS (
    SELECT 1 FROM managers.users WHERE email = lower(btrim(:'admin_email'))
  )
  RETURNING id
)
INSERT INTO managers.user_roles (user_id, role_id)
SELECT inserted_user.id, roles.id
FROM inserted_user
CROSS JOIN managers.roles AS roles
WHERE roles.slug = 'admin'
ON CONFLICT DO NOTHING;

INSERT INTO managers.user_roles (user_id, role_id)
SELECT users.id, roles.id
FROM managers.users AS users
JOIN managers.roles AS roles ON roles.slug = 'admin'
WHERE users.email = lower(btrim(:'admin_email'))
ON CONFLICT DO NOTHING;

GRANT SELECT ON managers.roles TO fraktal_app;
GRANT SELECT, INSERT, UPDATE ON managers.users TO fraktal_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON managers.user_roles TO fraktal_app;
GRANT SELECT, INSERT, DELETE ON managers.sessions TO fraktal_app;
EOSQL
