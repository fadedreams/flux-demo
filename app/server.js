const http = require('http');
const version = process.env.APP_VERSION || 'dev';

const server = http.createServer((req, res) => {
  res.end(`Hi again from version ${version}\n`);
});

server.listen(3000, () => console.log(`listening on 3000, version ${version}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
