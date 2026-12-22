import jwt from 'jsonwebtoken';
import { Request, Response, NextFunction } from 'express';
import { JWTSignature } from '@/const';

// Middleware function to authenticate user
export default (req: Request, res: Response, next: NextFunction) => {
  // Extract JWT token from request headers
  const token = req.headers.authorization;

  // These endpoints are deliberately public
  if (['/user/new', '/auth/recover', '/status'].includes(req.path)) {
    next();
    return;
  }

  // Check if token is provided
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // Verify JWT token. Expiry is ignored: tokens issued before expiry was
  // dropped still carry an exp claim, and users without a recovery code
  // would otherwise lose their account when it passes.
  jwt.verify(
    token,
    process.env.JWT_SECRET!,
    { algorithms: ['HS256'], ignoreExpiration: true },
    (err, decoded) => {
      if (err) {
        return res
          .status(403)
          .json({ message: 'Failed to authenticate token' });
      }

      req.jwt = decoded as JWTSignature;

      // Move to the next middleware or route handler
      next();
    },
  );
};
