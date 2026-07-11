"use strict";

const nodemailer = require("nodemailer");

const defaultSettings = {
  enabled: true,
  bossEmail: "itsupportdatacom@gmail.com",
  ccEmail: "",
  emailSubject: "Datacom Daily Schedule Report",
  sendTime: "17:30",
  readyTime: "18:30",
  timezone: "Asia/Singapore",
  weekdayOnly: true,
  saturdayEnabled: true,
  saturdaySendTime: "12:30",
  saturdayReadyTime: "13:30",
  reportDateOffsetDays: 1
};

const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
let schedulerTimer = null;
let schedulerRunning = false;

function requiredText(value) {
  return typeof value === "string" && value.trim() !== "";
}

function normalizeEmailList(value) {
  return String(value || "")
    .split(/[;,]/)
    .map((email) => email.trim())
    .filter(Boolean)
    .join(", ");
}

function isEmailList(value) {
  if (!requiredText(value)) {
    return false;
  }
  return normalizeEmailList(value)
    .split(", ")
    .every((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email));
}

function isOptionalEmailList(value) {
  return !requiredText(value) || isEmailList(value);
}

function validSendTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || ""));
}

function firstBodyValue(body, names, fallback) {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(body, name)) {
      return body[name];
    }
  }
  return fallback;
}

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

function displayDate(isoDate) {
  const [year, month, day] = String(isoDate).split("-").map(Number);
  if (!year || !month || !day) {
    return isoDate;
  }
  return `${String(day).padStart(2, "0")} ${monthNames[month - 1]} ${year}`;
}

function addDaysToIsoDate(isoDate, offsetDays) {
  const [year, month, day] = String(isoDate).split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

function isTimeAtOrAfter(time, targetTime) {
  return String(time || "") >= String(targetTime || "");
}

function getAutoMailStatus(row) {
  const settings = {
    enabled: row?.enabled ?? defaultSettings.enabled,
    lastSentDate: row?.last_sent_date || null,
    saturdayLastSentDate: row?.saturday_last_sent_date || null,
    lastStatus: row?.last_status || null,
    lastStatusAt: row?.last_status_at || null,
    lastMailSentAt: row?.last_mail_sent_at || null
  };
  const now = singaporeDateParts();

  if (!settings.enabled) {
    return {
      lastStatus: "Auto mail disabled.",
      lastStatusAt: settings.lastStatusAt,
      lastMailSentAt: settings.lastMailSentAt,
      nextStatus: "Enable auto mail when ready."
    };
  }

  if (settings.saturdayLastSentDate === now.date) {
    const ready = isTimeAtOrAfter(now.time, defaultSettings.saturdayReadyTime);
    return {
      lastStatus: ready ? "Ready for next mail." : "Saturday mail sent successfully.",
      lastStatusAt: settings.lastStatusAt,
      lastMailSentAt: settings.lastMailSentAt,
      nextStatus: ready ? "Ready for next scheduled mail." : `Ready after ${defaultSettings.saturdayReadyTime}.`
    };
  }

  if (settings.lastSentDate === now.date) {
    const ready = isTimeAtOrAfter(now.time, defaultSettings.readyTime);
    return {
      lastStatus: ready ? "Ready for next mail." : "Daily mail sent successfully.",
      lastStatusAt: settings.lastStatusAt,
      lastMailSentAt: settings.lastMailSentAt,
      nextStatus: ready ? "Ready for next scheduled mail." : `Ready after ${defaultSettings.readyTime}.`
    };
  }

  return {
    lastStatus: settings.lastStatus || "Ready for next mail.",
    lastStatusAt: settings.lastStatusAt,
    lastMailSentAt: settings.lastMailSentAt,
    nextStatus: "Ready for next scheduled mail."
  };
}

function toSettings(row) {
  const status = getAutoMailStatus(row);
  return {
    enabled: row?.enabled ?? defaultSettings.enabled,
    bossEmail: row?.boss_email || defaultSettings.bossEmail,
    ccEmail: row?.cc_email ?? defaultSettings.ccEmail,
    emailSubject: row?.email_subject || defaultSettings.emailSubject,
    sendTime: row?.send_time || defaultSettings.sendTime,
    timezone: row?.timezone || defaultSettings.timezone,
    weekdayOnly: row?.weekday_only ?? defaultSettings.weekdayOnly,
    saturdayEnabled: row?.saturday_enabled ?? defaultSettings.saturdayEnabled,
    saturdaySendTime: row?.saturday_send_time || defaultSettings.saturdaySendTime,
    reportDateOffsetDays: Number(row?.report_date_offset_days ?? defaultSettings.reportDateOffsetDays),
    lastSentDate: row?.last_sent_date || null,
    saturdayLastSentDate: row?.saturday_last_sent_date || null,
    lastStatus: status.lastStatus,
    lastStatusAt: status.lastStatusAt,
    lastMailSentAt: status.lastMailSentAt,
    nextStatus: status.nextStatus,
    readyTime: defaultSettings.readyTime,
    saturdayReadyTime: defaultSettings.saturdayReadyTime
  };
}

async function ensureAutoMailSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS auto_mail_settings (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      boss_email TEXT NOT NULL DEFAULT 'itsupportdatacom@gmail.com',
      cc_email TEXT NOT NULL DEFAULT 'funz.foong@dcom.com.sg',
      email_subject TEXT NOT NULL DEFAULT 'Datacom Daily Schedule Report',
      send_time VARCHAR(5) NOT NULL DEFAULT '17:30',
      timezone TEXT NOT NULL DEFAULT 'Asia/Singapore',
      weekday_only BOOLEAN NOT NULL DEFAULT TRUE,
      saturday_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      saturday_send_time VARCHAR(5) NOT NULL DEFAULT '12:30',
      report_date_offset_days INTEGER NOT NULL DEFAULT 1,
      last_sent_date TEXT,
      saturday_last_sent_date TEXT,
      last_status TEXT,
      last_status_at TIMESTAMPTZ,
      last_mail_sent_at TIMESTAMPTZ,
      updated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    ALTER TABLE auto_mail_settings
      ADD COLUMN IF NOT EXISTS email_subject TEXT NOT NULL DEFAULT 'Datacom Daily Schedule Report'
  `);
  await pool.query(`
    ALTER TABLE auto_mail_settings
      ADD COLUMN IF NOT EXISTS saturday_enabled BOOLEAN NOT NULL DEFAULT TRUE
  `);
  await pool.query(`
    ALTER TABLE auto_mail_settings
      ADD COLUMN IF NOT EXISTS saturday_send_time VARCHAR(5) NOT NULL DEFAULT '12:30'
  `);
  await pool.query(`
    ALTER TABLE auto_mail_settings
      ADD COLUMN IF NOT EXISTS saturday_last_sent_date TEXT
  `);
  await pool.query(`
    ALTER TABLE auto_mail_settings
      ADD COLUMN IF NOT EXISTS report_date_offset_days INTEGER NOT NULL DEFAULT 1
  `);
  await pool.query(`
    ALTER TABLE auto_mail_settings
      ADD COLUMN IF NOT EXISTS last_status TEXT
  `);
  await pool.query(`
    ALTER TABLE auto_mail_settings
      ADD COLUMN IF NOT EXISTS last_status_at TIMESTAMPTZ
  `);
  await pool.query(`
    ALTER TABLE auto_mail_settings
      ADD COLUMN IF NOT EXISTS last_mail_sent_at TIMESTAMPTZ
  `);
  await pool.query(`
    ALTER TABLE auto_mail_settings
      ALTER COLUMN weekday_only SET DEFAULT TRUE
  `);
  await pool.query(`
    ALTER TABLE auto_mail_settings
      ALTER COLUMN saturday_enabled SET DEFAULT TRUE
  `);
  await pool.query(`
    INSERT INTO auto_mail_settings (id)
    VALUES (1)
    ON CONFLICT (id) DO NOTHING
  `);
}

async function getAutoMailSettings(pool) {
  const result = await pool.query("SELECT * FROM auto_mail_settings WHERE id = 1");
  return toSettings(result.rows[0]);
}

async function updateAutoMailSettings(pool, body, userId) {
  const settings = {
    enabled: typeof body.enabled === "boolean" ? body.enabled : defaultSettings.enabled,
    bossEmail: normalizeEmailList(firstBodyValue(body, ["bossEmail", "boss_email", "bossMail", "boss_mail", "toEmail", "to_email"], defaultSettings.bossEmail)),
    ccEmail: normalizeEmailList(firstBodyValue(body, ["ccEmail", "cc_email"], "")),
    emailSubject: String(firstBodyValue(body, ["emailSubject", "email_subject", "subject"], defaultSettings.emailSubject)).trim(),
    sendTime: String(firstBodyValue(body, ["sendTime", "send_time"], defaultSettings.sendTime)).trim(),
    timezone: String(firstBodyValue(body, ["timezone"], defaultSettings.timezone)).trim() || defaultSettings.timezone,
    weekdayOnly: Boolean(firstBodyValue(body, ["weekdayOnly", "weekday_only"], defaultSettings.weekdayOnly)),
    saturdayEnabled: Boolean(firstBodyValue(body, ["saturdayEnabled", "saturday_enabled"], defaultSettings.saturdayEnabled)),
    saturdaySendTime: String(firstBodyValue(body, ["saturdaySendTime", "saturday_send_time"], defaultSettings.saturdaySendTime)).trim(),
    reportDateOffsetDays: Number(firstBodyValue(body, ["reportDateOffsetDays", "report_date_offset_days"], defaultSettings.reportDateOffsetDays))
  };

  if (!isEmailList(settings.bossEmail)) {
    const error = new Error("Boss email is required and must be valid.");
    error.statusCode = 400;
    throw error;
  }
  if (!isOptionalEmailList(settings.ccEmail)) {
    const error = new Error("CC email must be valid.");
    error.statusCode = 400;
    throw error;
  }
  if (!requiredText(settings.emailSubject) || settings.emailSubject.length > 160) {
    const error = new Error("Email subject is required and must be 160 characters or fewer.");
    error.statusCode = 400;
    throw error;
  }
  if (!validSendTime(settings.sendTime)) {
    const error = new Error("Send time must use HH:mm format.");
    error.statusCode = 400;
    throw error;
  }
  if (!validSendTime(settings.saturdaySendTime)) {
    const error = new Error("Saturday send time must use HH:mm format.");
    error.statusCode = 400;
    throw error;
  }
  if (settings.timezone !== "Asia/Singapore") {
    const error = new Error("Only Asia/Singapore timezone is supported.");
    error.statusCode = 400;
    throw error;
  }
  if (!Number.isInteger(settings.reportDateOffsetDays) || settings.reportDateOffsetDays < 0 || settings.reportDateOffsetDays > 7) {
    const error = new Error("Report date offset must be an integer from 0 to 7.");
    error.statusCode = 400;
    throw error;
  }

  const result = await pool.query(
    `UPDATE auto_mail_settings
        SET enabled = $1,
            boss_email = $2,
            cc_email = $3,
            email_subject = $4,
            send_time = $5,
            timezone = $6,
            weekday_only = $7,
            saturday_enabled = $8,
            saturday_send_time = $9,
            report_date_offset_days = $10,
            updated_by = $11,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
      RETURNING *`,
    [
      settings.enabled,
      settings.bossEmail,
      settings.ccEmail,
      settings.emailSubject,
      settings.sendTime,
      settings.timezone,
      settings.weekdayOnly,
      settings.saturdayEnabled,
      settings.saturdaySendTime,
      settings.reportDateOffsetDays,
      userId
    ]
  );
  return toSettings(result.rows[0]);
}

async function getSchedulesForDate(pool, isoDate) {
  const result = await pool.query(
    `SELECT s.schedule_date::text AS date,
            s.requested_time::text AS requested_time,
            s.schedule_type,
            s.ps_no,
            s.company_name,
            s.products_items,
            s.location,
            s.assigned_role,
            s.assigned_person,
            s.status,
            s.remarks,
            input_user.username AS input_by_name
       FROM schedules s
      JOIN users input_user ON input_user.id = s.input_by
      WHERE s.schedule_date::text = $1
        AND s.schedule_date::text <> 'TBA'
        AND s.requested_time::text <> 'TBA'
        AND s.status <> 'Pending'
      ORDER BY s.requested_time, s.ps_no`,
    [isoDate]
  );
  return result.rows;
}

function createMailBody(schedules, isoDate, emailSubject = defaultSettings.emailSubject) {
  const dateLabel = displayDate(isoDate);
  const heading = `${emailSubject} - ${dateLabel}`;
  if (!schedules.length) {
    return {
      text: `${heading}\n\nTomorrow no schedule.`,
      html: `<h2>${escapeHtml(heading)}</h2><p>Tomorrow no schedule.</p>`
    };
  }

  const lines = schedules.map((schedule, index) => [
    `${index + 1}. ${schedule.ps_no} - ${schedule.company_name}`,
    `   Time: ${schedule.requested_time}`,
    `   Type: ${schedule.schedule_type}`,
    `   Products / Items: ${schedule.products_items}`,
    `   Location: ${schedule.location}`,
    `   Assigned: ${schedule.assigned_role || "-"} / ${schedule.assigned_person || "-"}`,
    `   Status: ${schedule.status}`,
    `   Input By: ${schedule.input_by_name}`,
    `   Remarks: ${schedule.remarks || "-"}`
  ].join("\n"));

  const rows = schedules.map((schedule) => `
    <tr>
      <td>${escapeHtml(schedule.requested_time)}</td>
      <td>${escapeHtml(schedule.ps_no)}</td>
      <td>${escapeHtml(schedule.company_name)}</td>
      <td>${escapeHtml(schedule.schedule_type)}</td>
      <td>${escapeHtml(schedule.products_items)}</td>
      <td>${escapeHtml(schedule.location)}</td>
      <td>${escapeHtml(schedule.assigned_role || "-")} / ${escapeHtml(schedule.assigned_person || "-")}</td>
      <td>${escapeHtml(schedule.status)}</td>
    </tr>
  `).join("");

  return {
    text: `${heading}\n\n${lines.join("\n\n")}`,
    html: `
      <h2>${escapeHtml(heading)}</h2>
      <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px;">
        <thead>
          <tr>
            <th>Time</th>
            <th>Reference</th>
            <th>Company</th>
            <th>Type</th>
            <th>Products / Items</th>
            <th>Location</th>
            <th>Assigned</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `
  };
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function createTransporter() {
  const host = process.env.SMTP_HOST || "smtp.gmail.com";
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER || process.env.SMTP_FROM;
  const pass = process.env.SMTP_PASS;
  if (!requiredText(user) || !requiredText(pass)) {
    const error = new Error("SMTP_USER and SMTP_PASS must be configured before sending mail.");
    error.statusCode = 500;
    throw error;
  }
  return nodemailer.createTransport({
    host,
    port,
    secure: String(process.env.SMTP_SECURE || "false").toLowerCase() === "true",
    connectionTimeout: Number(process.env.SMTP_CONNECTION_TIMEOUT_MS || 15000),
    greetingTimeout: Number(process.env.SMTP_GREETING_TIMEOUT_MS || 15000),
    socketTimeout: Number(process.env.SMTP_SOCKET_TIMEOUT_MS || 30000),
    auth: { user, pass }
  });
}

async function sendDailyScheduleMail(pool, options = {}) {
  const settings = await getAutoMailSettings(pool);
  const sendDate = options.sendDate || options.date || singaporeDateParts().date;
  const offsetDays = Number(options.reportDateOffsetDays ?? settings.reportDateOffsetDays);
  const isoDate = options.scheduleDate || addDaysToIsoDate(sendDate, offsetDays);
  const toEmail = normalizeEmailList(options.toEmail || settings.bossEmail);
  const ccEmail = normalizeEmailList(options.ccEmail ?? settings.ccEmail);
  if (!isEmailList(toEmail)) {
    const error = new Error("Recipient email is required and must be valid.");
    error.statusCode = 400;
    throw error;
  }
  if (!isOptionalEmailList(ccEmail)) {
    const error = new Error("CC email must be valid.");
    error.statusCode = 400;
    throw error;
  }
  const schedules = await getSchedulesForDate(pool, isoDate);
  const dateLabel = displayDate(isoDate);
  const subject = `${settings.emailSubject} - ${dateLabel}`;
  const mailBody = createMailBody(schedules, isoDate, settings.emailSubject);
  const transporter = createTransporter();
  const info = await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: toEmail,
    cc: ccEmail || undefined,
    subject,
    text: mailBody.text,
    html: mailBody.html
  });
  return {
    messageId: info.messageId,
    date: isoDate,
    sendDate,
    scheduleCount: schedules.length,
    message: "Mail sent successfully."
  };
}

async function markAutoMailSent(pool, isoDate, reportType = "daily") {
  const column = reportType === "saturday" ? "saturday_last_sent_date" : "last_sent_date";
  const status = reportType === "saturday" ? "Saturday mail sent successfully." : "Daily mail sent successfully.";
  await pool.query(
    `UPDATE auto_mail_settings
        SET ${column} = $1,
            last_status = $2,
            last_status_at = CURRENT_TIMESTAMP,
            last_mail_sent_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = 1`,
    [isoDate, status]
  );
}

function getReportDateOffsetDays(settings, reportType) {
  if (reportType === "saturday") {
    return 2;
  }
  return settings.reportDateOffsetDays;
}

function getDueReportType(settings, now) {
  const isSaturday = now.weekday === "Sat";
  const isSunday = now.weekday === "Sun";
  if (isSaturday && settings.saturdayEnabled) {
    if (settings.saturdaySendTime !== now.time) {
      return null;
    }
    return settings.saturdayLastSentDate === now.date ? null : "saturday";
  }
  if (isSunday && settings.weekdayOnly) {
    return null;
  }
  if (isSaturday && settings.weekdayOnly) {
    return null;
  }
  if (settings.sendTime !== now.time) {
    return null;
  }
  return settings.lastSentDate === now.date ? null : "daily";
}

function startAutoMailScheduler(pool) {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
  }
  schedulerTimer = setInterval(async () => {
    if (schedulerRunning) {
      return;
    }
    schedulerRunning = true;
    try {
      const settings = await getAutoMailSettings(pool);
      const now = singaporeDateParts();
      if (!settings.enabled || settings.timezone !== "Asia/Singapore") {
        return;
      }
      const reportType = getDueReportType(settings, now);
      if (!reportType) {
        return;
      }
      const result = await sendDailyScheduleMail(pool, {
        sendDate: now.date,
        reportDateOffsetDays: getReportDateOffsetDays(settings, reportType)
      });
      await markAutoMailSent(pool, now.date, reportType);
      console.log(`Auto Mail sent ${reportType} schedule report for ${result.date}`);
    } catch (error) {
      console.error("Auto Mail scheduler error:", error.message);
    } finally {
      schedulerRunning = false;
    }
  }, 60 * 1000);
  if (schedulerTimer.unref) {
    schedulerTimer.unref();
  }
}

module.exports = {
  ensureAutoMailSchema,
  getAutoMailSettings,
  updateAutoMailSettings,
  sendDailyScheduleMail,
  startAutoMailScheduler,
  _internals: {
    firstBodyValue,
    normalizeEmailList
  }
};
