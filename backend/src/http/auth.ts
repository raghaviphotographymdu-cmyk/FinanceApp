import type { Request, Response, NextFunction } from "express";
import { pool } from "../db/pool.js";
import { hashSessionToken } from "./password.js";

export type AuthInfo = {
  userId: string;
  role: "admin" | "user" | "staff";
  booksUserId: string;
  businessId: string;
  permissions: string[];
  sessionId: string;
  name: string;
};

export type AuthedRequest = Request & { auth?: AuthInfo };

async function ensureBusiness(actorId: string, booksUserId: string, activeBusinessId: string | null): Promise<string> {
  if (activeBusinessId) {
    const ok = await pool.query(`select 1 from businesses where id=$1 and owner_user_id=$2`, [
      activeBusinessId,
      booksUserId
    ]);
    if (ok.rowCount) return activeBusinessId;
  }

  const existing = await pool.query(
    `select id from businesses where owner_user_id=$1 order by created_at asc limit 1`,
    [booksUserId]
  );
  let businessId = existing.rows[0]?.id as string | undefined;
  if (!businessId) {
    const created = await pool.query(
      `insert into businesses(owner_user_id, name) values ($1, 'Primary') returning id`,
      [booksUserId]
    );
    businessId = created.rows[0].id as string;
  }
  await pool.query(`update users set active_business_id=$2 where id=$1`, [actorId, businessId]);
  return businessId;
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  try {
    const header = req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    if (!token) return res.status(401).json({ error: "missing_session" });

    const r = await pool.query(
      `select s.id as session_id, u.id, u.name, u.role, u.status, u.owner_user_id, u.permissions, u.active_business_id
         from sessions s
         join users u on u.id = s.user_id
        where s.token_hash=$1 and s.expires_at > now()`,
      [hashSessionToken(token)]
    );
    const row = r.rows[0];
    if (!row) return res.status(401).json({ error: "invalid_session" });
    if (row.status !== "active") return res.status(403).json({ error: "user_disabled" });

    const role = row.role as AuthInfo["role"];
    if (role === "staff" && !row.owner_user_id) return res.status(403).json({ error: "staff_missing_owner" });
    const booksUserId = role === "staff" ? (row.owner_user_id as string) : (row.id as string);
    const permissions = Array.isArray(row.permissions) ? (row.permissions as string[]) : [];
    const businessId = await ensureBusiness(row.id as string, booksUserId, row.active_business_id ?? null);

    req.auth = {
      userId: row.id,
      role,
      booksUserId,
      businessId,
      permissions,
      sessionId: row.session_id,
      name: row.name
    };
    next();
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(e);
    res.status(500).json({ error: "auth_failed" });
  }
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!req.auth) return res.status(401).json({ error: "unauthorized" });
  if (req.auth.role !== "admin") return res.status(403).json({ error: "forbidden" });
  next();
}

export function books(permission: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.auth) return res.status(401).json({ error: "unauthorized" });
    if (req.auth.role === "staff" && !req.auth.permissions.includes(permission)) {
      return res.status(403).json({ error: "forbidden" });
    }
    next();
  };
}
