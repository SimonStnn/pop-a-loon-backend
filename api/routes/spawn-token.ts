import express, { Request, Response } from 'express';
import { limitRequests } from '../rate-limit';
import { getOrCreateSpawnSchedule } from '../utils';

const router = express.Router();

router.get(
  '/',
  limitRequests(30 * 1000, 20),
  async (req: Request, res: Response) => {
    // The extension forwards the user's spawnRate slider. A modified client may
    // only slow spawning down: values above 1 count as 1, values below 0.1 as
    // 0.1, and anything else (0, negative, not a number) as 1. An active
    // schedule is returned unchanged, so a rate change applies from the next
    // balloon.
    const rate = Number(req.query['spawn-rate']);
    const spawnRate =
      Number.isFinite(rate) && rate > 0 ? Math.min(1, Math.max(0.1, rate)) : 1;

    // Repeated calls while a schedule is active return the same token and
    // spawn time (idempotent).
    const schedule = await getOrCreateSpawnSchedule(req.jwt!.id, spawnRate);

    res.json({
      // Lets the client correct for clock skew: all timestamps below are on
      // the server's clock, while browser alarms run on the client's clock.
      serverTime: Date.now(),
      spawnToken: schedule.token,
      balloonType: schedule.balloonName,
      spawnAt: schedule.spawnAt.getTime(),
      expiresAt: schedule.expiresAt.getTime(),
    });
  },
);

export default router;
