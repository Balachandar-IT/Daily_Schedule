"use strict";

const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const path = require("path");

dotenv.config();

const { pool, testConnection } = require("./db");
const { registerRoutes } = require("./routes");
const { ensureAutoMailSchema, startAutoMailScheduler } = require("./autoMail");
const { ensureAutoCarryForwardSchema, startAutoCarryForwardScheduler } = require("./autoCarryForward");

const app = express();
const port = Number(process.env.PORT) || 5001;
const frontendPath = path.join(__dirname, "..", "frontend");

// ==================== DATABASE SCHEMA ENSURE ====================
async function ensureScheduleWorkflowSchema() {
  if (!process.env.DATABASE_URL) {
    console.log("No DATABASE_URL, skipping schema migration");
    return;
  }
  try {
    // Ensure users table has status column (for approval workflow)
    const hasStatusColumn = await pool.query(`
      SELECT column_name FROM information_schema.columns 
      WHERE table_name = 'users' AND column_name = 'status'
    `);
    if (hasStatusColumn.rows.length === 0) {
      await pool.query(`
        ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'Pending Approval'
      `);
      console.log("Added status column to users table");
    }

    // Existing schedule table adjustments (unchanged)
    await pool.query(`
      ALTER TABLE schedules
        ALTER COLUMN schedule_date TYPE TEXT USING schedule_date::text,
        ALTER COLUMN requested_time TYPE TEXT USING requested_time::text,
        ALTER COLUMN assigned_role DROP NOT NULL,
        ALTER COLUMN assigned_person DROP NOT NULL
    `);
    await pool.query(`
      ALTER TABLE schedules
        ADD COLUMN IF NOT EXISTS pic VARCHAR(150),
        ADD COLUMN IF NOT EXISTS contact_number VARCHAR(80)
    `);
    await pool.query("ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_schedule_type_check");
    await pool.query("ALTER TABLE schedules DROP CONSTRAINT IF EXISTS schedules_status_check");
    await pool.query("ALTER TABLE schedules ALTER COLUMN status SET DEFAULT 'Submitted'");
    await pool.query(`
      ALTER TABLE schedules
        ADD CONSTRAINT schedules_schedule_type_check
        CHECK (length(btrim(schedule_type)) > 0)
    `);
    await pool.query(`
      ALTER TABLE schedules
        ADD CONSTRAINT schedules_status_check
        CHECK (status IN (
          'Submitted',
          'Pending',
          'Ready to Ship',
          'In Progress',
          'Completed',
          'Carried Forward',
          'Cancelled'
        ))
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_permission_overrides (
        id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        permission_name VARCHAR(100) NOT NULL,
        is_allowed BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_user_permission_override UNIQUE (user_id, permission_name)
      )
    `);
    await pool.query(`
      ALTER TABLE user_permission_overrides
        ADD COLUMN IF NOT EXISTS is_allowed BOOLEAN NOT NULL DEFAULT TRUE
    `);
    await ensureAutoMailSchema(pool);
    await ensureAutoCarryForwardSchema(pool);
  } catch (err) {
    console.error("Schema migration error:", err.message);
  }
}

// ==================== MIDDLEWARE ====================
app.use(cors({
  origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",").map((origin) => origin.trim()) : true
}));
app.use(express.json());

// ==================== AUTHENTICATION ROUTES ====================

// Signup – creates user with 'Pending Approval' status
app.post("/api/legacy-auth/signup", async (req, res) => {
  return res.status(410).json({ message: "Use /api/auth/signup." });
  try {
    const { username, password, role } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: "Username and password are required" });
    }

    // Check if user already exists
    const existingUser = await pool.query(
      "SELECT id FROM users WHERE username = $1",
      [username]
    );
    if (existingUser.rows.length > 0) {
      return res.status(409).json({ error: "Username already taken" });
    }

    // Hash password
    const saltRounds = 10;
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    // Insert new user (status defaults to 'Pending Approval')
    const newUser = await pool.query(
      `INSERT INTO users (username, password_hash, role, status, created_at)
       VALUES ($1, $2, $3, 'Pending Approval', NOW())
       RETURNING id, username, role, status, created_at`,
      [username, hashedPassword, role || "user"]
    );

    const user = newUser.rows[0];
    // Do NOT generate token for pending approval users
    res.status(201).json({
      success: true,
      message: "Account created. Admin approval required before login.",
      user: { id: user.id, username: user.username, role: user.role, status: user.status }
    });
  } catch (error) {
    console.error("Signup error:", error.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Login – only if status = 'Active'
app.post("/api/legacy-auth/login", async (req, res) => {
  return res.status(410).json({ message: "Use /api/auth/login." });
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: "Username and password are required" });
    }

    // Find user by username
    const userResult = await pool.query(
      "SELECT id, username, password_hash, role, status FROM users WHERE username = $1",
      [username]
    );
    if (userResult.rows.length === 0) {
      return res.status(401).json({ error: "Invalid username or password" });
    }

    const user = userResult.rows[0];
    // Check approval status
    if (user.status !== "Active") {
      return res.status(401).json({ error: "Account pending approval. Please contact admin." });
    }

    // Compare password
    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ error: "Invalid username or password" });
    }

    // Generate JWT token
    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role },
      JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.json({
      success: true,
      user: { id: user.id, username: user.username, role: user.role },
      token
    });
  } catch (error) {
    console.error("Login error:", error.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ==================== UTILITY / HEALTH ROUTES ====================
app.get("/api/health", (req, res) => {
  res.json({ message: "Datacom Daily Schedule System backend is running." });
});

app.get("/api/test", (req, res) => {
  res.json({ message: "API test route is working." });
});

app.get("/api/db-test", async (req, res) => {
  try {
    await testConnection();
    res.json({ message: "Database connected successfully" });
  } catch (error) {
    console.error("Database connection test failed:", error.message);
    res.status(500).json({ message: "Database connection failed" });
  }
});

app.get("/api/tables", async (req, res) => {
  const expectedTables = ["users", "schedules", "notifications", "activity_logs", "role_permissions", "user_permission_overrides", "auto_mail_settings"];
  try {
    const result = await pool.query(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [expectedTables]
    );
    res.json({ tables: result.rows.map((row) => row.table_name) });
  } catch (error) {
    console.error("Table verification failed:", error.message);
    res.status(500).json({ message: "Unable to retrieve database tables" });
  }
});

// ==================== REGISTER OTHER ROUTES ====================
// This will include all CRUD routes for schedules, users, notifications, etc.
registerRoutes(app, pool);

// ==================== STATIC FILES & ERROR HANDLING ====================
app.get("/app-config.js", (req, res) => {
  res.type("text/javascript").send("window.DATACOM_CONFIG = { API_BASE_URL: '/api' };\n");
});
app.use("/assets", express.static(path.join(__dirname, "..", "assets")));
app.use(express.static(frontendPath));

// Global error handler
app.use((error, req, res, next) => {
  console.error("Request failed:", error.message);
  res.status(500).json({ message: "Unable to complete the request." });
});

// ==================== START SERVER ====================
async function startServer() {
  await ensureScheduleWorkflowSchema();
  startAutoMailScheduler(pool);
  startAutoCarryForwardScheduler(pool);
  app.listen(port, () => {
    console.log(`Backend server running at http://localhost:${port}`);
    console.log(`Health check: http://localhost:${port}/api/health`);
    console.log(`Login endpoint: http://localhost:${port}/api/auth/login`);
  });
}

startServer().catch((error) => {
  console.error("Unable to start backend server:", error.message);
  process.exit(1);
});
