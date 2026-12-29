import { createHash, randomInt, randomUUID } from 'crypto';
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
  type Balloon as BalloonFields,
  type Season,
} from './schemas/balloon';
import CountHistory from './schemas/counthistory';
import {
  HistoryBucket,
  HistoryNode,
  HistoryResponse,
  JWTSignature,
  ResponseSchema,
  SpawnTokenPayload,
} from './const';
import SpawnToken, { SpawnTokenDocument } from './schemas/spawn-token';
import Party, { PartyDocument } from './schemas/party';
import { HttpError } from './middleware/error_handler';
import logger from './logger';
import { containsBadWords } from './profanity';
import { describeStreak, loadStreak } from './streaks';

// ─── Cache ────────────────────────────────────────────────────────────────

const cache = new Map<string, { value: Promise<unknown>; expires: number }>();

/**
 * Returns the cached result of `load`, or runs it and keeps the result for
 * `ttlMs`. Concurrent callers share one run.
 */
const remember = <T>(
  key: string,
  ttlMs: number,
  load: () => Promise<T>,
): Promise<T> => {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.value as Promise<T>;

  for (const [oldKey, entry] of cache) {
    if (entry.expires <= now) cache.delete(oldKey);
  }
  const value = load();
  cache.set(key, { value, expires: now + ttlMs });
  value.catch(() => cache.delete(key));
  return value;
};

// ─── General ──────────────────────────────────────────────────────────────

export const validateEnv = () => {
  for (const name of ['DATABASE_URL', 'JWT_SECRET']) {
    if (!process.env[name]) {
      console.error(`${name} is not set`);
      process.exit(1);
    }
  }
  if (process.env.JWT_SECRET!.length < 32) {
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

// Pop history starts here; earlier pops only exist as a total per user.
const HISTORY_START = new Date(Date.UTC(2024, 6, 1));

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
  /** An optional start date, after the start of the pop history. */
  startDate: (chain: ValidationChain) =>
    chain
      .optional()
      .isISO8601()
      .bail()
      .custom((value: string) => {
        if (new Date(value) < HISTORY_START)
          throw new Error('Start date must be after 2024-07-01');
        return true;
      }),
};

/** Throws a 400 when the start date comes after the end date. */
export const checkDateRange = (
  startDate?: Date | null,
  endDate?: Date | null,
) => {
  if (startDate && startDate > (endDate ?? new Date())) {
    throw new HttpError(400, 'Start date must be before end date');
  }
};

/**
 * The lowest (`start`) or highest (`end`) ObjectId made at the date's second.
 * Pops store their time in their _id, so this filters pops by date. Dates
 * outside what an ObjectId can hold (1970 to 2106) are clamped.
 */
export const objectIdAt = (date: Date, edge: 'start' | 'end') => {
  const seconds = Math.min(
    Math.max(Math.floor(date.getTime() / 1000), 0),
    0xffffffff,
  );
  return new mongoose.Types.ObjectId(
    seconds.toString(16).padStart(8, '0') +
      (edge === 'start' ? '0' : 'f').repeat(16),
  );
};

const dateRangeMatch = (startDate?: Date | null, endDate?: Date | null) => {
  const _id: Record<string, mongoose.Types.ObjectId> = {};
  if (startDate) _id.$gte = objectIdAt(startDate, 'start');
  if (endDate) _id.$lte = objectIdAt(endDate, 'end');
  return Object.keys(_id).length > 0 ? { _id } : {};
};

/**
 * Groups pops by `key` and adds up their balloons' values, giving
 * `{ _id: key, count }` per group.
 */
const popValueStages = (key: string): PipelineStage[] => [
  { $group: { _id: { key, type: '$type' }, pops: { $sum: 1 } } },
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
      _id: '$_id.key',
      count: { $sum: { $multiply: ['$pops', '$balloon.value'] } },
    },
  },
];

// ─── Users ────────────────────────────────────────────────────────────────

export const generateToken = (id: string): string => {
  // There is no refresh flow, so an expiring auth token would force users
  // through account recovery. Tokens stay valid until JWT_SECRET is rotated.
  return jwt.sign({ id } as JWTSignature, process.env.JWT_SECRET!, {
    algorithm: 'HS256',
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
  let code = '';
  for (let i = 0; i < 24; i++) {
    code += recoveryCodeAlphabet[randomInt(recoveryCodeAlphabet.length)];
  }
  return code.match(/.{4}/g)!.join('-');
};

export const hashRecoveryCode = (code: string): string =>
  createHash('sha256').update(normalizeRecoveryCode(code)).digest('hex');

type UserFields = Pick<UserDocument, '_id' | 'username' | 'updatedAt'> &
  Partial<Pick<UserDocument, 'email' | 'recoveryHash' | 'streak'>>;

/** Email, recovery code status and streak are only for the user themselves. */
export const formatUser = (
  user: UserFields,
  count: { count: number },
  self = false,
): ResponseSchema['user'] => {
  return {
    id: user._id.toString(),
    username: user.username,
    email: self ? user.email : undefined,
    hasRecoveryCode: self ? Boolean(user.recoveryHash) : undefined,
    count: count.count,
    ...(self && user.streak ? describeStreak(user.streak) : {}),
    updatedAt: user.updatedAt,
    createdAt: user._id.getTimestamp(),
  };
};

/** The user with their count, or a 404 when they don't exist. */
export const getUserAndCount = async (
  id: string,
  self: boolean,
): Promise<ResponseSchema['user']> => {
  const [user, count] = await Promise.all([
    User.findById(id),
    getUserCount(id),
  ]);
  if (!user) throw new HttpError(404, 'User not found');
  if (self) user.streak = await loadStreak(user);
  return formatUser(user, count, self);
};

/**
 * The user's pop count, weighted by balloon value, in the date range. Without
 * a start date, the total from before the pop history counts too.
 */
export const getUserCount = async (
  id: string,
  startDate?: Date | null,
  endDate?: Date | null,
): Promise<{ count: number }> => {
  const user = new mongoose.Types.ObjectId(id);
  const [pops, legacy] = await Promise.all([
    CountHistory.aggregate<{ count: number }>([
      { $match: { user, ...dateRangeMatch(startDate, endDate) } },
      ...popValueStages('$user'),
    ]),
    startDate ? null : Count.findById(user).select('count').lean(),
  ]);
  return { count: (pops[0]?.count ?? 0) + (legacy?.count ?? 0) };
};

// ─── Leaderboard and statistics ───────────────────────────────────────────

export type RankedUser = UserFields & { count: number; rank: number };

/**
 * Everyone with a username and at least one pop in the range, best first.
 * Equal counts share a rank. Cached for a minute per range.
 */
export const fetchRanking = (
  startDate?: Date | null,
  endDate?: Date | null,
): Promise<RankedUser[]> =>
  remember(
    `ranking-${startDate?.getTime()}-${endDate?.getTime()}`,
    60 * 1000,
    async () => {
      const ranking = await CountHistory.aggregate<{
        _id: mongoose.Types.ObjectId;
        count: number;
        rank: number;
        user: UserFields;
      }>([
        { $match: dateRangeMatch(startDate, endDate) },
        ...popValueStages('$user'),
        // Totals from before the pop history belong to every range without
        // a start date.
        ...(startDate
          ? []
          : [
              {
                $unionWith: {
                  coll: countCollection,
                  pipeline: [{ $project: { count: 1 } }],
                },
              },
              { $group: { _id: '$_id', count: { $sum: '$count' } } },
            ]),
        { $match: { count: { $gt: 0 } } },
        {
          $lookup: {
            from: userCollection,
            localField: '_id',
            foreignField: '_id',
            pipeline: [{ $project: { username: 1, updatedAt: 1 } }],
            as: 'user',
          },
        },
        { $unwind: '$user' },
        { $match: { 'user.username': { $nin: [null, ''] } } },
        {
          $setWindowFields: {
            sortBy: { count: -1 },
            output: { rank: { $rank: {} } },
          },
        },
        // Same order on every request, so pages never skip or repeat a tie.
        { $sort: { rank: 1, _id: 1 } },
      ]);
      return ranking.map(({ user, count, rank }) => ({
        ...user,
        count,
        rank,
      }));
    },
  );

export const fetchTotalPopped = (): Promise<number> =>
  remember('totalPopped', 5 * 60 * 1000, async () => {
    const [legacy, pops] = await Promise.all([
      Count.aggregate<{ total: number }>([
        { $group: { _id: null, total: { $sum: '$count' } } },
      ]),
      CountHistory.estimatedDocumentCount(),
    ]);
    return (legacy[0]?.total ?? 0) + pops;
  });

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

/** Pops per balloon type per day, week or month (in UTC). */
export const fetchHistory = async (
  startDate: Date,
  endDate: Date,
  id?: string,
): Promise<HistoryResponse> => {
  const bucket = historyBucket(startDate, endDate);
  const firstBucket = bucketStart(startDate, bucket);
  const afterLastBucket = nextBucketStart(bucketStart(endDate, bucket), bucket);

  // $dateTrunc and $densify require MongoDB 5.0/5.1 respectively.
  const pipeline: PipelineStage[] = [
    {
      $match: {
        ...dateRangeMatch(startDate, endDate),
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

/** The user's number of pops per balloon type. */
export const fetchScores = (id: string) =>
  CountHistory.aggregate<{ name: string; count: number }>([
    { $match: { user: new mongoose.Types.ObjectId(id) } },
    { $group: { _id: '$type', count: { $sum: 1 } } },
    {
      $lookup: {
        from: balloonCollection,
        localField: '_id',
        foreignField: '_id',
        as: 'balloon',
      },
    },
    { $unwind: '$balloon' },
    { $project: { _id: 0, name: '$balloon.name', count: 1 } },
  ]).exec();

// ─── Spawn tokens ─────────────────────────────────────────────────────────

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
  const nonce = randomUUID();

  // nbf keeps the token unusable before the scheduled spawn time; exp ends
  // the poppable window. jwt.verify enforces both. JWT times are in whole
  // seconds: rounding up never lets a balloon be popped early.
  const payload: SpawnTokenPayload = {
    sub: userId,
    type: 'spawn',
    nonce,
    nbf: Math.ceil(spawnAt / 1000),
    exp: Math.ceil(expiresAt / 1000),
  };
  const token = jwt.sign(payload, process.env.JWT_SECRET!);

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

/**
 * Redeems the spawn token once and returns the id of its balloon type.
 * Throws a 400 when the token is not valid for this user right now.
 */
export const consumeSpawnToken = async (
  token: string,
  userId: string,
): Promise<mongoose.Types.ObjectId> => {
  let payload: SpawnTokenPayload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET!, {
      algorithms: ['HS256'],
    }) as SpawnTokenPayload;
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }

  if (payload.type !== 'spawn') {
    throw new HttpError(400, 'Invalid token type');
  }
  if (payload.sub !== userId) {
    throw new HttpError(400, 'Token does not belong to user');
  }

  // Atomically delete the schedule so the token can only be redeemed once.
  // Deleting also frees the user's slot for the next schedule.
  const result = await SpawnToken.findOneAndDelete({
    userId: new mongoose.Types.ObjectId(userId),
    nonce: payload.nonce,
  });

  if (!result) {
    throw new HttpError(400, 'Spawn token already used or expired');
  }

  return result.balloon;
};

const DEFAULT_BALLOON = 'default';

/** Whether the balloon can be drawn now. Throws when its data is invalid. */
const canSpawn = (
  { spawn_chance, season }: BalloonFields,
  now: Date,
): boolean => {
  // `lean()` skips the schema, so the chance can be missing or not a number.
  if (!Number.isFinite(spawn_chance) || spawn_chance < 0) {
    throw new Error(`invalid spawn_chance ${JSON.stringify(spawn_chance)}`);
  }
  return !season || isInSeason(season, now);
};

/**
 * Draws a balloon by spawn chance from those in season. Balloons with invalid
 * data are skipped and logged. When nothing can be drawn it is always the
 * default balloon, never a special one.
 */
export const drawBalloon = <T extends BalloonFields>(
  balloons: T[],
  now: Date = new Date(),
): T => {
  const eligible = balloons.filter((balloon) => {
    try {
      return canSpawn(balloon, now);
    } catch (e) {
      logger.error(
        `Balloon "${balloon.name}" skipped: ${(e as Error).message}`,
      );
      return false;
    }
  });

  const totalWeight = eligible.reduce((sum, b) => sum + b.spawn_chance, 0);
  let random = Math.random() * totalWeight;
  for (const balloon of eligible) {
    random -= balloon.spawn_chance;
    if (random < 0) return balloon;
  }

  const fallback = balloons.find((b) => b.name === DEFAULT_BALLOON);
  if (!fallback) {
    logger.error('No balloon could be drawn and there is no default balloon');
    throw new HttpError(503, 'No balloon types are set up');
  }
  logger.error('No balloon could be drawn: using the default balloon');
  return fallback;
};

const selectBalloonType = async () => drawBalloon(await Balloon.find().lean());

const isInSeason = (season: Season, date: Date): boolean => {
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
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    throw new Error('start and end need a month and a day');
  }

  return start <= end
    ? current >= start && current <= end
    : current >= start || current <= end;
};

// ─── Parties ──────────────────────────────────────────────────────────────

// Configuration for every party; not stored per party.
export const PARTY_MAX_MEMBERS = 6;
// How long a player waits after leaving (or being removed) before they can
// join or create another party.
export const PARTY_REJOIN_WAIT_MS = 24 * 60 * 60 * 1000;
// The weekly goal grows with the party: this many pops per member.
export const PARTY_GOAL_PER_MEMBER = 150;
// Balloons this rare or rarer show up in the party feed (gold and disco).
export const PARTY_FEED_RARE_SPAWN_CHANCE = 0.05;
const PARTY_FEED_LENGTH = 10;

// The extension only accepts codes of exactly 4 characters from this alphabet.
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

/** Seasons run from Monday 00:00 UTC to the next Monday. */
const getPartySeason = (now = new Date()): { start: Date; end: Date } => {
  const daysSinceMonday = (now.getUTCDay() + 6) % 7;
  const start = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() - daysSinceMonday,
    ),
  );
  return { start, end: new Date(start.getTime() + 7 * 86400000) };
};

type PartyFeedItem = ResponseSchema['party']['feed'][number];

/** When the season's running total first reached `goal`, if it did. */
const findGoalReachedAt = async (
  partyId: mongoose.Types.ObjectId,
  seasonStart: Date,
  goal: number,
  valueByType: Map<string, number>,
): Promise<Date | null> => {
  let total = 0;
  const pops = CountHistory.find({
    partyId,
    ...dateRangeMatch(seasonStart),
  })
    .sort({ _id: 1 })
    .select('type')
    .lean()
    .cursor();
  for await (const pop of pops) {
    total += valueByType.get(pop.type.toString()) ?? 0;
    if (total >= goal) {
      await pops.close();
      return pop._id.getTimestamp();
    }
  }
  return null;
};

/**
 * This season's news, newest first: who joined, rare balloons popped and
 * when the goal was reached. Derived from pops and members; nothing stored.
 */
const buildPartyFeed = async (
  partyId: mongoose.Types.ObjectId,
  seasonStart: Date,
  members: { username?: string; partyJoinedAt?: Date }[],
  goal: number,
  seasonCount: number,
): Promise<PartyFeedItem[]> => {
  const balloons = await Balloon.find()
    .select('name value spawn_chance')
    .lean();
  const rare = balloons.filter(
    (balloon) => balloon.spawn_chance <= PARTY_FEED_RARE_SPAWN_CHANCE,
  );
  const nameByType = new Map(rare.map((b) => [b._id.toString(), b.name]));

  const [rarePops, goalReachedAt] = await Promise.all([
    rare.length === 0
      ? []
      : CountHistory.find({
          partyId,
          ...dateRangeMatch(seasonStart),
          type: { $in: rare.map((balloon) => balloon._id) },
        })
          .sort({ _id: -1 })
          .limit(PARTY_FEED_LENGTH)
          .select('user type')
          .lean(),
    goal > 0 && seasonCount >= goal
      ? findGoalReachedAt(
          partyId,
          seasonStart,
          goal,
          new Map(balloons.map((b) => [b._id.toString(), b.value])),
        )
      : null,
  ]);

  const popUsers = await User.find({
    _id: { $in: rarePops.map((pop) => pop.user) },
  })
    .select('username')
    .lean();
  const usernameById = new Map(
    popUsers.map((user) => [user._id.toString(), user.username ?? '']),
  );

  const items: PartyFeedItem[] = [
    ...members
      .filter(
        // Players without a username have nobody to name, as for pops.
        (member) =>
          member.username &&
          member.partyJoinedAt &&
          member.partyJoinedAt >= seasonStart,
      )
      .map(
        (member): PartyFeedItem => ({
          type: 'joined',
          username: member.username ?? '',
          at: member.partyJoinedAt!.toISOString(),
        }),
      ),
    // Pops of deleted users stay, but have nobody to name.
    ...rarePops
      .filter((pop) => usernameById.get(pop.user.toString()))
      .map(
        (pop): PartyFeedItem => ({
          type: 'rarePop',
          username: usernameById.get(pop.user.toString())!,
          balloon: nameByType.get(pop.type.toString())!,
          at: pop._id.getTimestamp().toISOString(),
        }),
      ),
    ...(goalReachedAt
      ? [{ type: 'goalReached', at: goalReachedAt.toISOString() } as const]
      : []),
  ];

  return items
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, PARTY_FEED_LENGTH);
};

export const formatParty = async (
  party: PartyDocument,
): Promise<ResponseSchema['party']> => {
  const season = getPartySeason();

  const [members, counts] = await Promise.all([
    User.find({ partyId: party._id })
      .sort({ partyJoinedAt: 1 })
      .select('username partyJoinedAt'),
    // Pops count with their balloon's value, like the user's own count.
    CountHistory.aggregate<{ _id: mongoose.Types.ObjectId; count: number }>([
      { $match: { partyId: party._id, ...dateRangeMatch(season.start) } },
      ...popValueStages('$user'),
    ]).exec(),
  ]);

  const countByUser = new Map(
    counts.map((entry) => [entry._id.toString(), entry.count]),
  );
  const seasonCount = counts.reduce((sum, entry) => sum + entry.count, 0);
  const seasonGoal = members.length * PARTY_GOAL_PER_MEMBER;

  return {
    name: party.name,
    inviteCode: party.code,
    hostId: party.hostId.toString(),
    maxMembers: PARTY_MAX_MEMBERS,
    seasonEndsAt: season.end.toISOString(),
    seasonCount,
    seasonGoal,
    members: members.map((member) => ({
      id: member.id,
      username: member.username ?? '',
      seasonCount: countByUser.get(member.id) ?? 0,
    })),
    feed: await buildPartyFeed(
      party._id,
      season.start,
      members,
      seasonGoal,
      seasonCount,
    ),
  };
};

export type RankedParty = ResponseSchema['partyRanking'];

/**
 * Every party with pops this season, best first. Ties keep the order the
 * parties were made in, so every rank is unique. Cached for a minute.
 */
const fetchPartyRanking = (): Promise<(RankedParty & { id: string })[]> => {
  const season = getPartySeason();
  return remember(
    `party-ranking-${season.start.getTime()}`,
    60 * 1000,
    async () => {
      const ranking = await CountHistory.aggregate<{
        _id: mongoose.Types.ObjectId;
        count: number;
        party: { name: string };
      }>([
        {
          $match: {
            partyId: { $exists: true },
            ...dateRangeMatch(season.start),
          },
        },
        ...popValueStages('$partyId'),
        { $match: { count: { $gt: 0 } } },
        // Pops keep the partyId of deleted parties; leave those out.
        {
          $lookup: {
            from: Party.collection.name,
            localField: '_id',
            foreignField: '_id',
            pipeline: [{ $project: { name: 1 } }],
            as: 'party',
          },
        },
        { $unwind: '$party' },
        { $sort: { count: -1, _id: 1 } },
      ]);

      const memberCounts = await User.aggregate<{
        _id: mongoose.Types.ObjectId;
        members: number;
      }>([
        { $match: { partyId: { $in: ranking.map((entry) => entry._id) } } },
        { $group: { _id: '$partyId', members: { $sum: 1 } } },
      ]);
      const membersByParty = new Map(
        memberCounts.map((entry) => [entry._id.toString(), entry.members]),
      );

      return ranking.map((entry, index) => ({
        id: entry._id.toString(),
        rank: index + 1,
        name: entry.party.name,
        memberCount: membersByParty.get(entry._id.toString()) ?? 0,
        seasonCount: entry.count,
      }));
    },
  );
};

/** This season's top parties and the player's own party with its rank. */
export const fetchPartyLeaderboard = async (
  limit: number,
  ownParty: PartyDocument | null,
): Promise<ResponseSchema['partyLeaderboard']> => {
  const ranking = await fetchPartyRanking();
  const strip = ({ id: _id, ...party }: RankedParty & { id: string }) => party;

  let own: RankedParty | null = null;
  if (ownParty) {
    const ranked = ranking.find(
      (entry) => entry.id === ownParty._id.toString(),
    );
    own = ranked
      ? strip(ranked)
      : {
          // No pops yet this season: right after the parties that have some.
          rank: ranking.length + 1,
          name: ownParty.name,
          memberCount: await User.countDocuments({ partyId: ownParty._id }),
          seasonCount: 0,
        };
  }

  return { topParties: ranking.slice(0, limit).map(strip), ownParty: own };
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
    // Someone may have joined while the party was being deleted.
    await User.updateMany(
      { partyId },
      { $unset: { partyId: 1, partyJoinedAt: 1 } },
    );
    return;
  }
  if (party.hostId.equals(userId)) {
    party.hostId = firstMember._id;
    await party.save();
  }
};
