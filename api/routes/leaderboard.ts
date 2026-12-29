import express, { Request, Response } from 'express';
import { matchedData, query, validationResult } from 'express-validator';
import User from '../schemas/user';
import { limitRequests } from '../rate-limit';
import { loadStreak } from '../streaks';
import {
  checkDateRange,
  fetchRanking,
  formatUser,
  getUserCount,
  validation,
} from '../utils';

const router = express.Router();

router.get(
  '/',
  limitRequests(60 * 1000, 30),
  query('limit').optional().isInt({ min: 1, max: 100 }),
  query('skip').optional().isInt({ min: 0, max: 100000 }),
  validation.startDate(query('start-date')),
  query('end-date').optional().isISO8601(),
  async (req: Request, res: Response) => {
    if (!validationResult(req).isEmpty()) {
      return res.status(400).json({ error: 'Invalid query parameters' });
    }
    const data = matchedData(req) as {
      limit?: string;
      skip?: string;
      'start-date'?: string;
      'end-date'?: string;
    };
    const limit = Number(data.limit) || 10;
    const skip = Number(data.skip) || 0;
    const startDate = data['start-date'] ? new Date(data['start-date']) : null;
    const endDate = data['end-date'] ? new Date(data['end-date']) : null;
    checkDateRange(startDate, endDate);

    const userId = req.jwt!.id;
    const [user, userCount, ranking] = await Promise.all([
      User.findById(userId),
      // The user's count in the same period as the leaderboard.
      getUserCount(userId, startDate, endDate),
      fetchRanking(startDate, endDate),
    ]);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    user.streak = await loadStreak(user);

    return res.json({
      user: formatUser(user, userCount, true),
      topUsers: ranking
        .slice(skip, skip + limit)
        .map((entry) => formatUser(entry, entry)),
      // null without a username, or without pops in the period.
      rank: ranking.find((entry) => entry._id.equals(user._id))?.rank ?? null,
    });
  },
);

export default router;
