import express, { Request, Response } from 'express';
import {
  query,
  param,
  matchedData,
  validationResult,
  body,
} from 'express-validator';
import User from '../schemas/user';
import Count from '../schemas/count';
import CountHistory from '../schemas/counthistory';
import SpawnToken from '../schemas/spawn-token';
import { limitRequests } from '../rate-limit';
import { describeStreak, recordStreak } from '../streaks';
import {
  consumeSpawnToken,
  formatUser,
  generateRecoveryCode,
  generateToken,
  getUserAndCount,
  getUserCount,
  hashRecoveryCode,
  leaveParty,
  validation,
} from '../utils';

const router = express.Router();

router.get('/', async (req: Request, res: Response) => {
  res.json(await getUserAndCount(req.jwt!.id, true));
});

router.post(
  '/new',
  limitRequests(60 * 1000, 1, { perUser: false }),
  validation.username(query('username')),
  query('email').optional().isEmail().normalizeEmail(),
  async (req: Request, res: Response) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      const errors = result.array();
      // `message` is what the extension shows to the player.
      res.status(400).json({ message: errors[0].msg, error: errors });
      return;
    }
    const { username, email } = matchedData(req);

    const user = await new User({ username, email }).save();

    res.json({
      token: generateToken(user.id),
      ...formatUser(user, { count: 0 }, true),
    });
  },
);

router.post(
  '/recovery-code',
  limitRequests(15 * 60 * 1000, 5),
  async (req: Request, res: Response) => {
    const code = generateRecoveryCode();
    // The plaintext is only ever sent here; the database stores its hash.
    await User.updateOne(
      { _id: req.jwt!.id },
      { recoveryHash: hashRecoveryCode(code), updatedAt: new Date() },
    );
    res.json({ code });
  },
);

router.get(
  '/:id',
  param('id').isString().trim().custom(validation.objectId),
  async (req: Request, res: Response) => {
    if (!validationResult(req).isEmpty()) {
      res.status(400).json({ error: 'Invalid user ID' });
      return;
    }
    const { id } = matchedData(req) as { id: string };
    res.json(await getUserAndCount(id, id === req.jwt!.id));
  },
);

router.post(
  '/count/increment',
  limitRequests(30 * 1000, 3),
  body('spawnToken')
    .isString()
    .withMessage('spawnToken is required')
    .bail()
    .trim()
    .notEmpty()
    .withMessage('spawnToken is required'),
  async (req: Request, res: Response) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      res.status(400).json({ error: result.array() });
      return;
    }
    const id = req.jwt!.id;
    const { spawnToken } = matchedData(req) as { spawnToken: string };

    // Throws a 400 when the token can't be redeemed.
    const balloon = await consumeSpawnToken(spawnToken, id);
    const user = await User.findById(id).select('partyId streak');
    const pop = await CountHistory.create({
      user: id,
      type: balloon,
      // The pop stays with the party it was made in.
      partyId: user?.partyId,
    });

    const [{ count }, streak] = await Promise.all([
      getUserCount(id),
      user && recordStreak(user, pop._id.getTimestamp()),
    ]);
    res.json({ id, count, ...(streak ? describeStreak(streak) : {}) });
  },
);

router.put(
  '/',
  // An empty username removes it, which also takes the user off the leaderboard.
  validation.username(query('username'), { allowEmpty: true }),
  query('email').optional().isEmail().normalizeEmail(),
  async (req: Request, res: Response) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      const errors = result.array();
      // `message` is what the extension shows to the player.
      res.status(400).json({ message: errors[0].msg, error: errors });
      return;
    }
    const { username, email } = matchedData(req);
    if (username === undefined && !email) {
      const message = 'At least one of username or email must be provided';
      res.status(400).json({ message, error: message });
      return;
    }

    const id = req.jwt!.id;
    if (
      username === '' &&
      (await User.exists({ _id: id, partyId: { $ne: null } }))
    ) {
      // Party members are shown by their username.
      const message = 'Leave your party before removing your username';
      res.status(400).json({ message, error: message });
      return;
    }

    // Mongoose drops undefined fields from an update, so removing the
    // username needs an explicit $unset.
    const update =
      username === ''
        ? { email, $unset: { username: 1 } }
        : { username, email };
    const user = await User.findByIdAndUpdate(
      id,
      { ...update, updatedAt: new Date() },
      { returnDocument: 'after' },
    );
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    res.json(formatUser(user, await getUserCount(id), true));
  },
);

router.delete('/', async (req: Request, res: Response) => {
  const id = req.jwt!.id;

  const count = await getUserCount(id);
  const user = await User.findByIdAndDelete(id);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  await Promise.all([
    Count.deleteOne({ _id: id }),
    SpawnToken.deleteOne({ userId: id }),
  ]);
  // Hands the party to the next host or deletes it; pops keep their partyId.
  if (user.partyId) await leaveParty(id, user.partyId);

  res.json(formatUser(user, count, true));
});

export default router;
