BEGIN;

CREATE TABLE users (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username VARCHAR(100) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role VARCHAR(40) NOT NULL
    CHECK (role IN ('Sales', 'Warehouse', 'Management', 'Admin')),
  status VARCHAR(30) NOT NULL DEFAULT 'Pending Approval'
    CHECK (status IN ('Pending Approval', 'Active', 'Inactive')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE schedules (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  schedule_date TEXT NOT NULL,
  requested_time TEXT NOT NULL,
  schedule_type VARCHAR(60) NOT NULL
    CHECK (length(btrim(schedule_type)) > 0),
  ps_no VARCHAR(60) NOT NULL,
  company_name VARCHAR(255) NOT NULL,
  products_items TEXT NOT NULL,
  location TEXT NOT NULL,
  pic VARCHAR(150),
  contact_number VARCHAR(80),
  assigned_role VARCHAR(40)
    CHECK (assigned_role IN ('Driver', 'Technician', 'Engineer', 'Warehouse')),
  assigned_person VARCHAR(150),
  input_by BIGINT NOT NULL REFERENCES users(id),
  status VARCHAR(40) NOT NULL DEFAULT 'Submitted'
    CHECK (status IN ('Submitted', 'Pending', 'Ready to Ship', 'In Progress', 'Completed', 'Carried Forward', 'Cancelled')),
  priority VARCHAR(20) NOT NULL DEFAULT 'Normal'
    CHECK (priority IN ('Low', 'Normal', 'High', 'Urgent')),
  remarks TEXT,
  field_sync_status VARCHAR(50) NOT NULL DEFAULT 'Not Sent'
    CHECK (field_sync_status IN (
      'Not Sent',
      'Sent to Field Platform',
      'Accepted',
      'In Progress',
      'Completed',
      'Issue Reported',
      'Carried Forward'
    )),
  created_by BIGINT NOT NULL REFERENCES users(id),
  updated_by BIGINT NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE notifications (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(160) NOT NULL,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE activity_logs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  module_name VARCHAR(80) NOT NULL,
  record_id BIGINT,
  action VARCHAR(100) NOT NULL,
  old_value JSONB,
  new_value JSONB,
  performed_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE role_permissions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  role VARCHAR(40) NOT NULL
    CHECK (role IN ('Sales', 'Warehouse', 'Management', 'Admin')),
  permission_name VARCHAR(100) NOT NULL,
  is_allowed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_role_permission UNIQUE (role, permission_name)
);

CREATE TABLE user_permission_overrides (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_name VARCHAR(100) NOT NULL,
  is_allowed BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_user_permission_override UNIQUE (user_id, permission_name)
);

CREATE TABLE auto_mail_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  boss_email TEXT NOT NULL DEFAULT 'itsupportdatacom@gmail.com',
  cc_email TEXT NOT NULL DEFAULT 'funz.foong@dcom.com.sg',
  email_subject TEXT NOT NULL DEFAULT 'Datacom Daily Schedule Report',
  send_time VARCHAR(5) NOT NULL DEFAULT '17:30',
  timezone TEXT NOT NULL DEFAULT 'Asia/Singapore',
  weekday_only BOOLEAN NOT NULL DEFAULT FALSE,
  saturday_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  saturday_send_time VARCHAR(5) NOT NULL DEFAULT '12:30',
  report_date_offset_days INTEGER NOT NULL DEFAULT 1,
  last_sent_date TEXT,
  saturday_last_sent_date TEXT,
  updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_users_status_role
  ON users (status, role);

CREATE INDEX idx_schedules_date_time
  ON schedules (schedule_date, requested_time);

CREATE INDEX idx_schedules_status_date
  ON schedules (status, schedule_date);

CREATE INDEX idx_schedules_type_date
  ON schedules (schedule_type, schedule_date);

CREATE INDEX idx_schedules_ps_no
  ON schedules (ps_no);

CREATE INDEX idx_schedules_input_by_date
  ON schedules (input_by, schedule_date);

CREATE INDEX idx_schedules_field_sync_status
  ON schedules (field_sync_status);

CREATE INDEX idx_notifications_user_read_created
  ON notifications (user_id, is_read, created_at DESC);

CREATE INDEX idx_activity_logs_module_record
  ON activity_logs (module_name, record_id);

CREATE INDEX idx_activity_logs_created_at
  ON activity_logs (created_at DESC);

COMMIT;
