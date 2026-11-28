import { PrismaClient } from '@prisma/client';
import pg from 'pg';

const DEFAULT_WORKSPACE_DB_URL =
  'postgresql://myuser:mypassword@127.0.0.1:5432/mydatabase?schema=workspace';

let prismaSingleton: PrismaClient | null = null;

export function getWorkspaceDatabaseUrl(): string {
  const raw = process.env.WORKSPACE_DATABASE_URL?.trim() || DEFAULT_WORKSPACE_DB_URL;
  const parsed = new URL(raw);
  if (!parsed.searchParams.get('schema')) {
    parsed.searchParams.set('schema', 'workspace');
  }
  return parsed.toString();
}

export function getWorkspacePrisma(): PrismaClient {
  if (!prismaSingleton) {
    const datasourceUrl = getWorkspaceDatabaseUrl();
    prismaSingleton = new PrismaClient({
      datasourceUrl,
    });
  }
  return prismaSingleton;
}

export async function closeWorkspacePrisma(): Promise<void> {
  if (prismaSingleton) {
    await prismaSingleton.$disconnect();
    prismaSingleton = null;
  }
}

/**
 * Ensures the `workspace` PostgreSQL schema exists without ever touching `public` (`pgvector` / `rag_api`).
 */
export async function ensureWorkspacePostgresSchema(): Promise<void> {
  const connectionString = getWorkspaceDatabaseUrl();
  const parsed = new URL(connectionString);
  parsed.searchParams.delete('schema');
  const client = new pg.Client({ connectionString: parsed.toString() });
  await client.connect();
  try {
    await client.query('CREATE SCHEMA IF NOT EXISTS workspace;');
  } finally {
    await client.end();
  }
}
