import { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { pushConfigured, sendPush } from "./push";

type Db = typeof prisma | Prisma.TransactionClient;

// Most notifications are created inside a transaction. The push waits a moment and only goes out
// if the row was committed, so a rolled-back action never buzzes anyone's phone.
const PUSH_DELAY_MS = 1500;

export async function createNotification(
  db: Db,
  input: { userId: number; type: string; title: string; body?: string; data?: object }
) {
  const row = await db.notification.create({ data: input });
  if (pushConfigured()) {
    setTimeout(() => {
      prisma.notification
        .findUnique({ where: { id: row.id }, select: { id: true } })
        .then((committed) => committed && sendPush({ ...input, notificationId: row.id }))
        .catch(() => undefined);
    }, PUSH_DELAY_MS).unref();
  }
  return row;
}
