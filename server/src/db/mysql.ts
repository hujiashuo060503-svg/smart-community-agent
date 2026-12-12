import mysql, { type Pool, type RowDataPacket, type ResultSetHeader } from "mysql2/promise";
import { config } from "../config.js";

let pool: Pool | null = null;
let dbAvailable: boolean | null = null;

/**
 * 初始化并探测 MySQL 连接池；若配置了 USE_MOCK_STORAGE 或本地未启动 MySQL，自动降级为内存模式。
 */
export async function initDatabase(): Promise<boolean> {
  if (config.USE_MOCK_STORAGE) {
    dbAvailable = false;
    console.log("[db] USE_MOCK_STORAGE=true，启用内存演示模式");
    return false;
  }

  try {
    pool = mysql.createPool({
      host: config.MYSQL_HOST,
      port: config.MYSQL_PORT,
      user: config.MYSQL_USER,
      password: config.MYSQL_PASSWORD,
      database: config.MYSQL_DATABASE,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      connectTimeout: 4000,
    });
    const conn = await pool.getConnection();
    await conn.ping();
    conn.release();
    dbAvailable = true;
    console.log(`[db] MySQL 已连接: ${config.MYSQL_HOST}:${config.MYSQL_PORT}/${config.MYSQL_DATABASE}`);
    return true;
  } catch (err) {
    dbAvailable = false;
    if (pool) {
      await pool.end().catch(() => {});
      pool = null;
    }
    console.warn(
      `[db] MySQL 连接不可用（${err instanceof Error ? err.message : String(err)}），已自动降级为内存模式`
    );
    return false;
  }
}

export function isDbReady(): boolean {
  return dbAvailable === true && pool !== null;
}

export async function dbQuery<T extends RowDataPacket[]>(
  sql: string,
  params: unknown[] = []
): Promise<T> {
  if (!pool || !dbAvailable) {
    throw new Error("MYSQL_UNAVAILABLE");
  }
  const [rows] = await pool.query<T>(sql, params as never);
  return rows;
}

export async function dbExecute(
  sql: string,
  params: unknown[] = []
): Promise<ResultSetHeader> {
  if (!pool || !dbAvailable) {
    throw new Error("MYSQL_UNAVAILABLE");
  }
  const [result] = await pool.execute<ResultSetHeader>(sql, params as never);
  return result;
}
