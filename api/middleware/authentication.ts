import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { Request, Response, NextFunction } from 'express';
import User from '../schemas/user';

// These endpoints are deliberately public.
const publicPaths = ['/user/new', '/auth/recover', '/status'];

/**
 * Checks the token in the Authorization header (sent without "Bearer") and
 * that its user still exists. The extension reads 401 and 403 as a session
 * that needs recovery.
 */
export default async (req: Request, res: Response, next: NextFunction) => {
  // Express routes ignore case and a trailing slash, so match the same way.
  const path = req.path.toLowerCase().replace(/\/+$/, '');
  if (publicPaths.includes(path)) {
    next();
    return;
  }

  const token = req.headers.authorization;
  if (!token) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  let payload: string | jwt.JwtPayload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET!, {
      algorithms: ['HS256'],
    });
  } catch {
    res.status(403).json({ error: 'Failed to authenticate token' });
    return;
  }

  // Spawn tokens are signed with the same secret but carry no user id.
  const id = typeof payload === 'object' ? payload.id : undefined;
  if (typeof id !== 'string' || !mongoose.isValidObjectId(id)) {
    res.status(403).json({ error: 'Failed to authenticate token' });
    return;
  }

  // A deleted account's token stays valid until it expires.
  if (!(await User.exists({ _id: id }))) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  req.jwt = { id };
  next();
};
