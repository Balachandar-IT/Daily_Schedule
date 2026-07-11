const { hashPassword } = require('./auth');
const { Pool } = require('pg');
require('dotenv').config();

async function createAdmin() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const hashed = hashPassword('admin123');
  await pool.query(
    `INSERT INTO users (username, password_hash, role, status)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, status = EXCLUDED.status`,
    ['Admin', hashed, 'Admin', 'Active']
  );
  console.log('Admin user created with username Admin, password admin123');
  await pool.end();
}
createAdmin().catch(console.error);