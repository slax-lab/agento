// Shared by the local picker and the host's bounded model shortlist.
export const projectName = (path) => path.split(/[\\/]/).filter(Boolean).at(-1) || path;
function terms(s) {
  const words = new Set();
  for (const [word] of s
    .normalize('NFKC')
    .toLowerCase()
    .matchAll(/[\p{Script=Han}]+|[\p{L}\d]+/gu)) {
    if (/\p{Script=Han}/u.test(word)) {
      for (let i = 1; i < word.length; i++) words.add(word.slice(i - 1, i + 1));
    } else if (word.length > 1) words.add(word);
  }
  return words;
}
export function ranked(choices, task) {
  const title = terms(task.title),
    body = terms((task.description || '').slice(0, 1500));
  const weight = (s) => {
    let n = 0;
    for (const word of terms(s)) n += title.has(word) ? 4 : body.has(word) ? 1 : 0;
    return n;
  };
  return choices
    .map((x) => {
      const score = weight(x.title || '') + (x.cwd ? 2 * weight(projectName(x.cwd)) : 0);
      return { ...x, score };
    })
    .sort((a, b) => b.score - a.score || b.at - a.at);
}
