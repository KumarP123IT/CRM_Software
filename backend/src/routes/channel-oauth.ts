import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ChannelAccountType } from "@prisma/client";
import { config } from "../config.js";
import { prisma } from "../lib/prisma.js";
import { audit } from "../lib/audit.js";
import { badRequest } from "../lib/errors.js";
import { encryptSecret, randomToken } from "../lib/crypto.js";
import { requireAuth, resolveWorkspace } from "../plugins/auth.js";
import { instagramAdapter } from "../channels/instagram.js";
import { accountCredentials } from "../lib/inbox.js";

const GRAPH = "https://graph.facebook.com/v21.0";
const OAUTH_STATE_TTL = "10m";

function appId(): string {
  if (!config.META_APP_ID || !config.META_APP_SECRET) {
    throw badRequest(
      "meta_not_configured",
      "Meta app credentials are not configured on this server (META_APP_ID / META_APP_SECRET)",
    );
  }
  return config.META_APP_ID;
}

function redirectUri(): string {
  const base = config.PUBLIC_URL ?? config.FRONTEND_URL;
  if (!base) {
    throw badRequest("oauth_misconfigured", "PUBLIC_URL is not set — cannot build OAuth callback");
  }
  return `${base.replace(/\/$/, "")}/api/channels/oauth/instagram/callback`;
}

function frontendUrl(path: string): string {
  const base = (config.FRONTEND_URL ?? config.PUBLIC_URL ?? "").replace(/\/$/, "");
  return `${base}${path}`;
}

interface OAuthState {
  workspaceId: string;
  userId: string;
  nonce: string;
}

interface ShortToken {
  access_token?: string;
  error?: { message?: string };
}

interface PageAccount {
  access_token?: string;
  instagram_business_account?: { id?: string; username?: string; name?: string };
}

/**
 * Instagram OAuth (Facebook Login for Business) — "Connect with Instagram"
 * flow. /start redirects to Meta's OAuth dialog with a signed state carrying
 * the workspace; /callback exchanges the code, picks the IG professional
 * account linked to a Facebook page, creates the ChannelAccount, subscribes
 * webhooks, and redirects back to Settings.
 */
export async function channelOAuthRoutes(fastify: FastifyInstance) {
  fastify.addHook("preHandler", async (request, reply) => {
    await requireAuth(request, reply);
  });

  // GET /channels/oauth/instagram/start — 302 to Meta OAuth dialog.
  fastify.get("/instagram/start", async (request, reply) => {
    appId(); // fail fast with a clear error when unconfigured
    await resolveWorkspace(request, reply);

    const state = fastify.jwt.sign(
      {
        workspaceId: request.workspaceId,
        userId: request.userId,
        nonce: randomToken(8),
      } satisfies OAuthState,
      { expiresIn: OAUTH_STATE_TTL },
    );

    const url = new URL("https://www.facebook.com/v21.0/dialog/oauth");
    url.searchParams.set("client_id", config.META_APP_ID!);
    url.searchParams.set("redirect_uri", redirectUri());
    url.searchParams.set("state", state);
    url.searchParams.set(
      "scope",
      "instagram_basic,instagram_manage_messages,pages_show_list,pages_manage_metadata",
    );
    return reply.redirect(url.toString());
  });

  // GET /channels/oauth/instagram/callback — Meta redirects here with ?code&state.
  fastify.get("/instagram/callback", async (request, reply) => {
    const q = z
      .object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() })
      .parse(request.query);

    const fail = (reason: string) =>
      reply.redirect(frontendUrl(`/settings?channel_error=${encodeURIComponent(reason)}`));

    if (q.error || !q.code || !q.state) return fail(q.error ?? "missing_code");

    let state: OAuthState;
    try {
      state = fastify.jwt.verify<OAuthState>(q.state);
    } catch {
      return fail("invalid_state");
    }

    // Workspace from the signed state must still be a membership of this user.
    const membership = await prisma.membership.findUnique({
      where: {
        workspaceId_userId: { workspaceId: state.workspaceId, userId: request.userId },
      },
      select: { id: true },
    });
    if (!membership || request.userId !== state.userId) return fail("forbidden");

    try {
      // 1. code → short-lived user token
      const short = await fetch(
        `${GRAPH}/oauth/access_token?client_id=${encodeURIComponent(config.META_APP_ID!)}` +
          `&client_secret=${encodeURIComponent(config.META_APP_SECRET!)}` +
          `&redirect_uri=${encodeURIComponent(redirectUri())}` +
          `&code=${encodeURIComponent(q.code)}`,
        { signal: AbortSignal.timeout(10_000) },
      ).then((r) => r.json() as Promise<ShortToken>);
      if (!short.access_token) throw new Error(short.error?.message ?? "token exchange failed");

      // 2. short-lived → long-lived user token (~60 days)
      const long = await fetch(
        `${GRAPH}/oauth/access_token?grant_type=fb_exchange_token` +
          `&client_id=${encodeURIComponent(config.META_APP_ID!)}` +
          `&client_secret=${encodeURIComponent(config.META_APP_SECRET!)}` +
          `&fb_exchange_token=${encodeURIComponent(short.access_token)}`,
        { signal: AbortSignal.timeout(10_000) },
      ).then((r) => r.json() as Promise<ShortToken>);
      const userToken = long.access_token ?? short.access_token;

      // 3. Find a Facebook page with a linked IG professional account.
      const pages = (await fetch(
        `${GRAPH}/me/accounts?fields=access_token,name,instagram_business_account{id,username,name}&limit=25`,
        {
          headers: { authorization: `Bearer ${userToken}` },
          signal: AbortSignal.timeout(10_000),
        },
      ).then((r) => r.json())) as { data?: PageAccount[] };

      const page = (pages.data ?? []).find((p) => p.instagram_business_account?.id);
      const ig = page?.instagram_business_account;
      if (!page?.access_token || !ig?.id) {
        return fail("no_instagram_account");
      }

      // 4. Create the channel account — page token is what the IG messaging
      //    and subscribed_apps endpoints accept for this account.
      const credentials = {
        accessToken: page.access_token,
        igUserId: ig.id,
        ...(config.META_APP_SECRET ? { appSecret: config.META_APP_SECRET } : {}),
        verifyToken: randomToken(24),
      };
      const account = await prisma.channelAccount.create({
        data: {
          workspaceId: state.workspaceId,
          type: ChannelAccountType.instagram,
          status: "connected",
          encryptedCredentials: encryptSecret(JSON.stringify(credentials)),
          ...(ig.username || ig.name ? { displayName: ig.username ?? ig.name } : {}),
        },
      });

      try {
        await instagramAdapter.afterConnect?.(
          account,
          accountCredentials(account),
        );
      } catch (err) {
        request.log.warn({ err }, "instagram webhook auto-subscribe failed");
      }

      await audit(prisma, {
        workspaceId: state.workspaceId,
        userId: request.userId,
        action: "channel.connected",
        targetType: "channel_account",
        targetId: account.id,
        meta: { type: "instagram", via: "oauth" },
        ip: request.ip,
      });

      return reply.redirect(frontendUrl("/settings?channel=instagram"));
    } catch (err) {
      request.log.warn({ err }, "instagram oauth callback failed");
      return fail("exchange_failed");
    }
  });
}
