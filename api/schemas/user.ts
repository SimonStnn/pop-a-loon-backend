import mongoose from 'mongoose';
import { MongooseDocumentType } from '../const';

export const name = 'users';

/** Days in a row with a pop. Written on the first pop of a day. */
export type Streak = {
  current: number;
  longest: number;
  // The start (UTC) of the last day with a pop.
  lastDay: Date;
};

export type User = {
  username?: string;
  email?: string;
  recoveryHash?: string;
  partyId?: mongoose.Types.ObjectId;
  // Picks the next host: the member who joined first.
  partyJoinedAt?: Date;
  // Starts the wait before joining or creating another party.
  partyLeftAt?: Date;
  // Missing until the first pop, or until worked out from older pops.
  streak?: Streak;
  updatedAt: Date;
};

const streakSchema = new mongoose.Schema<Streak>(
  {
    current: { type: Number, required: true },
    longest: { type: Number, required: true },
    lastDay: { type: Date, required: true },
  },
  { _id: false },
);

const schema = new mongoose.Schema({
  username: {
    type: String,
  },
  email: {
    type: String,
  },
  recoveryHash: {
    type: String,
    unique: true,
    sparse: true,
  },
  partyId: {
    type: mongoose.Schema.Types.ObjectId,
    index: true,
  },
  partyJoinedAt: {
    type: Date,
  },
  partyLeftAt: {
    type: Date,
  },
  streak: {
    type: streakSchema,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});
export type UserDocument = MongooseDocumentType<User>;

schema.pre('save', function () {
  this.updatedAt = new Date();
});

const model = mongoose.model<User>(name, schema);
export default model;
