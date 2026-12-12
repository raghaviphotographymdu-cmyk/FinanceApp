import pg from "pg";
import { env } from "../env.js";

// Ensure DATE columns come back as YYYY-MM-DD (not JS Date with timezone shift)
pg.types.setTypeParser(1082, (v: string) => v);

export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL
});

