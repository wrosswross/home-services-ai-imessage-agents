/**
 * The name goes into a text from Village ("Hey Jake, it's Village."), so it
 * must never carry a link, a number or an address someone typed to make a
 * text that looks official. Anything odd gets no name at all.
 */
export function textSafeFirstName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > 30) return "";
  return /^[\p{L}][\p{L}\p{M}' -]*$/u.test(name) ? name : "";
}
