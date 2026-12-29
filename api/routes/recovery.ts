import express, { Request, Response } from 'express';
import { body, matchedData, validationResult } from 'express-validator';
import User from '../schemas/user';
import { limitRequests } from '../rate-limit';
import {
  formatUser,
  generateToken,
  getUserCount,
  hashRecoveryCode,
  isValidRecoveryCode,
} from '../utils';

const router = express.Router();

router.post(
  '/recover',
  limitRequests(15 * 60 * 1000, 10, { perUser: false }),
  body('code').isString().trim().custom(isValidRecoveryCode),
  async (req: Request, res: Response) => {
    if (!validationResult(req).isEmpty()) {
      res.status(400).json({ error: 'Invalid recovery code' });
      return;
    }

    const { code } = matchedData(req) as { code: string };
    const user = await User.findOne({ recoveryHash: hashRecoveryCode(code) });
    if (!user) {
      res.status(401).json({ error: 'Invalid recovery code' });
      return;
    }

    res.json({
      token: generateToken(user.id),
      ...formatUser(user, await getUserCount(user.id), true),
    });
  },
);

export default router;
