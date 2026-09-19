function removeWordSequence(norm, words) {
  const tokens = norm.split(' ');
  const out = [];
  for (let i = 0; i < tokens.length;) {
    let n = 0;
    while (n < words.length && tokens[i + n] === words[n]) n += 1;
    if (n === words.length) { i += n; continue; }
    out.push(tokens[i]); i += 1;
  }
  return out.join(' ');
}
const t = setTimeout(() => { console.log('  CICLO INFINITO confermato (timeout 1s)'); process.exit(0); }, 1000);
removeWordSequence('a b c', []);
clearTimeout(t);
console.log('  nessun ciclo');
