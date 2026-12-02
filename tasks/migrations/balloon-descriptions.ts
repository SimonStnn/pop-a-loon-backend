/**
 * Backfill descriptions for existing balloon documents.
 *
 * Run once after deploying the balloon metadata endpoint:
 *   npx ts-node tasks/migrations/balloon-descriptions.ts
 */
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import Balloon from '../../api/schemas/balloon';
import { balloonConfigs } from '../balloon-configs';

(async () => {
  dotenv.config();
  await mongoose.connect(process.env.DATABASE_URL!);

  for (const config of balloonConfigs) {
    if (!config.description) continue;

    const result = await Balloon.updateOne(
      { name: config.name },
      { $set: { description: config.description } },
    );

    console.log(
      `${result.matchedCount ? 'Updated' : 'Skipped (not found)'} ${config.name}`,
    );
  }

  await mongoose.disconnect();
  console.log('Done');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
