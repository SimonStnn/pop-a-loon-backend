import { createHash, randomBytes, randomInt } from 'crypto';
import { Request, Response } from 'express';
import NodeCache from 'node-cache';
import jwt from 'jsonwebtoken';
import mongoose, { PipelineStage } from 'mongoose';
import { ValidationChain } from 'express-validator';
import User, {
  name as userCollection,
  type UserDocument,
} from './schemas/user';
import Count, { name as countCollection } from './schemas/count';
import Balloon, {
  name as balloonCollection,
  BalloonDocument,
} from './schemas/balloon';
import CountHistory from './schemas/counthistory';
import {
  HistoryBucket,
  HistoryNode,
  HistoryResponse,
  JWTSignature,
  MongooseDocumentType,
  ResponseSchema,
  SpawnTokenPayload,
} from './const';
import SpawnToken, { SpawnTokenDocument } from './schemas/spawn-token';
import Party, { PartyDocument } from './schemas/party';
import { containsBadWords } from './profanity';

type LeaderboardUser = MongooseDocumentType<{
  count: number;
  additionalCount: number;
  rank: number;
  user: UserDocument;
}>;

const cache = new NodeCache();
enum CacheLocation {
  LEADERBOARD,
  TOTAL_POPPED,
}

export const validateEnv = () => {
  if (!process.env.DATABASE_URL) {
    console.error('No database URL provided');
    process.exit(1);
  }

  if (!process.env.JWT_SECRET) {
    console.error('No secret key provided');
    process.exit(1);
  }

  if (!process.env.JWT_EXPIRATION) {
    console.error('No token expiration provided');
    process.exit(1);
  }

  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length < 32) {
    console.error('JWT_SECRET must be at least 32 characters');
    process.exit(1);
  }
};

const dynamicExtensionSchemes = ['moz-extension://', 'safari-web-extension://'];

export const testOrigin = (origin: string) => {
  return (
    origin === 'chrome-extension://pahcoancbdjmffpmfbnjablnabomdocp' ||
    dynamicExtensionSchemes.some((scheme) => origin.startsWith(scheme))
  );
};

export const nameNotAllowedMessage =
  'This name is not allowed. Please choose another one.';

export const validation = {
  username: (chain: ValidationChain, { allowEmpty = false } = {}) =>
    chain
      .optional()
      .isString()
      .trim()
      // An empty username means "remove it", where that is allowed.
      .if((value: string) => !allowEmpty || value !== '')
      .isLength({ min: 4, max: 20 })
      .matches(/^[a-zA-Z0-9_]+$/)
      .bail()
      .custom((value: string) => !containsBadWords(value))
      .withMessage(nameNotAllowedMessage),
  objectId: (id: string) => mongoose.Types.ObjectId.isValid(id),
};

export const generateToken = (id: string): string => {
  return jwt.sign({ id } as JWTSignature, process.env.JWT_SECRET!, {
    algorithm: 'HS256',
    expiresIn: process.env.JWT_EXPIRATION || '30d',
  });
};

// Crockford base32 avoids ambiguous characters, so a code printed in the
// extension can be typed back without confusing 0/O or 1/I/L.
const recoveryCodeAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export const normalizeRecoveryCode = (code: string): string =>
  code
    .replace(/[\s-]/g, '')
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');

export const isValidRecoveryCode = (code: string): boolean =>
  /^[0-9A-HJKMNP-TV-Z]{24}$/.test(normalizeRecoveryCode(code));

export const generateRecoveryCode = (): string => {
  const bits = Array.from(randomBytes(15))
    .map((byte) => byte.toString(2).padStart(8, '0'))
    .join('');

  let code = '';
  for (let i = 0; i < bits.length; i += 5) {
    code += recoveryCodeAlphabet[parseInt(bits.slice(i, i + 5), 2)];
  }
  return code.match(/.{1,4}/g)!.join('-');
};

export const hashRecoveryCode = (code: string): string =>
  createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');

export const formatUser = (
  user: UserDocument,
  count: Record<'count', number>,
  jwt?: JWTSignature,
): ResponseSchema['user'] => {
  return {
    id: user.id || user._id.toString(),
    username: user.username,
    email:
      jwt?.id !== undefined && jwt?.id === user.id ? user.email : undefined,
    hasRecoveryCode:
      jwt?.id !== undefined && jwt?.id === user.id
        ? Boolean(user.recoveryHash)
        : undefined,
    count: count.count,
    updatedAt: user.updatedAt,
    createdAt: user._id.getTimestamp(),
  };
};

export const getUserAndCount = async (
  id: string,
  req: Request,
  res: Response,
): Promise<ResponseSchema['user']> => {
  const user = await User.findById(id);
  const count = await getUserCount(id);

  if (!user) {
    res.status(404).json({ error: 'User not found' });
    throw new Error('User not found');
  }

  return formatUser(user, count, req.jwt!);
};

export const getUserCount = async (id: string) => {
  const count: {
    count: number;
  } = (
    await CountHistory.aggregate([
      {
        $match: {
          user: new mongoose.Types.ObjectId(id),
        },
      },
      {
        $group: {
          _id: {
            user: '$user',
            type: '$type',
          },
          popCount: {
            $sum: 1,
          },
        },
      },
      {
        $lookup: {
          from: balloonCollection,
          localField: '_id.type',
          foreignField: '_id',
          as: 'balloonDetails',
        },
      },
      {
        $unwind: '$balloonDetails',
      },
      {
        $addFields: {
          count: {
            $multiply: ['$popCount', '$balloonDetails.value'],
          },
        },
      },
      {
        $group: {
          _id: null,
          user: {
            $first: '$_id.user',
          },
          count: {
            $sum: '$count',
          },
        },
      },
      {
        $lookup: {
          from: countCollection,
          localField: 'user',
          foreignField: '_id',
          as: 'userCount',
        },
      },
      {
        $addFields: {
          count: {
            $add: [
              '$count',
              {
                $ifNull: [{ $arrayElemAt: ['$userCount.count', 0] }, 0],
              },
            ],
          },
        },
      },
    ])
  )[0] ?? { count: 0 };

  return count;
};

export const fetchLeaderboard = async (
  limit: number,
  skip: number,
  userId: string,
  startDate?: Date | null,
  endDate?: Date | null,
): Promise<{
  leaderboard: LeaderboardUser[];
  userRank: { rank: number }[];
}> => {
  const cacheKey = `${CacheLocation.LEADERBOARD}-${limit}-${skip}-${userId}-${startDate?.getTime()}-${endDate?.getTime()}`;

  const cachedLoaderboard:
    | {
        leaderboard: LeaderboardUser[];
        userRank: { rank: number }[];
      }
    | undefined = cache.get(cacheKey);
  if (cachedLoaderboard) {
    return cachedLoaderboard;
  }

  const matchStages: PipelineStage[] = [];
  if (startDate) {
    const startObjectId = new mongoose.Types.ObjectId(
      Math.floor(startDate.getTime() / 1000).toString(16) + '0000000000000000',
    );
    matchStages.push({ $match: { _id: { $gte: startObjectId } } });
  }
  if (endDate) {
    const endObjectId = new mongoose.Types.ObjectId(
      Math.floor(endDate.getTime() / 1000).toString(16) + 'ffffffffffffffff',
    );
    matchStages.push({ $match: { _id: { $lte: endObjectId } } });
  }

  // If there is no start date, we need to take the old counts into consideration
  const oldCounts: PipelineStage[] = [];
  if (!startDate) {
    oldCounts.push(
      {
        $lookup: {
          from: countCollection,
          localField: '_id',
          foreignField: '_id',
          as: 'userCount',
        },
      },
      {
        $addFields: {
          count: {
            $add: [
              '$count',
              {
                $ifNull: [{ $arrayElemAt: ['$userCount.count', 0] }, 0],
              },
            ],
          },
        },
      },
    );
  }

  const counts: {
    leaderboard: LeaderboardUser[];
    userRank: { rank: number }[];
  } = (
    await CountHistory.aggregate([
      // 1. Match the date range if applicable
      ...matchStages,
      // 2. Group by user and balloon type
      {
        $group: {
          _id: {
            user: '$user',
            type: '$type',
          },
          popCount: {
            $sum: 1,
          },
        },
      },
      // 3. Take balloon values into consideration
      {
        $lookup: {
          from: balloonCollection,
          localField: '_id.type',
          foreignField: '_id',
          as: 'balloonDetails',
        },
      },
      {
        $unwind: '$balloonDetails',
      },
      {
        $addFields: {
          count: {
            $multiply: ['$popCount', '$balloonDetails.value'],
          },
        },
      },
      // 4. Calculate the total count for each user
      {
        $group: {
          _id: '$_id.user',
          count: {
            $sum: '$count',
          },
        },
      },
      {
        $lookup: {
          from: userCollection,
          localField: '_id',
          foreignField: '_id',
          as: 'user',
        },
      },
      {
        $unwind: '$user',
      },
      // 5. Filter out users without a username
      {
        $match: {
          'user.username': {
            $ne: null,
          },
        },
      },
      // 6. Take old counts into consideration if applicable
      ...oldCounts,
      // Sort by count in descending order
      {
        $sort: {
          count: -1,
        },
      },
      // 7. Add a rank to each user
      {
        $group: {
          _id: null,
          users: {
            $push: {
              user: '$user',
              count: '$count',
            },
          },
        },
      },
      {
        $unwind: {
          path: '$users',
          includeArrayIndex: 'rank',
        },
      },
      {
        $replaceRoot: {
          newRoot: {
            user: '$users.user',
            count: '$users.count',
            rank: {
              $add: ['$rank', 1],
            },
          },
        },
      },
      // 8. Split the result into the leaderboard and the user's rank
      {
        $facet: {
          leaderboard: [
            { $skip: skip }, // only return the requested number of documents
            { $limit: limit },
          ],
          userRank: [
            { $match: { 'user._id': new mongoose.Types.ObjectId(userId) } },
            { $project: { rank: 1 } },
          ],
        },
      },
    ])
  )[0];

  cache.set(cacheKey, counts, 60);
  return counts;
};

export const fetchTotalPopped = async (): Promise<number> => {
  const cachedTotalPopped: number | undefined = cache.get(
    CacheLocation.TOTAL_POPPED,
  );
  if (cachedTotalPopped) {
    return cachedTotalPopped;
  }

  const countSum: { total: number } = (
    await Count.aggregate([
      { $group: { _id: null, total: { $sum: '$count' } } },
    ]).exec()
  )[0];

  const totalPopped = countSum.total + (await CountHistory.countDocuments());

  cache.set(CacheLocation.TOTAL_POPPED, totalPopped, 5 * 60);

  return totalPopped;
};

export const fetchBalloonType = async (
  nameOrId: string,
): Promise<BalloonDocument> => {
  const cacheKey = `${balloonCollection}-${nameOrId}`;

  // Cache a plain object, not the Mongoose document — node-cache clones on
  // set, and cloning a document with nested subdocuments (e.g. season) crashes.
  const cachedBalloon: Record<string, unknown> | undefined =
    cache.get(cacheKey);
  if (cachedBalloon) {
    return Balloon.hydrate(cachedBalloon) as BalloonDocument;
  }

  // Accept either a balloon name or an ObjectId
  const isObjectId = /^[0-9a-fA-F]{24}$/.test(nameOrId);
  const balloon: BalloonDocument | null = isObjectId
    ? await Balloon.findById(nameOrId)
    : await Balloon.findOne({ name: nameOrId });

  if (!balloon) {
    throw new Error('Balloon not found');
  }

  cache.set(cacheKey, balloon.toObject(), 60 * 60); // cache for 1 hour

  return balloon;
};

const historyBucket = (startDate: Date, endDate: Date): HistoryBucket => {
  const days = (endDate.getTime() - startDate.getTime()) / 86400000;
  if (days <= 31) return 'day';
  if (days <= 365) return 'week';
  return 'month';
};

const bucketStart = (date: Date, bucket: HistoryBucket): Date => {
  const result = new Date(date);
  result.setUTCHours(0, 0, 0, 0);
  if (bucket === 'month') {
    result.setUTCDate(1);
  } else if (bucket === 'week') {
    // Match $dateTrunc's default Sunday-based weeks.
    result.setUTCDate(result.getUTCDate() - result.getUTCDay());
  }
  return result;
};

const nextBucketStart = (date: Date, bucket: HistoryBucket): Date => {
  const result = new Date(date);
  if (bucket === 'month') {
    result.setUTCMonth(result.getUTCMonth() + 1);
  } else {
    result.setUTCDate(result.getUTCDate() + (bucket === 'week' ? 7 : 1));
  }
  return result;
};

export const fetchHistory = async (
  startDate: Date,
  endDate: Date,
  id?: string,
): Promise<HistoryResponse> => {
  const bucket = historyBucket(startDate, endDate);
  const firstBucket = bucketStart(startDate, bucket);
  const afterLastBucket = nextBucketStart(bucketStart(endDate, bucket), bucket);

  // Convert startDate and endDate to their equivalent ObjectId representations
  const startObjectId =
    Math.floor(startDate.getTime() / 1000).toString(16) + '0000000000000000';
  const endObjectId =
    Math.floor(endDate.getTime() / 1000).toString(16) + 'ffffffffffffffff';

  // $dateTrunc and $densify require MongoDB 5.0/5.1 respectively.
  const pipeline: PipelineStage[] = [
    {
      $match: {
        _id: {
          $gte: new mongoose.Types.ObjectId(startObjectId),
          $lte: new mongoose.Types.ObjectId(endObjectId),
        },
        ...(id ? { user: new mongoose.Types.ObjectId(id) } : {}),
      },
    },
    {
      $group: {
        _id: {
          date: {
            $dateTrunc: { date: { $toDate: '$_id' }, unit: bucket },
          },
          type: '$type',
        },
        count: { $sum: 1 },
      },
    },
    {
      $lookup: {
        from: balloonCollection,
        localField: '_id.type',
        foreignField: '_id',
        as: 'balloon',
      },
    },
    { $unwind: '$balloon' },
    {
      $group: {
        _id: '$_id.date',
        pops: {
          $push: { k: '$balloon.name', v: '$count' },
        },
      },
    },
    {
      $project: {
        _id: 0,
        date: '$_id',
        pops: { $arrayToObject: '$pops' },
      },
    },
    {
      $densify: {
        field: 'date',
        range: {
          step: 1,
          unit: bucket,
          // $densify's upper bound is exclusive.
          bounds: [firstBucket, afterLastBucket],
        },
      },
    },
    {
      $project: {
        _id: 0,
        date: 1,
        pops: { $ifNull: ['$pops', {}] },
      },
    },
    { $sort: { date: 1 } },
  ];

  const history = await CountHistory.aggregate<HistoryNode>(pipeline).exec();

  if (history.length > 0) {
    return { history, bucket };
  }

  // No pop matched, so there is nothing for $densify to fill.
  const emptyHistory: HistoryNode[] = [];
  for (
    let date = firstBucket;
    date < afterLastBucket;
    date = nextBucketStart(date, bucket)
  ) {
    emptyHistory.push({ date: new Date(date), pops: {} });
  }
  return { history: emptyHistory, bucket };
};

export const fetchScores = async (
  id: string,
): Promise<
  {
    name: string;
    count: number;
  }[]
> => {
  const scores = (await CountHistory.aggregate([
    {
      $match: {
        user: new mongoose.Types.ObjectId(id),
      },
    },
    {
      $group: {
        _id: '$type',
        count: {
          $sum: 1,
        },
      },
    },
    {
      $lookup: {
        from: 'balloons',
        localField: '_id',
        foreignField: '_id',
        as: 'balloon',
      },
    },
    {
      $unwind: '$balloon',
    },
    {
      $project: {
        _id: 0,
        name: '$balloon.name',
        count: 1,
      },
    },
  ]).exec()) as { name: string; count: number }[];

  return scores;
};

// ─── Spawn Token Utilities ────────────────────────────────────────────────

// How long a balloon stays poppable after its scheduled spawn time.
const SPAWN_TOKEN_TTL_MS = 30 * 1000;

/**
 * The delay range between balloon spawns. The backend is the single source of
 * truth for this so the schedule it hands out matches the published config.
 */
export const getSpawnInterval = (): { min: number; max: number } =>
  process.env.NODE_ENV === 'development'
    ? { min: 10 * 1000, max: 15 * 1000 }
    : { min: 1000, max: 10 * 60000 };

const randomBetween = (min: number, max: number) =>
  Math.floor(Math.random() * (max - min + 1)) + min;

// A new user's first balloon spawns right away and stays poppable this long, so
// the extension's welcome page can show it. Kept short because older clients
// only retry a failed spawn (e.g. on a store page) once the token expires.
const ONBOARDING_TOKEN_TTL_MS = 5 * 60 * 1000;
// The second balloon comes sooner than usual, so a new user sees the game
// continue while browsing. Not before 30 s: Chrome alarms cannot fire sooner,
// so an earlier spawnAt would fire late and cut into the 30 s pop window.
const SECOND_BALLOON_INTERVAL = { min: 30 * 1000, max: 90 * 1000 };

/**
 * How many pops the user has, capped at 2: enough to pick the onboarding
 * schedule. Pops from before per-pop history count too.
 */
const getOnboardingPops = async (userId: string): Promise<number> => {
  const pops = await CountHistory.find({
    user: new mongoose.Types.ObjectId(userId),
  })
    .select('_id')
    .limit(2)
    .lean();
  if (pops.length >= 2) return 2;

  const hasLegacyPops = await Count.exists({
    _id: new mongoose.Types.ObjectId(userId),
    count: { $gt: 0 },
  });
  return hasLegacyPops ? 2 : pops.length;
};

/**
 * Returns the user's active spawn schedule, creating one if none exists or the
 * previous one expired.
 *
 * Idempotent: while a schedule is active, repeated calls return the same
 * token and spawn time, so a client cannot obtain extra balloons by polling.
 *
 * New users get an onboarding schedule: the first balloon spawns right away
 * with a longer pop window, and the second comes sooner than usual. Each rule
 * applies once per account, because the pop count only goes up.
 */
export const getOrCreateSpawnSchedule = async (
  userId: string,
  spawnRate = 1,
): Promise<SpawnTokenDocument> => {
  const now = Date.now();

  let schedule = await SpawnToken.findOne({ userId });

  // The TTL monitor runs about once a minute, so replace expired rows here.
  if (schedule && schedule.expiresAt.getTime() <= now) {
    await SpawnToken.deleteOne({ _id: schedule._id });
    schedule = null;
  }

  if (schedule) return schedule;

  const balloon = await selectBalloonType();
  const pops = await getOnboardingPops(userId);
  const interval = getSpawnInterval();
  // The second balloon may come sooner, never later than the normal interval.
  const { min, max } =
    pops === 1
      ? {
          min: Math.min(SECOND_BALLOON_INTERVAL.min, interval.max),
          max: Math.min(SECOND_BALLOON_INTERVAL.max, interval.max),
        }
      : interval;
  // The first balloon spawns right away. Otherwise the user's spawnRate slider
  // can only slow things down; the route clamps it to [0.1, 1] so it can never
  // be used to obtain balloons faster than the server's configured interval.
  const spawnAt =
    pops === 0
      ? now
      : now +
        randomBetween(Math.round(min / spawnRate), Math.round(max / spawnRate));
  const expiresAt =
    spawnAt + (pops === 0 ? ONBOARDING_TOKEN_TTL_MS : SPAWN_TOKEN_TTL_MS);
  const nonce = crypto.randomUUID();

  const payload: SpawnTokenPayload = {
    sub: userId,
    type: 'spawn',
    nonce,
    spawnAt,
  };
  const token = jwt.sign(payload, process.env.JWT_SECRET!, {
    // nbf keeps the token unusable before the scheduled spawn time; exp ends
    // the poppable window. jwt.verify enforces both.
    notBefore: Math.max(0, Math.floor((spawnAt - now) / 1000)),
    expiresIn: Math.ceil((expiresAt - now) / 1000),
  });

  try {
    return await SpawnToken.create({
      userId: new mongoose.Types.ObjectId(userId),
      balloon: balloon._id,
      balloonName: balloon.name,
      nonce,
      token,
      spawnAt: new Date(spawnAt),
      expiresAt: new Date(expiresAt),
    });
  } catch (e) {
    // A concurrent request won the race; return the schedule it created.
    const existing = await SpawnToken.findOne({ userId });
    if (existing) return existing;
    throw e;
  }
};

export const verifySpawnToken = (token: string): Promise<SpawnTokenPayload> => {
  return new Promise((resolve, reject) => {
    jwt.verify(token, process.env.JWT_SECRET!, (err, decoded) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(decoded as SpawnTokenPayload);
    });
  });
};

export const consumeSpawnToken = async (
  token: string,
  userId: string,
): Promise<{ balloon: string }> => {
  const payload = await verifySpawnToken(token);

  if (payload.type !== 'spawn') {
    throw new Error('Invalid token type');
  }
  if (payload.sub !== userId) {
    throw new Error('Token does not belong to user');
  }

  // Atomically delete the schedule so the token can only be redeemed once.
  // Deleting also frees the user's slot for the next schedule.
  const result = await SpawnToken.findOneAndDelete({
    userId: new mongoose.Types.ObjectId(userId),
    nonce: payload.nonce,
  });

  if (!result) {
    throw new Error('Spawn token already used or expired');
  }

  return { balloon: result.balloon.toString() };
};

type BalloonPlain = {
  _id: mongoose.Types.ObjectId;
  name: string;
  value: number;
  spawn_chance: number;
  season?: {
    start: { month: number; day: number };
    end: { month: number; day: number };
    timeZone?: string;
  };
};

export const selectBalloonType = async (
  now: Date = new Date(),
): Promise<BalloonPlain> => {
  const balloons = await Balloon.find({}).lean();
  const eligible = balloons.filter((b) => {
    if (!b.season) return true;
    return isInSeason(b.season, now);
  });

  if (eligible.length === 0) {
    // Fall back to all balloons if none are in season
    return balloons[Math.floor(Math.random() * balloons.length)];
  }

  const totalWeight = eligible.reduce((sum, b) => sum + b.spawn_chance, 0);
  let random = Math.random() * totalWeight;
  for (const balloon of eligible) {
    random -= balloon.spawn_chance;
    if (random <= 0) return balloon;
  }
  return eligible[eligible.length - 1];
};

export const isInSeason = (
  season: {
    start: { month: number; day: number };
    end: { month: number; day: number };
    timeZone?: string;
  },
  date: Date = new Date(),
): boolean => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: season.timeZone,
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(date);
  const month = Number(parts.find((part) => part.type === 'month')?.value);
  const day = Number(parts.find((part) => part.type === 'day')?.value);
  const current = month * 100 + day;
  const start = season.start.month * 100 + season.start.day;
  const end = season.end.month * 100 + season.end.day;

  return start <= end
    ? current >= start && current <= end
    : current >= start || current <= end;
};

// ─── Party Utilities ──────────────────────────────────────────────────────

// Configuration for every party; not stored per party.
export const PARTY_MAX_MEMBERS = 6;
// How long a player waits after leaving (or being removed) before they can
// join or create another party.
export const PARTY_REJOIN_WAIT_MS = 24 * 60 * 60 * 1000;
// Seasons run from Monday 00:00 to the next Monday 00:00 in this time zone.
// Still to decide between 'UTC' and 'Europe/Brussels'; any IANA name works.
export const PARTY_SEASON_TIME_ZONE = 'UTC';

const partyCodeAlphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export const generatePartyCode = (): string => {
  let code = 'LOON-';
  for (let i = 0; i < 4; i++) {
    code += partyCodeAlphabet[randomInt(partyCodeAlphabet.length)];
  }
  return code;
};

export const isDuplicateKeyError = (e: unknown): boolean =>
  typeof e === 'object' &&
  e !== null &&
  (e as { code?: unknown }).code === 11000;

// Milliseconds between the instant and the same wall-clock time in UTC.
const timeZoneOffset = (instant: number, timeZone: string): number => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
      .formatToParts(new Date(instant))
      .map((part) => [part.type, Number(part.value)]),
  );
  const wallClock = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return wallClock - Math.floor(instant / 1000) * 1000;
};

// The instant at which the wall clock in the time zone shows `wallClock`
// (a time expressed as if it were UTC).
const zonedTimeToInstant = (wallClock: number, timeZone: string): number => {
  const guess = wallClock - timeZoneOffset(wallClock, timeZone);
  return wallClock - timeZoneOffset(guess, timeZone);
};

export const getPartySeason = (
  now: Date = new Date(),
): { start: Date; end: Date } => {
  const timeZone = PARTY_SEASON_TIME_ZONE;
  const wallNow = new Date(
    now.getTime() + timeZoneOffset(now.getTime(), timeZone),
  );
  const daysSinceMonday = (wallNow.getUTCDay() + 6) % 7;
  const monday = Date.UTC(
    wallNow.getUTCFullYear(),
    wallNow.getUTCMonth(),
    wallNow.getUTCDate() - daysSinceMonday,
  );
  return {
    start: new Date(zonedTimeToInstant(monday, timeZone)),
    end: new Date(zonedTimeToInstant(monday + 7 * 86400000, timeZone)),
  };
};

export const formatParty = async (
  party: PartyDocument,
): Promise<ResponseSchema['party']> => {
  const season = getPartySeason();
  const seasonStartId = new mongoose.Types.ObjectId(
    Math.floor(season.start.getTime() / 1000).toString(16) + '0000000000000000',
  );

  const [members, counts] = await Promise.all([
    User.find({ partyId: party._id })
      .sort({ partyJoinedAt: 1 })
      .select('username'),
    // Pops count with their balloon's value, like the user's own count.
    CountHistory.aggregate<{ _id: mongoose.Types.ObjectId; count: number }>([
      { $match: { partyId: party._id, _id: { $gte: seasonStartId } } },
      {
        $group: {
          _id: { user: '$user', type: '$type' },
          pops: { $sum: 1 },
        },
      },
      {
        $lookup: {
          from: balloonCollection,
          localField: '_id.type',
          foreignField: '_id',
          as: 'balloon',
        },
      },
      { $unwind: '$balloon' },
      {
        $group: {
          _id: '$_id.user',
          count: { $sum: { $multiply: ['$pops', '$balloon.value'] } },
        },
      },
    ]).exec(),
  ]);

  const countByUser = new Map(
    counts.map((entry) => [entry._id.toString(), entry.count]),
  );

  return {
    name: party.name,
    inviteCode: party.code,
    hostId: party.hostId.toString(),
    maxMembers: PARTY_MAX_MEMBERS,
    seasonEndsAt: season.end.toISOString(),
    seasonCount: counts.reduce((sum, entry) => sum + entry.count, 0),
    members: members.map((member) => ({
      id: member.id,
      username: member.username ?? '',
      seasonCount: countByUser.get(member.id) ?? 0,
    })),
  };
};

/**
 * Takes the user out of the party: the member who joined first becomes host
 * if the host left, and the party is deleted when nobody is left. Pops keep
 * their partyId. Also call this after the user is deleted.
 */
export const leaveParty = async (
  userId: string,
  partyId: mongoose.Types.ObjectId,
): Promise<void> => {
  await User.updateOne(
    { _id: userId, partyId },
    {
      $unset: { partyId: 1, partyJoinedAt: 1 },
      $set: { partyLeftAt: new Date() },
    },
  );

  const party = await Party.findById(partyId);
  if (!party) return;

  const firstMember = await User.findOne({ partyId }).sort({
    partyJoinedAt: 1,
  });
  if (!firstMember) {
    await Party.deleteOne({ _id: partyId });
    return;
  }
  if (party.hostId.equals(userId)) {
    party.hostId = firstMember._id;
    await party.save();
  }
};
