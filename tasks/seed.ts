/**
 * Seed script: creates balloon types with value + spawn_chance/season,
 * and a default user. Idempotent — safe to run multiple times.
 *
 * Run: npx ts-node tasks/seed.ts
 */
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import Balloon from '../api/schemas/balloon';
import User from '../api/schemas/user';
import { balloonConfigs } from './balloon-configs';

(async () => {
  dotenv.config();
  await mongoose.connect(process.env.DATABASE_URL!);

  for (const config of balloonConfigs) {
    const balloon = await Balloon.findOneAndUpdate(
      { name: config.name },
      {
        $set: {
          value: config.value,
          spawn_chance: config.spawn_chance,
          description: config.description,
          ...(config.season ? { season: config.season } : {}),
        },
      },
      { new: true, upsert: true },
    );
    console.log(
      `Balloon ${balloon.name} → value=${balloon.value} spawn_chance=${balloon.spawn_chance}${balloon.season ? ' season=' + JSON.stringify(balloon.season) : ''}`,
    );
  }

  // Default user (used by the extension's dev mode / tests)
  const user = await User.findOneAndUpdate(
    { username: 'dev' },
    { $set: { username: 'dev' } },
    { new: true, upsert: true },
  );
  console.log(`User ${user.username} → id=${user._id}`);

  await mongoose.disconnect();
  console.log('Done');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
