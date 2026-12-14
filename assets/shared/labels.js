export function shortRepoLabels(fullNames) {
  const names = fullNames.map((fullName) => fullName.split('/')[1]);
  if (new Set(names.map((name) => name.toLowerCase())).size !== names.length) {
    return new Map(fullNames.map((fullName) => [fullName, fullName]));
  }

  let prefixLength = 0;
  if (names.length > 1) {
    const first = names[0];
    for (let end = first.indexOf('-'); end !== -1; end = first.indexOf('-', end + 1)) {
      const prefix = first.slice(0, end + 1);
      if (!names.every((name) => name.length > prefix.length && name.startsWith(prefix))) break;
      prefixLength = prefix.length;
    }
  }

  return new Map(fullNames.map((fullName, i) => [fullName, names[i].slice(prefixLength)]));
}
