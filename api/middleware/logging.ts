import { Request, Response, NextFunction } from 'express';
import logger from '../logger';

// Development only. Bodies are not logged: they hold spawn tokens and
// recovery codes.
export default (req: Request, res: Response, next: NextFunction) => {
  logger.info(`API Request: ${req.method} ${req.originalUrl}`);
  next();
};
