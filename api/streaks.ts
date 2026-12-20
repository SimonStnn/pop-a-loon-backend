import mongoose from 'mongoose';
import CountHistory from './schemas/counthistory';
import User, { type UserDocument, type UserStreak } from './schemas/user';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const toUtcDayStart = (date: Date): Date =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));

export const utcDayDiff = (a: Date, b: Date): number =>
  Math.round(
    (toUtcDayStart(a).getTime() - toUtcDayStart(b).getTime()) / MS_PER_DAY,
  );

export const computeEffectiveStreak = (
  streak?: UserStreak,
  now: Date = new Date(),
): { currentStreak: number; longestStreak: number } => {
  if (!streak) {
    return { currentStreak: 0, longestStreak: 0 };
  }

  const longestStreak = Math.max(0, streak.longest ?? 0);
  if (!streak.lastPopDate || (streak.current ?? 0) <= 0) {
    return { currentStreak: 0, longestStreak };
  }

  const daysSinceLastPop = utcDayDiff(now, new Date(streak.lastPopDate));
  // Active if popped today (0) or yesterday (1) in UTC; clamp minor negative skew.
  const currentStreak = daysSinceLastPop <= 1 ? streak.current : 0;

  return { currentStreak, longestStreak };
};

export const calculateStreakFromDates = (
  dates: Date[],
  now: Date = new Date(),
): UserStreak => {
  if (dates.length === 0) {
    return { current: 0, longest: 0 };
  }

  const uniqueDays = Array.from(
    new Set(dates.map((date) => toUtcDayStart(date).getTime())),
  ).sort((a, b) => a - b);

  let run = 1;
  let longest = 1;

  for (let i = 1; i < uniqueDays.length; i++) {
    const diff = Math.round((uniqueDays[i] - uniqueDays[i - 1]) / MS_PER_DAY);
    if (diff === 1) {
      run += 1;
      if (run > longest) longest = run;
    } else if (diff > 1) {
      run = 1;
    }
  }

  const lastPopDate = new Date(uniqueDays[uniqueDays.length - 1]);
  const daysSinceLastPop = utcDayDiff(now, lastPopDate);

  return {
    current: daysSinceLastPop <= 1 ? run : 0,
    longest,
    lastPopDate,
  };
};

export const advanceStreak = (
  streak: UserStreak | undefined,
  popDate: Date = new Date(),
): UserStreak => {
  const popDay = toUtcDayStart(popDate);

  if (!streak || !streak.lastPopDate) {
    return {
      current: 1,
      longest: Math.max(streak?.longest ?? 0, 1),
      lastPopDate: popDay,
    };
  }

  const lastPopDay = toUtcDayStart(new Date(streak.lastPopDate));
  const diff = utcDayDiff(popDay, lastPopDay);

  if (diff <= 0) {
    const current = Math.max(streak.current ?? 0, 1);
    return {
      current,
      longest: Math.max(streak.longest ?? 0, current),
      lastPopDate: diff < 0 ? lastPopDay : popDay,
    };
  }

  if (diff === 1) {
    const current = (streak.current ?? 0) + 1;
    return {
      current,
      longest: Math.max(streak.longest ?? 0, current),
      lastPopDate: popDay,
    };
  }

  return {
    current: 1,
    longest: Math.max(streak.longest ?? 0, 1),
    lastPopDate: popDay,
  };
};

const isStreakInitialized = (streak?: UserStreak): streak is UserStreak =>
  streak !== undefined &&
  typeof streak.current === 'number' &&
  typeof streak.longest === 'number';

export const backfillUserStreak = async (
  userId: string,
  now: Date = new Date(),
): Promise<UserStreak> => {
  const days = await CountHistory.aggregate<{ _id: Date }>([
    { $match: { user: new mongoose.Types.ObjectId(userId) } },
    {
      $group: {
        _id: { $dateTrunc: { date: { $toDate: '$_id' }, unit: 'day' } },
      },
    },
    { $sort: { _id: 1 } },
  ]).exec();

  const streak = calculateStreakFromDates(
    days.map((entry) => entry._id),
    now,
  );

  await User.updateOne({ _id: userId }, { $set: { streak } }).exec();
  return streak;
};

export const backfillMissingStreaksForLeaderboard = async (
  now: Date = new Date(),
): Promise<void> => {
  const usersToBackfill = await User.find(
    {
      username: { $ne: null },
      'streak.longest': { $exists: false },
    },
    { _id: 1 },
  )
    .lean()
    .exec();

  if (usersToBackfill.length === 0) return;

  const userIds = usersToBackfill.map((u) => u._id);
  const grouped = await CountHistory.aggregate<{
    _id: mongoose.Types.ObjectId;
    days: Date[];
  }>([
    { $match: { user: { $in: userIds } } },
    {
      $group: {
        _id: {
          user: '$user',
          day: { $dateTrunc: { date: { $toDate: '$_id' }, unit: 'day' } },
        },
      },
    },
    {
      $group: {
        _id: '$_id.user',
        days: { $push: '$_id.day' },
      },
    },
  ]).exec();

  const daysByUser = new Map<string, Date[]>();
  for (const entry of grouped) {
    daysByUser.set(entry._id.toString(), entry.days);
  }

  await User.bulkWrite(
    userIds.map((userId) => ({
      updateOne: {
        filter: { _id: userId },
        update: {
          $set: {
            streak: calculateStreakFromDates(
              daysByUser.get(userId.toString()) ?? [],
              now,
            ),
          },
        },
      },
    })),
  );
};

export const ensureUserStreak = async (
  user: UserDocument,
  now: Date = new Date(),
): Promise<UserStreak> => {
  if (isStreakInitialized(user.streak)) {
    return user.streak;
  }

  const streak = await backfillUserStreak(user._id.toString(), now);
  user.streak = streak;
  return streak;
};

/**
 * Updates the user's persisted streak after a new CountHistory document has
 * been saved. For uninitialized legacy users, backfills directly from
 * CountHistory so the just-inserted pop is counted exactly once.
 */
export const recordUserPopStreak = async (
  userId: string,
  popDate: Date = new Date(),
): Promise<{ currentStreak: number; longestStreak: number }> => {
  const user = await User.findById(userId, { streak: 1 }).lean().exec();
  if (!user) {
    return { currentStreak: 0, longestStreak: 0 };
  }

  if (!isStreakInitialized(user.streak)) {
    const streak = await backfillUserStreak(userId, popDate);
    return computeEffectiveStreak(streak, popDate);
  }

  const nextStreak = advanceStreak(user.streak, popDate);
  await User.updateOne({ _id: userId }, { $set: { streak: nextStreak } }).exec();
  return computeEffectiveStreak(nextStreak, popDate);
};
