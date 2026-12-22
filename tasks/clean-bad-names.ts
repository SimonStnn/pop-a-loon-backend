/**
 * Finds usernames and party names with bad words, which were set before the
 * API checked for them.
 *
 * By default it only lists them. With --apply it removes those usernames
 * (which also takes the user off the leaderboard, like removing it in the
 * extension) and renames those parties, so the host can choose a new name.
 *
 * Run: npx ts-node tasks/clean-bad-names.ts [--apply]
 */
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import User from '../api/schemas/user';
import Party from '../api/schemas/party';
import { containsBadWords } from '../api/profanity';

const RENAMED_PARTY = 'Unnamed party';

(async () => {
  dotenv.config();
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.DATABASE_URL!);

  const users = await User.find(
    { username: { $exists: true, $ne: '' } },
    { username: 1 },
  ).lean();
  const badUsers = users.filter((u) => containsBadWords(u.username!));
  console.log(`Usernames with bad words: ${badUsers.length}`);
  for (const u of badUsers) console.log(`  user  ${u._id}  ${u.username}`);

  const parties = await Party.find({}, { name: 1 }).lean();
  const badParties = parties.filter((p) => containsBadWords(p.name));
  console.log(`Party names with bad words: ${badParties.length}`);
  for (const p of badParties) console.log(`  party ${p._id}  ${p.name}`);

  if (!apply) {
    console.log('Nothing changed. Run again with --apply to clean these up.');
  } else {
    const userResult = await User.updateMany(
      { _id: { $in: badUsers.map((u) => u._id) } },
      { $unset: { username: 1 } },
    );
    const partyResult = await Party.updateMany(
      { _id: { $in: badParties.map((p) => p._id) } },
      { $set: { name: RENAMED_PARTY } },
    );
    console.log(`Removed ${userResult.modifiedCount} username(s)`);
    console.log(
      `Renamed ${partyResult.modifiedCount} party(ies) to "${RENAMED_PARTY}"`,
    );
  }

  await mongoose.disconnect();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
