import type { Actor } from "@g-bot/contracts";
import { ClientError } from "@g-bot/core";
import type { PrismaClient } from "@g-bot/db";

export async function requireSpaceMembership(prisma: PrismaClient, actor: Actor) {
  const member = await prisma.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId: actor.spaceId, userId: actor.userId } },
    select: { userId: true },
  });
  if (!member) throw new ClientError("FORBIDDEN", "Not a member of this Space");
}
