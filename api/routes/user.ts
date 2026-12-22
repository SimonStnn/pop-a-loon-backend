import express, { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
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
import { ResponseSchema } from '../const';
import {
  consumeSpawnToken,
  fetchBalloonType,
  formatUser,
  generateRecoveryCode,
  generateToken,
  getUserAndCount,
  getUserCount,
  hashRecoveryCode,
  leaveParty,
  validation,
} from '../utils';

const toManyRequestsResponse = { error: 'Too many requests' };

const newUserLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 1, // 1 requests per minute per IP
  message: toManyRequestsResponse,
});

const countLimiter = rateLimit({
  windowMs: 30 * 1000, // 30 seconds
  max: 3, // 3 requests per 30 seconds per IP
  message: toManyRequestsResponse,
  keyGenerator: function (req: Request) {
    // Use the user's jwt as the key for rate limiting
    return req.jwt!.id;
  },
});

const router = express.Router();

router.get('/', async (req: Request, res: Response) => {
  const id = req.jwt!.id;
  res.json(await getUserAndCount(id, req, res));
});

router.use('/new', newUserLimiter);
router.post(
  '/new',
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

    const user = new User({ username, email });

    // Save the user and create a count document
    await user.save();

    // Send the user and count documents with token
    res.json({
      token: generateToken(user.id),
      ...formatUser(user, { count: 0 }, req.jwt),
    });
  },
);

router.post('/recovery-code', async (req: Request, res: Response) => {
  const user = await User.findById(req.jwt!.id);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const code = generateRecoveryCode();
  user.recoveryHash = hashRecoveryCode(code);
  user.recoveryCreatedAt = new Date();
  await user.save();

  // The plaintext is only ever sent here; the database stores its hash.
  res.json({ code });
});

router.get(
  '/:id',
  param('id').isString().trim().custom(validation.objectId),
  async (req: Request, res: Response) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      res.status(400).json({ error: 'Invalid user ID' });
      return;
    }
    const data = matchedData(req);
    const id = data.id;
    res.json(await getUserAndCount(id, req, res));
  },
);

router.use('/count/increment', countLimiter);
router.post(
  '/count/increment',
  body('spawnToken')
    .isString()
    .withMessage('spawnToken is required')
    .trim()
    .notEmpty()
    .withMessage('spawnToken is required'),
  async (req: Request, res: Response) => {
    const id = req.jwt!.id;
    const result = validationResult(req);
    if (!result.isEmpty()) {
      res.status(400).json({ error: result.array() });
      return;
    }
    const { spawnToken } = matchedData(req) as { spawnToken: string };

    try {
      const { balloon } = await consumeSpawnToken(spawnToken, id);
      const balloonDoc = await fetchBalloonType(balloon);
      const user = await User.findById(id).select('partyId');
      const countHistory = new CountHistory({
        user: id,
        type: balloonDoc._id,
        // The pop stays with the party it was made in.
        partyId: user?.partyId,
      });
      await countHistory.save();
    } catch (e) {
      res.status(400).json({
        error: e instanceof Error ? e.message : 'Invalid spawn token',
      });
      return;
    }

    res.json({
      id: id,
      count: (await getUserCount(id)).count,
    });
  },
);

router.put(
  '/',
  // An empty username removes it, which also takes the user off the leaderboard.
  validation.username(query('username'), { allowEmpty: true }),
  query('email').optional().isEmail().normalizeEmail(),
  body().custom((value, { req }) => {
    const { username, email } = req.query ?? {};
    if (username === undefined && !email) {
      throw new Error('At least one of username or email must be provided');
    }
    return true;
  }),
  async (req: Request, res: Response) => {
    const result = validationResult(req);
    if (!result.isEmpty()) {
      const errors = result.array();
      // `message` is what the extension shows to the player.
      res.status(400).json({ message: errors[0].msg, error: errors });
      return;
    }
    const id = req.jwt!.id;
    const { username, email } = matchedData(req);

    // Mongoose drops undefined fields from an update, so removing the
    // username needs an explicit $unset.
    const update =
      username === ''
        ? { email, $unset: { username: 1 } }
        : { username, email };

    // Update the user and count document
    const user = await User.findByIdAndUpdate(id, update, { new: true });

    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    // Save the user document
    await user.save();

    // Send the updated user and count documents
    res.json(
      formatUser(
        user,
        await getUserCount(id),
        req.jwt!,
      ) as ResponseSchema['user'],
    );
  },
);

router.delete('/', async (req: Request, res: Response) => {
  const id = req.jwt!.id;

  const user = await User.findByIdAndDelete(id);
  const count = await Count.findByIdAndDelete(id);

  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  // Hands the party to the next host or deletes it; pops keep their partyId.
  if (user.partyId) await leaveParty(id, user.partyId);

  res.json(
    formatUser(
      user,
      { count: count?.count ?? 0 },
      req.jwt!,
    ) as ResponseSchema['user'],
  );
});
export default router;
