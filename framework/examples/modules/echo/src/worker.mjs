// F1 contract fixture only. Process bootstrap and supervised invocation arrive in F2.
export function echo(input, config = { prefix: '' }) {
  return { text: config.prefix + input.text, sourceId: input.sourceId };
}
