import CountHistory from './schemas/counthistory';
import User, { type Streak, type UserDocument } from './schemas/user';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The start of the date's day in UTC, like the rest of the game. */
const dayStart = (date: Date): number =>
  Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

/** The streak after a pop at `date`. Only the first pop of a day changes it. */
export const advanceStreak = (
  streak: Streak | undefined,
  date: Date,
): Streak => {
  const day = dayStart(date);
  const last = streak?.lastDay.getTime();
  if (streak && last! >= day) return streak;

  const current = streak && last === day - DAY_MS ? streak.current + 1 : 1;
  return {
    current,
    longest: Math.max(streak?.longest ?? 0, current),
    lastDay: new Date(day),
  };
};

/**
 * The streak as it stands now. The stored one is only written when popping, so
 * it does not know about missed days. Today without a pop does not end it yet.
 */
export const describeStreak = (streak: Streak, now = new Date()) => ({
  currentStreak:
    streak.lastDay.getTime() >= dayStart(now) - DAY_MS ? streak.current : 0,
  longestStreak: streak.longest,
});

/**
 * The user's stored streak. Users from before streaks have none: theirs is
 * worked out once from their pop history and stored.
 */
export const loadStreak = async (
  user: UserDocument,
): Promise<Streak | undefined> => {
  if (user.streak) return user.streak;

  const days = await CountHistory.aggregate<{ _id: Date }>([
    { $match: { user: user._id } },
    {
      $group: {
        // Pops store their time in their _id.
        _id: { $dateTrunc: { date: { $toDate: '$_id' }, unit: 'day' } },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  const streak = days.reduce<Streak | undefined>(
    (result, { _id }) => advanceStreak(result, _id),
    undefined,
  );
  // Without pops there is nothing to store yet.
  if (streak) {
    await User.updateOne(
      { _id: user._id, streak: { $exists: false } },
      { $set: { streak } },
    );
  }
  return streak;
};

/** Counts a pop, already in the history, for the user's streak. */
export const recordStreak = async (
  user: UserDocument,
  poppedAt: Date,
): Promise<Streak> => {
  const streak = await loadStreak(user);
  const next = advanceStreak(streak, poppedAt);
  if (streak && next !== streak) {
    // Matches nothing when another pop just counted this day: same result.
    await User.updateOne(
      { _id: user._id, 'streak.lastDay': streak.lastDay },
      { $set: { streak: next } },
    );
  }
  return next;
};
