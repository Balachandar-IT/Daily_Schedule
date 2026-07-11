"use strict";

const http = require("http");
const { exec } = require("child_process");

const CHECK_URL = process.env.WATCHDOG_URL || "http://127.0.0.1:5001/api/health";
const PM2_PROCESS_NAME = process.env.WATCHDOG_PM2_NAME || "dataCom-backend2";
const CHECK_INTERVAL_MS = Number(process.env.WATCHDOG_INTERVAL_MS) || 30000;
const MAX_FAILURES = Number(process.env.WATCHDOG_MAX_FAILURES) || 3;

let failureCount = 0;
let restarting = false;

function checkBackend() {
  const request = http.get(CHECK_URL, (response) => {
    response.resume();

    if (response.statusCode >= 200 && response.statusCode < 500) {
      failureCount = 0;
      return;
    }

    recordFailure(`Unexpected status code: ${response.statusCode}`);
  });

  request.setTimeout(10000, () => {
    request.destroy(new Error("Health check timed out"));
  });

  request.on("error", (error) => {
    recordFailure(error.message);
  });
}

function recordFailure(reason) {
  failureCount += 1;
  console.log(
    `[watchdog] ${new Date().toISOString()} failure ${failureCount}/${MAX_FAILURES}: ${reason}`
  );

  if (failureCount >= MAX_FAILURES) {
    restartBackend();
  }
}

function restartBackend() {
  if (restarting) {
    return;
  }

  restarting = true;
  console.log(`[watchdog] Restarting PM2 process: ${PM2_PROCESS_NAME}`);

  exec(`pm2 restart ${PM2_PROCESS_NAME}`, (error, stdout, stderr) => {
    if (stdout) {
      console.log(stdout.trim());
    }
    if (stderr) {
      console.error(stderr.trim());
    }
    if (error) {
      console.error(`[watchdog] Restart failed: ${error.message}`);
    } else {
      failureCount = 0;
    }
    restarting = false;
  });
}

console.log(
  `[watchdog] Monitoring ${CHECK_URL}; restarting ${PM2_PROCESS_NAME} after ${MAX_FAILURES} failures.`
);

checkBackend();
setInterval(checkBackend, CHECK_INTERVAL_MS);
