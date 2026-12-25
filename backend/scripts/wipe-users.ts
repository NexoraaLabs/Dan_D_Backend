// Removes every non-admin user with everything they made: chips, collections, listings,
// bids, trades, orders, messages, check-ins, points, subscriptions (client, 25 Dec:
// "Remove all users in the app and webpage. Remove all items in my collection").
// Admin accounts, dealers, official chips, plans and settings stay.
//
// Dry run (counts only):   npx tsx scripts/wipe-users.ts
// Keep some accounts too:  npx tsx scripts/wipe-users.ts --keep=a@x.com,b@y.com
// Apply:                   npx tsx scripts/wipe-users.ts --apply
//
// Stripe/App Store/Play records are not touched. Uploaded photo files stay on disk.
import { prisma } from "../src/config/prisma";

async function main() {
  const apply = process.argv.includes("--apply");
  const keepArg = process.argv.find((a) => a.startsWith("--keep="));
  const keep = (keepArg?.slice(7) ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

  const users = await prisma.user.findMany({
    where: { isAdmin: false, ...(keep.length ? { email: { notIn: keep } } : {}) },
    select: { id: true, email: true, username: true },
    orderBy: { id: "asc" },
  });
  const kept = await prisma.user.findMany({ where: { id: { notIn: users.map((u) => u.id) } }, select: { email: true, isAdmin: true } });
  const ids = users.map((u) => u.id);
  const byUser = { in: ids };

  const counts = {
    users: ids.length,
    items: await prisma.item.count({ where: { ownerId: byUser } }),
    collections: await prisma.collection.count({ where: { ownerId: byUser } }),
    listings: await prisma.marketplaceListing.count({ where: { sellerId: byUser } }),
    orders: await prisma.order.count({ where: { OR: [{ buyerId: byUser }, { sellerId: byUser }] } }),
    heldOrders: await prisma.order.count({ where: { OR: [{ buyerId: byUser }, { sellerId: byUser }], payoutStatus: { in: ["HELD", "READY"] } } }),
    trades: await prisma.tradeRequest.count({ where: { OR: [{ initiatorId: byUser }, { recipientId: byUser }] } }),
    messages: await prisma.message.count({ where: { senderId: byUser } }),
    checkIns: await prisma.dealerCheckIn.count({ where: { userId: byUser } }),
    subscriptions: await prisma.subscription.count({ where: { userId: byUser } }),
  };
  console.log(`Keeping ${kept.length} account(s): ${kept.map((k) => `${k.email}${k.isAdmin ? " (admin)" : ""}`).join(", ") || "none"}`);
  console.log(`Removing${apply ? "" : " (dry run)"}:`, counts);
  if (counts.heldOrders) console.log(`WARNING: ${counts.heldOrders} paid order(s) still hold money. Refund them in Stripe first if they were real.`);
  if (!apply) {
    for (const u of users.slice(0, 50)) console.log(`  ${u.id} ${u.email} ${u.username ?? ""}`);
    if (users.length > 50) console.log(`  ... and ${users.length - 50} more`);
    return;
  }
  if (!ids.length) return console.log("Nothing to remove.");

  await prisma.$transaction(
    async (tx) => {
      const itemIds = (await tx.item.findMany({ where: { ownerId: byUser }, select: { id: true } })).map((i) => i.id);
      const listingIds = (await tx.marketplaceListing.findMany({ where: { OR: [{ sellerId: byUser }, { itemId: { in: itemIds } }] }, select: { id: true } })).map((l) => l.id);
      // Orders first: they point at listings, items and both users without cascades.
      await tx.order.deleteMany({
        where: { OR: [{ buyerId: byUser }, { sellerId: byUser }, { listingId: { in: listingIds } }, { items: { some: { itemId: { in: itemIds } } } }] },
      });
      await tx.orderRequest.deleteMany({ where: { OR: [{ buyerId: byUser }, { sellerId: byUser }] } });
      await tx.bid.deleteMany({ where: { bidderId: byUser } });
      await tx.auction.updateMany({ where: { winnerId: byUser }, data: { winnerId: null } });
      await tx.tradeOfferItem.deleteMany({ where: { OR: [{ ownerId: byUser }, { itemId: { in: itemIds } }] } });
      await tx.tradeRequest.deleteMany({ where: { OR: [{ initiatorId: byUser }, { recipientId: byUser }] } });
      await tx.wishlist.updateMany({ where: { matchedItemId: { in: itemIds } }, data: { matchedItemId: null } });
      await tx.marketplaceListing.deleteMany({ where: { id: { in: listingIds } } });
      await tx.message.deleteMany({ where: { senderId: byUser } });
      await tx.item.deleteMany({ where: { id: { in: itemIds } } });
      // Sub-folders before their parents.
      await tx.collection.deleteMany({ where: { ownerId: byUser, parentId: { not: null } } });
      await tx.collection.deleteMany({ where: { ownerId: byUser } });
      await tx.report.updateMany({ where: { handledById: byUser }, data: { handledById: null } });
      await tx.user.deleteMany({ where: { id: byUser } });
    },
    { timeout: 120_000 }
  );
  console.log(`Removed ${ids.length} users and their data.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
