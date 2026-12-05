import { corpusOwner, corpusRepository } from '../../../scripts/lib/corpus-repository.mjs';
import { readCorpusGitHubPat } from './corpus-github-pat.mjs';

if (process.argv[2] === 'get') {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const fields = new Map(input.split('\n').flatMap((line) => {
    const separator = line.indexOf('=');
    return separator < 0 ? [] : [[line.slice(0, separator), line.slice(separator + 1)]];
  }));
  const repository = fields.get('path')?.replace(/\.git$/u, '');
  if (fields.get('protocol') === 'https' && fields.get('host') === 'github.com'
    && repository === corpusRepository()) {
    try {
      const token = await readCorpusGitHubPat();
      // stdout is the private Git credential protocol pipe.
      process.stdout.write(`username=${corpusOwner()}\npassword=${token}\n\n`);
    } catch {
      process.stderr.write('Corpus owner credential unavailable\n');
      process.exitCode = 1;
    }
  }
}
