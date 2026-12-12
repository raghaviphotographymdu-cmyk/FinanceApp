import { pool } from "./pool.js";
import { hashPassword } from "../http/password.js";

async function main() {
  const client = await pool.connect();
  try {
    await client.query("begin");

    const adminRes = await client.query(
      `insert into users(name, role, status, email, password_hash)
       values ($1, 'admin', 'active', $2, $3)
       on conflict (email) do update set name=excluded.name, password_hash=excluded.password_hash
       returning id`,
      ["Admin", "admin@local.test", hashPassword("admin123")]
    );

    const userRes = await client.query(
      `insert into users(name, role, status, phone, password_hash)
       values ($1, 'user', 'active', $2, $3)
       on conflict (phone) do update set name=excluded.name, password_hash=excluded.password_hash
       returning id`,
      ["Demo User", "+919876543210", hashPassword("demo123")]
    );

    const userId = userRes.rows[0]?.id as string | undefined;
    if (userId) {
      await client.query(
        `insert into user_interest_config(user_id, weekly_rate_percent, monthly_rate_percent, grace_days, rounding_mode, late_fee_percent_per_day)
         values ($1, 1.0000, 4.0000, 0, 'rupee', 1.0000)
         on conflict (user_id) do update
           set weekly_rate_percent=excluded.weekly_rate_percent,
               monthly_rate_percent=excluded.monthly_rate_percent,
               grace_days=excluded.grace_days,
               rounding_mode=excluded.rounding_mode,
               late_fee_percent_per_day=excluded.late_fee_percent_per_day,
               updated_at=now()`,
        [userId]
      );

      await client.query(
        `insert into users(name, role, status, email, password_hash, owner_user_id, permissions)
         values ('Demo Staff', 'staff', 'active', $1, $2, $3, $4)
         on conflict (email) do update
           set password_hash=excluded.password_hash,
               owner_user_id=excluded.owner_user_id,
               permissions=excluded.permissions,
               role='staff'`,
        [
          "staff@local.test",
          hashPassword("staff123"),
          userId,
          ["parties", "loans", "ledger", "reports", "reminders"]
        ]
      );
    }

    await client.query("commit");
    // eslint-disable-next-line no-console
    console.log("seed complete", {
      adminId: adminRes.rows[0]?.id,
      demoUserId: userRes.rows[0]?.id
    });
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});

