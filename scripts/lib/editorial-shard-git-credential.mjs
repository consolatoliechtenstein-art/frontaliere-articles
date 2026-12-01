import { EDITORIAL_REPO, readFederatedPat } from '../ci/editorial-shard-pages-api.mjs';

if (process.argv[2] === 'get') {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const fields = new Map(input.split('\n').flatMap((line) => {
    const separator = line.indexOf('=');
    return separator < 0 ? [] : [[line.slice(0, separator), line.slice(separator + 1)]];
  }));
  const repository = fields.get('path')?.replace(/\.git$/u, '') ?? '';
  if (fields.get('protocol') === 'https' && fields.get('host') === 'github.com' && EDITORIAL_REPO.test(repository)) {
    try {
      const token = await readFederatedPat();
      process.stdout.write(`username=x-access-token\npassword=${token}\n\n`);
    } catch {
      console.error('Editorial shard Git credential unavailable');
      process.exitCode = 1;
    }
  }
}
