import type { FastifyInstance } from "fastify";
import { prisma } from "../lib/prisma.js";

const READY_TIMEOUT_MS = 2000;

/**
 * Liveness vs readiness:
 *  - GET /health — process is up. No dependency checks; safe for a tight
 *    orchestrator liveness probe (a DB blip must not restart the process).
 *  - GET /ready  — Postgres answers. 503 otherwise. Use for load-balancer /
 *    deploy readiness.
 */
export async function healthRoutes(fastify: FastifyInstance) {
  fastify.get("/health", async () => {
    return { status: "ok" };
  });

  fastify.get("/ready", async (_request, reply) => {
    const checks: Record<string, "ok" | "fail"> = {};

    try {
      await Promise.race([
        prisma.$queryRaw`SELECT 1`,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("db timeout")), READY_TIMEOUT_MS),
        ),
      ]);
      checks.database = "ok";
    } catch {
      checks.database = "fail";
    }

    const ready = Object.values(checks).every((v) => v === "ok");
    return reply.status(ready ? 200 : 503).send({
      status: ready ? "ready" : "not_ready",
      checks,
    });
  });
}
