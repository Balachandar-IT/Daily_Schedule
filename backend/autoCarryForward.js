"use strict";

const defaultSettings = {
  enabled: true,
  runTime: "17:35",
  saturdayRunTime: "12:35",
  timezone: "Asia/Singapore"
};

const carryForwardStatus = "Carried Forward";
let schedulerTimer = null;
let schedulerRunning = false;
let lastRunDate = null;

function singaporeDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Singapore",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short"
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    weekday: parts.weekday
  };
}

function addDaysToIsoDate(isoDate, offsetDays) {
  const [year, month, day] = String(isoDate).split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function nextBusinessDate(isoDate) {
  let nextDate = addDaysToIsoDate(isoDate, 1);
  while (getIsoWeekday(nextDate) === "Sun") {
    nextDate = addDaysToIsoDate(nextDate, 1);
  }
  return nextDate;
}

function getIsoWeekday(isoDate) {
  const [year, month, day] = String(isoDate).split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getUTCDay()];
}

async function ensureAutoCarryForwardSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS auto_carry_forward_runs (
      run_date TEXT PRIMARY KEY,
      target_date TEXT NOT NULL,
      moved_count INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

async function getSystemUserId(client) {
  const result = await client.query(`
    SELECT id
      FROM users
     WHERE status = 'Active'
     ORDER BY CASE WHEN role = 'Admin' THEN 0 ELSE 1 END, id
     LIMIT 1
  `);
  if (result.rows[0]) {
    return result.rows[0].id;
  }

  const fallback = await client.query("SELECT id FROM users ORDER BY id LIMIT 1");
  return fallback.rows[0]?.id || null;
}

async function autoCarryForwardSchedules(pool, options = {}) {
  const runDate = options.runDate || singaporeDateParts().date;
  const targetDate = options.targetDate || nextBusinessDate(runDate);
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const systemUserId = await getSystemUserId(client);
    if (!systemUserId) {
      throw new Error("No user exists for automatic carry-forward audit fields.");
    }

    const schedules = await client.query(
      `SELECT *
        FROM schedules
        WHERE schedule_date = $1
          AND status = $2
          AND requested_time <> 'TBA'
        ORDER BY requested_time, id
        FOR UPDATE`,
      [runDate, carryForwardStatus]
    );

    let movedCount = 0;
    for (const schedule of schedules.rows) {
      const duplicate = await client.query(
        `SELECT id
           FROM schedules
          WHERE schedule_date = $1
            AND ps_no = $2
            AND remarks = $3
          LIMIT 1`,
        [targetDate, schedule.ps_no, `Auto carried forward from schedule #${schedule.id}`]
      );
      if (duplicate.rowCount) {
        continue;
      }

      await client.query(
        `UPDATE schedules
            SET status = 'Carried Forward',
                field_sync_status = 'Carried Forward',
                remarks = $1,
                updated_by = $2,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = $3`,
        [`Auto carried forward to ${targetDate}`, systemUserId, schedule.id]
      );

      await client.query(
        `INSERT INTO schedules
          (schedule_date, requested_time, schedule_type, ps_no, company_name, products_items, location,
           pic, contact_number, assigned_role, assigned_person, input_by, status, remarks, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Carried Forward', $13, $14, $14)`,
        [
          targetDate,
          schedule.requested_time,
          schedule.schedule_type,
          schedule.ps_no,
          schedule.company_name,
          schedule.products_items,
          schedule.location,
          schedule.pic,
          schedule.contact_number,
          schedule.assigned_role,
          schedule.assigned_person,
          schedule.input_by,
          `Auto carried forward from schedule #${schedule.id}`,
          systemUserId
        ]
      );

      await client.query(
        `INSERT INTO activity_logs
          (module_name, record_id, action, old_value, new_value, performed_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          "Schedules",
          schedule.id,
          "Schedule Auto Carried Forward",
          { status: schedule.status, date: schedule.schedule_date },
          { status: "Carried Forward", date: targetDate },
          systemUserId
        ]
      );
      movedCount += 1;
    }

    await client.query(
      `INSERT INTO auto_carry_forward_runs (run_date, target_date, moved_count)
       VALUES ($1, $2, $3)
       ON CONFLICT (run_date) DO UPDATE
          SET target_date = EXCLUDED.target_date,
              moved_count = auto_carry_forward_runs.moved_count + EXCLUDED.moved_count`,
      [runDate, targetDate, movedCount]
    );

    if (movedCount > 0) {
      await client.query(
        `INSERT INTO notifications (user_id, title, message)
         SELECT id, $1, $2
           FROM users
          WHERE status = 'Active'`,
        [
          "Schedules auto carried forward",
          `${movedCount} unfinished schedule(s) moved from ${runDate} to ${targetDate}.`
        ]
      );
    }

    await client.query("COMMIT");
    return { runDate, targetDate, movedCount };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function startAutoCarryForwardScheduler(pool, settings = {}) {
  const enabledSetting = process.env.AUTO_CARRY_FORWARD_ENABLED ?? settings.enabled ?? defaultSettings.enabled;
  const schedulerSettings = {
    ...defaultSettings,
    ...settings,
    enabled: String(enabledSetting) !== "false",
    runTime: process.env.AUTO_CARRY_FORWARD_TIME || settings.runTime || defaultSettings.runTime,
    saturdayRunTime: process.env.AUTO_CARRY_FORWARD_SATURDAY_TIME || settings.saturdayRunTime || defaultSettings.saturdayRunTime
  };

  if (schedulerTimer) {
    clearInterval(schedulerTimer);
  }

  schedulerTimer = setInterval(async () => {
    if (schedulerRunning || !schedulerSettings.enabled) {
      return;
    }

    const now = singaporeDateParts();
    const dueTime = now.weekday === "Sat" ? schedulerSettings.saturdayRunTime : schedulerSettings.runTime;
    if (now.time !== dueTime || now.weekday === "Sun" || lastRunDate === now.date) {
      return;
    }

    schedulerRunning = true;
    try {
      const reportDate = nextBusinessDate(now.date);
      const result = await autoCarryForwardSchedules(pool, { runDate: reportDate });
      lastRunDate = now.date;
      console.log(
        `Auto carry-forward processed ${result.movedCount} schedule(s) from ${result.runDate} to ${result.targetDate}.`
      );
    } catch (error) {
      console.error("Auto carry-forward scheduler error:", error.message);
    } finally {
      schedulerRunning = false;
    }
  }, 60 * 1000);

  if (schedulerTimer.unref) {
    schedulerTimer.unref();
  }
}

module.exports = {
  ensureAutoCarryForwardSchema,
  autoCarryForwardSchedules,
  startAutoCarryForwardScheduler,
  nextBusinessDate
};
