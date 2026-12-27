/** Runs `action` on each item, one after the other; the first failure stops it. */
export const inTurn = async <T>(
  items: readonly T[],
  action: (item: T) => Promise<unknown>,
): Promise<void> => {
  const [first, ...rest] = items;
  if (first !== undefined) {
    await action(first);
    await inTurn(rest, action);
  }
};
