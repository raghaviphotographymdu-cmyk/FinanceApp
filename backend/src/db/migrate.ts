import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "./pool.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function main() {
  const sqlDir = path.join(__dirname, "sql");
  const files = (await readdir(sqlDir))
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));

  if (files.length === 0) {
    throw new Error(`No .sql migrations found in ${sqlDir}`);
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const f of files) {
      const full = path.join(sqlDir, f);
      const sql = await readFile(full, "utf8");
      await client.query(sql);
      // eslint-disable-next-line no-console
      console.log(`applied ${f}`);
    }
    await client.query("commit");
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

