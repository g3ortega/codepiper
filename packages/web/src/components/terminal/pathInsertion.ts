export function pathTarget(text: string, start: number, end: number) {
  // Only an explicit Tab or the picker button can send this search to the daemon.
  const token =
    start === end && (!text[end] || /[\s,;:!?)}\]]/.test(text[end]))
      ? /(?:^|\s)@([^\s@,;:!?()[\]{}"']{0,1024})$/u.exec(text.slice(0, start))
      : null;
  return { text, start, end, query: token?.[1] };
}

export type PathTarget = ReturnType<typeof pathTarget>;

export function insertPath({ text, start, end, query }: PathTarget, path: string) {
  const before = text.slice(0, query === undefined ? start : start - query.length - 1);
  const after = text.slice(end);
  const relative = `./${path}`;
  const reference = /[\s"\\]/u.test(path) ? JSON.stringify(relative) : relative;
  const left = before && !/[\s([{`"']$/u.test(before) ? " " : "";
  const right = after && !/^[\s.,;:!?)\]}`"']/u.test(after) ? " " : "";
  const prefix = before + left + reference + right;
  return { text: prefix + after, caret: prefix.length };
}
