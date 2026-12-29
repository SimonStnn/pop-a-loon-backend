import mongoose from 'mongoose';

export type JWTSignature = {
  id: string;
};

export type SpawnTokenPayload = {
  sub: string;
  type: 'spawn';
  nonce: string; // Random UUID linking this JWT to its single-use DB schedule row.
  nbf: number; // The spawn time, in seconds.
  exp: number; // The end of the pop window, in seconds.
};

export type MongooseDocumentType<T> = mongoose.Document<unknown, {}, T> &
  T & {
    _id: mongoose.Types.ObjectId;
  };

export type ResponseSchema = {
  user: {
    id: string;
    username?: string;
    email?: string;
    hasRecoveryCode?: boolean;
    count: number;
    // Days in a row with a pop, in UTC. Only for the user themselves.
    currentStreak?: number;
    longestStreak?: number;
    updatedAt: Date;
    createdAt: Date;
  };
  party: {
    name: string;
    inviteCode: string;
    hostId: string;
    maxMembers: number;
    seasonEndsAt: string;
    // This season's score for the party, also from members who left since.
    seasonCount: number;
    // PARTY_GOAL_PER_MEMBER times the number of members.
    seasonGoal: number;
    // In the order they joined.
    members: { id: string; username: string; seasonCount: number }[];
    // This season's news, newest first, at most 10. Derived, not stored.
    feed: ({ at: string } & (
      | { type: 'joined'; username: string }
      | { type: 'rarePop'; username: string; balloon: string }
      | { type: 'goalReached' }
    ))[];
  };
  // A party on the weekly league. Only public fields: no members or code.
  partyRanking: {
    rank: number;
    name: string;
    memberCount: number;
    seasonCount: number;
  };
  partyLeaderboard: {
    topParties: ResponseSchema['partyRanking'][];
    // `null` when the player is not in a party.
    ownParty: ResponseSchema['partyRanking'] | null;
  };
};

export type HistoryBucket = 'day' | 'week' | 'month';

export type HistoryNode = {
  date: Date;
  pops: Record<string, number>;
};

export type HistoryResponse = {
  history: HistoryNode[];
  bucket: HistoryBucket;
};

declare module 'express' {
  export interface Request {
    jwt?: JWTSignature | undefined;
  }
}
