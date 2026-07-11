  "use strict";

const { hashPassword, signToken, verifyPassword, verifyToken } = require("./auth");
const { getAutoMailSettings, updateAutoMailSettings, sendDailyScheduleMail } = require("./autoMail");
const { nextBusinessDate } = require("./autoCarryForward");

  const officeRoles = ["Sales", "Warehouse", "Management", "Admin"];
  const publicSignupRoles = ["Sales", "Warehouse", "Management"];
  const assignedRoles = ["Driver", "Technician", "Engineer", "Warehouse", "All Team", "Optional"];
  const scheduleStatuses = ["Submitted", "Pending", "Ready to Ship", "In Progress", "Completed", "Carried Forward", "Cancelled"];
  const anytimeRequestedTime = "Anytime (10am - 5pm)";
  const tbaValue = "TBA";
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const permissionFields = {
    viewOwnReport: "View Own Report",
    viewAllReports: "View All Reports",
    addSchedule: "Add Schedule",
    editSchedule: "Edit Schedule",
    deleteSchedule: "Delete Schedule",
    scheduleArrangement: "Schedule Arrangement",
    updateStatus: "Update Status",
    reassignJob: "Reassign Job",
    approveScheduleChanges: "Approve Schedule Changes",
    exportReports: "Export Reports",
    viewAuditLogs: "View Audit Logs",
    userManagement: "User Management",
    roleManagement: "Role Management",
    systemSettings: "System Settings",
    fieldPlatformAccess: "Field Platform Access",
    overrideLockedSchedule: "Override Locked Schedule",
    manageNotifications: "Manage Notifications"
  };
  const allPermissionNames = Object.values(permissionFields);
  const roleDefaultPermissions = {
    Sales: ["View Own Report", "Add Schedule", "Edit Schedule", "Manage Notifications"],
    Warehouse: [
      "View Own Report",
      "View All Reports",
      "Add Schedule",
      "Edit Schedule",
      "Schedule Arrangement",
      "Update Status",
      "Reassign Job",
      "Field Platform Access",
      "Export Reports",
      "Manage Notifications"
    ],
    Management: ["View Own Report", "View All Reports", "Update Status", "Export Reports", "Manage Notifications"],
    Admin: allPermissionNames
  };

  function asyncRoute(handler) {
    return (request, response, next) => Promise.resolve(handler(request, response, next)).catch(next);
  }

  function authenticate(pool) {
    return asyncRoute(async (request, response, next) => {
      const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
      const tokenUser = verifyToken(token);
      if (!tokenUser) {
        return response.status(401).json({ message: "Please sign in again." });
      }
      const result = await pool.query(
        "SELECT id, username, role FROM users WHERE id = $1 AND status = 'Active'",
        [tokenUser.id]
      );
      if (!result.rowCount) {
        return response.status(401).json({ message: "Please sign in again." });
      }
      const user = { ...result.rows[0], id: String(result.rows[0].id) };
      user.permissions = await getEffectivePermissions(pool, user);
      request.user = user;
      return next();
    });
  }

  function requireAdmin(request, response, next) {
    if (request.user.role !== "Admin") {
      return response.status(403).json({ message: "Admin access is required." });
    }
    return next();
  }

  function requirePermission(pool, permissionName) {
    return asyncRoute(async (request, response, next) => {
      if (!await hasPermission(pool, request.user, permissionName)) {
        return response.status(403).json({ message: `${permissionName} permission is required.` });
      }
      return next();
    });
  }

  function requiredText(value) {
    return typeof value === "string" && value.trim() !== "";
  }

  function displayScheduleDate(value) {
    if (value === tbaValue) {
      return tbaValue;
    }
    const [year, month, day] = String(value || "").split("-").map(Number);
    if (!year || !month || !day) {
      return value || tbaValue;
    }
    return `${String(day).padStart(2, "0")} ${monthNames[month - 1]} ${year}`;
  }

  function scheduleNotificationMessage(schedule, detail, username) {
    return [
      `Schedule Date: ${displayScheduleDate(schedule.date || schedule.schedule_date)}`,
      `Request Number: ${schedule.psNo || schedule.ps_no}`,
      `Requested Time: ${schedule.requestedTime || schedule.requested_time || tbaValue}`,
      detail,
      `Changed by ${username}.`
    ].filter(Boolean).join("\n");
  }

  function newScheduleNotificationMessage(schedule, username) {
    const lines = [
      `Schedule Date: ${displayScheduleDate(schedule.date || schedule.schedule_date)}`,
      `Requested Time: ${schedule.requestedTime || schedule.requested_time || tbaValue}`,
      `Request Number: ${schedule.psNo || schedule.ps_no}`,
      `Input By: ${username}`
    ];
    const assignedRole = schedule.assignedRole || schedule.assigned_role;
    const assignedPerson = schedule.assignedPerson || schedule.assigned_person;
    if (assignedRole && assignedRole !== "-") {
      lines.push(`Assigned Role: ${assignedRole}`);
    }
    if (assignedPerson && assignedPerson !== "-") {
      lines.push(`Assigned Person: ${assignedPerson}`);
    }
    return lines.join("\n");
  }

  function isTbaScheduleValue(value) {
    return String(value || "").trim().toUpperCase() === tbaValue;
  }

  function isPendingQueueSchedule(schedule) {
    const scheduleDate = schedule.date || schedule.schedule_date;
    const requestedTime = schedule.requestedTime || schedule.requested_time;
    return isTbaScheduleValue(scheduleDate)
      || isTbaScheduleValue(requestedTime)
      || schedule.status === "Pending";
  }

  function isConfirmedSchedule(schedule) {
    return !isPendingQueueSchedule(schedule);
  }

  function normalizeScheduleDate(value) {
    if (isTbaScheduleValue(value)) {
      return tbaValue;
    }
    if (value instanceof Date && !Number.isNaN(value.valueOf())) {
      return value.toISOString().slice(0, 10);
    }
    const text = String(value || "").trim();
    const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
    return match ? match[1] : text;
  }

  async function logActivity(client, moduleName, recordId, action, oldValue, newValue, userId) {
    await client.query(
      `INSERT INTO activity_logs
        (module_name, record_id, action, old_value, new_value, performed_by)
      VALUES ($1, $2, $3, $4, $5, $6)`,
      [moduleName, recordId, action, oldValue || null, newValue || null, userId]
    );
  }

  async function notifyActiveUsers(client, title, message, audience = "all") {
    const roleFilter = audience === "admin" ? "AND role = 'Admin'" : "";
    await client.query(
      `INSERT INTO notifications (user_id, title, message)
      SELECT id, $1, $2
        FROM users
        WHERE status = 'Active' ${roleFilter}`,
      [title, message]
    );
  }

  function uniquePermissions(permissions) {
    return [...new Set(permissions.filter((permission) => allPermissionNames.includes(permission)))];
  }

  async function getRolePermissions(pool, role) {
    if (role === "Admin") {
      return allPermissionNames;
    }
    const result = await pool.query(
      "SELECT permission_name, is_allowed FROM role_permissions WHERE role = $1",
      [role]
    );
    const storedNames = new Set(result.rows.map((row) => row.permission_name));
    const permissions = [...(roleDefaultPermissions[role] || [])];
    result.rows.forEach((row) => {
      if (row.is_allowed) {
        permissions.push(row.permission_name);
      }
    });
    return uniquePermissions(permissions.filter((permission) => {
      const stored = result.rows.find((row) => row.permission_name === permission);
      return !storedNames.has(permission) || Boolean(stored?.is_allowed);
    }));
  }

  async function getUserPermissionOverrides(pool, userId) {
    const result = await pool.query(
      "SELECT permission_name, is_allowed FROM user_permission_overrides WHERE user_id = $1 ORDER BY permission_name",
      [userId]
    );
    return result.rows.filter((row) => allPermissionNames.includes(row.permission_name));
  }

  async function getEffectivePermissions(pool, user) {
    const permissions = new Set(await getRolePermissions(pool, user.role));
    const userPermissions = await getUserPermissionOverrides(pool, user.id);
    userPermissions.forEach((permission) => {
      if (permission.is_allowed) {
        permissions.add(permission.permission_name);
      } else {
        permissions.delete(permission.permission_name);
      }
    });
    return uniquePermissions([...permissions]);
  }

  async function hasPermission(pool, userOrRole, permissionName) {
    if (typeof userOrRole === "object") {
      if (userOrRole.role === "Admin") {
        return true;
      }
      const permissions = userOrRole.permissions || await getEffectivePermissions(pool, userOrRole);
      return permissions.includes(permissionName);
    }
    if (userOrRole === "Admin") {
      return true;
    }
    const result = await pool.query(
      `SELECT is_allowed FROM role_permissions
      WHERE role = $1 AND permission_name = $2`,
      [userOrRole, permissionName]
    );
    if (result.rows[0]) {
      return Boolean(result.rows[0].is_allowed);
    }
    return (roleDefaultPermissions[userOrRole] || []).includes(permissionName);
  }

  function toUser(row) {
    return {
      id: String(row.id),
      username: row.username,
      role: row.role,
      status: row.status,
      createdDate: row.created_date,
      permissions: row.permissions || []
    };
  }

  function toUserPermission(row, permissions = []) {
    return {
      id: `OVR-${row.id}`,
      userId: String(row.id),
      username: row.username,
      baseRole: row.role,
      permissions,
      status: row.status
    };
  }

  function requireAutoMailAccess(pool) {
    return asyncRoute(async (request, response, next) => {
      if (!["Admin", "Warehouse"].includes(request.user.role) && !await hasPermission(pool, request.user, "System Settings")) {
        return response.status(403).json({ message: "System Settings permission is required." });
      }
      return next();
    });
  }

  function autoMailErrorResponse(error) {
    if (error.statusCode) {
      return {
        status: error.statusCode,
        message: error.message
      };
    }
    if (["EAUTH", "ECONNECTION", "ETIMEDOUT", "ESOCKET", "EENVELOPE", "ETLS", "EDNS"].includes(error.code)) {
      return {
        status: 502,
        message: `Mail server error: ${error.message}`
      };
    }
    if (/timed out|timeout/i.test(error.message || "")) {
      return {
        status: 502,
        message: `Mail server timeout: ${error.message}`
      };
    }
    return null;
  }

  function toAssignee(row) {
    return {
      id: String(row.id),
      username: row.username,
      role: row.role
    };
  }

  function toSchedule(row) {
    const requestedTime = String(row.requested_time || "");
    return {
      id: String(row.id),
      date: normalizeScheduleDate(row.date),
      requestedTime: requestedTime.includes(":") ? requestedTime.slice(0, 5) : requestedTime,
      type: row.schedule_type,
      psNo: row.ps_no,
      companyName: row.company_name,
      products: row.products_items,
      location: row.location,
      pic: row.pic || "-",
      contactNumber: row.contact_number || "Nil",
      assignedRole: row.assigned_role || "-",
      assignedPerson: row.assigned_person || "-",
      inputBy: row.input_by_name,
      status: row.status,
      remarks: row.remarks || "-",
      fieldSyncStatus: row.field_sync_status,
      fieldUpdatedBy: "-",
      fieldUpdatedAt: "-",
      createdAt: row.created_display,
      lastUpdatedBy: row.updated_by_name,
      lastUpdatedAt: row.updated_display
    };
  }

  const scheduleSelect = `
    SELECT s.id, s.schedule_date::text AS date, s.requested_time::text AS requested_time,
          s.schedule_type, s.ps_no, s.company_name, s.products_items, s.location,
          s.pic, s.contact_number, s.assigned_role, s.assigned_person, input_user.username AS input_by_name,
          s.status, s.remarks, s.field_sync_status, updated_user.username AS updated_by_name,
          to_char(s.created_at AT TIME ZONE 'Asia/Singapore', 'DD Mon YYYY, FMHH12:MI AM') AS created_display,
          to_char(s.updated_at AT TIME ZONE 'Asia/Singapore', 'DD Mon YYYY, FMHH12:MI AM') AS updated_display
      FROM schedules s
      JOIN users input_user ON input_user.id = s.input_by
      JOIN users updated_user ON updated_user.id = s.updated_by`;

  function schedulePayload(body) {
    return {
      date: body.date,
      requestedTime: String(body.requestedTime || "").trim(),
      type: body.type,
      psNo: String(body.psNo || "").trim(),
      companyName: String(body.companyName || "").trim(),
      products: String(body.products || "").trim(),
      location: String(body.location || "").trim(),
      pic: String(body.pic || "").trim() || null,
      contactNumber: String(body.contactNumber || body.contact_number || "").trim() || null,
      assignedRole: String(body.assignedRole ?? "").trim() || null,
      assignedPerson: String(body.assignedPerson ?? "").trim(),
      status: body.status || "Submitted",
      remarks: String(body.remarks || "").trim() || null
    };
  }

  function validSchedule(payload) {
    const hasValidDate = payload.date === tbaValue || /^\d{4}-\d{2}-\d{2}$/.test(String(payload.date || ""));
    const hasValidTime = [anytimeRequestedTime, tbaValue].includes(payload.requestedTime) || /^\d{2}:\d{2}$/.test(payload.requestedTime);
    return hasValidDate
      && hasValidTime
      && requiredText(payload.type)
      && payload.type.length <= 60
      && requiredText(payload.psNo)
      && requiredText(payload.companyName)
      && requiredText(payload.products)
      && requiredText(payload.location)
      && (
        payload.assignedRole === null
        || assignedRoles.includes(payload.assignedRole)
      )
      && (
        payload.assignedRole !== null
        || payload.assignedPerson === ""
        || payload.assignedPerson === "Unassigned"
      )
      && scheduleStatuses.includes(payload.status);
  }

  function isLockedStatus(status) {
    return ["Completed", "Cancelled"].includes(status);
  }

  async function createCarryForwardContinuation(client, scheduleId, userId, reason) {
    const existing = await client.query("SELECT * FROM schedules WHERE id = $1 FOR UPDATE", [scheduleId]);
    const entry = existing.rows[0];
    if (!entry) {
      return null;
    }

    const originalDate = entry.schedule_date instanceof Date
      ? entry.schedule_date.toISOString().slice(0, 10)
      : String(entry.schedule_date);
    if (originalDate === tbaValue) {
      return null;
    }

    const targetDate = nextBusinessDate(originalDate);
    const continuationRemark = `Carried forward from schedule #${entry.id}: ${reason}`;
    const duplicate = await client.query(
      `SELECT id
         FROM schedules
        WHERE schedule_date = $1
          AND ps_no = $2
          AND remarks = $3
        LIMIT 1`,
      [targetDate, entry.ps_no, continuationRemark]
    );
    if (duplicate.rows[0]) {
      return duplicate.rows[0].id;
    }

    const inserted = await client.query(
      `INSERT INTO schedules
        (schedule_date, requested_time, schedule_type, ps_no, company_name, products_items, location,
         pic, contact_number, assigned_role, assigned_person, input_by, status, remarks, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Carried Forward', $13, $14, $14)
       RETURNING id`,
      [
        targetDate,
        entry.requested_time,
        entry.schedule_type,
        entry.ps_no,
        entry.company_name,
        entry.products_items,
        entry.location,
        entry.pic,
        entry.contact_number,
        entry.assigned_role,
        entry.assigned_person,
        entry.input_by,
        continuationRemark,
        userId
      ]
    );
    return inserted.rows[0].id;
  }

  async function removeCarryForwardContinuation(client, scheduleId) {
    const result = await client.query(
      `DELETE FROM schedules
        WHERE remarks = $1
           OR remarks LIKE $2
        RETURNING id, ps_no, schedule_date::text AS date`,
      [
        `Auto carried forward from schedule #${scheduleId}`,
        `Carried forward from schedule #${scheduleId}:%`
      ]
    );
    return result.rows;
  }

  function registerRoutes(app, pool) {
    const requireAuth = authenticate(pool);
    const requireUserManagement = requirePermission(pool, "User Management");

    async function respondWithSchedules(request, response, view = "confirmed") {
      const parameters = [];
      const whereParts = [];
      const canViewAll = await hasPermission(pool, request.user, "View All Reports");
      const canViewOwn = await hasPermission(pool, request.user, "View Own Report");

      if (!canViewAll) {
        if (canViewOwn) {
          parameters.push(request.user.id);
          whereParts.push(`s.input_by = $${parameters.length}`);
        } else {
          whereParts.push("FALSE");
        }
      }

      if (view === "pending") {
        whereParts.push("(s.schedule_date::text = 'TBA' OR s.requested_time::text = 'TBA' OR s.status = 'Pending')");
      } else if (view !== "all") {
        whereParts.push("(s.schedule_date::text <> 'TBA' AND s.requested_time::text <> 'TBA' AND s.status <> 'Pending')");
      }

      const restriction = whereParts.length ? ` WHERE ${whereParts.join(" AND ")}` : "";
      const result = await pool.query(`${scheduleSelect}${restriction} ORDER BY s.schedule_date, s.requested_time`, parameters);
      response.json({ schedules: result.rows.map(toSchedule) });
    }

    app.post("/api/auth/signup", asyncRoute(async (request, response) => {
      const { username, password, role } = request.body;
      if (!requiredText(username) || !requiredText(password) || !publicSignupRoles.includes(role)) {
        return response.status(400).json({ message: "Provide a username, password, and valid role." });
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await client.query(
          `INSERT INTO users (username, password_hash, role)
          VALUES ($1, $2, $3)
          RETURNING id, username, role, status, created_at::date::text AS created_date`,
          [username.trim(), hashPassword(password), role]
        );
        const newUser = result.rows[0];
        await notifyActiveUsers(client, "User pending approval", `${newUser.username} is waiting for Admin approval. Changed by ${newUser.username}.`, "admin");
        await client.query("COMMIT");
        return response.status(201).json({ user: toUser(newUser) });
      } catch (error) {
        await client.query("ROLLBACK");
        if (error.code === "23505") {
          return response.status(409).json({ message: "This username already exists." });
        }
        throw error;
      } finally {
        client.release();
      }
    }));

    app.post("/api/auth/login", asyncRoute(async (request, response) => {
      const { username, password } = request.body;
      if (!requiredText(username) || !requiredText(password)) {
        return response.status(400).json({ message: "Username and password are required." });
      }
      const result = await pool.query(
        `SELECT id, username, password_hash, role, status
        FROM users WHERE lower(username) = lower($1)`,
        [username.trim()]
      );
      const user = result.rows[0];
      if (!user || !verifyPassword(password, user.password_hash)) {
        return response.status(401).json({ message: "Incorrect username or password." });
      }
      if (user.status !== "Active") {
        return response.status(403).json({
          message: user.status === "Pending Approval"
            ? "Your account is pending Admin approval."
            : "Your account is inactive. Please contact an Admin."
        });
      }
      const permissions = await getEffectivePermissions(pool, user);
      return response.json({
        token: signToken(user),
        user: { id: String(user.id), username: user.username, role: user.role, status: user.status, permissions }
      });
    }));

    app.get("/api/session", requireAuth, (request, response) => {
      response.json({ user: request.user });
    });

    app.get("/api/assignees", requireAuth, asyncRoute(async (request, response) => {
      const result = await pool.query(
        `SELECT id, username, role
           FROM users
          WHERE status = 'Active'
          ORDER BY role, username`
      );
      response.json({ assignees: result.rows.map(toAssignee) });
    }));

    app.get("/api/schedules/pending-queue", requireAuth, asyncRoute(async (request, response) => {
      await respondWithSchedules(request, response, "pending");
    }));

    app.get("/api/schedules", requireAuth, asyncRoute(async (request, response) => {
      const view = ["pending", "all"].includes(request.query.view) ? request.query.view : "confirmed";
      await respondWithSchedules(request, response, view);
    }));

    app.post("/api/schedules", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Add Schedule")) {
        return response.status(403).json({ message: "Your role cannot add schedules." });
      }
      const payload = schedulePayload(request.body);
      if (request.user.role === "Sales") {
        payload.status = "Submitted";
      }
      if (!validSchedule(payload)) {
        return response.status(400).json({ message: "Complete all required schedule fields." });
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const insert = await client.query(
          `INSERT INTO schedules
            (schedule_date, requested_time, schedule_type, ps_no, company_name, products_items,
            location, pic, contact_number, assigned_role, assigned_person, input_by, status, remarks, created_by, updated_by)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $12, $12)
          RETURNING id`,
          [payload.date, payload.requestedTime, payload.type, payload.psNo, payload.companyName,
            payload.products, payload.location, payload.pic, payload.contactNumber, payload.assignedRole, payload.assignedPerson,
            request.user.id, payload.status, payload.remarks]
        );
        const id = insert.rows[0].id;
        await logActivity(client, "Schedules", id, "Schedule Created", null, payload, request.user.id);
        await notifyActiveUsers(
          client,
          "New schedule added",
          newScheduleNotificationMessage(payload, request.user.username)
        );
        const record = await client.query(`${scheduleSelect} WHERE s.id = $1`, [id]);
        await client.query("COMMIT");
        return response.status(201).json({ schedule: toSchedule(record.rows[0]) });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }));

    app.put("/api/schedules/:id", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Edit Schedule")) {
        return response.status(403).json({ message: "Your role cannot edit schedules." });
      }
      const payload = schedulePayload({ ...request.body, status: request.body.status || "Submitted" });
      if (!validSchedule(payload)) {
        return response.status(400).json({ message: "Complete all required schedule fields." });
      }
      const existing = await pool.query(
        `SELECT input_by, status, assigned_role, assigned_person,
                schedule_date::text AS date, requested_time::text AS requested_time
           FROM schedules
          WHERE id = $1`,
        [request.params.id]
      );
      if (!existing.rowCount) {
        return response.status(404).json({ message: "Schedule not found or unavailable." });
      }
      const current = existing.rows[0];
      if (request.user.role === "Sales" && String(current.input_by) !== String(request.user.id)) {
        return response.status(404).json({ message: "Schedule not found or unavailable." });
      }
      if (isLockedStatus(current.status) && !await hasPermission(pool, request.user, "Override Locked Schedule")) {
        return response.status(403).json({ message: "Override Locked Schedule permission is required." });
      }
      const reassigning = payload.assignedRole !== current.assigned_role || payload.assignedPerson !== current.assigned_person;
      if (reassigning && !await hasPermission(pool, request.user, "Reassign Job")) {
        return response.status(403).json({ message: "Reassign Job permission is required." });
      }
      const update = await pool.query(
        `UPDATE schedules SET
          schedule_date = $1, requested_time = $2, schedule_type = $3, ps_no = $4,
          company_name = $5, products_items = $6, location = $7, pic = $8,
          contact_number = $9, assigned_role = $10, assigned_person = $11,
          remarks = $12, updated_by = $13, updated_at = CURRENT_TIMESTAMP
        WHERE id = $14 AND ($15 <> 'Sales' OR input_by = $13)
        RETURNING id`,
        [payload.date, payload.requestedTime, payload.type, payload.psNo, payload.companyName, payload.products,
          payload.location, payload.pic, payload.contactNumber, payload.assignedRole, payload.assignedPerson, payload.remarks,
          request.user.id, request.params.id, request.user.role]
      );
      if (!update.rowCount) {
        return response.status(404).json({ message: "Schedule not found or unavailable." });
      }
      await logActivity(pool, "Schedules", request.params.id, "Schedule Updated", null, payload, request.user.id);
      await notifyActiveUsers(
        pool,
        "Schedule edited",
        scheduleNotificationMessage(payload, `${payload.companyName} schedule details were updated.`, request.user.username)
      );
      if (isPendingQueueSchedule(current) && isConfirmedSchedule(payload)) {
        await notifyActiveUsers(
          pool,
          "Schedule confirmed",
          scheduleNotificationMessage(payload, `${payload.companyName} is confirmed for daily schedule.`, request.user.username)
        );
      }
      const record = await pool.query(`${scheduleSelect} WHERE s.id = $1`, [request.params.id]);
      return response.json({ schedule: toSchedule(record.rows[0]) });
    }));

    app.patch("/api/schedules/:id/status", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Update Status")) {
        return response.status(403).json({ message: "Your role cannot update schedule status." });
      }
      if (!scheduleStatuses.includes(request.body.status) || !requiredText(request.body.remarks)) {
        return response.status(400).json({ message: "Status and remarks are required." });
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const existing = await client.query(
          `SELECT status, schedule_date::text AS date, requested_time::text AS requested_time,
                  ps_no, company_name
             FROM schedules
            WHERE id = $1
            FOR UPDATE`,
          [request.params.id]
        );
        if (!existing.rowCount) {
          await client.query("ROLLBACK");
          return response.status(404).json({ message: "Schedule not found." });
        }
        if (isLockedStatus(existing.rows[0].status) && !await hasPermission(pool, request.user, "Override Locked Schedule")) {
          await client.query("ROLLBACK");
          return response.status(403).json({ message: "Override Locked Schedule permission is required." });
        }
        const result = await client.query(
          `UPDATE schedules SET status = $1, remarks = $2, updated_by = $3, updated_at = CURRENT_TIMESTAMP
          WHERE id = $4 RETURNING id, ps_no, schedule_date::text AS date, requested_time::text AS requested_time, company_name`,
          [request.body.status, request.body.remarks.trim(), request.user.id, request.params.id]
        );
        if (!result.rowCount) {
          await client.query("ROLLBACK");
          return response.status(404).json({ message: "Schedule not found." });
        }

        let continuation = null;
        if (request.body.status === "Carried Forward") {
          const continuationId = await createCarryForwardContinuation(
            client,
            request.params.id,
            request.user.id,
            request.body.remarks.trim()
          );
          if (continuationId) {
            const continuationRecord = await client.query(`${scheduleSelect} WHERE s.id = $1`, [continuationId]);
            continuation = continuationRecord.rows[0] ? toSchedule(continuationRecord.rows[0]) : null;
          }
        } else {
          const removedContinuations = await removeCarryForwardContinuation(client, request.params.id);
          if (removedContinuations.length) {
            await logActivity(
              client,
              "Schedules",
              request.params.id,
              "Carry Forward Continuation Removed",
              removedContinuations,
              { status: request.body.status },
              request.user.id
            );
          }
        }

        await logActivity(client, "Schedules", request.params.id, "Schedule Status Updated", null, request.body, request.user.id);
        await notifyActiveUsers(
          client,
          "Status changed",
          scheduleNotificationMessage(
            result.rows[0],
            `${result.rows[0].company_name} is now ${request.body.status}.`,
            request.user.username
          )
        );
        if (isPendingQueueSchedule(existing.rows[0]) && isConfirmedSchedule({ ...result.rows[0], status: request.body.status })) {
          await notifyActiveUsers(
            client,
            "Schedule confirmed",
            scheduleNotificationMessage(
              { ...result.rows[0], status: request.body.status },
              `${result.rows[0].company_name} is confirmed for daily schedule.`,
              request.user.username
            )
          );
        }
        const record = await client.query(`${scheduleSelect} WHERE s.id = $1`, [request.params.id]);
        await client.query("COMMIT");
        return response.json({ schedule: toSchedule(record.rows[0]), continuation });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }));

    app.patch("/api/schedules/:id/sync", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Field Platform Access")) {
        return response.status(403).json({ message: "Your role cannot send field work." });
      }
      const result = await pool.query(
        `UPDATE schedules SET field_sync_status = 'Sent to Field Platform',
        updated_by = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id`,
        [request.user.id, request.params.id]
      );
      if (!result.rowCount) {
        return response.status(404).json({ message: "Schedule not found." });
      }
      await logActivity(pool, "Schedules", request.params.id, "Field Platform Sync Requested", null, null, request.user.id);
      const syncedSchedule = await pool.query(
        "SELECT ps_no, schedule_date::text AS date, company_name FROM schedules WHERE id = $1",
        [request.params.id]
      );
      await notifyActiveUsers(
        pool,
        "Field sync status changed",
        scheduleNotificationMessage(
          syncedSchedule.rows[0],
          `${syncedSchedule.rows[0].company_name} was sent to the field platform.`,
          request.user.username
        )
      );
      const record = await pool.query(`${scheduleSelect} WHERE s.id = $1`, [request.params.id]);
      return response.json({ schedule: toSchedule(record.rows[0]) });
    }));

    app.post("/api/schedules/:id/carry-forward", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Schedule Arrangement")) {
        return response.status(403).json({ message: "Your role cannot carry forward schedules." });
      }
      if (!requiredText(request.body.date) || !requiredText(request.body.requestedTime)
          || !requiredText(request.body.reason) || !scheduleStatuses.includes(request.body.status)) {
        return response.status(400).json({ message: "Date, time, reason, and status are required." });
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const existing = await client.query("SELECT * FROM schedules WHERE id = $1 FOR UPDATE", [request.params.id]);
        const entry = existing.rows[0];
        if (!entry) {
          await client.query("ROLLBACK");
          return response.status(404).json({ message: "Schedule not found." });
        }
        const originalDate = entry.schedule_date instanceof Date
          ? entry.schedule_date.toISOString().slice(0, 10)
          : String(entry.schedule_date);
        if (request.body.date !== tbaValue && originalDate !== tbaValue && request.body.date <= originalDate) {
          await client.query("ROLLBACK");
          return response.status(400).json({ message: "Continuation date must be after the original date." });
        }
        await client.query(
          `UPDATE schedules SET status = 'Carried Forward', field_sync_status = 'Carried Forward',
          remarks = $1, updated_by = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
          [`Carry forward reason: ${request.body.reason.trim()}`, request.user.id, request.params.id]
        );
        const inserted = await client.query(
          `INSERT INTO schedules
            (schedule_date, requested_time, schedule_type, ps_no, company_name, products_items, location,
            pic, contact_number, assigned_role, assigned_person, input_by, status, remarks, created_by, updated_by)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $15)
          RETURNING id`,
          [request.body.date, request.body.requestedTime, entry.schedule_type, entry.ps_no, entry.company_name,
            entry.products_items, entry.location, entry.pic, entry.contact_number, entry.assigned_role, entry.assigned_person, entry.input_by,
            request.body.status, `Carried forward from ${entry.ps_no}: ${request.body.reason.trim()}`, request.user.id]
        );
        await logActivity(client, "Schedules", entry.id, "Schedule Carried Forward", null, request.body, request.user.id);
        await notifyActiveUsers(
          client,
          "Job carried forward",
          scheduleNotificationMessage(
            { ps_no: entry.ps_no, schedule_date: request.body.date },
            `${entry.company_name} continues on ${displayScheduleDate(request.body.date)}.`,
            request.user.username
          )
        );
        const original = await client.query(`${scheduleSelect} WHERE s.id = $1`, [entry.id]);
        const continuation = await client.query(`${scheduleSelect} WHERE s.id = $1`, [inserted.rows[0].id]);
        await client.query("COMMIT");
        return response.json({
          original: toSchedule(original.rows[0]),
          continuation: toSchedule(continuation.rows[0])
        });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }));

    app.delete("/api/schedules/:id", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Delete Schedule")) {
        return response.status(403).json({ message: "Delete Schedule permission is required." });
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const existing = await client.query(
          `SELECT id,
                  schedule_date::text AS date,
                  requested_time::text AS requested_time,
                  schedule_type,
                  ps_no,
                  company_name,
                  products_items,
                  location,
                  assigned_role,
                  assigned_person,
                  status,
                  remarks
             FROM schedules
            WHERE id = $1
            FOR UPDATE`,
          [request.params.id]
        );
        const schedule = existing.rows[0];
        if (!schedule) {
          await client.query("ROLLBACK");
          return response.status(404).json({ message: "Schedule not found." });
        }

        await client.query("DELETE FROM schedules WHERE id = $1", [request.params.id]);
        await logActivity(client, "Schedules", request.params.id, "Schedule Deleted", schedule, null, request.user.id);
        await notifyActiveUsers(
          client,
          "Schedule deleted",
          scheduleNotificationMessage(
            schedule,
            `${schedule.company_name} schedule was deleted.`,
            request.user.username
          )
        );
        await client.query("COMMIT");
        return response.json({ message: "Schedule deleted.", schedule });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }));

    app.get("/api/users", requireAuth, requireAdmin, requireUserManagement, asyncRoute(async (request, response) => {
      const result = await pool.query(
        "SELECT id, username, role, status, created_at::date::text AS created_date FROM users ORDER BY created_at"
      );
      response.json({ users: result.rows.map(toUser) });
    }));

    app.patch("/api/users/:id", requireAuth, requireAdmin, requireUserManagement, asyncRoute(async (request, response) => {
      const updates = [];
      const values = [];
      if (requiredText(request.body.username)) {
        values.push(request.body.username.trim());
        updates.push(`username = $${values.length}`);
      }
      if (officeRoles.includes(request.body.role)) {
        values.push(request.body.role);
        updates.push(`role = $${values.length}`);
      }
      if (["Pending Approval", "Active", "Inactive"].includes(request.body.status)) {
        values.push(request.body.status);
        updates.push(`status = $${values.length}`);
      }
      if (!updates.length) {
        return response.status(400).json({ message: "No valid changes supplied." });
      }
      values.push(request.params.id);
      try {
        const result = await pool.query(
          `UPDATE users SET ${updates.join(", ")}, updated_at = CURRENT_TIMESTAMP
          WHERE id = $${values.length}
          RETURNING id, username, role, status, created_at::date::text AS created_date`,
          values
        );
        if (!result.rowCount) {
          return response.status(404).json({ message: "User not found." });
        }
        await logActivity(pool, "Users", request.params.id, "User Updated", null, request.body, request.user.id);
        return response.json({ user: toUser(result.rows[0]) });
      } catch (error) {
        if (error.code === "23505") {
          return response.status(409).json({ message: "This username already exists." });
        }
        throw error;
      }
    }));

    app.patch("/api/users/:id/password", requireAuth, requireAdmin, requireUserManagement, asyncRoute(async (request, response) => {
      const password = String(request.body.password || "").trim();
      if (!requiredText(password) || password.length < 6) {
        return response.status(400).json({ message: "Password must be at least 6 characters." });
      }
      const result = await pool.query(
        `UPDATE users
            SET password_hash = $1,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = $2
          RETURNING id, username, role, status, created_at::date::text AS created_date`,
        [hashPassword(password), request.params.id]
      );
      if (!result.rowCount) {
        return response.status(404).json({ message: "User not found." });
      }
      await logActivity(pool, "Users", request.params.id, "User Password Reset", null, null, request.user.id);
      return response.json({ user: toUser(result.rows[0]), message: "Password reset successfully." });
    }));

    app.delete("/api/users/:id", requireAuth, requireAdmin, requireUserManagement, asyncRoute(async (request, response) => {
      if (String(request.user.id) === String(request.params.id)) {
        return response.status(400).json({ message: "You cannot delete your own account." });
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await client.query(
          "SELECT id, username, role, status, created_at::date::text AS created_date FROM users WHERE id = $1 FOR UPDATE",
          [request.params.id]
        );
        if (!result.rowCount) {
          await client.query("ROLLBACK");
          return response.status(404).json({ message: "User not found." });
        }
        const deletedUser = result.rows[0];
        await client.query(
          `UPDATE schedules
              SET input_by = CASE WHEN input_by = $1 THEN $2 ELSE input_by END,
                  created_by = CASE WHEN created_by = $1 THEN $2 ELSE created_by END,
                  updated_by = CASE WHEN updated_by = $1 THEN $2 ELSE updated_by END,
                  updated_at = CURRENT_TIMESTAMP
            WHERE input_by = $1 OR created_by = $1 OR updated_by = $1`,
          [request.params.id, request.user.id]
        );
        await client.query("UPDATE activity_logs SET performed_by = NULL WHERE performed_by = $1", [request.params.id]);
        await client.query("UPDATE auto_mail_settings SET updated_by = NULL WHERE updated_by = $1", [request.params.id]);
        await client.query("DELETE FROM notifications WHERE user_id = $1", [request.params.id]);
        await client.query("DELETE FROM user_permission_overrides WHERE user_id = $1", [request.params.id]);
        await logActivity(client, "Users", request.params.id, "User Deleted", deletedUser, null, request.user.id);
        await client.query("DELETE FROM users WHERE id = $1", [request.params.id]);
        await client.query("COMMIT");
        response.json({ user: toUser(deletedUser), message: "User deleted permanently." });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }));

    app.get("/api/role-permissions", requireAuth, requireAdmin, asyncRoute(async (request, response) => {
      const result = await pool.query("SELECT role, permission_name, is_allowed FROM role_permissions");
      const permissions = officeRoles.map((role) => {
        const output = { role, additional: role === "Admin" ? "Full access to all features" : "" };
        Object.entries(permissionFields).forEach(([field, name]) => {
          const stored = result.rows.find((row) => row.role === role && row.permission_name === name);
          output[field] = role === "Admin" ? true : stored ? Boolean(stored.is_allowed) : (roleDefaultPermissions[role] || []).includes(name);
        });
        return output;
      });
      response.json({ permissions });
    }));

    app.put("/api/role-permissions/:role", requireAuth, requireAdmin, asyncRoute(async (request, response) => {
      const role = request.params.role;
      if (!officeRoles.includes(role)) {
        return response.status(404).json({ message: "Role not found." });
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const [field, permissionName] of Object.entries(permissionFields)) {
          await client.query(
            `INSERT INTO role_permissions (role, permission_name, is_allowed)
            VALUES ($1, $2, $3)
            ON CONFLICT (role, permission_name) DO UPDATE SET
              is_allowed = EXCLUDED.is_allowed, updated_at = CURRENT_TIMESTAMP`,
            [role, permissionName, Boolean(request.body[field])]
          );
        }
        await logActivity(client, "Role Permissions", null, "Role Permissions Updated", null, request.body, request.user.id);
        await client.query("COMMIT");
        return response.json({ message: "Permissions updated." });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }));

    app.get("/api/user-permissions", requireAuth, requireAdmin, asyncRoute(async (request, response) => {
      const users = await pool.query(
        "SELECT id, username, role, status FROM users ORDER BY username"
      );
      const userPermissions = [];
      for (const user of users.rows) {
        userPermissions.push(toUserPermission(user, await getEffectivePermissions(pool, user)));
      }
      response.json({ userPermissions });
    }));

    app.put("/api/user-permissions/:userId", requireAuth, requireAdmin, asyncRoute(async (request, response) => {
      const requestedPermissions = Array.isArray(request.body.permissions) ? request.body.permissions : [];
      const permissions = uniquePermissions(requestedPermissions);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const userResult = await client.query(
          "SELECT id, username, role, status FROM users WHERE id = $1",
          [request.params.userId]
        );
        const user = userResult.rows[0];
        if (!user) {
          await client.query("ROLLBACK");
          return response.status(404).json({ message: "User not found." });
        }
        const basePermissions = new Set(await getRolePermissions(client, user.role));
        const selectedPermissions = new Set(permissions);
        await client.query("DELETE FROM user_permission_overrides WHERE user_id = $1", [request.params.userId]);
        for (const permission of allPermissionNames) {
          const baseAllowed = basePermissions.has(permission);
          const selectedAllowed = selectedPermissions.has(permission);
          if (baseAllowed === selectedAllowed) {
            continue;
          }
          await client.query(
            `INSERT INTO user_permission_overrides (user_id, permission_name, is_allowed)
             VALUES ($1, $2, $3)
             ON CONFLICT (user_id, permission_name) DO UPDATE SET
               is_allowed = EXCLUDED.is_allowed,
               updated_at = CURRENT_TIMESTAMP`,
            [request.params.userId, permission, selectedAllowed]
          );
        }
        await logActivity(client, "User Permissions", request.params.userId, "User Permissions Updated", null, { permissions }, request.user.id);
        await client.query("COMMIT");
        return response.json({ userPermission: toUserPermission(user, permissions) });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }));

    app.get("/api/audit-logs", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "View Audit Logs")) {
        return response.status(403).json({ message: "View Audit Logs permission is required." });
      }
      const result = await pool.query(
        `SELECT a.id,
                a.module_name,
                a.record_id,
                a.action,
                a.old_value,
                a.new_value,
                u.username AS performed_by_name,
                to_char(a.created_at AT TIME ZONE 'Asia/Singapore', 'DD Mon YYYY, FMHH12:MI AM') AS created_at
           FROM activity_logs a
           LEFT JOIN users u ON u.id = a.performed_by
          ORDER BY a.created_at DESC
          LIMIT 200`
      );
      response.json({ auditLogs: result.rows });
    }));

    app.post("/api/schedules/:id/approve", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Approve Schedule Changes")) {
        return response.status(403).json({ message: "Approve Schedule Changes permission is required." });
      }
      await logActivity(pool, "Schedules", request.params.id, "Schedule Changes Approved", null, request.body || null, request.user.id);
      response.json({ message: "Schedule changes approved." });
    }));

    app.patch("/api/schedules/:id/approve", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Approve Schedule Changes")) {
        return response.status(403).json({ message: "Approve Schedule Changes permission is required." });
      }
      await logActivity(pool, "Schedules", request.params.id, "Schedule Changes Approved", null, request.body || null, request.user.id);
      response.json({ message: "Schedule changes approved." });
    }));

    app.get("/api/auto-mail/settings", requireAuth, requireAutoMailAccess(pool), asyncRoute(async (request, response) => {
      response.json({ settings: await getAutoMailSettings(pool) });
    }));

    app.put("/api/auto-mail/settings", requireAuth, requireAutoMailAccess(pool), asyncRoute(async (request, response) => {
      try {
        const settings = await updateAutoMailSettings(pool, request.body, request.user.id);
        response.json({ settings });
      } catch (error) {
        const mailError = autoMailErrorResponse(error);
        if (mailError) {
          return response.status(mailError.status).json({ message: mailError.message });
        }
        throw error;
      }
    }));

    app.get("/api/auto-mail/daily-schedule/test", requireAuth, requireAutoMailAccess(pool), (request, response) => {
      response
        .status(405)
        .set("Allow", "POST")
        .json({ message: "Use POST /api/auto-mail/daily-schedule/test to send a test mail." });
    });

    app.post("/api/auto-mail/daily-schedule/test", requireAuth, requireAutoMailAccess(pool), asyncRoute(async (request, response) => {
      try {
        const result = await sendDailyScheduleMail(pool, {
          test: true,
          toEmail: request.body?.toEmail || request.body?.testEmail || request.body?.bossEmail || request.body?.boss_email,
          ccEmail: request.body?.ccEmail ?? request.body?.cc_email
        });
        response.json({
          message: "Test mail sent successfully.",
          date: result.date,
          scheduleCount: result.scheduleCount,
          messageId: result.messageId
        });
      } catch (error) {
        const mailError = autoMailErrorResponse(error);
        if (mailError) {
          return response.status(mailError.status).json({ message: mailError.message });
        }
        throw error;
      }
    }));

    app.get("/api/notifications", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Manage Notifications")) {
        return response.status(403).json({ message: "Manage Notifications permission is required." });
      }
      const result = await pool.query(
        `SELECT id, title, message, is_read,
        to_char(created_at AT TIME ZONE 'Asia/Singapore', 'DD Mon YYYY, FMHH12:MI AM') AS time
        FROM notifications WHERE user_id = $1 ORDER BY created_at DESC`,
        [request.user.id]
      );
      response.json({
        notifications: result.rows.map((row) => ({
          id: String(row.id), title: row.title, message: row.message, read: row.is_read, time: row.time
        }))
      });
    }));

    app.patch("/api/notifications/:id/read", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Manage Notifications")) {
        return response.status(403).json({ message: "Manage Notifications permission is required." });
      }
      await pool.query("UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2", [request.params.id, request.user.id]);
      response.status(204).send();
    }));

    app.patch("/api/notifications/read-all", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Manage Notifications")) {
        return response.status(403).json({ message: "Manage Notifications permission is required." });
      }
      await pool.query("UPDATE notifications SET is_read = TRUE WHERE user_id = $1", [request.user.id]);
      response.status(204).send();
    }));

    app.delete("/api/notifications", requireAuth, asyncRoute(async (request, response) => {
      if (!await hasPermission(pool, request.user, "Manage Notifications")) {
        return response.status(403).json({ message: "Manage Notifications permission is required." });
      }
      await pool.query("DELETE FROM notifications WHERE user_id = $1", [request.user.id]);
      response.status(204).send();
    }));
  }

  module.exports = {
    registerRoutes,
    _internals: {
      normalizeScheduleDate,
      autoMailErrorResponse
    }
  };
