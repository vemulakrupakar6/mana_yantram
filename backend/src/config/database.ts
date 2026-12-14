import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { env } from "./env.js";

export const database = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 3000,
    // The adapter exchanges timestamps without an offset, so the session must be UTC. Otherwise a
    // server set to e.g. Asia/Calcutta stores every Prisma-written instant 5.5 h off, and SQL that
    // compares with now() (leases, expiries, exclusion ranges) disagrees with application code.
    options: "-c TimeZone=UTC",
  }),
});
