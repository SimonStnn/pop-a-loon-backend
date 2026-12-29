// One JSON object per line, like the log format used before.
const write =
  (level: 'info' | 'warn' | 'error') =>
  (message: string): void => {
    const line = JSON.stringify({ level, message });
    if (level === 'info') console.log(line);
    else console.error(line);
  };

export default {
  info: write('info'),
  warn: write('warn'),
  error: write('error'),
};
