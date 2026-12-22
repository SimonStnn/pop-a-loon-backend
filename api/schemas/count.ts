import mongoose from 'mongoose';

export const name = 'counts';

// Each user's total from before per-pop history (counthistories) existed.
// Only read, and deleted with the user.

export type Count = {
  count: number;
};

const schema = new mongoose.Schema({
  _id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  count: {
    type: Number,
    default: 0,
    min: 0,
  },
});

const model = mongoose.model(name, schema);
export default model;
