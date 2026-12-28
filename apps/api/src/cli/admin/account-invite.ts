import { createHash, randomBytes, randomUUID } from "node:crypto";
import { configuredEmailProvider, emailProviderConfigFromEnv } from "@g-bot/adapters";
import { passwordResetEmail } from "@g-bot/auth";
import { isMessagingEmail } from "@g-bot/core";
import { lockOwner, recordSecurityEvent } from "@g-bot/db";
import { getLogger } from "@g-bot/logging";
import { adminEmail } from "./account-target.js";
import type { AdminCommand, AdminContext, AdminResult } from "./admin-command.js";
import { AdminCommandError } from "./admin-command.js";

const DEFAULT_SPACE_MEMBERSHIP_ID = (memberId: string) => `default-space-member:${memberId}`;

export const accountInviteCommand: AdminCommand = {
  path: ["account", "invite"],
  usage: "<email> [name...]",
  flags: [],
  parse: ([rawEmail, ...nameParts], _flags) => {
    const email = adminEmail(rawEmail);
    if (!email) return null;
    const name = nameParts.join(" ").trim() || defaultName(email);
    return (context) => inviteAccount(context, email, name);
  },
};

function defaultName(email: string) {
  const local = email.split("@")[0] || "User";
  return (
    local
      .split(/[._-]+/)
      .filter(Boolean)
      .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
      .join(" ") || "User"
  );
}

function newToken() {
  return randomBytes(32).toString("base64url");
}

function newId() {
  return randomUUID().replace(/-/g, "");
}

function hashResetToken(token: string) {
  const digest = createHash("sha256").update(`reset-password:${token}`).digest();
  return digest.toString("base64url");
}

async function inviteAccount(
  context: AdminContext,
  email: string,
  name: string,
): Promise<AdminResult> {
  if (isMessagingEmail(email)) {
    throw new AdminCommandError("Cannot invite a messaging-only email address");
  }
  const provider = configuredEmailProvider(emailProviderConfigFromEnv(process.env));
  if (!provider) {
    throw new AdminCommandError(
      "Email is not configured (set EMAIL_PROVIDER/SMTP_URL and EMAIL_FROM)",
    );
  }

  const appUrl = (context.apiUrl || context.env.apiUrl || "http://localhost:3000").replace(
    /\/$/,
    "",
  );

  const result = await context.prisma.$transaction(
    async (tx) => {
      const existing = await tx.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        select: { id: true, email: true, name: true },
      });

      const user =
        existing ??
        (await tx.user.create({
          data: {
            id: newId(),
            name,
            email: email.toLowerCase(),
            emailVerified: false,
            avatarStyle: "initials",
            botAvatarSet: "diverse",
            botEmailDailyLimit: 0,
            botEmailRepliesEnabled: false,
            botEmailAllowedRecipients: [],
            labs: [],
            modelConnectStarts: 0,
            notificationSounds: true,
            hiddenBuiltinSkills: [],
            dismissedChangelogIds: [],
            accountTeardownStarted: false,
            openLinksWithoutPrompt: false,
          },
          select: { id: true, email: true, name: true },
        }));

      const org = await tx.organization.findFirst({
        orderBy: { createdAt: "asc" },
        select: { id: true, name: true },
      });
      if (!org) throw new AdminCommandError("No organization exists to invite the user into");

      await lockOwner(tx, user.id, "invite");
      const member = await tx.member.upsert({
        where: { organizationId_userId: { organizationId: org.id, userId: user.id } },
        update: {},
        create: {
          id: newId(),
          organizationId: org.id,
          userId: user.id,
          role: "member",
          createdAt: new Date(),
        },
        select: { id: true, role: true },
      });

      const space = await tx.space.findFirst({
        where: { organizationId: org.id, isDefault: true },
        select: { id: true, name: true },
      });
      if (space) {
        await tx.spaceMember.upsert({
          where: { spaceId_userId: { spaceId: space.id, userId: user.id } },
          update: {},
          create: {
            id: DEFAULT_SPACE_MEMBERSHIP_ID(member.id),
            spaceId: space.id,
            organizationId: org.id,
            userId: user.id,
            role: member.role,
            createdAt: new Date(),
          },
          select: { id: true },
        });
      }

      await tx.verification.deleteMany({ where: { value: user.id } });

      const token = newToken();
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
      await tx.verification.create({
        data: {
          id: newId(),
          identifier: hashResetToken(token),
          value: user.id,
          expiresAt,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });

      return { user, org, space, token, created: !existing };
    },
    { timeout: 15_000 },
  );

  const resetUrl = `${appUrl}/reset-password?token=${encodeURIComponent(result.token)}`;
  const emailMessage = await passwordResetEmail(
    {
      id: result.user.id,
      email: result.user.email,
      name: result.user.name || name,
    },
    resetUrl,
  );
  await provider.send({
    to: result.user.email,
    subject: "Set your G-Bot password",
    text: emailMessage.text
      .replace("Reset your GBot password", "Set your GBot password")
      .replace("Reset your GBot password:", "You have been invited to G-Bot. Set your password:"),
    html: emailMessage.html,
  });

  await recordSecurityEvent({
    type: "auth.password.changed",
    userId: result.user.id,
    metadata: { by: "operator", via: "admin-cli-invite" },
  }).catch((error) => {
    getLogger().warn("invite security event failed", { error: String(error) });
  });

  const out = {
    invited: result.user.email,
    userId: result.user.id,
    organizationId: result.org.id,
    organizationName: result.org.name,
    spaceId: result.space?.id ?? null,
    spaceName: result.space?.name ?? null,
    created: result.created,
    resetUrlSent: true,
    expiresInHours: 24,
  };
  return {
    text: `Invited ${out.invited} (${out.userId}) to ${out.organizationName}${out.spaceName ? ` / ${out.spaceName}` : ""}. Set-password link emailed (24h).`,
    json: out,
  };
}
