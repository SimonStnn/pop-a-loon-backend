import mongoose from 'mongoose';
import { MongooseDocumentType } from '../const';

export const name = 'users';

export type User = {
  username?: string;
  email?: string;
  recoveryHash?: string;
  recoveryCreatedAt?: Date;
  partyId?: mongoose.Types.ObjectId;
  // Picks the next host: the member who joined first.
  partyJoinedAt?: Date;
  // Starts the wait before joining or creating another party.
  partyLeftAt?: Date;
  updatedAt: Date;
};

export const schema = new mongoose.Schema({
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
  recoveryCreatedAt: {
    type: Date,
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
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});
export type UserDocument = MongooseDocumentType<User>;

schema.pre('save', function (next) {
  const now = new Date();
  this.updatedAt = now;
  next();
});

export const model = mongoose.model<User>(name, schema);
export default model;
