import express, { Request, Response } from 'express';
import { matchedData, query, validationResult } from 'express-validator';
import {
  checkDateRange,
  fetchHistory,
  fetchScores,
  fetchTotalPopped,
  validation,
} from '../utils';

const router = express.Router();

router.get('/', async (req: Request, res: Response) => {
  res.json({ totalPopped: await fetchTotalPopped() });
});

router.get(
  '/history',
  validation.startDate(query('start-date')).exists(),
  query('end-date').optional().isISO8601(),
  // Only the signed-in user's own history; without it, everyone's.
  query('id').optional().isMongoId(),
  async (req: Request, res: Response) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array() });
    }
    const data = matchedData(req) as {
      'start-date': string;
      'end-date'?: string;
      id?: string;
    };
    if (data.id && data.id !== req.jwt!.id) {
      return res
        .status(400)
        .json({ error: 'You can only see your own history' });
    }
    const startDate = new Date(data['start-date']);
    const endDate = data['end-date'] ? new Date(data['end-date']) : new Date();
    checkDateRange(startDate, endDate);

    res.json(await fetchHistory(startDate, endDate, data.id));
  },
);

router.get('/scores', async (req: Request, res: Response) => {
  res.json({ scores: await fetchScores(req.jwt!.id) });
});

export default router;
