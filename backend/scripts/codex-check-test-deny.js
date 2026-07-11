"use strict";

require("dotenv").config();

const http = require("http");
const { Pool } = require("pg");
const { signToken } = require("../auth");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

function requestJson(path, token) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      hostname: "127.0.0.1",
      port: 5001,
      path,
      headers: { Authorization: `Bearer ${token}` }
    }, (response) => {
      let body = "";
      response.on("data", (chunk) => {
        body += chunk;
      });
      response.on("end", () => {
        resolve({ statusCode: response.statusCode, body: JSON.parse(body) });
      });
    });
    request.on("error", reject);
  });
}

(async () => {
  const userResult = await pool.query("SELECT id, username, role, status FROM users WHERE username = 'test'");
  const user = userResult.rows[0];
  const overrides = await pool.query(
    "SELECT permission_name, is_allowed FROM user_permission_overrides WHERE user_id = $1 ORDER BY permission_name",
    [user.id]
  );
  const session = await requestJson("/api/session", signToken(user));
  console.log(JSON.stringify({ user, overrides: overrides.rows, session: session.body.user }, null, 2));
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
