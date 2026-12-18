import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "./pool.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function resolveSqlDir() {
  const candidates = [
    path.join(__dirname, "sql"),
    path.join(__dirname, "../../src/db/sql"),
    path.join(process.cwd(), "src/db/sql")
  ];
  for (const dir of candidates) {
    try {
      const files = (await readdir(dir)).filter((f) => f.endsWith(".sql"));
      if (files.length) return { dir, files };
    } catch {
      // try next
    }
  }
  throw new Error(`No .sql migrations found near ${__dirname}`);
}

async function main() {
  const { dir: sqlDir, files: unsorted } = await resolveSqlDir();
  const files = [...unsorted].sort((a, b) => a.localeCompare(b));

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

