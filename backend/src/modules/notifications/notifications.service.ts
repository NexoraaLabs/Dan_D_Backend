import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { emitToUser } from "../../realtime/io";
import { pushConfigured, sendPush } from "./push";

type Db = typeof prisma | Prisma.TransactionClient;

// Most notifications are created inside a transaction. The push and the live ping wait a moment and
// only go out if the row was committed, so a rolled-back action never buzzes anyone's phone.
const DELIVERY_DELAY_MS = 1500;

export async function createNotification(
  db: Db,
  input: { userId: number; type: string; title: string; body?: string; data?: object }
) {
  const row = await db.notification.create({ data: input });
  setTimeout(() => {
    prisma.notification
      .findUnique({ where: { id: row.id }, select: { id: true } })
      .then(async (committed) => {
        if (!committed) return;
        // Live badge update for open web/app sessions. Chat sends its own ping the moment the
        // message is saved (messages.service), so it isn't repeated here.
        if (input.type !== "new_message") {
          emitToUser(input.userId, "notification:new", { type: input.type, notificationId: row.id, ...(input.data ?? {}) });
        }
        if (pushConfigured()) await sendPush({ ...input, notificationId: row.id });
      })
      .catch(() => undefined);
  }, DELIVERY_DELAY_MS).unref();
  return row;
}
