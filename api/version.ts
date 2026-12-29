import fs from 'fs';
import path from 'path';

// The app runs from the repository root (or /app in Docker), next to
// package.json. npm_package_version is only set when started through npm.
export const version: string = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'),
).version;
